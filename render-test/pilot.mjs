import {performance} from 'node:perf_hooks';
import adapter from './read-adapter.cjs';
const names=['Customers','Threads','Messages'];
const envOK=v=>typeof v==='string'&&/^TEST-[a-z0-9-]{3,40}$/.test(v);
export function pilotReady(env){return envOK(env.M7_TEST_ENVIRONMENT_ID);}
const fault=(code,message)=>Object.assign(new Error(message),{rpcCode:code});
function rows(sheet){
 const [g]=sheet?.data??[];
 if(!g||sheet.data.length!==1||(g.startRow??0)!==0||(g.startColumn??0)!==0)throw fault('VALIDATION','Neplatná struktura listu TEST.');
 return (g.rowData??[]).map(r=>(r.values??[]).map(c=>{
 const v=c?.userEnteredValue;if(!v)return '';
 const k=Object.keys(v);if(k.length!==1||!['stringValue','numberValue','boolValue'].includes(k[0]))throw fault('VALIDATION','List TEST obsahuje nepovolenou hodnotu.');
 return v[k[0]];
 }));
}
export function verifiedRpc({env,identity,sheetId,read,base}){
 const environmentId=env.M7_TEST_ENVIRONMENT_ID;
 if(!pilotReady(env))throw fault('PILOT_NOT_CONFIGURED','Čtení M7 TEST není povoleno.');
 if(identity?.email_verified!==true||typeof identity.email!=='string'||identity.email.trim().toLowerCase()!==(env.M7_TEST_EMAIL||'').trim().toLowerCase()||!identity.email.trim())throw fault('ACCOUNT_NOT_ALLOWED','Čtení M7 TEST není povoleno.');
 if(!/^[A-Za-z0-9_-]{20,150}$/.test(sheetId)||sheetId!==(env.M7_TEST_SHEET_ID||'').trim())throw fault('FORBIDDEN','Čtení M7 TEST není povoleno.');
 return adapter.createReadAdapter({environmentId,authenticate:async()=>({id:'m7-test-owner',role:'office',environmentId}),withVerifiedStore:async(_actor,fn)=>fn({
  readGrid:async requested=>{
   const q=new URLSearchParams({fields:'spreadsheetId,properties(title),sheets(properties(title),data(startRow,startColumn,rowData(values(userEnteredValue))) )'.replaceAll(' ', '')});
   for(const n of ['Meta',...requested])q.append('ranges',"'"+n+"'");
   const raw=await read(base+'?'+q.toString());
   if(raw?.spreadsheetId!==sheetId||raw.properties?.title!=='PUR-'+environmentId+'-DATA'||!Array.isArray(raw.sheets)||raw.sheets.length!==requested.length+1)throw fault('FORBIDDEN','Nelze potvrdit identitu TEST sešitu.');
   const lookup=new Map(raw.sheets.map(s=>[s.properties?.title,s]));
   const meta=rows(lookup.get('Meta')).filter(r=>r.some(v=>v!==''));
   if(meta.length!==2||meta[0].join('|')!=='environmentId|schemaVersion|createdAt'||meta[1][0]!==environmentId||meta[1][1]!=='0.1-proposal')throw fault('FORBIDDEN','Nesouhlasí Meta prostředí TEST.');
   return Object.fromEntries(requested.map(n=>[n,rows(lookup.get(n))]));
  },
  readVerifiedSnapshot:async()=>{throw fault('DRIVE_NOT_CONNECTED','Čtení snapshotů Drive není v této sondě povolené.');}
 })});
}
export async function runPilot(options){
 const {view=false}=options;
 let rpc;try{rpc=verifiedRpc(options);}catch(e){return {ok:false,code:e.rpcCode||'FORBIDDEN'};}
 const t=performance.now(), result=await rpc({operation:'listNavigation',input:{entities:names}});
 if(!result.ok)return {ok:false,code:result.error.code};
 if(view){
  const pages=result.data.pages;
  const cap=(v,n=300)=>typeof v==='string'?v.slice(0,n):'';
  const customers=pages.Customers.records.filter(r=>!r.deleted).map(r=>({id:r.id,name:cap((r.payload?.payload||r.payload)?.name),email:cap((r.payload?.payload||r.payload)?.email)}));
  const threads=pages.Threads.records.filter(r=>!r.deleted&&r.payload?.purInquiry===true).map(r=>({id:r.id,customerId:r.customerId,subject:cap(r.payload.thread?.subject)}));
  const threadIds=new Set(threads.map(t=>t.id));
  const messages=pages.Messages.records.filter(r=>!r.deleted&&r.payload?.purInquiry===true&&threadIds.has(r.threadId)).map(r=>({id:r.id,threadId:r.threadId,subject:cap(r.payload.message?.subject),body:cap(r.payload.message?.body||r.payload.message?.text,16000)}));
  return {ok:true,build:'M7-RENDER-03B5',elapsedMs:Math.round(performance.now()-t),customers,threads,messages,hasMore:names.some(n=>pages[n].nextCursor!==null)};
 }
 return {ok:true,build:'M7-RENDER-03B4',testIdentityVerified:true,elapsedMs:Math.round(performance.now()-t),firstPages:Object.fromEntries(names.map(n=>[n,{records:result.data.pages[n].records.length,hasMore:result.data.pages[n].nextCursor!==null}]))};
}
