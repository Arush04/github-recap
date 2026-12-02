import assert from 'node:assert/strict';
import { createServer, request } from 'node:http';
import { after, before, test } from 'node:test';
import { createApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { UserFacingError } from '../src/github.js';
import { createRecapCache, createSessionStore } from '../src/sessions.js';

const hostedEnv = { GITHUB_CLIENT_ID: 'id', GITHUB_CLIENT_SECRET: 'top-secret', BASE_URL: 'https://recap.test' };

test('config: local by default, and never on the network with the owner login', () => {
  assert.equal(loadConfig({}).mode, 'local');
  assert.throws(() => loadConfig({ HOST: '0.0.0.0' }), /expose your own GitHub access/);
});

test('config: hosted mode needs every setting and https', () => {
  assert.equal(loadConfig(hostedEnv).mode, 'hosted');
  assert.throws(() => loadConfig({ GITHUB_CLIENT_ID: 'id' }), /GITHUB_CLIENT_SECRET, BASE_URL/);
  assert.throws(() => loadConfig({ ...hostedEnv, BASE_URL: 'http://recap.test' }), /https/);
  assert.throws(() => loadConfig({ ...hostedEnv, BASE_URL: 'https://recap.test/app' }), /path/);
  assert.throws(() => loadConfig({ ...hostedEnv, BASE_URL: 'nonsense' }), /full URL/);
  assert.equal(loadConfig({ ...hostedEnv, BASE_URL: 'http://localhost:4321' }).isSecure, false);
  assert.equal(loadConfig({ ...hostedEnv, OAUTH_SCOPE: '' }).scope, '');
});

test('sessions expire, and never outlive the token', () => {
  let time = 0;
  const store = createSessionStore(() => time);
  const { id, maxAgeSeconds } = store.create({ login: 'ada', token: 't', client: {}, tokenLifetimeMs: 1000 });
  assert.equal(maxAgeSeconds, 1);
  assert.equal(store.get(id).login, 'ada');
  time = 1001;
  assert.equal(store.get(id), null);
  assert.equal(store.get('guess'), null);
  assert.equal(store.get(undefined), null);
});

test('recap cache is bounded and expires', () => {
  let time = 0;
  const cache = createRecapCache(() => time);
  for (let i = 0; i < 20; i += 1) cache.set(`k${i}`, i);
  assert.equal(cache.get('k0'), null);
  assert.equal(cache.get('k19'), 19);
  time = 11 * 60_000;
  assert.equal(cache.get('k19'), null);
});

// --- The whole app, with GitHub replaced by a fake. ---
const config = loadConfig(hostedEnv);
const revoked = [];
const seenClients = [];
let gate = Promise.resolve();
const emptyRepo = (client) => {
  seenClients.push(client.owner);
  if (client.owner === 'expired') throw new UserFacingError('GitHub no longer accepts this login.', 401);
  const none = { issueCount: 0, nodes: [] };
  return {
    repository: {
      nameWithOwner: `seen-by/${client.owner}`, url: '', createdAt: '2020-01-01T00:00:00Z', isPrivate: true, stargazerCount: 0, forkCount: 0,
      owner: { avatarUrl: '' }, languages: { totalSize: 0, edges: [] }, defaultBranchRef: null,
    },
    commits: { nodes: [], truncated: false }, pulls: { nodes: [], total: 0, truncated: false },
    counts: { opened: none, closed: none, prsOpened: none, topIssues: none, topPrs: none }, releases: { nodes: [] }, forks: { nodes: [], truncated: false },
  };
};
const app = createApp(config, {
  githubAuth: {
    exchange: async ({ code }) => {
      if (code === 'bad') throw new UserFacingError('nope', 401);
      return { token: `token-${code}` };
    },
    identify: async (token) => ({ login: token.slice(6), client: { owner: token.slice(6) } }),
    revoke: async (token) => { revoked.push(token); },
  },
  collect: {
    collectRepoYear: async (client) => { await gate; return emptyRepo(client); },
    listViewerRepos: async (client) => [{ name: `${client.owner}/private` }],
  },
});

let server;
before(() => new Promise((resolve) => { server = createServer(app).listen(0, '127.0.0.1', resolve); }));
after(() => server.close());

function call(path, { method = 'GET', headers = {}, host = 'recap.test' } = {}) {
  return new Promise((resolve, reject) => {
    const req = request({ port: server.address().port, host: '127.0.0.1', path, method, headers: { host, ...headers } }, (res) => {
      let text = '';
      res.on('data', (chunk) => { text += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text, cookies: res.headers['set-cookie'] ?? [] }));
    });
    req.on('error', reject);
    req.end();
  });
}
const pair = (cookies, name) => cookies.find((c) => c.startsWith(`__Host-${name}=`))?.split(';')[0];

async function beginLogin() {
  const login = await call('/auth/login');
  return { target: new URL(login.headers.location), cookie: pair(login.cookies, 'recap_state'), raw: login.cookies[0] };
}
async function signIn(code) {
  const { target, cookie } = await beginLogin();
  const done = await call(`/auth/callback?code=${code}&state=${target.searchParams.get('state')}`, { headers: { cookie } });
  return { ...done, session: pair(done.cookies, 'recap_session') };
}
const recapFor = async (cookie, repo = 'acme/api') => JSON.parse((await call(`/api/recap?repo=${repo}&year=2026`, { headers: { cookie } })).text.trim().split('\n').at(-1));

