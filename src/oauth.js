import { createHash, timingSafeEqual } from 'node:crypto';
import { createClient, requestJson, UserFacingError } from './github.js';
import { randomToken } from './sessions.js';

const AUTHORIZE_URL = 'https://github.com/login/oauth/authorize';
const TOKEN_URL = 'https://github.com/login/oauth/access_token';
const STATE_TTL_SECONDS = 600;
const SIGN_IN_FAILED = 'GitHub sign-in did not complete. Please try again.';

const jsonHeaders = { accept: 'application/json', 'content-type': 'application/json', 'user-agent': 'github-recap' };
const challengeFor = (verifier) => createHash('sha256').update(verifier).digest('base64url');

function isSame(a, b) {
  const [left, right] = [Buffer.from(String(a ?? '')), Buffer.from(String(b ?? ''))];
  return left.length > 0 && left.length === right.length && timingSafeEqual(left, right);
}

/** The calls to GitHub, kept separate so tests can replace them. */
export function createGitHubAuth({ clientId, clientSecret }) {
  const post = (url, method, body, headers = {}) => requestJson(url, { method, headers: { ...jsonHeaders, ...headers }, body: JSON.stringify(body) });
  return {
    async exchange({ code, verifier, redirectUri }) {
      const response = await post(TOKEN_URL, 'POST', {
        client_id: clientId, client_secret: clientSecret, code, redirect_uri: redirectUri, code_verifier: verifier,
      });
      const body = JSON.parse(response.text);
      // GitHub reports a bad code with status 200 and an error field.
      if (response.status !== 200 || !body.access_token) throw new UserFacingError(SIGN_IN_FAILED, 401);
      return { token: body.access_token, lifetimeMs: body.expires_in ? body.expires_in * 1000 : undefined };
    },
    async identify(token) {
      const client = createClient(token);
      const { viewer } = await client.query('query{ viewer{ login } }');
      return { login: viewer.login, client };
    },
    async revoke(token) {
      const basic = Buffer.from(`${clientId}:${clientSecret}`).toString('base64');
      const response = await post(`https://api.github.com/applications/${encodeURIComponent(clientId)}/token`, 'DELETE',
        { access_token: token }, { authorization: `Basic ${basic}` });
      if (response.status !== 204) throw new Error(`Token revocation answered HTTP ${response.status}.`);
    },
  };
}

export function createOAuth(config, sessions, github = createGitHubAuth(config)) {
  const redirectUri = `${config.origin}/auth/callback`;
  // The __Host- prefix makes browsers refuse the cookie from a sibling subdomain.
  const prefix = config.isSecure ? '__Host-' : '';
  const names = { session: `${prefix}recap_session`, state: `${prefix}recap_state` };

  function cookie(name, value, maxAge) {
    const attributes = [`${name}=${value}`, 'Path=/', 'HttpOnly', 'SameSite=Lax', `Max-Age=${maxAge}`];
    if (config.isSecure) attributes.push('Secure');
    return attributes.join('; ');
  }
  const clear = (name) => cookie(name, '', 0);

  function readCookie(req, name) {
    for (const part of (req.headers.cookie ?? '').split(';')) {
      const [key, ...value] = part.trim().split('=');
      if (key === name) return value.join('=');
    }
    return null;
  }

  function redirect(res, location, cookies) {
    res.writeHead(302, { location, 'set-cookie': cookies, 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' });
    res.end();
  }

  return {
    sessionFor: (req) => sessions.get(readCookie(req, names.session)),

    login(res) {
      const state = randomToken();
      const verifier = randomToken();
      const params = new URLSearchParams({
        client_id: config.clientId, redirect_uri: redirectUri, state,
        code_challenge: challengeFor(verifier), code_challenge_method: 'S256',
      });
      // GitHub Apps take permissions from the app itself and need no scope.
      if (config.scope) params.set('scope', config.scope);
      redirect(res, `${AUTHORIZE_URL}?${params}`, [cookie(names.state, `${state}.${verifier}`, STATE_TTL_SECONDS)]);
    },

    async callback(req, res, params) {
      const [expectedState, verifier] = (readCookie(req, names.state) ?? '').split('.');
      const code = params.get('code');
      if (!code || !verifier || !isSame(params.get('state'), expectedState)) {
        return redirect(res, '/?signin=failed', [clear(names.state)]);
      }
      try {
        const { token, lifetimeMs } = await github.exchange({ code, verifier, redirectUri });
        const { login, client } = await github.identify(token);
        const previous = readCookie(req, names.session);
        if (previous) sessions.delete(previous);
        const { id, maxAgeSeconds } = sessions.create({ login, token, client, tokenLifetimeMs: lifetimeMs });
        return redirect(res, '/?signin=ok', [cookie(names.session, id, maxAgeSeconds), clear(names.state)]);
      } catch (error) {
        console.error('Sign-in failed:', error.message);
        return redirect(res, '/?signin=failed', [clear(names.state)]);
      }
    },

    async logout(req, res) {
      const id = readCookie(req, names.session);
      const session = sessions.get(id);
      sessions.delete(id);
      res.writeHead(204, { 'set-cookie': clear(names.session), 'cache-control': 'no-store' });
      res.end();
      // Signing out must work even if GitHub is down, so revocation is best effort.
      if (session) await github.revoke(session.token).catch((error) => console.error('Token revocation failed:', error.message));
    },

    isOwnOrigin: (req) => req.headers.origin === config.origin,
  };
}
