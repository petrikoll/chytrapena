import {createHash,createHmac,randomBytes,timingSafeEqual} from 'node:crypto';
const sha=s=>createHash('sha256').update(s).digest('hex');
const denied=()=>new Error('HYBRID_TEST_DENIED');
export function createHybridGate({key,origin,environmentId,sheetId,allowedEmail,clock=Date.now}={}){
 if(!/^[a-f0-9]{64}$/.test(key||'')||!/^https:\/\/[a-z0-9-]+\.onrender\.com$/.test(origin||'')||!/^TEST-[a-z0-9-]{3,40}$/.test(environmentId||'')||!/^[-_a-zA-Z0-9]{10,}$/.test(sheetId||'')||!/^\S+@[^@\s]+$/.test(allowedEmail||'')||allowedEmail!==allowedEmail.trim().toLowerCase())throw denied();
 // session must be the private, server-owned object from verified Render OAuth.
 const pending=new WeakMap(), linked=new WeakMap();
 const valid=(s,now)=>s&&s.identity?.email_verified===true&&typeof s.identity.email==='string'&&s.identity.email.trim().toLowerCase()===allowedEmail&&Number.isSafeInteger(s.expires)&&s.expires>now;
 function challenge(s){
  const now=clock();if(!valid(s,now))throw denied();
  linked.delete(s);const nonce=randomBytes(32).toString('base64url');pending.set(s,{nonce,until:now+120000});return {nonce};
 }
 function link(s,proof){
  const now=clock(), sec=Math.floor(now/1000);if(!valid(s,now))throw denied();
  const c=pending.get(s);if(!c||c.until<=now||typeof proof!=='string'||!/^[-_A-Za-z0-9]{1,2048}\.[-_A-Za-z0-9]{43}$/.test(proof))throw denied();
  const [payload,signature]=proof.split('.');
  const expected=createHmac('sha256',key).update('M7-0402.'+payload).digest();
  const got=Buffer.from(signature,'base64url');if(got.toString('base64url')!==signature||got.length!==expected.length||!timingSafeEqual(got,expected))throw denied();
  let d;try{d=JSON.parse(Buffer.from(payload,'base64url').toString('utf8'));}catch{throw denied();}
  if(!d||d.v!==1||d.aud!==origin||d.nonce!==c.nonce||d.env!==environmentId||d.account!==sha(allowedEmail)||d.book!==sha(sheetId)||!Number.isSafeInteger(d.iat)||d.iat>sec+5||d.exp!==d.iat+30||d.exp<=sec)throw denied();
  pending.delete(s);linked.set(s,Math.min(s.expires,now+300000));return {ok:true};
 }
 function requireLinked(s){const now=clock();if(!valid(s,now)||(linked.get(s)||0)<=now)throw denied();}
 function revoke(s){pending.delete(s);linked.delete(s);}
 return Object.freeze({challenge,link,requireLinked,revoke});
}
