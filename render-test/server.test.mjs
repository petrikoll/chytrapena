import {test} from 'node:test'; import assert from 'node:assert/strict'; import {once} from 'node:events'; import {createProbe} from './server.mjs';
const env={RENDER_EXTERNAL_URL:'https'+':'+ '/'+'/'+ 'example.test',M7_TEST_EMAIL:'owner@example.test',M7_TEST_SHEET_ID:'only_test_workbook_12345',M7_TEST_ENVIRONMENT_ID:'TEST-parity',GOOGLE_CLIENT_ID:'fake',GOOGLE_CLIENT_SECRET:'fake'};
const spec={Meta:['environmentId','schemaVersion','createdAt'],Customers:['id','revision','updatedAt','payload'],Threads:['id','customerId','revision','updatedAt','payload'],Messages:['id','threadId','direction','revision','updatedAt','payload','documentIds']};
const cell=x=>({userEnteredValue:typeof x==='number'?{numberValue:x}:{stringValue:x}});
const grid=(kind)=>({spreadsheetId:kind==='id'?'wrong':env.M7_TEST_SHEET_ID,properties:{title:'PUR-TEST-parity-DATA'},sheets:Object.entries(spec).map(([title,head])=>({properties:{title},data:[{rowData:[{values:head.map(cell)},...(title==='Meta'?[{values:[kind==='meta'?'TEST-other':'TEST-parity','0.1-proposal','date'].map(cell)}]:title==='Customers'?[{values:[kind==='formula'?{userEnteredValue:{formulaValue:'=1'}}:cell('C1'),cell(1),cell('date'),cell(kind==='spill'?'@pur-sha256:'+'a'.repeat(64):'{"name":"private-content"}')]}]:[])]}]}))});
async function open(t,kind,extra={}){
 const paths=[];const server=createProbe({...env,...extra},async(u,o)=>{
  const url=new URL(u);paths.push({url,method:o.method});
  if(url.pathname==='/token')return Response.json({access_token:'fake',expires_in:3600,scope:kind==='scope'?'openid email':'https'+':'+ '/'+'/'+ 'www.googleapis.com/auth/spreadsheets.readonly'});
  if(url.pathname.endsWith('/userinfo'))return Response.json({email_verified:true,email:kind==='account'?'other@example.test':env.M7_TEST_EMAIL});
  assert.equal(url.hostname,'sheets.googleapis.com');assert.equal(o.method,undefined);
  if(url.pathname.endsWith('/values/Customers!A1'))return Response.json({range:'Customers!A1',values:[['id']]});
  assert.equal(url.pathname,'/v4/spreadsheets/'+env.M7_TEST_SHEET_ID);
  const names=url.searchParams.getAll('ranges').map(x=>x.replaceAll("'",''));assert.equal(names[0],'Meta');assert.ok(names.every(n=>Object.hasOwn(spec,n)));const sheet=grid(kind);sheet.sheets=names.map(name=>sheet.sheets.find(x=>x.properties.title===name));return Response.json(sheet);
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

test('view needs session, denies overrides and writes, logout invalidates',async t=>{
 const {get,paths}=await open(t);assert.equal((await get('/api/view')).status,401);
 const [path,cookie]=await auth(get,'view');const r=await get(path,cookie);assert.equal(r.status,303);assert.equal(r.headers.get('location'),'/view');
 const pair=r.headers.getSetCookie().find(v=>v.startsWith('__Host-m7view=')).split(';')[0];assert.ok(r.headers.getSetCookie().some(v=>v.includes('HttpOnly; Secure; SameSite=Lax')));
 const headers={cookie:pair};assert.equal((await get('/api/view?sheetId=other',headers)).status,400);assert.equal(paths.length,2);
 const view=await get('/view',headers);assert.match(await view.text(),/Čtecí pilot/);
 const data=await get('/api/view',headers);assert.equal(data.status,200);assert.equal(data.headers.get('cache-control'),'no-store');const result=await data.json();assert.equal(result.build,'M7-RENDER-03B5');assert.deepEqual(result.customers,[{id:'C1',name:'private-content',email:''}]);assert.equal(paths.length,3);
 const start=await get('/auth/start?mode=view');const origin=new URL(start.url).origin;
 assert.equal((await fetch(origin+'/api/view',{method:'POST',headers})).status,405);
 assert.equal((await fetch(origin+'/view/logout',{method:'POST',headers,redirect:'manual'})).status,403);
 assert.equal((await fetch(origin+'/view/logout',{method:'POST',headers:{...headers,origin:env.RENDER_EXTERNAL_URL},redirect:'manual'})).status,303);
 assert.equal((await get('/api/view',headers)).status,401);
});

test('A/B full records stay behind dedicated session and fixed TEST read-only contract',async t=>{
 const {get,paths}=await open(t);
 const origin=new URL((await get('/healthz')).url).origin;
 const send=(body,cookie,source=env.RENDER_EXTERNAL_URL)=>fetch(origin+'/api/mail-ab',{method:'POST',headers:{origin:source,'content-type':'application/json',...(cookie?{cookie}:{})},body:JSON.stringify(body)});
 const list={operation:'listNavigation',input:{entities:['Customers','Threads','Messages']}};
 assert.equal((await send(list)).status,401);
 assert.match((await get('/mail-ab')).headers.get('location'),/mode=mail-ab/);
 const login=async mode=>{const [path,headers]=await auth(get,mode);const a=await get(path,headers);assert.equal(a.status,303);return a.headers.getSetCookie().find(v=>v.startsWith('__Host-m7view=')).split(';')[0];};
 const other=await login('view');assert.equal((await send(list,other)).status,401);
 const cookie=await login('mail-ab');
 const page=await get('/mail-ab',{cookie});assert.equal(page.status,200);assert.match(await page.text(),/"transport":"render"/);
 const before=paths.length;
 assert.equal((await send(list,cookie,'https://other.test')).status,403);
 assert.equal((await send({operation:'saveBatch'},cookie)).status,400);
 assert.equal((await send({operation:'listChanges',input:{entity:'Jobs'}},cookie)).status,422);
 assert.equal((await send({...list,binding:{role:'admin'}},cookie)).status,422);
 assert.equal(paths.length,before);
 const session=await (await send({operation:'getSession'},cookie)).json();assert.equal(session.data.environmentId,'TEST-parity');
 const response=await send(list,cookie);assert.equal(response.status,200);assert.equal(response.headers.get('cache-control'),'no-store');
 const data=await response.json();assert.equal(data.data.pages.Customers.records[0].payload.name,'private-content');assert.equal(data.data.pages.Customers.nextCursor,null);
 const record=await (await send({operation:'getRecord',input:{entity:'Customers',id:'C1'}},cookie)).json();assert.deepEqual(record.data.record,data.data.pages.Customers.records[0]);
});


test('hybrid permits TEST navigation only after a fresh signed proof',async t=>{
 const {createHash,createHmac}=await import('node:crypto');
 const origin='https://synthetic.onrender.com',parent='https://synthetic-script.googleusercontent.com',key='af'.repeat(32);
 const {get,paths}=await open(t,undefined,{RENDER_EXTERNAL_URL:origin,M7_HYBRID_TEST_ENABLED:'true',M7_HYBRID_PARENT_ORIGIN:parent,M7_HYBRID_TEST_KEY:key});
 const base=new URL((await get('/healthz')).url).origin;
 const [path,headers]=await auth(get,'hybrid');const oauth=await get(path,headers);assert.equal(oauth.headers.get('location'),'/hybrid');
 const cookie=oauth.headers.getSetCookie().find(v=>v.startsWith('__Host-m7hybrid=')).split(';')[0];
 const page=await get('/hybrid',{cookie});assert.equal(page.status,200);assert.match(await page.text(),/synthetic-script.googleusercontent.com/);
 const post=(n,body,source=origin)=>fetch(base+'/api/hybrid/'+n,{method:'POST',headers:{origin:source,cookie,'content-type':'application/json'},body:JSON.stringify(body)});
 const cmd={operation:'listNavigation',input:{entities:['Customers','Threads','Messages']}};
 const before=paths.length;assert.equal((await post('read',cmd)).status,403);assert.equal((await post('challenge',{},parent)).status,403);assert.equal(paths.length,before);
 const {nonce}=await (await post('challenge',{})).json();const sha=x=>createHash('sha256').update(x).digest('hex');
 const iat=Math.floor(Date.now()/1000);const b=Buffer.from(JSON.stringify({v:1,aud:origin,nonce,iat,exp:iat+30,env:env.M7_TEST_ENVIRONMENT_ID,account:sha(env.M7_TEST_EMAIL),book:sha(env.M7_TEST_SHEET_ID)})).toString('base64url');
 const proof=b+'.'+createHmac('sha256',key).update('M7-0402.'+b).digest('base64url');
 assert.equal((await post('link',{proof})).status,200);assert.equal((await post('link',{proof})).status,403);
 assert.equal((await post('read',{operation:'saveBatch',input:{}})).status,400);assert.equal((await post('read',{operation:'listChanges',input:{entity:'Jobs'}})).status,422);assert.equal(paths.length,before);
 const reply=await (await post('read',cmd)).json();assert.equal(reply.data.pages.Customers.records[0].payload.name,'private-content');assert.equal(paths.length,before+1);
});
test('hybrid is disabled by default',async t=>{const {get,paths}=await open(t);assert.equal((await get('/hybrid')).status,503);assert.equal((await get('/auth/start?mode=hybrid')).status,503);assert.equal(paths.length,0);});
