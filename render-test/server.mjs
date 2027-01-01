import {createHybridGate} from './hybrid-session.mjs';
import {readFileSync} from 'node:fs';
import {createServer} from 'node:http';
import {createHash,randomBytes,timingSafeEqual} from 'node:crypto';
import {performance} from 'node:perf_hooks';
import {pathToFileURL} from 'node:url';
import {benchmark} from './benchmark.mjs';
import {pilotReady,runPilot,verifiedRpc} from './pilot.mjs';
const https='https'+':'+'/'+'/';
const scope=https+'www.googleapis.com/auth/spreadsheets.readonly';
const cookie=(v,age)=>'__Host-m7state='+v+'; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age='+age;
const viewHtml=readFileSync(new URL('./view.html',import.meta.url),'utf8');
const abHtml=readFileSync(new URL('./mail-ab.html',import.meta.url),'utf8');
function renderAB(environmentId){
 const close='</script>', start=abHtml.indexOf('<script>/*! pdfmake'), end=abHtml.indexOf(close,start), font=abHtml.indexOf('<script>var vfs = {',end+close.length), stop=abHtml.indexOf(close,font);
 if(start<0||end<0||font<0||stop<0||abHtml.slice(end+close.length,font).trim())throw Error('Invalid A/B HTML');
 return (abHtml.slice(0,start)+'<script>window.PURPerf02DeferredPdf=true;</script>'+abHtml.slice(stop+close.length))
 .replace('<?= purM7Config ?>',JSON.stringify({environmentId,transport:'render'}))
 .replace('<script id="purPerf0301">','<script>window.PURPerf0301Test=true;</script><script id="purPerf0301">');
}
const viewJs=readFileSync(new URL('./view.js',import.meta.url),'utf8');
const viewCookie=(v,age)=>'__Host-m7view='+v+'; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age='+age;
const random=()=>randomBytes(32).toString('base64url');
export function createProbe(env=process.env,request=globalThis.fetch){
 let origin;try{const u=new URL(env.RENDER_EXTERNAL_URL);if(u.protocol==='https:'&&u.href===u.origin+'/')origin=u.origin;}catch{}
 const id=(env.M7_TEST_SHEET_ID||'').trim(),email=(env.M7_TEST_EMAIL||'').trim().toLowerCase(),clientId=(env.GOOGLE_CLIENT_ID||'').trim(),secret=(env.GOOGLE_CLIENT_SECRET||'').trim();
 const ready=Boolean(origin&&/^[A-Za-z0-9_-]{20,150}$/.test(id)&&/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)&&clientId&&secret);
 const callback=origin+'/oauth/callback', base=https+'sheets.googleapis.com/v4/spreadsheets/'+id, pending=new Map(), sessions=new Map(); let benchmarking=false;
 const parent=env.M7_HYBRID_PARENT_ORIGIN||'';
 let gate;try{if(env.M7_HYBRID_TEST_ENABLED==='true'&&/^https:\/\/[a-z0-9-]+(?:-script)?\.googleusercontent\.com$/.test(parent))gate=createHybridGate({key:env.M7_HYBRID_TEST_KEY,origin,environmentId:env.M7_TEST_ENVIRONMENT_ID,sheetId:id,allowedEmail:email});}catch{}
 const bridgeJs=readFileSync(new URL('./hybrid-bridge.js',import.meta.url),'utf8');
 const read=async(url,opts={})=>{const r=await request(url,{...opts,redirect:'error',signal:AbortSignal.timeout(10000)});if(!r.ok)throw Object.assign(Error('Google request failed'),{upstreamStatus:r.status});return r.json();};
 return createServer(async(req,res)=>{
  for(const [k,v] of Object.entries({'Cache-Control':'no-store','Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff','Content-Security-Policy':"default-src 'none'; base-uri 'none'; frame-ancestors 'none'"}))res.setHeader(k,v);
  const send=(status,body,type='application/json; charset=utf-8')=>{res.writeHead(status,{'Content-Type':type});res.end(typeof body==='string'?body:JSON.stringify(body));};
  const error=(status,code)=>send(status,{ok:false,code});
  
  let u;try{u=new URL(req.url,https+'localhost');}catch{return error(400,'BAD_REQUEST');}
  const hybridRoute=u.pathname==='/hybrid'||u.pathname==='/hybrid-bridge.js'||u.pathname.startsWith('/api/hybrid/');
  const sessionId=(hybridRoute?/(?:^|;\s*)__Host-m7hybrid=([A-Za-z0-9_-]{43})(?:;|$)/:/(?:^|;\s*)__Host-m7view=([A-Za-z0-9_-]{43})(?:;|$)/).exec(req.headers.cookie||'')?.[1];
  const session=sessions.get(sessionId);
  if(session&&session.expires<=Date.now())sessions.delete(sessionId);
  const signedIn=Boolean(session&&session.expires>Date.now());
  if(u.pathname==='/view/logout'&&req.method==='POST'){
   if(req.headers.origin!==origin)return error(403,'FORBIDDEN');
   sessions.delete(sessionId);res.setHeader('Set-Cookie',viewCookie('',0));res.writeHead(303,{Location:'/'});return res.end();
  }
  if(u.pathname==='/hybrid'||u.pathname==='/hybrid-bridge.js'||u.pathname.startsWith('/api/hybrid/')){
   if(!gate||!ready)return error(503,'HYBRID_DISABLED');
   if(u.search)return error(400,'VALIDATION');
   if(u.pathname==='/hybrid'&&req.method==='GET'){
    if(!signedIn||session.mode!=='hybrid'){res.writeHead(303,{Location:'/auth/start?mode=hybrid'});return res.end();}
    res.setHeader('Content-Security-Policy',"default-src 'none'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'");
    return send(200,'<!doctype html><html lang="cs"><meta charset="utf-8"><meta name="m7-parent" content="'+parent+'"><title>M7 TEST: připojení</title><p id="status" role="status">Ověřuji připojení k M7 TEST…</p><script src="/hybrid-bridge.js" defer></script></html>','text/html; charset=utf-8');
   }
   if(!signedIn||session.mode!=='hybrid')return error(401,'UNAUTHENTICATED');
   if(u.pathname==='/hybrid-bridge.js'&&req.method==='GET')return send(200,bridgeJs,'text/javascript; charset=utf-8');
   if(req.method!=='POST'||req.headers.origin!==origin||req.headers['content-type']!=='application/json')return error(403,'FORBIDDEN');
   if(session.abBusy>=4)return error(429,'TRY_LATER');
   session.abBusy++;
   try{
    let text='';req.setEncoding('utf8');for await(const chunk of req){text+=chunk;if(text.length>8192)return error(413,'VALIDATION');}
    const v=JSON.parse(text);
    if(u.pathname==='/api/hybrid/challenge')return send(200,gate.challenge(session));
    if(u.pathname==='/api/hybrid/link')return send(200,gate.link(session,v.proof));
    if(u.pathname!=='/api/hybrid/read')return error(404,'NOT_FOUND');
    gate.requireLinked(session);
    if(!['listChanges','listNavigation'].includes(v?.operation)||Object.keys(v).some(k=>!['operation','input'].includes(k)))return error(400,'VALIDATION');
    const rpc=verifiedRpc({env,identity:session.identity,sheetId:id,read:u=>read(u,{headers:{Authorization:'Bearer '+session.token}}),base});
    const reply=await rpc(v);
    if(sessions.get(sessionId)!==session)return error(401,'UNAUTHENTICATED');
    gate.requireLinked(session);
    return send(reply.ok?200:422,reply);
   }catch{return error(403,'HYBRID_TEST_DENIED');}finally{session.abBusy--;}
  }
  if(u.pathname==='/api/mail-ab'){
     const deny=(status,code)=>send(status,{ok:false,error:{code,message:'Čtení M7 TEST nebylo potvrzeno.',retryable:code==='RETRYABLE'}});
     if(req.method!=='POST')return deny(405,'METHOD_NOT_ALLOWED');
     if(!signedIn||session.mode!=='mail-ab')return deny(401,'UNAUTHENTICATED');
     if(u.search||req.headers.origin!==origin||req.headers['content-type']!=='application/json')return deny(403,'FORBIDDEN');
     if(session.abBusy>=4)return deny(429,'RETRYABLE');
     session.abBusy++;
     try{
      let body='';req.setEncoding('utf8');
      for await (const chunk of req){body+=chunk;if(body.length>8192){deny(413,'VALIDATION');return;}}
      let input;try{input=JSON.parse(body);}catch{return deny(400,'VALIDATION');}
      if(!['getSession','listNavigation','listChanges','getRecord'].includes(input?.operation))return deny(400,'VALIDATION');
      const rpc=verifiedRpc({env,identity:session.identity,sheetId:id,read:u=>read(u,{headers:{Authorization:'Bearer '+session.token}}),base});
      const result=await rpc(input);
      if(sessions.get(sessionId)!==session||session.expires<=Date.now())return deny(401,'UNAUTHENTICATED');
      return send(result.ok?200:422,result);
     }catch{return deny(502,'RETRYABLE');}finally{session.abBusy--;}
    }
    if(req.method==='GET'&&u.pathname==='/mail-ab'){
     if(!signedIn||session.mode!=='mail-ab'){res.writeHead(303,{Location:'/auth/start?mode=mail-ab'});return res.end();}
     if(!pilotReady(env))return error(503,'PILOT_NOT_CONFIGURED');
     res.setHeader('Content-Security-Policy',"default-src 'none'; script-src 'self' 'unsafe-inline' blob:; style-src 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'; worker-src blob:; base-uri 'none'; form-action 'self'; frame-ancestors 'none'");
     try{return send(200,renderAB(env.M7_TEST_ENVIRONMENT_ID),'text/html; charset=utf-8');}catch{return error(500,'AB_HTML_INVALID');}
    }
    if(req.method!=='GET')return error(405,'METHOD_NOT_ALLOWED');
  if(u.pathname==='/view.js')return send(200,viewJs,'text/javascript; charset=utf-8');
  if(u.pathname==='/view'){
   if(!signedIn){res.writeHead(303,{Location:'/auth/start?mode=view'});return res.end();}
   res.setHeader('Content-Security-Policy',"default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'");
   return send(200,viewHtml,'text/html; charset=utf-8');
  }
  if(u.pathname==='/api/view'){
   if(!signedIn)return error(401,'UNAUTHENTICATED');
   if(u.search)return error(400,'BAD_REQUEST');
   if(!session.inFlight)session.inFlight=runPilot({env,identity:session.identity,sheetId:id,read:u=>read(u,{headers:{Authorization:'Bearer '+session.token}}),base,view:true}).finally(()=>{session.inFlight=null;});
   try{const r=await session.inFlight;if(sessions.get(sessionId)!==session||session.expires<=Date.now())return error(401,'UNAUTHENTICATED');return send(r.ok?200:r.code==='FORBIDDEN'?403:422,r);}catch{return error(502,'SHEETS_FAILED');}
  }
  if(u.pathname==='/healthz')return send(200,{ok:true,configured:ready});
  if(u.pathname==='/')return send(200,'<!doctype html><html lang="cs"><meta charset="utf-8"><title>M7 TEST</title><h1>M7 TEST</h1>'+(ready?'<p><a href="/auth/start">Test jedné buňky</a></p><p><a href="/auth/start?mode=benchmark">Přihlásit se a spustit 20 měření</a></p>'+(pilotReady(env)?'<p><a href="/auth/start?mode=pilot">Ověřit čtení M7 TEST (03B.4)</a></p><p><a href="/view">Otevřít Poštu a Zákazníky (03B.5)</a></p><p><a href="/mail-ab">Plná Pošta M7 (A/B · Render)</a></p>':'<p>03B.4 čeká na M7_TEST_ENVIRONMENT_ID.</p>'):'<p>Čeká na nastavení Google OAuth a TEST tabulky.</p>'),'text/html; charset=utf-8');
  if(!['/auth/start','/oauth/callback'].includes(u.pathname))return error(404,'NOT_FOUND');
  if(!ready)return error(503,'NOT_CONFIGURED');
  if(u.pathname==='/auth/start'){
   const mode=u.searchParams.get('mode')||'single';if(!['single','benchmark','pilot','view','mail-ab','hybrid'].includes(mode))return error(400,'BAD_REQUEST');
   if(mode==='hybrid'&&!gate)return error(503,'HYBRID_DISABLED');
   if(['pilot','view','mail-ab','hybrid'].includes(mode)&&!pilotReady(env))return error(503,'PILOT_NOT_CONFIGURED');
   const now=Date.now();for(const [k,v] of pending)if(v.expires<=now)pending.delete(k);if(pending.size>=256)return error(429,'TRY_LATER');
   const state=random(),verifier=random();pending.set(state,{verifier,mode,expires:now+300000});
   const q=new URLSearchParams({client_id:clientId,redirect_uri:callback,response_type:'code',scope:'openid email '+scope,access_type:'online',prompt:'select_account',state,code_challenge:createHash('sha256').update(verifier).digest('base64url'),code_challenge_method:'S256'});
   res.writeHead(302,{Location:https+'accounts.google.com/o/oauth2/v2/auth?'+q,'Set-Cookie':cookie(state,300)});return res.end();
  }
  const state=u.searchParams.get('state')||'', c=/(?:^|;\s*)__Host-m7state=([A-Za-z0-9_-]{43})(?:;|$)/.exec(req.headers.cookie||'')?.[1], entry=pending.get(state);
  if(!entry||!c||!(/^[A-Za-z0-9_-]{43}$/.test(state))||!timingSafeEqual(Buffer.from(state),Buffer.from(c))||entry.expires<=Date.now())return error(403,'INVALID_STATE');
  pending.delete(state);res.setHeader('Set-Cookie',cookie('',0));
  const code=u.searchParams.get('code');if(!code||code.length>4096||u.searchParams.has('error'))return error(400,'GOOGLE_CONSENT_NOT_COMPLETED');
  let phase='TOKEN';try{
   const token=await read(https+'oauth2.googleapis.com/token',{method:'POST',body:new URLSearchParams({code,client_id:clientId,client_secret:secret,redirect_uri:callback,grant_type:'authorization_code',code_verifier:entry.verifier})});
   if(typeof token.access_token!=='string'||typeof token.scope!=='string'||!token.scope.split(/\s+/).includes(scope))return error(403,'READ_SCOPE_MISSING');
   const headers={Authorization:'Bearer '+token.access_token}; phase='IDENTITY';
   const identity=await read(https+'openidconnect.googleapis.com/v1/userinfo',{headers});
   if(identity.email_verified!==true||typeof identity.email!=='string'||identity.email.trim().toLowerCase()!==email)return error(403,'ACCOUNT_NOT_ALLOWED');
   if(['view','mail-ab','hybrid'].includes(entry.mode)){
    const ttl=Math.min(600,Math.floor(Number(token.expires_in)||0)-15);if(ttl<1)return error(502,'TOKEN_EXPIRY_INVALID');
    for(const [k,v] of sessions)if(v.expires<=Date.now())sessions.delete(k);
    const old=entry.mode==='hybrid'?/(?:^|;\s*)__Host-m7hybrid=([A-Za-z0-9_-]{43})(?:;|$)/.exec(req.headers.cookie||'')?.[1]:sessionId;
    if(old)sessions.delete(old);
    if(sessions.size>=64)return error(429,'TRY_LATER');
    const key=random();sessions.set(key,{identity,token:token.access_token,expires:Date.now()+ttl*1000,inFlight:null,mode:entry.mode,abBusy:0});
    res.setHeader('Set-Cookie',[cookie('',0),entry.mode==='hybrid'?viewCookie(key,ttl).replace('__Host-m7view=','__Host-m7hybrid='):viewCookie(key,ttl)]);res.writeHead(303,{Location:entry.mode==='hybrid'?'/hybrid':entry.mode==='mail-ab'?'/mail-ab':'/view'});return res.end();
   }
   phase='SHEETS';const googleRead=u=>read(u,{headers});
   if(entry.mode==='pilot'){const r=await runPilot({env,identity,sheetId:id,read:googleRead,base});return send(r.ok?200:r.code==='FORBIDDEN'?403:422,r);}
   if(entry.mode==='benchmark'){if(benchmarking)return error(429,'BENCHMARK_BUSY');benchmarking=true;try{return send(200,await benchmark(googleRead,base));}finally{benchmarking=false;}}
   const range='Customers!A1', t=performance.now();const result=await googleRead(base+'/values/'+encodeURIComponent(range)+'?valueRenderOption=UNFORMATTED_VALUE');
   if(String(result.range).replaceAll("'",'')!==range||typeof result.values?.[0]?.[0]!=='string'||!result.values[0][0].trim())return error(422,'TEST_HEADER_MISSING');
   return send(200,{ok:true,range,sheetsMs:Math.round(performance.now()-t)});
  }catch(e){return send(502,{ok:false,code:phase+'_FAILED',upstreamStatus:e.upstreamStatus||null});}
 });
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)createProbe().listen(Number(process.env.PORT||10000),'0.0.0.0');
