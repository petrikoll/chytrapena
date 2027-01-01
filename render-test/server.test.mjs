import {test} from 'node:test'; import assert from 'node:assert/strict'; import {once} from 'node:events'; import {createProbe} from './server.mjs';
const env={RENDER_EXTERNAL_URL:'https'+':'+ '/'+'/'+ 'example.test',M7_TEST_EMAIL:'owner@example.test',M7_TEST_SHEET_ID:'only_test_workbook_12345',M7_TEST_ENVIRONMENT_ID:'TEST-parity',GOOGLE_CLIENT_ID:'fake',GOOGLE_CLIENT_SECRET:'fake'};
const spec={Meta:['environmentId','schemaVersion','createdAt'],Customers:['id','revision','updatedAt','payload'],Threads:['id','customerId','revision','updatedAt','payload'],Messages:['id','threadId','direction','revision','updatedAt','payload','documentIds']};
const cell=x=>({userEnteredValue:typeof x==='number'?{numberValue:x}:{stringValue:x}});
const grid=(kind)=>({spreadsheetId:kind==='id'?'wrong':env.M7_TEST_SHEET_ID,properties:{title:'PUR-TEST-parity-DATA'},sheets:Object.entries(spec).map(([title,head])=>({properties:{title},data:[{rowData:[{values:head.map(cell)},...(title==='Meta'?[{values:[kind==='meta'?'TEST-other':'TEST-parity','0.1-proposal','date'].map(cell)}]:title==='Customers'?[{values:[kind==='formula'?{userEnteredValue:{formulaValue:'=1'}}:cell('C1'),cell(1),cell('date'),cell(kind==='spill'?'@pur-sha256:'+'a'.repeat(64):'{"name":"private-content"}')]}]:[])]}]}))});
async function open(t,kind,extra={}){
 const paths=[];const server=createProbe({...env,...extra},async(u,o)=>{
  const url=new URL(u);paths.push({url,method:o.method});
  if(url.pathname==='/token')return Response.json({access_token:'fake',scope:kind==='scope'?'openid email':'https'+':'+ '/'+'/'+ 'www.googleapis.com/auth/spreadsheets.readonly'});
  if(url.pathname.endsWith('/userinfo'))return Response.json({email_verified:true,email:kind==='account'?'other@example.test':env.M7_TEST_EMAIL});
  assert.equal(url.hostname,'sheets.googleapis.com');assert.equal(o.method,undefined);
  if(url.pathname.endsWith('/values/Customers!A1'))return Response.json({range:'Customers!A1',values:[['id']]});
  assert.equal(url.pathname,'/v4/spreadsheets/'+env.M7_TEST_SHEET_ID);
  assert.deepEqual(url.searchParams.getAll('ranges'),Object.keys(spec).map(x=>"'"+x+"'"));return Response.json(grid(kind));
 });
 server.listen(0,'127.0.0.1');await once(server,'listening');t.after(()=>new Promise(resolve=>server.close(resolve)));
 const get=(path,headers)=>fetch('http'+':'+ '/'+'/'+ '127.0.0.1:'+server.address().port+path,{headers,redirect:'manual'});
 return {get,paths};
}
async function auth(get,mode='pilot'){
 const a=await get('/auth/start?mode='+mode);assert.equal(a.status,302);const q=new URL(a.headers.get('location')).searchParams;assert.equal(q.get('code_challenge_method'),'S256');assert.ok(!q.get('scope').includes('drive'));
 return ['/oauth/callback?code=fake&state='+q.get('state'),{cookie:a.headers.get('set-cookie').split(';')[0]}];
}
test('pilot checks Meta and emits aggregate only; callback is single use',async t=>{const {get,paths}=await open(t);const [p,h]=await auth(get);assert.equal((await get(p)).status,403);assert.equal(paths.length,0);const r=await get(p+'&sheetId=other&mode=benchmark',h);assert.equal(r.status,200);const text=await r.text();assert.ok(!text.includes('private-content'));const data=JSON.parse(text);assert.equal(data.testIdentityVerified,true);assert.deepEqual(data.firstPages.Customers,{records:1,hasMore:false});assert.equal(paths.length,3);assert.equal((await get(p,h)).status,403);});
for(const [kind,code,calls] of [['id','FORBIDDEN',3],['meta','FORBIDDEN',3],['formula','VALIDATION',3],['spill','DRIVE_NOT_CONNECTED',3],['account','ACCOUNT_NOT_ALLOWED',2],['scope','READ_SCOPE_MISSING',1]])test(kind+' refused',async t=>{const {get,paths}=await open(t,kind);const [p,h]=await auth(get);const r=await get(p,h);assert.ok(r.status>=400);assert.deepEqual(await r.json(),{ok:false,code});assert.equal(paths.length,calls);});
test('legacy one-cell read still works without new configuration',async t=>{const {get}=await open(t,undefined,{M7_TEST_ENVIRONMENT_ID:undefined}); assert.equal((await get('/auth/start?mode=pilot')).status,503); const [p,h]=await auth(get,'single'); const json=await (await get(p,h)).json();assert.equal(json.ok,true);assert.equal(json.range,'Customers!A1');});
