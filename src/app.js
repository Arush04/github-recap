import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { collectUserYear, whoAmI } from './collect-user.js';
import { collectRepoYear, listViewerRepos } from './collect.js';
import { createClient, resolveToken, UserFacingError } from './github.js';
import { createOAuth } from './oauth.js';
import { parseLogin, parseRepo, parseYear, yearPeriod } from './period.js';
import { createSession, createSessionStore, isBusy } from './sessions.js';
import { buildRecap } from './stats.js';
import { buildUserRecap } from './user-stats.js';

const PUBLIC_DIR = fileURLToPath(new URL('../public/', import.meta.url));
const CONTENT_TYPES = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.woff2': 'font/woff2', '.svg': 'image/svg+xml', '.txt': 'text/plain; charset=utf-8',
};
const MISSING_TOKEN = 'No GitHub login found. Run `gh auth login`, or start the server with GITHUB_TOKEN set.';
const SIGN_IN_FIRST = 'Sign in with GitHub to continue.';

function securityHeaders(config) {
  return {
    'content-security-policy': "default-src 'self'; img-src 'self' data: blob: https://avatars.githubusercontent.com; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
    ...(config.isSecure ? { 'strict-transport-security': 'max-age=31536000' } : {}),
  };
}

/** Local mode has one session, backed by the machine owner's own GitHub login. */
function createLocalSession() {
  let session = null;
  return {
    get() {
      if (!session) {
        const token = resolveToken();
        if (!token) throw new UserFacingError(MISSING_TOKEN, 401);
        session = createSession({ token, client: createClient(token) });
      }
      return session;
    },
    // Credentials may just have been fixed, so read them again next time.
    reset() { session = null; },
  };
}

function decodePath(pathname) {
  try {
    return decodeURIComponent(pathname);
  } catch {
    throw new UserFacingError('Malformed URL.');
  }
}

export function createApp(config, { githubAuth, collect = { collectRepoYear, collectUserYear, listViewerRepos, whoAmI } } = {}) {
  const isHosted = config.mode === 'hosted';
  const headers = securityHeaders(config);
  const local = isHosted ? null : createLocalSession();
  const sessions = createSessionStore();
  const oauth = isHosted ? createOAuth(config, sessions, githubAuth) : null;

  function requireSession(req) {
    if (!isHosted) return local.get();
    const session = oauth.sessionFor(req);
    if (!session) throw new UserFacingError(SIGN_IN_FIRST, 401);
    return session;
  }

  function toPublicError(error) {
    if (error instanceof UserFacingError) {
      if (error.status === 401) local?.reset();
      return { status: error.status, message: error.message };
    }
    console.error(error);
    return { status: 500, message: 'Something broke while building the recap. The server log has details.' };
  }

  function sendJson(res, status, body) {
    res.writeHead(status, { ...headers, 'content-type': 'application/json', 'cache-control': 'no-store' });
    res.end(JSON.stringify(body));
  }

  function repoRecap(session, params) {
    const repo = parseRepo(params.get('repo'));
    const period = yearPeriod(parseYear(params.get('year')));
    return {
      key: `repo:${repo.owner}/${repo.name}@${period.year}`.toLowerCase(),
      build: async (onProgress) => buildRecap(await collect.collectRepoYear(session.client, repo, period, onProgress), period),
    };
  }

  function userRecap(session, params) {
    const login = parseLogin(params.get('user'));
    const org = params.get('org') ? parseLogin(params.get('org')) : null;
    const period = yearPeriod(parseYear(params.get('year')));
    return {
      key: `user:${login}/${org ?? '*'}@${period.year}`.toLowerCase(),
      build: async (onProgress) => buildUserRecap(await collect.collectUserYear(session.client, { login, org }, period, onProgress), period),
    };
  }

  async function runOnce(session, { key, build }, onProgress) {
    const cached = session.recaps.get(key);
    if (cached) return cached;
    if (isBusy(session)) throw new UserFacingError('You already have several recaps loading. Wait for one to finish.', 429);
    session.running += 1;
    try {
      const recap = await build(onProgress);
      session.recaps.set(key, recap);
      return recap;
    } finally {
      session.running -= 1;
    }
  }

  /** Streams newline-delimited JSON: progress events, then one result or error. */
  async function streamRecap(session, job, res) {
    res.writeHead(200, { ...headers, 'content-type': 'application/x-ndjson', 'cache-control': 'no-store', 'x-accel-buffering': 'no' });
    const send = (event) => res.write(`${JSON.stringify(event)}\n`);
    try {
      send({ type: 'result', recap: await runOnce(session, job, (progress) => send({ type: 'progress', ...progress })) });
    } catch (error) {
      send({ type: 'error', ...toPublicError(error) });
    }
    res.end();
  }

  async function serveStatic(url, res) {
    const requested = url.pathname === '/' ? 'index.html' : decodePath(url.pathname);
    const path = normalize(join(PUBLIC_DIR, requested));
    const info = path.startsWith(PUBLIC_DIR) ? await stat(path).catch(() => null) : null;
    if (!info?.isFile()) return sendJson(res, 404, { message: 'Not found' });
    res.writeHead(200, {
      ...headers, 'content-type': CONTENT_TYPES[extname(path)] ?? 'application/octet-stream', 'cache-control': 'no-cache',
    });
    createReadStream(path).pipe(res);
  }

  async function routeAuth(req, res, url) {
    if (url.pathname === '/auth/login' && req.method === 'GET') return oauth.login(res);
    if (url.pathname === '/auth/callback' && req.method === 'GET') return oauth.callback(req, res, url.searchParams);
    if (url.pathname === '/auth/logout' && req.method === 'POST') {
      if (!oauth.isOwnOrigin(req)) return sendJson(res, 403, { message: 'Forbidden origin' });
      return oauth.logout(req, res);
    }
    return sendJson(res, 404, { message: 'Not found' });
  }

  async function routeApi(req, res, url) {
    if (url.pathname === '/api/session') {
      const login = isHosted ? oauth.sessionFor(req)?.login ?? null : null;
      return sendJson(res, 200, { hosted: isHosted, login });
    }
    const session = requireSession(req);
    if (url.pathname === '/api/me') return sendJson(res, 200, { login: session.login ?? await collect.whoAmI(session.client) });
    if (url.pathname === '/api/repos') return sendJson(res, 200, { repos: await collect.listViewerRepos(session.client) });
    if (url.pathname === '/api/recap') return streamRecap(session, repoRecap(session, url.searchParams), res);
    if (url.pathname === '/api/user-recap') return streamRecap(session, userRecap(session, url.searchParams), res);
    return sendJson(res, 404, { message: 'Not found' });
  }

  async function route(req, res) {
    // Container health probes use the pod address, and this reveals nothing.
    if (req.url === '/healthz') return sendJson(res, 200, { ok: true });
    // Reject foreign Host headers so a DNS-rebinding page cannot read private data.
    if (!config.allowedHosts.includes(req.headers.host)) return sendJson(res, 403, { message: 'Forbidden host' });

    const url = new URL(req.url, `http://${req.headers.host}`);
    if (isHosted && url.pathname.startsWith('/auth/')) return routeAuth(req, res, url);
    if (req.method !== 'GET') return sendJson(res, 405, { message: 'Method not allowed' });
    if (url.pathname.startsWith('/api/')) return routeApi(req, res, url);
    return serveStatic(url, res);
  }

  return (req, res) => {
    route(req, res).catch((error) => {
      const { status, message } = toPublicError(error);
      if (res.headersSent) return res.end();
      return sendJson(res, status, { message });
    });
  };
}
