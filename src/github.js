import { execFileSync } from 'node:child_process';
import { Agent, request } from 'node:https';

const ENDPOINT = 'https://api.github.com/graphql';
const MAX_ATTEMPTS = 4;
// GitHub's secondary rate limit punishes bursts, so requests share one small pool.
const MAX_CONCURRENT = 5;
// Shared by every signed-in visitor; each visitor is still held to MAX_CONCURRENT.
const MAX_SOCKETS = 60;
const REQUEST_TIMEOUT_MS = 45_000;

/** An error whose message is safe and useful to show to the person in the browser. */
export class UserFacingError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.name = 'UserFacingError';
    this.status = status;
  }
}

export function resolveToken(env = process.env) {
  const fromEnv = env.GITHUB_TOKEN || env.GH_TOKEN;
  if (fromEnv) return fromEnv.trim();
  try {
    return execFileSync('gh', ['auth', 'token'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    // gh is missing or logged out; the caller explains how to fix it.
    return null;
  }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function createPool(limit) {
  let active = 0;
  const waiting = [];
  return async function run(task) {
    if (active >= limit) await new Promise((resolve) => waiting.push(resolve));
    else active += 1;
    try {
      return await task();
    } finally {
      const next = waiting.shift();
      if (next) next();
      else active -= 1;
    }
  };
}

function retryDelay(retryAfter, attempt) {
  if (retryAfter > 0) return Math.min(retryAfter, 60) * 1000;
  return 600 * 2 ** attempt;
}

function describeErrors(errors) {
  if (errors.some((e) => e.type === 'NOT_FOUND' && e.path?.[0] === 'user')) {
    return new UserFacingError('No GitHub user has that name.', 404);
  }
  if (errors.some((e) => e.type === 'NOT_FOUND')) {
    return new UserFacingError('Repository not found, or your GitHub login cannot see it.', 404);
  }
  if (errors.some((e) => e.type === 'RATE_LIMITED')) {
    return new UserFacingError('GitHub rate limit reached. It resets within the hour.', 429);
  }
  if (errors.some((e) => /SAML|SSO/i.test(e.message))) {
    return new UserFacingError('This organization needs SSO. Authorize your token for it, then retry.', 403);
  }
  return new UserFacingError(`GitHub said: ${errors[0].message}`, 502);
}

// api.github.com has no IPv6 address. Asking for one anyway stalls every
// connection on networks whose resolver drops AAAA lookups, so pin IPv4.
const agent = new Agent({ keepAlive: true, maxSockets: MAX_SOCKETS, family: 4 });

export function requestJson(url, { method, headers, body }) {
  return new Promise((resolve, reject) => {
    const req = request(url, {
      method,
      agent,
      headers: { ...headers, 'content-length': Buffer.byteLength(body) },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('error', reject);
      res.on('end', () => resolve({
        status: res.statusCode,
        retryAfter: Number(res.headers['retry-after']) || 0,
        text: Buffer.concat(chunks).toString('utf8'),
      }));
    });
    req.on('error', reject);
    req.end(body);
  });
}

export function createClient(token) {
  const pool = createPool(MAX_CONCURRENT);

  async function attemptQuery(body, attempt) {
    const isLast = attempt === MAX_ATTEMPTS - 1;
    let response;
    try {
      response = await requestJson(ENDPOINT, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', 'user-agent': 'github-recap' },
        body,
      });
    } catch (error) {
      if (isLast) throw new UserFacingError(`Could not reach GitHub (${error.message}).`, 502);
      return { retryIn: retryDelay(0, attempt) };
    }

    if (response.status === 401) {
      throw new UserFacingError('GitHub no longer accepts this login. Sign in again, or run `gh auth login` for a local copy.', 401);
    }
    const isTransient = response.status >= 500 || response.status === 403 || response.status === 429;
    if (isTransient && !isLast) return { retryIn: retryDelay(response.retryAfter, attempt) };
    if (response.status !== 200) throw new UserFacingError(`GitHub answered with HTTP ${response.status}.`, 502);

    return { payload: JSON.parse(response.text) };
  }

  /**
   * Run a GraphQL query. With `allowPartial`, field-level errors are tolerated
   * as long as GitHub returned some data (e.g. one SSO-locked org in a list).
   */
  async function query(text, variables = {}, { allowPartial = false } = {}) {
    const body = JSON.stringify({ query: text, variables });
    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
      const { payload, retryIn } = await pool(() => attemptQuery(body, attempt));
      if (payload) {
        if (payload.errors?.length && !(allowPartial && payload.data)) throw describeErrors(payload.errors);
        return payload.data;
      }
      await sleep(retryIn);
    }
    throw new UserFacingError('GitHub kept timing out. Try again in a minute.', 504);
  }

  return { query };
}
