(()=>{
 const host=window.opener, parent=document.querySelector('meta[name=m7-parent]').content, status=document.querySelector('#status');
 let port=null, active=0;
 const call=async(action,body)=>{const response=await fetch('/api/hybrid/'+action,{method:'POST',credentials:'same-origin',cache:'no-store',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),signal:AbortSignal.timeout(15000)});return response.json();};
 if(!host){status.textContent='Otevřete připojení z M7 TEST.';return;}
 async function pair(e){
  if(e.origin!==parent||e.source!==host||e.data?.type!=='m7-hybrid-port'||e.ports.length!==1||port)return;
  port=e.ports[0];window.removeEventListener('message',pair);
  port.onmessage=async m=>{
   const d=m.data;if(!d||!Number.isSafeInteger(d.id)||!['link','read'].includes(d.action)||active>=4)return;
   active++;try{const value=await call(d.action,d.body);port.postMessage({id:d.id,value});if(d.action==='link'&&value.ok)status.textContent='Připojeno. Toto okno nechte otevřené a vraťte se do M7 TEST.';}
   catch{port.postMessage({id:d.id,value:{ok:false,code:'RETRYABLE'}});}finally{active--;}
  };
  try{const c=await call('challenge',{});port.postMessage({nonce:c.nonce});}catch{port.postMessage({nonce:null});}
 }
 window.addEventListener('message',pair);host.postMessage({type:'m7-hybrid-ready'},parent);
})();
