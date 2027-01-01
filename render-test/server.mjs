import { createServer } from 'node:http';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { pathToFileURL } from 'node:url';

const READ = 'https://<scrubbed-url-domain>/auth/spreadsheets.readonly';
const RANGE = 'Customers!A1';
const random = () => randomBytes(32).toString('base64url');
const equal = (a, b) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
const cookie = (value, age) => `__Host-m7state=${value}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${age}`;

export function createProbe(env = process.env, request = globalThis.fetch) {
  let origin;
  try { const u = new URL(env.RENDER_EXTERNAL_URL); if (u.protocol === 'https:' && u.href === u.origin + '/') origin = u.origin; } catch {}
  const id = (env.M7_TEST_SHEET_ID || '').trim();
  const email = (env.M7_TEST_EMAIL || '').trim().toLowerCase();
  const clientId = (env.GOOGLE_CLIENT_ID || '').trim();
  const clientSecret = (env.GOOGLE_CLIENT_SECRET || '').trim();
  const ready = Boolean(origin && /^[A-Za-z0-9_-]{20,150}$/.test(id) && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) && clientId && clientSecret);
  const redirect = `${origin}/oauth/callback`;
  const pending = new Map();
  const jsonFetch = async (url, opts = {}) => {
    const res = await request(url, { ...opts, redirect: 'error', signal: AbortSignal.timeout(10000) });
    if (!res.ok) throw Object.assign(new Error('Google request failed'), { upstreamStatus: res.status });
    return res.json();
  };
  return createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'none'; base-uri 'none'; frame-ancestors 'none'");
    const send = (status, body, type = 'application/json; charset=utf-8') => {
      res.writeHead(status, { 'Content-Type': type });
      res.end(type.startsWith('application/json') ? JSON.stringify(body) : body);
    };
    if (req.method !== 'GET') return send(405, { ok: false, code: 'METHOD_NOT_ALLOWED' });
    let url;
    try { url = new URL(req.url, 'https://<scrubbed-url-domain>'); } catch { return send(400, { ok: false, code: 'BAD_REQUEST' }); }
    if (url.pathname === '/healthz') return send(200, { ok: true, configured: ready });
    if (url.pathname === '/') return send(200, '<!doctype html><html lang="cs"><meta charset="utf-8"><title>M7 TEST</title><h1>M7 TEST: jedno čtení</h1>' + (ready ? '<p><a href="/auth/start">Přihlásit se přes Google a spustit test</a></p>' : '<p>Čeká na nastavení Google OAuth a TEST tabulky.</p>'), 'text/html; charset=utf-8');
    if (!['/auth/start', '/oauth/callback'].includes(url.pathname)) return send(404, { ok: false, code: 'NOT_FOUND' });
    if (!ready) return send(503, { ok: false, code: 'NOT_CONFIGURED' });
    if (url.pathname === '/auth/start') {
      const now = Date.now();
      for (const [key, entry] of pending) if (entry.expires <= now) pending.delete(key);
      if (pending.size >= 256) return send(429, { ok: false, code: 'TRY_LATER' });
      const state = random(), verifier = random();
      pending.set(state, { verifier, expires: now + 300000 });
      const q = new URLSearchParams({ client_id: clientId, redirect_uri: redirect, response_type: 'code', scope: `openid email ${READ}`, access_type: 'online', prompt: 'select_account', state, code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256' });
      res.writeHead(302, { Location: `https://<scrubbed-url-domain>/o/oauth2/v2/auth?$%7Bq%7D%60, 'Set-Cookie': cookie(state, 300) });
      return res.end();
    }
    const state = url.searchParams.get('state') || '';
    const browserState = /(?:^|;\s*)__Host-m7state=([A-Za-z0-9_-]{43})(?:;|$)/.exec(req.headers.cookie || '')?.[1] || '';
    const entry = pending.get(state);
    if (!entry || !/^[A-Za-z0-9_-]{43}$/.test(state) || !equal(browserState, state) || entry.expires <= Date.now()) return send(403, { ok: false, code: 'INVALID_STATE' });
    pending.delete(state);
    res.setHeader('Set-Cookie', cookie('', 0));
    const code = url.searchParams.get('code');
    if (!code || code.length > 4096 || url.searchParams.has('error')) return send(400, { ok: false, code: 'GOOGLE_CONSENT_NOT_COMPLETED' });
    let phase = 'TOKEN';
    try {
      const token = await jsonFetch('https://<scrubbed-url-domain>/token', { method: 'POST', body: new URLSearchParams({ code, client_id: clientId, client_secret: clientSecret, redirect_uri: redirect, grant_type: 'authorization_code', code_verifier: entry.verifier }) });
      if (typeof token.access_token !== 'string' || !token.scope?.split(/\s+/).includes(READ)) return send(403, { ok: false, code: 'READ_SCOPE_MISSING' });
      const headers = { Authorization: `Bearer ${token.access_token}` };
      phase = 'IDENTITY';
      const identity = await jsonFetch('https://<scrubbed-url-domain>/v1/userinfo', { headers });
      if (identity.email_verified !== true || identity.email?.toLowerCase() !== email) return send(403, { ok: false, code: 'ACCOUNT_NOT_ALLOWED' });
      phase = 'SHEETS';
      const start = performance.now();
      const result = await jsonFetch(`https://<scrubbed-url-domain>/v4/spreadsheets/$%7Bid%7D/values/$%7BencodeURIComponent(RANGE)}?valueRenderOption=UNFORMATTED_VALUE`, { headers });
      const sheetsMs = Math.round(performance.now() - start);
      if (String(result.range).replaceAll("'", '') !== RANGE || typeof result.values?.[0]?.[0] !== 'string' || !result.values[0][0].trim()) return send(422, { ok: false, code: 'TEST_HEADER_MISSING' });
      return send(200, { ok: true, range: RANGE, sheetsMs });
    } catch (error) {
      return send(502, { ok: false, code: `${phase}_FAILED`, upstreamStatus: error.upstreamStatus || null });
    }
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  createProbe().listen(Number(process.env.PORT || 10000), '0.0.0.0');
}
