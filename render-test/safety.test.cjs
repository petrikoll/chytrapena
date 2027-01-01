const {test}=require('node:test');const assert=require('node:assert/strict');
const {createReadAdapter}=require('./read-adapter.cjs');
const actor={id:'test-reference',role:'office',environmentId:'TEST-parity'};
for(const [label,identity,request,code] of [
 ['no identity',null,{operation:'getSession'},'UNAUTHENTICATED'],
 ['different environment',{...actor,environmentId:'TEST-other'},{operation:'getSession'},'FORBIDDEN'],
 ['forged client role',actor,{operation:'getSession',binding:{userId:actor.id,environmentId:actor.environmentId,role:'admin'}},'FORBIDDEN'],
 ['write refused',actor,{operation:'saveBatch',input:{changes:[]}},'VALIDATION'],
 ['list outside pilot refused',actor,{operation:'listChanges',input:{entity:'Jobs'}},'VALIDATION'],
 ['no client workbook override',actor,{operation:'listChanges',input:{entity:'Customers',sheetId:'other'}},'VALIDATION']
])test(label,async()=>{let accessed=false;const rpc=createReadAdapter({environmentId:actor.environmentId,authenticate:async()=>identity,withVerifiedStore:async()=>{accessed=true;}});const r=await rpc(request);assert.equal(r.ok,false);assert.equal(r.error.code,code);assert.equal(accessed,false);});
