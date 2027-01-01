import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { randomBytes, createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
const random=()=>randomBytes(32).toString('base64url');
const hex=s=>createHash('sha256').update(s).digest('hex');
const ops=new Set(['getSession','listChanges','getRecord','saveBatch','reserveOfferNumber','stageDocument','commitDocument','getDocument','createBackup','restoreToCopy']);
const cookie=(n,v,age)=>`__Host-m7${n}=${v}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${age}`;
const readCookie=(req,n)=>new RegExp(`(?:^|;\\s*)__Host-m7${n}=([A-Za-z0-9_-]{43})(?:;|$)`).exec(req.headers.cookie||'')?.[1];
const page=(title,body)=>`<!doctype html><html lang="cs"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${title}</title><main><h1>${title}</h1>${body}</main></html>`;
const maxBytes=9*1024*1024;
const allowedScopes=new Set(['drive','drive.file','spreadsheets','spreadsheets.currentonly','script.external_request','userinfo.email','userinfo.profile','script.storage','script.scriptapp'].map(s=>'https://www.googleapis.com/auth/'+s));
export function makeServer(env=process.env, fetcher=globalThis.fetch, read=()=>readFileSync(new URL('./PUR-M7-RENDER.html.txt',import.meta.url),'utf8')){
 let html='', origin=''; try {html=read();const u=new URL(env.RENDER_EXTERNAL_URL); if(u.protocol==='https:'&&u.href===u.origin+'/')origin=u.origin;}catch{}
 const envId=env.M7_TEST_ENVIRONMENT_ID||'', sheet=env.M7_TEST_SHEET_ID||'', email=(env.M7_TEST_EMAIL||'').trim().toLowerCase();
 const deployment=env.M7_APPS_SCRIPT_API_DEPLOYMENT_ID||'', scopes=(env.M7_APPS_SCRIPT_SCOPES||'').trim().split(/\s+/).filter(Boolean);
 const regexp=/^[A-Za-z0-9_-]{20,180}$/;
 const ready=env.M7_RENDER_FULL_ENABLED==='true'&&Boolean(origin&&env.GOOGLE_CLIENT_ID&&env.GOOGLE_CLIENT_SECRET&&/^TEST-[a-z0-9-]{3,40}$/.test(envId)&&regexp.test(sheet)&&regexp.test(deployment)&&/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)&&scopes.length&&scopes.every(s=>allowedScopes.has(s))&&html.split('<?= purM7Config ?>').length===2&&html.includes('render-full'));
 const pending=new Map(), sessions=new Map(), callback=origin+'/oauth/callback', uid='test-'+hex(envId+'\nOWNER');
 const go=async(url,o={},timeout=12000)=>{const r=await fetcher(url,{...o,redirect:'error',signal:AbortSignal.timeout(timeout)});if(!r.ok)throw Error('UPSTREAM_'+r.status);return await r.json();};
 async function script(token,request){
  const result=await go('https://script.googleapis.com/v1/scripts/'+deployment+':run',{method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify({function:'purRenderTestRpc',parameters:[request,hex(sheet)],devMode:false})},55000);
  if(result.done!==true||result.error||!result.response?.result||typeof result.response.result.ok!=='boolean')throw Error('SCRIPT_NOT_CONFIRMED');
  return result.response.result;
 }
 return createServer(async(req,res)=>{
  res.setHeader('Cache-Control','no-store');res.setHeader('Referrer-Policy','no-referrer');res.setHeader('X-Content-Type-Options','nosniff');
  res.setHeader('Content-Security-Policy',"default-src 'none'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'");
  const send=(status,body,type='application/json; charset=utf-8')=>{res.writeHead(status,{'Content-Type':type});res.end(typeof body==='string'?body:JSON.stringify(body));};
  const show=(status,title,body)=>send(status,page(title,body),'text/html; charset=utf-8');
  const err=(status,code,message)=>send(status,{ok:false,error:{code,message,retryable:code==='RETRYABLE'}});
  const redirect=(to)=>{res.writeHead(303,{Location:to});res.end();};
  let u; try { u=new URL(req.url,'http://localhost'); } catch { return err(400,'VALIDATION','Neplatná adresa.'); }
  const path=u.pathname, now=Date.now();
  for(const map of [pending,sessions])for(const [id,item] of map)if(item.exp<=now)map.delete(id);
  const sid=readCookie(req,'full'), session=sessions.get(sid);
  if(req.method==='GET'&&path==='/healthz')return send(200,{ok:true,configured:ready});
  if(!ready)return show(503,'M7 TEST není zapnutý','<p>V Renderu zkontrolujte nastavení aplikace. Původní TEST zůstává beze změny.</p>');
  if(req.method==='POST'&&path==='/logout'&&!u.search&&req.headers.origin===origin){sessions.delete(sid);res.setHeader('Set-Cookie',cookie('full','',0));return redirect('/');}
  if(req.method==='POST'&&path==='/api/m7/rpc'){
   if(!session)return err(401,'UNAUTHENTICATED','Relace vypršela. Přihlaste se znovu na úvodní stránce.');
   if(u.search||req.headers.origin!==origin||req.headers['content-type']!=='application/json')return err(403,'FORBIDDEN','Neplatný původ požadavku.');
   if(session.busy>=8)return err(429,'RETRYABLE','Evidence právě zpracovává další požadavky.');
   session.busy++;
   try{
    let count=0;const chunks=[];for await(const chunk of req){count+=chunk.length;if(count>maxBytes)return err(413,'VALIDATION','Požadavek je příliš velký.');chunks.push(chunk);}
    let request;try{request=JSON.parse(Buffer.concat(chunks));}catch{return err(400,'VALIDATION','Neplatný požadavek.');}
    if(!request||!ops.has(request.operation)||Object.keys(request).some(k=>!['operation','input','requestId','binding'].includes(k)))return err(400,'VALIDATION','Neplatná operace M7.');
    const binding={environmentId:envId,userId:uid,role:'admin'};
    if(request.binding&&Object.keys(binding).some(k=>request.binding[k]!==binding[k]))return err(403,'FORBIDDEN','Relace neodpovídá TESTu.');
    const result=await script(session.token,{...request,binding});
    if(sessions.get(sid)!==session||session.exp<=Date.now())return err(401,'UNAUTHENTICATED','Relace vypršela.');
    return send(200,result);
   }catch{return err(502,'RETRYABLE','Apps Script výsledek nepotvrdil. Při opakování použijte stejný formulář.');}finally{session.busy--;}
  }
  if(req.method!=='GET')return err(405,'VALIDATION','Nepovolená metoda.');
  if(path==='/'&&!u.search){if(session)return redirect('/m7');return show(200,'M7 TEST','<p><a href="/auth/start">Přihlásit se Google účtem</a></p>');}
  if(path==='/m7'&&!u.search){
   if(!session)return redirect('/');
   res.setHeader('Content-Security-Policy',"default-src 'none'; script-src 'self' 'unsafe-inline' blob:; style-src 'unsafe-inline' https://fonts.googleapis.com; font-src data: https://fonts.gstatic.com; img-src 'self' data: blob: https://api.mapy.com https://mapy.com https://*.mapy.com; connect-src 'self' blob: https://api.mapy.com https://ares.gov.cz; frame-src blob:; worker-src blob:; form-action 'self'; frame-ancestors 'none'; base-uri 'none'");
   return send(200,html.replace('<?= purM7Config ?>',JSON.stringify({environmentId:envId,transport:'render-full'})),'text/html; charset=utf-8');
  }
  if(path==='/auth/start'&&!u.search){
   if(pending.size>=128)return err(429,'RETRYABLE','Zkuste to znovu.');
   const state=random(), verifier=random();pending.set(state,{verifier,exp:now+300000});
   res.setHeader('Set-Cookie',cookie('state',state,300));
   return redirect('https://accounts.google.com/o/oauth2/v2/auth?'+new URLSearchParams({client_id:env.GOOGLE_CLIENT_ID,redirect_uri:callback,response_type:'code',scope:['openid','email',...scopes].join(' '),access_type:'online',prompt:'select_account',state,code_challenge:createHash('sha256').update(verifier).digest('base64url'),code_challenge_method:'S256'}));
  }
  if(path!=='/oauth/callback')return err(404,'NOT_FOUND','Stránka nenalezena.');
  const state=u.searchParams.get('state'), code=u.searchParams.get('code'), match=pending.get(state);
  if(!match||readCookie(req,'state')!==state||!code||code.length>4096)return show(403,'Přihlášení nepotvrzeno','<p><a href="/">Zkusit znovu</a></p>');
  pending.delete(state);res.setHeader('Set-Cookie',cookie('state','',0));
  try{
   const token=await go('https://oauth2.googleapis.com/token',{method:'POST',body:new URLSearchParams({code,client_id:env.GOOGLE_CLIENT_ID,client_secret:env.GOOGLE_CLIENT_SECRET,redirect_uri:callback,code_verifier:match.verifier,grant_type:'authorization_code'})});
   const granted=new Set(String(token.scope||'').split(/\s+/));
   if(typeof token.access_token!=='string'||!scopes.every(s=>granted.has(s)))throw Error('MISSING_SCOPES');
   const identity=await go('https://openidconnect.googleapis.com/v1/userinfo',{headers:{Authorization:'Bearer '+token.access_token}});
   if(identity.email_verified!==true||String(identity.email).trim().toLowerCase()!==email)return show(403,'Účet nemá přístup k M7 TEST','<p>Přihlaste se schváleným účtem vlastníka TEST.</p>');
   const check=await script(token.access_token,{operation:'getSession',input:{}});
   if(check.ok!==true||check.data?.environmentId!==envId||check.data?.userId!==uid||check.data?.role!=='admin')throw Error('WRONG_TEST');
   const ttl=Math.min(3300,Math.floor(Number(token.expires_in)||0)-30);if(ttl<1||sessions.size>=64&&!session)throw Error('SESSION_LIMIT');
   sessions.delete(sid);const next=random();sessions.set(next,{token:token.access_token,exp:Date.now()+ttl*1000,busy:0});
   res.setHeader('Set-Cookie',[cookie('state','',0),cookie('full',next,ttl)]);return redirect('/m7');
  }catch{return show(502,'Apps Script TEST nebyl potvrzen','<p>Ověřte společný Google Cloud projekt, rozsahy oprávnění a soukromé nasazení rozhraní API. <a href="/">Zkusit znovu</a></p>');}
 });
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)makeServer().listen(Number(process.env.PORT||10000),'0.0.0.0');
