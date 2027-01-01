import {test} from 'node:test';
import {strict as a} from 'node:assert';
import {createHash} from 'node:crypto';
import {makeServer} from './server.mjs';
const scope='https://www.googleapis.com/auth/spreadsheets', origin='https://m7.example.invalid';
const env={RENDER_EXTERNAL_URL:origin,M7_RENDER_FULL_ENABLED:'true',M7_TEST_ENVIRONMENT_ID:'TEST-local-run',M7_TEST_SHEET_ID:'sheet_reference_for_tests',M7_TEST_EMAIL:'owner@example.invalid',M7_APPS_SCRIPT_API_DEPLOYMENT_ID:'api_deployment_for_tests',M7_APPS_SCRIPT_SCOPES:scope,GOOGLE_CLIENT_ID:'test-client',GOOGLE_CLIENT_SECRET:'test-secret'};
const digest=s=>createHash('sha256').update(s).digest('hex');
const uid='test-'+digest(env.M7_TEST_ENVIRONMENT_ID+'\nOWNER');
async function open(t, mode='ok', override={}) {
 const calls=[]; let challenge;
 const mock=async(url,o)=>{
  calls.push(url);
  if(url.endsWith('/token')){a.equal(createHash('sha256').update(o.body.get('code_verifier')).digest('base64url'),challenge);return Response.json({access_token:'local-fake-token',scope,expires_in:3600});}
  if(url.endsWith('/userinfo'))return Response.json({email_verified:true,email:mode==='wrong-user'?'wrong@example.invalid':env.M7_TEST_EMAIL});
  a.equal(url,'https://script.googleapis.com/v1/scripts/'+env.M7_APPS_SCRIPT_API_DEPLOYMENT_ID+':run');
  a.equal(o.headers.Authorization,'Bearer local-fake-token');
  const b=JSON.parse(o.body); a.equal(b.function,'purRenderTestRpc');a.equal(b.devMode,false);a.equal(b.parameters[1],digest(env.M7_TEST_SHEET_ID));
  const req=b.parameters[0];
  const result=req.operation==='getSession'?{ok:true,data:{environmentId:mode==='wrong-test'?'TEST-other':env.M7_TEST_ENVIRONMENT_ID,userId:uid,role:'admin'}}: mode==='backend-denial'?{ok:false,error:{code:'FORBIDDEN'}}:{ok:true,data:{binding:req.binding},requestId:req.requestId};
  return Response.json({done:true,response:{result}});
 };
 const server=makeServer({...env,...override},mock); await new Promise(ok=>server.listen(0,'127.0.0.1',ok));
 t.after(()=>{server.closeAllConnections();server.close();});
 const go=(path,o={})=>fetch('http://127.0.0.1:'+server.address().port+path,{redirect:'manual',...o});
 async function begin(){const res=await go('/auth/start');a.equal(res.status,303);const u=new URL(res.headers.get('location'));challenge=u.searchParams.get('code_challenge');a.equal(u.searchParams.get('code_challenge_method'),'S256');return {path:'/oauth/callback?code=local&state='+u.searchParams.get('state'),cookie:res.headers.get('set-cookie').split(';')[0]};}
 async function sign(){const s=await begin();return go(s.path,{headers:{Cookie:s.cookie}});}
 function rpc(cookie,body,from=origin){return go('/api/m7/rpc',{method:'POST',headers:{Origin:from,Cookie:cookie,'Content-Type':'application/json'},body:JSON.stringify(body)});}
 return {go,begin,sign,rpc,calls};
}
const sid=res=>res.headers.get('set-cookie').match(/__Host-m7full=[^;]+/)[0];
test('disabled config fails closed',async t=>{const x=await open(t,'ok',{M7_RENDER_FULL_ENABLED:'false'});a.equal((await x.go('/')).status,503);a.equal((await (await x.go('/healthz')).json()).configured,false);});
test('anonymous access denied',async t=>{const x=await open(t);a.equal((await (await x.go('/healthz')).json()).configured,true);a.equal((await x.go('/m7')).status,303);a.equal((await x.rpc('',{operation:'saveBatch'})).status,401);});
test('OAuth cookie required and state can only be used once',async t=>{const x=await open(t);const s=await x.begin();a.equal((await x.go(s.path)).status,403);a.equal((await x.go(s.path,{headers:{Cookie:s.cookie}})).status,303);a.equal((await x.go(s.path,{headers:{Cookie:s.cookie}})).status,403);});
test('different account never reaches Apps Script',async t=>{const x=await open(t,'wrong-user');a.equal((await x.sign()).status,403);a.equal(x.calls.length,2);});
test('different TEST never receives authenticated cookie',async t=>{const x=await open(t,'wrong-test');const res=await x.sign();a.equal(res.status,502);a.doesNotMatch(res.headers.get('set-cookie'),/m7full/);});
test('serves full app and forwards original write id and test binding',async t=>{const x=await open(t);const cookie=sid(await x.sign());const html=await (await x.go('/m7',{headers:{Cookie:cookie}})).text();a.match(html,/"transport":"render-full"/);a.doesNotMatch(html,/local-fake-token|test-secret/);const req={operation:'saveBatch',input:{},requestId:'00000000-0000-4000-8000-000000000001'};const out=await (await x.rpc(cookie,req)).json();a.equal(out.ok,true);a.equal(out.requestId,req.requestId);a.equal(out.data.binding.userId,uid);});
test('cross origin, invalid TEST and unknown operations stop at Render',async t=>{const x=await open(t);const cookie=sid(await x.sign());a.equal((await x.rpc(cookie,{operation:'saveBatch'},'https://other.example.invalid')).status,403);a.equal((await x.rpc(cookie,{operation:'saveBatch',binding:{environmentId:'TEST-other'}})).status,403);a.equal((await x.rpc(cookie,{operation:'sendMail'})).status,400);a.equal(x.calls.length,3);});
test('backend denial is not reported as success',async t=>{const x=await open(t,'backend-denial');const res=await x.rpc(sid(await x.sign()),{operation:'saveBatch',input:{}});a.equal((await res.json()).ok,false);});