test('nothing is readable without signing in', async () => {
  for (const path of ['/api/me', '/api/repos', '/api/recap?repo=a/b&year=2026', '/api/user-recap?user=a&year=2026']) {
    assert.equal((await call(path)).status, 401, path);
  }
  assert.deepEqual(JSON.parse((await call('/api/session')).text), { hosted: true, login: null });
  assert.equal((await call('/api/repos', { headers: { cookie: '__Host-recap_session=guess' } })).status, 401);
});

test('login uses state, PKCE and a locked-down cookie, and never leaks the secret', async () => {
  const { target, raw } = await beginLogin();
  assert.equal(target.origin + target.pathname, 'https://github.com/login/oauth/authorize');
  assert.equal(target.searchParams.get('redirect_uri'), 'https://recap.test/auth/callback');
  assert.equal(target.searchParams.get('code_challenge_method'), 'S256');
  assert.ok(target.searchParams.get('state').length >= 40);
  assert.ok(!target.href.includes('top-secret'));
  for (const flag of ['HttpOnly', 'Secure', 'SameSite=Lax', 'Path=/']) assert.ok(raw.includes(flag), flag);
});

test('a forged, missing or replaced state never signs anyone in', async () => {
  const { cookie } = await beginLogin();
  const attempts = [
    call('/auth/callback?code=ada&state=forged', { headers: { cookie } }),
    call('/auth/callback?code=ada&state=anything'),
    call('/auth/callback?code=ada&state=', { headers: { cookie: '__Host-recap_state=' } }),
    call('/auth/callback?code=ada', { headers: { cookie } }),
    call('/auth/callback?error=access_denied', { headers: { cookie } }),
  ];
  for (const attempt of await Promise.all(attempts)) {
    assert.equal(attempt.headers.location, '/?signin=failed');
    assert.equal(pair(attempt.cookies, 'recap_session'), undefined);
  }
  assert.equal((await signIn('bad')).headers.location, '/?signin=failed');
});

test('two people asking for the same repository get their own data', async () => {
  const [ada, bob] = [await signIn('ada'), await signIn('bob')];
  assert.notEqual(ada.session, bob.session);
  assert.equal((await recapFor(ada.session)).recap.repo.name, 'seen-by/ada');
  assert.equal((await recapFor(bob.session)).recap.repo.name, 'seen-by/bob');
  assert.equal((await recapFor(ada.session)).recap.repo.name, 'seen-by/ada');
  // The third read came from Ada's own cache.
  assert.deepEqual(seenClients, ['ada', 'bob']);
  assert.match((await call('/api/repos', { headers: { cookie: ada.session } })).text, /ada\/private/);
});

test('tokens never appear in a response', async () => {
  const ada = await signIn('ada');
  const replies = await Promise.all(['/api/session', '/api/me', '/api/repos'].map((path) => call(path, { headers: { cookie: ada.session } })));
  for (const reply of replies) assert.ok(!reply.text.includes('token-'));
});

test('sign-out needs our own origin, ends the session and revokes the token', async () => {
  const eve = await signIn('eve');
  const logout = (headers) => call('/auth/logout', { method: 'POST', headers: { cookie: eve.session, ...headers } });
  assert.equal((await logout({ origin: 'https://evil.test' })).status, 403);
  assert.equal((await logout({})).status, 403);
  assert.equal((await call('/api/me', { headers: { cookie: eve.session } })).status, 200);
  assert.equal((await logout({ origin: 'https://recap.test' })).status, 204);
  assert.equal((await call('/api/me', { headers: { cookie: eve.session } })).status, 401);
  assert.deepEqual(revoked, ['token-eve']);
  assert.equal((await call('/auth/logout')).status, 404);
});

test('an expired GitHub token asks for a new sign-in', async () => {
  const { session } = await signIn('expired');
  const event = await recapFor(session);
  assert.deepEqual([event.type, event.status], ['error', 401]);
});

test('one person cannot queue unlimited recaps', async () => {
  const { session } = await signIn('busy');
  let open;
  gate = new Promise((resolve) => { open = resolve; });
  const running = ['a/1', 'a/2', 'a/3'].map((repo) => recapFor(session, repo));
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal((await recapFor(session, 'a/4')).status, 429);
  open();
  assert.ok((await Promise.all(running)).every((event) => event.type === 'result'));
  assert.equal((await recapFor(session, 'a/4')).type, 'result');
});

test('foreign hosts are refused, health checks are not, and HSTS is on', async () => {
  assert.equal((await call('/', { host: 'evil.test' })).status, 403);
  assert.equal((await call('/auth/login', { host: 'evil.test' })).status, 403);
  assert.equal((await call('/healthz', { host: '10.0.0.5:4321' })).status, 200);
  const home = await call('/');
  assert.equal(home.status, 200);
  assert.ok(home.headers['strict-transport-security']);
  assert.equal((await call('/..%2fserver.js')).status, 404);
});
