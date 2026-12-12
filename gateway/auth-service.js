// Auth sidecar for the Typesense gateway.
//
// nginx calls this for every /v1 request that carries a PIA token (auth_request). It checks the
// token with PIA, then answers with a status nginx understands:
//
//   200  allowed; the `X-Role` header says which Typesense key nginx should use
//        (`admin` when PIA says is_staff; `manager` if on our manager list; else `readonly`)
//   401  missing, malformed, invalid or expired token
//   403  valid token, but the user is not on the ops team (is_ops_team = false)
//   503  PIA could not be reached or answered badly; nginx turns this into a 500, so
//        the gateway fails closed
//
// The dashboard itself calls GET /me (its own role) and, for admins, GET /managers and
// PUT /managers/<PIA id> {"manager": true|false}.
//
// It never sees or stores a Typesense key; those live in nginx. Results are cached per token
// for a short time so a page full of searches does not become a page full of PIA calls.
// The cost: a role change or deactivation can take up to CACHE_MS to apply.

import crypto from 'node:crypto';
import http from 'node:http';
import { pathToFileURL } from 'node:url';

import { createManagerStore } from './manager-store.js';

// Callers send a Bearer token, never cookies, so any origin is safe (the desktop app needs it).
const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, PUT',
  'Access-Control-Allow-Headers': 'Authorization, Content-Type',
};
const MAX_BODY_BYTES = 1024;

function sendJson(res, status, body) {
  res.writeHead(status, { ...CORS_HEADERS, 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

async function readJson(req) {
  let body = '';
  for await (const chunk of req) {
    body += chunk;
    if (body.length > MAX_BODY_BYTES) return null;
  }
  try {
    return JSON.parse(body);
  } catch {
    return null;
  }
}

export function createAuthService({
  piaApiUrl,
  cacheMs = 60_000,
  denyCacheMs = 10_000,
  maxEntries = 2000,
  timeoutMs = 5000,
  fetchImpl = fetch,
  now = Date.now,
  managers = createManagerStore(),
}) {
  const cache = new Map(); // sha256(token) -> { result, expires }

  function remember(key, result, ttl) {
    cache.set(key, { result, expires: now() + ttl });
    while (cache.size > maxEntries) {
      cache.delete(cache.keys().next().value); // oldest first
    }
  }

  // A full disk must not lock everyone out, so a failed note is only logged.
  function noteSignIn(person) {
    if (!Number.isInteger(person.id)) return;
    try {
      if (person.is_staff) managers.forget(person.id);
      else managers.see(person);
    } catch (error) {
      console.error('manager list not saved:', error);
    }
  }

  // Looked up on every request, not cached, so a change on the Managers page applies at once.
  function roleOf(result) {
    if (result.status !== 200) return undefined;
    if (result.isAdmin) return 'admin';
    return managers.isManager(result.id) ? 'manager' : 'readonly';
  }

  async function check(token) {
    const key = crypto.createHash('sha256').update(token).digest('hex');
    const hit = cache.get(key);
    if (hit && hit.expires > now()) return hit.result;

    let response;
    try {
      response = await fetchImpl(`${piaApiUrl}/auth/token-verify/`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token }),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch {
      return { status: 503 }; // not cached: PIA may be back a second later
    }

    if ([400, 401, 403].includes(response.status)) {
      const result = { status: 401 };
      remember(key, result, denyCacheMs);
      return result;
    }
    if (!response.ok) return { status: 503 };

    let roles;
    try {
      roles = await response.json();
    } catch {
      return { status: 503 };
    }
    const result = roles.is_ops_team
      ? { status: 200, isAdmin: roles.is_staff === true, id: roles.id, name: roles.full_name }
      : { status: 403 };
    if (result.status === 200) noteSignIn(roles);
    remember(key, result, result.status === 200 ? cacheMs : denyCacheMs);
    return result;
  }

  async function handleManagers(req, res, caller) {
    if (roleOf(caller) !== 'admin') return sendJson(res, 403, { error: 'Admins only' });
    if (req.method === 'GET' && req.url === '/managers') {
      return sendJson(res, 200, { people: managers.list() });
    }
    const id = Number(/^\/managers\/(\d+)$/.exec(req.url)?.[1]);
    if (req.method !== 'PUT' || !id) return sendJson(res, 404, { error: 'Not found' });
    const body = await readJson(req);
    if (typeof body?.manager !== 'boolean') {
      return sendJson(res, 400, { error: 'Expected {"manager": true or false}' });
    }
    try {
      if (!managers.setManager(id, body.manager, caller.name)) {
        return sendJson(res, 404, { error: 'That person has not signed in here yet' });
      }
    } catch (error) {
      console.error('manager list not saved:', error);
      return sendJson(res, 500, { error: 'Could not save the manager list' });
    }
    return sendJson(res, 200, { people: managers.list() });
  }

  async function handle(req, res) {
    if (req.url === '/health') {
      res.writeHead(200, { 'Content-Type': 'text/plain' }).end('typesense-auth ok');
      return;
    }
    if (req.method === 'OPTIONS') return res.writeHead(204, CORS_HEADERS).end();
    if (!/^\/(auth|me|managers(\/\d+)?)$/.test(req.url)) return res.writeHead(404).end();

    const match = /^Bearer\s+(\S+)$/i.exec(req.headers.authorization ?? '');
    const result = match ? await check(match[1]) : { status: 401 };
    const role = roleOf(result);
    if (req.url === '/auth') {
      return res.writeHead(result.status, role ? { 'X-Role': role } : {}).end();
    }
    if (result.status !== 200) return sendJson(res, result.status, { error: 'Not allowed' });
    if (req.url === '/me') {
      return sendJson(res, 200, { role, full_name: result.name ?? '' });
    }
    return handleManagers(req, res, result);
  }

  return http.createServer((req, res) => {
    handle(req, res).catch((error) => {
      console.error(error);
      res.writeHead(500).end();
    });
  });
}

// Run directly: node auth-service.js
if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  // 9100 is taken by Prometheus node_exporter on the server, so this uses an unusual port
  const port = Number(process.env.PORT ?? 9177);
  const piaApiUrl = (process.env.PIA_API_URL ?? 'https://pia.printo.in/api/v1').replace(/\/$/, '');
  const server = createAuthService({
    piaApiUrl,
    cacheMs: Number(process.env.CACHE_MS ?? 60_000),
    managers: createManagerStore(
      process.env.MANAGERS_FILE ?? '/var/lib/typesense-auth/managers.json',
    ),
  });
  // loopback only: nginx is the sole caller
  server.listen(port, '127.0.0.1', () => {
    console.log(`typesense auth service on 127.0.0.1:${port}, PIA ${piaApiUrl}`);
  });
}
