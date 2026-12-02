const DEFAULT_PORT = 4321;
const DEFAULT_SCOPE = 'repo read:org';
const LOOPBACK = new Set(['127.0.0.1', '::1', 'localhost']);

const fail = (message) => { throw new Error(`Configuration error: ${message}`); };

function parsePort(value) {
  if (!value) return DEFAULT_PORT;
  const port = Number(value);
  if (!Number.isInteger(port) || port < 1 || port > 65_535) fail('PORT must be a number from 1 to 65535.');
  return port;
}

function parseBaseUrl(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    return fail('BASE_URL must be a full URL, such as https://recap.example.com.');
  }
  const isLocal = LOOPBACK.has(url.hostname);
  const isAllowed = url.protocol === 'https:' || (url.protocol === 'http:' && isLocal);
  if (!isAllowed) fail('BASE_URL must use https, because sign-in cookies travel over it.');
  if (url.pathname !== '/' || url.search || url.hash) fail('BASE_URL must not contain a path.');
  return url;
}

/**
 * Two modes that never mix. Local uses the machine owner's GitHub login and stays
 * on loopback. Hosted makes every visitor sign in and ignores the owner's login.
 */
export function loadConfig(env = process.env) {
  const port = parsePort(env.PORT);
  const host = env.HOST || '127.0.0.1';
  const hostedSettings = ['GITHUB_CLIENT_ID', 'GITHUB_CLIENT_SECRET', 'BASE_URL'];
  const present = hostedSettings.filter((name) => env[name]);

  if (present.length === 0) {
    if (!LOOPBACK.has(host)) {
      fail(`HOST=${host} would expose your own GitHub access. Set ${hostedSettings.join(', ')} so visitors sign in themselves.`);
    }
    return { mode: 'local', port, host, allowedHosts: [`localhost:${port}`, `127.0.0.1:${port}`] };
  }

  const missing = hostedSettings.filter((name) => !env[name]);
  if (missing.length > 0) fail(`hosted mode also needs ${missing.join(', ')}.`);
  const baseUrl = parseBaseUrl(env.BASE_URL);
  return {
    mode: 'hosted', port, host,
    origin: baseUrl.origin,
    isSecure: baseUrl.protocol === 'https:',
    allowedHosts: [baseUrl.host],
    clientId: env.GITHUB_CLIENT_ID,
    clientSecret: env.GITHUB_CLIENT_SECRET,
    scope: env.OAUTH_SCOPE ?? DEFAULT_SCOPE,
  };
}
