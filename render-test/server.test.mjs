import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createProbe } from './server.mjs';

const env = { RENDER_EXTERNAL_URL: 'https://<scrubbed-url-domain>', M7_TEST_SHEET_ID: 'only_test_workbook_12345', M7_TEST_EMAIL: 'owner@example.test', GOOGLE_CLIENT_ID: 'test-client', GOOGLE_CLIENT_SECRET: 'test-secret' };
const READ = 'https://<scrubbed-url-domain>/auth/spreadsheets.readonly';
async function withProbe(t, config, reply) {
  const calls = [];
  const server = createProbe(config, async (url, opts) => { calls.push({url, opts}); return reply(url); });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const get = (p, headers) => fetch(`<scrubbed-url-domain>().port}${p}`, {headers, redirect:'manual'});
  return {calls, get};
}
async function flow(get) {
  const start = await get('/auth/start');
  assert.equal(start.status, 302);
  const u = new URL(start.headers.get('location'));
  assert.equal(u.origin, 'https://<scrubbed-url-domain>');
  assert.equal(u.searchParams.get('code_challenge_method'), 'S256');
  assert.equal(u.searchParams.get('access_type'), 'online');
  const headers = {cookie: start.headers.get('set-cookie').split(';')[0]};
  return {path:`/oauth/callback?code=fake&state=${u.searchParams.get('state')}`, headers};
}
function reply(url, email = env.M7_TEST_EMAIL, scope = READ) {
  if (url.includes('/token')) return Response.json({access_token:'fake-access',scope});
  if (url.includes('/userinfo')) return Response.json({email,email_verified:true});
  return Response.json({range:'Customers!A1',values:[['private-header-value']]});
}
test('unconfigured service fails closed; health is not a read', async t => {
  const {get,calls} = await withProbe(t, {}, reply);
  assert.deepEqual(await (await get('/healthz')).json(), {ok:true,configured:false});
  assert.equal((await get('/auth/start')).status, 503);
  assert.equal(calls.length,0);
});
test('one authenticated read; state cannot be replayed; value never returned', async t => {
  const {get,calls} = await withProbe(t, env, reply);
  const {path,headers}=await flow(get);
  assert.equal((await get(path)).status,403);
  assert.equal(calls.length,0);
  const res=await get(path + '&sheet=another&range=Customers!A2', headers);
  assert.equal(res.status,200);
  const body=await res.json();
  assert.deepEqual(Object.keys(body), ['ok','range','sheetsMs']);
  assert.equal(body.range,'Customers!A1');
  assert.ok(body.sheetsMs >= 0);
  const sheets = calls.filter(x=>x.url.startsWith('https://<scrubbed-url-domain>'));
  assert.equal(sheets.length,1);
  assert.match(sheets[0].url,/only_test_workbook_12345\/values\/Customers!A1/);
  assert.equal(sheets[0].opts.method,undefined);
  assert.equal((await get(path,headers)).status,403);
  assert.equal(calls.length,3);
});
test('wrong verified account cannot read Sheets', async t => {
  const {get,calls} = await withProbe(t, env, u => reply(u,'wrong@example.test'));
  const {path,headers}=await flow(get);
  assert.equal((await get(path,headers)).status,403);
  assert.equal(calls.length,2);
});
test('missing read-only scope stops before identity and Sheets', async t => {
  const {get,calls} = await withProbe(t, env, u => reply(u,env.M7_TEST_EMAIL,'openid email'));
  const {path,headers}=await flow(get);
  assert.equal((await get(path,headers)).status,403);
  assert.equal(calls.length,1);
});
