(() => {
 const by=id=>document.getElementById(id), panel=by('view'), status=by('status');
 let data=null,inFlight=null,tab='mail',updated=-Infinity,first=null,nav=null,refresh=null,server=null;
 const start=performance.now(), ms=x=>x===null?'zatím neměřeno':Math.round(x)+' ms';
 const metrics=()=>{by('metrics').textContent='První zobrazení: '+ms(first)+' · Přepnutí z paměti: '+ms(nav)+' · Obnova: '+ms(refresh)+' · Server: '+ms(server);};
 const elt=(name,text)=>{const e=document.createElement(name);e.textContent=text;return e;};
 function render(){
  if(!data){panel.replaceChildren(elt('p','Čekám na první načtení.'));return;}
  if(tab==='customers'){panel.replaceChildren(...(data.customers.length?data.customers.map(c=>elt('p',(c.name||c.id)+(c.email?' · '+c.email:''))):[elt('p','Žádní zákazníci na této stránce.')]));return;}
  panel.replaceChildren(...(data.threads.length?data.threads.map(t=>{
   const d=elt('details','');d.dataset.id=t.id;d.open=opened.has(t.id);d.append(elt('summary',t.subject||'Vlákno '+t.id));
   for(const m of data.messages.filter(m=>m.threadId===t.id)){const a=elt('article','');a.append(elt('h3',m.subject||'Zpráva'),elt('p',m.body));d.append(a);}return d;
  }):[elt('p','Žádná vlákna na této stránce.')]));
 }
 const opened=new Set();panel.addEventListener('toggle',e=>{if(e.target.tagName==='DETAILS'){if(e.target.open)opened.add(e.target.dataset.id);else opened.delete(e.target.dataset.id);}},true);
 const painted=cb=>requestAnimationFrame(()=>requestAnimationFrame(cb));
 function load(){
  if(inFlight)return inFlight;
  const t=performance.now(), cold=!data;status.textContent=cold?'Načítám data…':'Obnovuji data na pozadí…';
  inFlight=(async()=>{try{
   const r=await fetch('/api/view',{cache:'no-store',credentials:'same-origin'});if(r.status===401){data=null;render();const a=elt('a','Přihlásit znovu');a.href='/view';status.replaceChildren('Přihlášení vypršelo. ',a);return;}
   const next=await r.json();if(!r.ok||!next.ok)throw Error(next.code||'SHEETS_FAILED');
   data=next;updated=performance.now();server=next.elapsedMs;render();
   status.textContent=next.hasMore?'Zobrazeny první stránky. Další záznamy nejsou součástí pilotu.':'Data načtena.';
   painted(()=>{if(cold)first=performance.now()-start;else refresh=performance.now()-t;metrics();});
  }catch(e){status.textContent=(data?'Obnova se nezdařila, zobrazuji poslední data. ':'Načtení se nezdařilo. ')+'Zkus Obnovit data.';}finally{inFlight=null;}})();return inFlight;
 }
 for(const key of ['mail','customers'])by(key).addEventListener('click',()=>{const t=performance.now();tab=key;for(const x of ['mail','customers'])by(x).setAttribute('aria-pressed',String(x===key));render();if(data)painted(()=>{nav=performance.now()-t;metrics();});if(performance.now()-updated>=30000)void load();});
 window.addEventListener('pageshow',e=>{if(e.persisted)location.reload();});
 by('reload').addEventListener('click',load);render();metrics();void load();
})();
