// Local pilot core. Dependencies are supplied by the trusted server, never by HTTP input.
'use strict';
const {createHash}=require('node:crypto');
const fields=Object.freeze({Customers:['id','revision','updatedAt','payload'],Threads:['id','customerId','revision','updatedAt','payload'],Messages:['id','threadId','direction','revision','updatedAt','payload','documentIds']});
const LIMIT=4000000;
const id=v=>typeof v==='string'&&/^[A-Za-z0-9_-][A-Za-z0-9_:-]{0,179}$/.test(v);
const rid=v=>typeof v==='string'&&/^(?:[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}|[a-f0-9]{64})$/.test(v);
function fail(code,message){throw Object.assign(new Error(message),{rpcCode:code});}
function requireValid(v){if(!v)fail('VALIDATION','Neplatná data požadavku.');}
function keys(v,k){requireValid(v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).every(x=>k.includes(x)));}
function createReadAdapter({environmentId,authenticate,withVerifiedStore}){
 if(!/^TEST-[a-z0-9-]{3,40}$/.test(environmentId)||typeof authenticate!=='function'||typeof withVerifiedStore!=='function')throw new Error('Trusted TEST dependencies are required');
 return async(req)=>{
  const requestId=rid(req?.requestId)?req.requestId:null;
  try{
   const actor=await authenticate();
   if(!actor||!id(actor.id))fail('UNAUTHENTICATED','Přihlaste se schváleným testovacím účtem.');
   if(actor.environmentId!==environmentId||!['office','admin'].includes(actor.role)||actor.cr02Access==='manager')fail('FORBIDDEN','Účet nemá přístup ke kancelářskému TEST pilotu.');
   keys(req,['operation','input','requestId','binding']);
   if(Object.hasOwn(req,'binding')){const b=req.binding;if(!b||b.environmentId!==environmentId||b.userId!==actor.id||b.role!==actor.role)fail('FORBIDDEN','Identita nebo prostředí se změnily.');}
   const a=req.input===undefined?{}:req.input, op=req.operation;
   const ok=data=>({ok:true,data,requestId,serverTime:new Date().toISOString()});
   if(op==='getSession'){keys(a,[]);return ok({userId:actor.id,role:actor.role,environmentId});}
   const validEntity=e=>typeof e==='string'&&Object.hasOwn(fields,e);
   const prefix=e=>'p3:'+environmentId+':'+e+':';
   let names,after='',limit=100;
   switch(op){
    case 'listNavigation':keys(a,['entities']); requireValid(req.requestId===undefined&&Array.isArray(a.entities)&&a.entities.length>=1&&a.entities.length<=3&&new Set(a.entities).size===a.entities.length&&a.entities.every(validEntity)); names=a.entities;break;
    case 'listChanges':keys(a,['entity','cursor','limit']);requireValid(validEntity(a.entity));names=[a.entity];limit=a.limit??100;requireValid(Number.isInteger(limit)&&limit>=1&&limit<=100);if(a.cursor!=null){const p=prefix(a.entity);requireValid(typeof a.cursor==='string'&&a.cursor.startsWith(p));after=a.cursor.slice(p.length);requireValid(id(after));}break;
    case 'getRecord':keys(a,['entity','id']);requireValid(validEntity(a.entity)&&id(a.id));names=[a.entity];break;
    default:requireValid(false);
   }
   return ok(await withVerifiedStore(actor,async store=>{
    // readGrid must return headers plus raw user-entered cells, not formula results.
    const grid=await store.readGrid(names);
    const json=async text=>{
     if(typeof text!=='string')throw new Error('Invalid JSON cell');
     if(text.startsWith('@pur-sha256:')){
      const digest=text.slice(12);if(!/^[0-9a-f]{64}$/.test(digest))throw new Error('Invalid snapshot reference');
      const bytes=await store.readVerifiedSnapshot(digest);
      if(!Buffer.isBuffer(bytes)||bytes.length>3*1024*1024||createHash('sha256').update(bytes).digest('hex')!==digest)fail('HASH_MISMATCH','Úplnost uloženého snapshotu nelze potvrdit.');
      text=bytes.toString('utf8');
     }
     return JSON.parse(text);
    };
    const tables=new Map();
    for(const e of names){const h=fields[e],rows=grid?.[e];
     if(!Array.isArray(rows)||!Array.isArray(rows[0])||JSON.stringify(rows[0].slice(0,h.length))!==JSON.stringify(h))throw new Error('Invalid schema');
     const seen=new Set(),out=[];
     for(const [i,r] of rows.entries()){
      if(!Array.isArray(r)||r.some(v=>v!=null&&!['string','number','boolean'].includes(typeof v))||r.slice(h.length).some(v=>v!=null&&v!==''))throw new Error('Invalid cells');
      if(i===0||!r.some(v=>v!=null&&v!==''))continue;
      if(!id(r[0])||seen.has(r[0]))throw new Error('Invalid or duplicate ID');seen.add(r[0]);
      const obj=Object.fromEntries(h.map((k,j)=>[k,r[j]===''||r[j]==null?null:r[j]]));
      if(obj.payload==='null'){obj.payload=null;obj.deleted=true;}
      if(Object.hasOwn(obj,'documentIds')&&obj.documentIds!==null)obj.documentIds=await json(obj.documentIds);
      out.push(obj);
     }
     tables.set(e,out);
    }
    const output=async r=>({...r,payload:typeof r.payload==='string'?await json(r.payload):r.payload});
    const page=async(e,from,n)=>{
     const rows=tables.get(e).filter(r=>r.id>from).sort((x,y)=>x.id<y.id?-1:x.id>y.id?1:0),records=[];let size=0;
     for(const r of rows.slice(0,n)){const record=await output(r);size+=JSON.stringify(record).length;if(records.length&&size>LIMIT)break;records.push(record);}
     return {records,nextCursor:rows.length>records.length?prefix(e)+records.at(-1).id:null};
    };
    if(op==='getRecord'){const r=tables.get(a.entity).find(x=>x.id===a.id&&!x.deleted);if(!r)fail('NOT_FOUND','Záznam nebyl nalezen.');return {record:await output(r)};}
    if(op==='listChanges')return page(a.entity,after,limit);
    const pages={};let size=0;
    for(const e of names){const p=await page(e,'',100);size+=JSON.stringify(p).length;if(size>LIMIT)fail('NAVIGATION_TOO_LARGE','Výpis se načte po jednotlivých listech.');pages[e]=p;}
    return {pages};
   }));
  }catch(e){const code=e.rpcCode||'RETRYABLE';return {ok:false,error:{code,message:e.rpcCode?e.message:'Evidence výsledek nepotvrdila. Zkuste čtení znovu.',retryable:code==='RETRYABLE'},requestId};}
 };
}
module.exports={createReadAdapter};
