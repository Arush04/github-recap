import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { collectRepoYear, listViewerRepos } from './src/collect.js';
import { collectUserYear, whoAmI } from './src/collect-user.js';
import { createClient, resolveToken, UserFacingError } from './src/github.js';
import { parseLogin, parseRepo, parseYear, yearPeriod } from './src/period.js';
import { buildRecap } from './src/stats.js';
import { buildUserRecap } from './src/user-stats.js';

const PORT = Number(process.env.PORT) || 4321;
// Loopback only: this server answers with whatever your GitHub login can read.
const HOST = '127.0.0.1';
const PUBLIC_DIR = fileURLToPath(new URL('./public/', import.meta.url));
const CACHE_TTL_MS = 10 * 60_000;
const CONTENT_TYPES = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.woff2': 'font/woff2', '.svg': 'image/svg+xml', '.txt': 'text/plain; charset=utf-8',
};
const SECURITY_HEADERS = {
  'content-security-policy': "default-src 'self'; img-src 'self' data: blob: https://avatars.githubusercontent.com; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'",
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
};
const MISSING_TOKEN = 'No GitHub login found. Run `gh auth login`, or start the server with GITHUB_TOKEN set.';

const cache = new Map();
let client = null;

function requireClient() {
  if (!client) {
    const token = resolveToken();
    if (!token) throw new UserFacingError(MISSING_TOKEN, 401);
    client = createClient(token);
  }
  return client;
}

function toPublicError(error) {
  if (error instanceof UserFacingError) {
    // Re-read credentials on the next request in case they were just fixed.
    if (error.status === 401) client = null;
    return { status: error.status, message: error.message };
  }
  console.error(error);
  return { status: 500, message: 'Something broke while building the recap. The server log has details.' };
}

function sendJson(res, status, body) {
  res.writeHead(status, { ...SECURITY_HEADERS, 'content-type': 'application/json', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body));
}

async function cached(key, build) {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.recap;
  const recap = await build();
  cache.set(key, { at: Date.now(), recap });
  return recap;
}

function repoRecap(params) {
  const repo = parseRepo(params.get('repo'));
  const period = yearPeriod(parseYear(params.get('year')));
  return (onProgress) => cached(`repo:${repo.owner}/${repo.name}@${period.year}`.toLowerCase(), async () => (
    buildRecap(await collectRepoYear(requireClient(), repo, period, onProgress), period)));
}

function userRecap(params) {
  const login = parseLogin(params.get('user'));
  const org = params.get('org') ? parseLogin(params.get('org')) : null;
  const period = yearPeriod(parseYear(params.get('year')));
  return (onProgress) => cached(`user:${login}/${org ?? '*'}@${period.year}`.toLowerCase(), async () => (
    buildUserRecap(await collectUserYear(requireClient(), { login, org }, period, onProgress), period)));
}

/** Streams newline-delimited JSON: progress events, then one result or error. */
async function streamRecap(load, res) {
  res.writeHead(200, { ...SECURITY_HEADERS, 'content-type': 'application/x-ndjson', 'cache-control': 'no-store' });
  const send = (event) => res.write(`${JSON.stringify(event)}\n`);
  try {
    send({ type: 'result', recap: await load((progress) => send({ type: 'progress', ...progress })) });
  } catch (error) {
    send({ type: 'error', ...toPublicError(error) });
  }
  res.end();
}

function decodePath(pathname) {
  try {
    return decodeURIComponent(pathname);
  } catch {
    throw new UserFacingError('Malformed URL.');
  }
}

async function handleStatic(url, res) {
  const requested = url.pathname === '/' ? 'index.html' : decodePath(url.pathname);
  const path = normalize(join(PUBLIC_DIR, requested));
  const isInside = path.startsWith(PUBLIC_DIR);
  const info = isInside ? await stat(path).catch(() => null) : null;
  if (!info?.isFile()) return sendJson(res, 404, { message: 'Not found' });
  res.writeHead(200, {
    ...SECURITY_HEADERS,
    'content-type': CONTENT_TYPES[extname(path)] ?? 'application/octet-stream',
    'cache-control': 'no-cache',
  });
  createReadStream(path).pipe(res);
}

async function route(req, res) {
  // Reject foreign Host headers so a DNS-rebinding page cannot read private data.
  const allowedHosts = [`localhost:${PORT}`, `127.0.0.1:${PORT}`];
  if (!allowedHosts.includes(req.headers.host)) return sendJson(res, 403, { message: 'Forbidden host' });
  if (req.method !== 'GET') return sendJson(res, 405, { message: 'Method not allowed' });

  const url = new URL(req.url, `http://${req.headers.host}`);
  if (url.pathname === '/api/repos') return sendJson(res, 200, { repos: await listViewerRepos(requireClient()) });
  if (url.pathname === '/api/me') return sendJson(res, 200, { login: await whoAmI(requireClient()) });
  if (url.pathname === '/api/recap') return streamRecap(repoRecap(url.searchParams), res);
  if (url.pathname === '/api/user-recap') return streamRecap(userRecap(url.searchParams), res);
  return handleStatic(url, res);
}

createServer((req, res) => {
  route(req, res).catch((error) => {
    const { status, message } = toPublicError(error);
    if (res.headersSent) return res.end();
    return sendJson(res, status, { message });
  });
}).listen(PORT, HOST, () => console.log(`github-recap running at http://localhost:${PORT}`));
