import { randomBytes } from 'node:crypto';

// GitHub App user tokens last eight hours; a session never outlives one.
const SESSION_TTL_MS = 8 * 60 * 60_000;
const RECAP_TTL_MS = 10 * 60_000;
const MAX_RECAPS_PER_SESSION = 12;
const MAX_SESSIONS = 500;
const MAX_CONCURRENT_RECAPS = 3;

export const randomToken = () => randomBytes(32).toString('base64url');

/** Recaps hold private data, so each belongs to exactly one session. */
export function createRecapCache(now = Date.now) {
  const entries = new Map();
  return {
    get(key) {
      const hit = entries.get(key);
      if (hit && now() - hit.at < RECAP_TTL_MS) return hit.recap;
      entries.delete(key);
      return null;
    },
    set(key, recap) {
      entries.delete(key);
      entries.set(key, { at: now(), recap });
      if (entries.size > MAX_RECAPS_PER_SESSION) entries.delete(entries.keys().next().value);
    },
  };
}

export function createSession({ login, token, client, expiresAt = Infinity }) {
  return { login, token, client, expiresAt, recaps: createRecapCache(), running: 0 };
}

export const isBusy = (session) => session.running >= MAX_CONCURRENT_RECAPS;

/** In memory only: a restart signs everyone out and leaves no tokens behind. */
export function createSessionStore(now = Date.now) {
  const sessions = new Map();

  function sweep() {
    for (const [id, session] of sessions) if (session.expiresAt <= now()) sessions.delete(id);
  }

  return {
    create({ login, token, client, tokenLifetimeMs = SESSION_TTL_MS }) {
      sweep();
      if (sessions.size >= MAX_SESSIONS) sessions.delete(sessions.keys().next().value);
      const id = randomToken();
      const expiresAt = now() + Math.min(tokenLifetimeMs, SESSION_TTL_MS);
      sessions.set(id, createSession({ login, token, client, expiresAt }));
      return { id, maxAgeSeconds: Math.floor((expiresAt - now()) / 1000) };
    },
    get(id) {
      const session = id ? sessions.get(id) : undefined;
      if (!session) return null;
      if (session.expiresAt > now()) return session;
      sessions.delete(id);
      return null;
    },
    delete(id) { sessions.delete(id); },
    get size() { return sessions.size; },
  };
}
