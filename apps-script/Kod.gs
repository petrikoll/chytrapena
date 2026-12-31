// PUR CLOUD-READY-05: CR04 + overena oprava SheetsStore.

// ----- Backup.gs -----

// P6. Private, bounded TEST snapshots. All RPCs run under the existing script lock.
const PUR_P6_LIMIT = 16 * 1024 * 1024;
const PUR_P6_FORMAT = 'pur-test-backup/1';
const PUR_P6_HASH = /^[0-9a-f]{64}$/;
const PUR_P6_OPS = ['createBackup','restoreToCopy'];
const PUR_P6_UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
function purP6Require_(ok,reason){if(!ok)purError_('BACKUP_INVALID',reason||'Záloha není úplná nebo odpovídající.');}
function purP6DocName_(row){return (row.mime==='application/pdf'?'pdf-':row.mime.startsWith('image/')?'image-':'office-')+encodeURIComponent(row.id)+'.'+PUR_DOC_TYPES[row.mime].ext;}
function purP6Text_(b){return Utilities.newBlob(b).getDataAsString('UTF-8');}
function purP6Json_(b){try{return JSON.parse(purP6Text_(b));}catch(e){purP6Require_(false,'Neplatný JSON v záloze.');}}
function purP6Tables_(book){
  const out={};
  for(const [name,cols] of Object.entries(PUR_SETUP_SCHEMA.sheetNames)){
    const sh=book.getSheetByName(name), n=sh?.getLastRow();
    purP6Require_(sh&&n>=1&&n<=20001&&sh.getLastColumn()<=cols.length,'Neplatná struktura listu '+name+'.');
    const range=sh.getRange(1,1,n,cols.length), cells=range.getValues();
    purP6Require_(JSON.stringify(cells.shift())===JSON.stringify(cols)&&!range.getFormulas().some(r=>r.some(Boolean)),'Neplatná hlavička nebo vzorec v listu '+name+'.');
    out[name]=cells.filter(r=>r.some(v=>v!==''));
  }
  return out;
}
function purMailLinksValid_(row,lookup){
  const docs=row.payload?.documents;
  if(!Array.isArray(docs))return false;
  const seen=new Set();
  return docs.every(d=>{
    if(!d||!purId_(d.id)||seen.has(d.id))return false;
    seen.add(d.id);const stored=lookup(d.id);
    return !!stored&&stored.status==='committed'&&stored.ownerType==='Drafts'&&stored.ownerId===row.id&&stored.mime===d.mime&&stored.size===d.size&&stored.sha256===d.sha256;
  });
}
function purP6Validate_(tables,read){
  const cols=PUR_SETUP_SCHEMA.sheetNames, records={}, used=new Set();
  purP6Require_(tables&&Object.keys(tables).length===Object.keys(cols).length);
  const meta=tables.Meta;
  purP6Require_(meta?.length===1&&/^TEST-[a-z0-9-]{3,40}$/.test(meta[0]?.[0])&&meta[0][1]==='0.1-proposal');
  function asset(name){used.add(name);return read(name);}
  for(const [name,keys] of Object.entries(cols)){
    const rows=tables[name]; purP6Require_(Array.isArray(rows)&&rows.length<=20000);
    const map=records[name]=new Map();
    for(const row of rows){
      purP6Require_(Array.isArray(row)&&row.length===keys.length&&purId_(row[0])&&!map.has(row[0])&&row.every(x=>typeof x==='string'&&x.length<=50000||typeof x==='number'&&Number.isFinite(x)||typeof x==='boolean'),'Vadný nebo duplicitní řádek v '+name+'.');
      const obj=Object.fromEntries(keys.map((k,i)=>[k,row[i]]));map.set(row[0],obj);
      for(const k of PUR_JSON_COLS){
        const value=obj[k]; if(value===undefined||value==='')continue;
        purP6Require_(typeof value==='string');
        if(value.startsWith(PUR_SPILL)){
          const hash=value.slice(PUR_SPILL.length);purP6Require_(PUR_P6_HASH.test(hash));
          const bytes=asset('snapshot-'+hash+'.json');purP6Require_(bytes.length<=3*1024*1024&&purShaBytes_(bytes)===hash,'Poškozený snapshot.');
          obj[k]=purP6Json_(bytes);
        }else obj[k]=purP6Json_(purBytes_(value));
      }
    }
  }
  for(const doc of records.Documents.values()){
    purP6Require_(doc.status==='committed'&&Object.hasOwn(PUR_DOC_FOLDERS,doc.ownerType)&&purId_(doc.ownerId)&&purId_(doc.driveFileId)&&purDocMeta_(doc));
    purDocBytes_(asset(purP6DocName_(doc)),doc);
  }
  function link(docId,ownerType,owner,hash){
    const doc=records.Documents.get(docId);
    const same=doc?.ownerType===ownerType&&doc.ownerId===owner.id;
    const sameThread=ownerType==='Messages'&&doc?.ownerType==='OfferVersions'&&records.OfferSeries.get(records.OfferVersions.get(doc.ownerId)?.seriesId)?.threadId===owner.threadId;
    purP6Require_(doc&&(same||sameThread)&&(!hash||doc.sha256===hash),'Chybějící nebo chybná vazba dokumentu.');
  }
  for(const [type,links] of Object.entries(PUR_FK))for(const row of records[type].values()){
    // Tombstones may retain references to other tombstones, but IDs must still exist.
    for(const [key,target] of Object.entries(links))if(row[key]!=='')purP6Require_(records[target].has(row[key]),'Chybějící vazba '+type+'.'+key+'.');
    if(type==='OfferVersions'){purP6Require_(PUR_P6_HASH.test(row.sha256));link(row.pdfDocumentId,type,row,row.sha256);}
    if(type==='Messages'&&row.documentIds!==''){purP6Require_(Array.isArray(row.documentIds)&&new Set(row.documentIds).size===row.documentIds.length);for(const id of row.documentIds)link(id,type,row);}
    if(type==='Drafts'&&row.payload?.purMailDraft===true)purP6Require_(purMailLinksValid_(row,id=>records.Documents.get(id)),'Chybná metadata příloh konceptu.');
    if(type==='Jobs'&&row.payload)purP6Require_(purJobLinkConsistency_(row,row.payload),'Nesouhlasí vazba zakázky v záloze.');
     if(type==='Drafts')purP6Require_(purDraftLinkConsistency_(row,(e,id)=>records[e].get(id)),'Nesouhlasí vazba konceptu v záloze.');
     if(type==='Jobs'&&row.payload?.documents!==undefined){purP6Require_(Array.isArray(row.payload.documents));for(const doc of row.payload.documents)link(doc?.id,type,row);}
  }
  return used;
}
function purP6Snapshot_(tables,load){
  // Only committed documents are recoverable. Users keep IDs for Visit links, not identity or privileges.
  tables={...tables,Documents:tables.Documents.filter(r=>r[8]==='committed'),Users:tables.Users.map(r=>[r[0],'','',false])};
  const bytes=new Map(); let size=0;
  const docs=new Map();
  for(const cells of tables.Documents){
    const row=Object.fromEntries(PUR_SETUP_SCHEMA.sheetNames.Documents.map((k,i)=>[k,cells[i]]));
    purP6Require_(purId_(row.id)&&purDocMeta_(row));docs.set(purP6DocName_(row),row);
  }
  function add(name,data){size+=data.length;purP6Require_(size<=PUR_P6_LIMIT,'Záloha TEST překročila 16 MiB.');bytes.set(name,data);return data;}
  add('tables.json',purBytes_(JSON.stringify(tables)));
  purP6Validate_(tables,name=>bytes.get(name)||add(name,load(name,docs.get(name))));
  return {tables,bytes};
}
function purP6Manifest_(snapshot,environmentId,requestId){
  return {format:PUR_P6_FORMAT,schema:'0.1-proposal',environmentId,requestId,createdAt:new Date().toISOString(),
    counts:Object.fromEntries(Object.entries(snapshot.tables).map(([k,v])=>[k,v.length])),
    entries:[...snapshot.bytes].map(([name,b])=>({name,size:b.length,sha256:purShaBytes_(b)}))};
}
function purP6Open_(read,expected,expectedEnv){
  const mb=read('manifest.json',1024*1024), digest=purShaBytes_(mb);
  purP6Require_(!expected||expected===digest,'SHA-256 manifestu nesouhlasí.');
  const m=purP6Json_(mb), bytes=new Map(); let total=0;
  purP6Require_(m?.format===PUR_P6_FORMAT&&m.schema==='0.1-proposal'&&PUR_P6_UUID.test(m.requestId)&&(!expectedEnv||m.environmentId===expectedEnv)&&Array.isArray(m.entries)&&m.entries.length<=2001);
  for(const e of m.entries){
    purP6Require_(typeof e?.name==='string'&&/^(tables\.json|snapshot-[0-9a-f]{64}\.json|pdf-[A-Za-z0-9_-](?:[A-Za-z0-9_-]|%3A){0,179}\.pdf|image-[A-Za-z0-9_-](?:[A-Za-z0-9_-]|%3A){0,179}\.(?:png|jpg|webp)|office-[A-Za-z0-9_-](?:[A-Za-z0-9_-]|%3A){0,179}\.(?:docx|xlsx|pptx))$/.test(e.name)&&!bytes.has(e.name)&&Number.isSafeInteger(e.size)&&e.size>0&&PUR_P6_HASH.test(e.sha256));
    total+=e.size;purP6Require_(total<=PUR_P6_LIMIT);
    const b=read(e.name,e.size);purP6Require_(b.length===e.size&&purShaBytes_(b)===e.sha256,'Kontrolní součet přílohy zálohy nesouhlasí.');bytes.set(e.name,b);
  }
  purP6Require_(bytes.has('tables.json'));
  const tables=purP6Json_(bytes.get('tables.json'));
  const used=purP6Validate_(tables,n=>{purP6Require_(bytes.has(n),'V záloze chybí soubor.');return bytes.get(n);});
  purP6Require_(tables.Meta[0][0]===m.environmentId&&used.size+1===bytes.size&&tables.Users.every(r=>r[1]===''&&r[2]===''&&r[3]===false)&&Object.keys(m.counts||{}).length===Object.keys(tables).length&&Object.entries(tables).every(([k,v])=>m.counts[k]===v.length));
  return {m,digest,tables,bytes};
}
function purP6Run_(actor,req,io){
  if(actor.role!=='admin')purError_('FORBIDDEN','Zálohování a obnova jsou dostupné pouze správci TEST.');
  purKeys_(req,['operation','input','requestId']);purCheck_(PUR_P6_UUID.test(req.requestId||''));
  const create=req.operation==='createBackup';const a=req.input;
  purCheck_(create||req.operation==='restoreToCopy');
  purKeys_(a,create?['environmentId']:['backupId','targetEnvironmentId','manifestSha256']);
  if(create){
    purCheck_(a.environmentId===undefined||a.environmentId==='TEST'||a.environmentId===actor.environmentId);
    const name='backup-'+req.requestId;
    let dir=io.findBackup(name);
    if(!dir){
      const snapshot=io.capture();
      const manifest=purP6Manifest_(snapshot,actor.environmentId,req.requestId);
      purP6Require_(manifest.entries.length<=2001&&purBytes_(JSON.stringify(manifest)).length<=1024*1024);
      dir=io.createBackup(name);
      for(const [n,b] of snapshot.bytes)dir.write(n,b);
      const manifestBytes=purBytes_(JSON.stringify(manifest));
      dir.write('manifest.json',manifestBytes);
      dir.write('seal.json',purBytes_(JSON.stringify({manifestHash:purShaBytes_(manifestBytes)})));
    }
    const v=purP6Open_(dir.read,purP6Seal_(dir),actor.environmentId);purP6Require_(v.m.requestId===req.requestId);
    return {backupId:dir.id,manifestHash:v.digest,manifestSha256:v.digest,counts:v.m.counts,status:'VERIFIED'};
  }
  purCheck_(purId_(a.backupId)&&(a.manifestSha256===undefined||typeof a.manifestSha256==='string'&&PUR_P6_HASH.test(a.manifestSha256)));
  const target=a.targetEnvironmentId??'TEST-copy-'+req.requestId.replace(/-/g,'');
  purCheck_(typeof target==='string'&&/^TEST-copy-[a-z0-9-]{3,35}$/.test(target)&&target!==actor.environmentId);
  const dir=io.openBackup(a.backupId), seal=purP6Seal_(dir);
  purP6Require_(!a.manifestSha256||seal===a.manifestSha256,'SHA-256 zadané správcem nesouhlasí.');
  const v=purP6Open_(dir.read,seal);
  return io.restore(req.requestId,target,v);
}

function purP6Seal_(dir){
  const hash=purP6Json_(dir.read('seal.json',1024))?.manifestHash;
  purP6Require_(typeof hash==='string'&&PUR_P6_HASH.test(hash),'Chybí potvrzený hash manifestu.');return hash;
}


// ----- BackupDrive.gs -----

// P6 Google adapter. Does not change Script Properties or write to the source workbook.
function purP6Google_(ctx,book){
  const mimeFolder='application/vnd.google-apps.folder', mimeBook='application/vnd.google-apps.spreadsheet';
  const myDrive=DriveApp.getRootFolder();
  function privateItem(id,parent,mime){
    const info=Drive.Files.get(id,{fields:'id,ownedByMe,trashed,parents,mimeType,size'});
    const acl=Drive.Permissions.list(id,{pageSize:100,fields:'nextPageToken,permissions(type,role,deleted)'}), permissions=acl.permissions;
    if(info.ownedByMe!==true||info.trashed!==false||acl.nextPageToken||permissions?.length!==1||permissions[0].type!=='user'||permissions[0].role!=='owner'||permissions[0].deleted||info.parents?.length!==1||info.parents[0]!==parent||(mime&&info.mimeType!==mime))
      purError_('FORBIDDEN','Prostředek zálohy musí být výhradně v soukromém TEST na Mém disku.');
    return info;
  }
  function unique(it){if(!it.hasNext())return null;const item=it.next();purP6Require_(!it.hasNext(),'Duplicitní název v úložišti záloh.');return item;}
  function getFolder(parent,name,required=true){
    const f=unique(parent.getFoldersByName(name));
    if(!f){purP6Require_(!required,'Složka TEST chybí.');return null;}
    privateItem(f.getId(),parent.getId(),mimeFolder);return f;
  }
  function makeFolder(parent,name){
    const dest=parent.getId(), id=purPrivateCreate_({name,mimeType:mimeFolder,parents:[dest]},dest);
    privateItem(id,dest,mimeFolder);return DriveApp.getFolderById(id);
  }
  function read(folder,name,limit){
    const f=unique(folder.getFilesByName(name));purP6Require_(f,'Chybí soubor '+name+'.');
    const info=privateItem(f.getId(),folder.getId());
    purP6Require_(Number.isSafeInteger(Number(info.size))&&Number(info.size)<=limit,'Soubor překročil očekávanou velikost.');
    const bytes=f.getBlob().getBytes();purP6Require_(bytes.length===Number(info.size)&&bytes.length<=limit);return bytes;
  }
  function write(folder,name,bytes,mime){
    purP6Require_(!folder.getFilesByName(name).hasNext(),'Záloha ani obnova nepřepisuje existující soubor.');
    const parent=folder.getId();
    const id=purPrivateCreate_({name,mimeType:mime,parents:[parent]},parent,Utilities.newBlob(bytes,mime,name));
    purP6Require_(purShaBytes_(read(folder,name,bytes.length))===purShaBytes_(bytes),'Zápis do TEST nelze potvrdit.');return id;
  }
  const root=DriveApp.getFolderById(ctx.rootId);
  privateItem(ctx.rootId,myDrive.getId(),mimeFolder);
  purP6Require_(root.getName()==='PUR-'+ctx.actor.environmentId);
  const backups=getFolder(root,'backups');
  function dir(f){return {id:f.getId(),read:(n,limit)=>read(f,n,limit),write:(n,b)=>write(f,n,b,n.endsWith('.pdf')?'application/pdf':n.endsWith('.png')?'image/png':n.endsWith('.jpg')?'image/jpeg':n.endsWith('.webp')?'image/webp':n.endsWith('.docx')?'application/vnd.openxmlformats-officedocument.wordprocessingml.document':n.endsWith('.xlsx')?'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet':n.endsWith('.pptx')?'application/vnd.openxmlformats-officedocument.presentationml.presentation':'application/json')};}
  function capture(){
    // Allow the P2 book at the top of My Drive or directly within its bound root only.
    const id=book.getId(), info=Drive.Files.get(id,{fields:'parents'}), parent=info.parents?.[0];
    purP6Require_([myDrive.getId(),ctx.rootId].includes(parent));privateItem(id,parent,mimeBook);
    const doc=purDocDrive_(ctx);
    return purP6Snapshot_(purP6Tables_(book),(name,row)=>row?doc.read(row):read(getFolder(root,'snapshots'),name.slice(9),3*1024*1024));
  }
  function writeBook(copy,tables){
    const blank=copy.getSheets()[0];
    for(const [name,cols] of Object.entries(PUR_SETUP_SCHEMA.sheetNames)){
      const sh=name==='Meta'?blank.setName(name):copy.insertSheet(name), rows=[cols,...tables[name]];
      if(rows.length>sh.getMaxRows())sh.insertRowsAfter(sh.getMaxRows(),rows.length-sh.getMaxRows());
      sh.getRange(1,1,1,cols.length).setValues([cols]);
      SpreadsheetApp.flush();
      for(let i=1;i<rows.length;i+=12){
        const values=rows.slice(i,i+12).map(r=>({values:r.map(purCell_)}));
        Sheets.Spreadsheets.batchUpdate({requests:[{updateCells:{start:{sheetId:sh.getSheetId(),rowIndex:i,columnIndex:0},rows:values,fields:'userEnteredValue'}}]},copy.getId());
      }
    }
    SpreadsheetApp.flush();
  }
  function restore(requestId,environmentId,v){
    const name='PUR-'+environmentId;
    let dest=getFolder(myDrive,name,false);
    if(dest){
      purP6Require_(dest.getId()!==ctx.rootId);
      const ready=purP6Json_(read(getFolder(dest,'backups'),'restore-ready.json',128*1024));
      purP6Require_(ready.status==='READY'&&ready.requestId===requestId&&ready.manifestSha256===v.digest&&ready.environmentId===environmentId&&ready.rootId===dest.getId()&&ready.sheetId!==ctx.sheetId,'Existující kopie patří jinému nebo nedokončenému požadavku.');
      privateItem(ready.sheetId,dest.getId(),mimeBook);return ready;
    }
    dest=makeFolder(myDrive,name);
    const paths=Object.fromEntries(PUR_SETUP_SCHEMA.folderPaths.map(n=>[n,makeFolder(dest,n)]));
    const sid=purPrivateCreate_({name:name+'-DATA',mimeType:mimeBook,parents:[dest.getId()]},dest.getId());
    purP6Require_(sid!==ctx.sheetId&&dest.getId()!==ctx.rootId);
    const copy=SpreadsheetApp.openById(sid);
    privateItem(sid,dest.getId(),mimeBook);
    const tables={...v.tables,Meta:[[environmentId,'0.1-proposal',new Date().toISOString()]],Requests:[],Documents:[]};
    for(const [n,b] of v.bytes)if(n.startsWith('snapshot-'))write(paths.snapshots,n.slice(9),b,'application/json');
    const copyCtx={actor:{environmentId},rootId:dest.getId()}, copyDrive=purDocDrive_(copyCtx);
    for(const r of v.tables.Documents){
      const path=PUR_DOC_FOLDERS[r[1]], source=Object.fromEntries(PUR_SETUP_SCHEMA.sheetNames.Documents.map((k,i)=>[k,r[i]])), docName=purP6DocName_(source);
      const driveId=write(paths[path],docName,v.bytes.get(docName),source.mime);
      purP6Require_(driveId!==r[4]);const row=r.slice();row[4]=driveId;tables.Documents.push(row);
      copyDrive.read(Object.fromEntries(PUR_SETUP_SCHEMA.sheetNames.Documents.map((k,i)=>[k,row[i]])));
    }
    writeBook(copy,tables);
    privateItem(sid,dest.getId(),mimeBook);
    const actual=purP6Tables_(SpreadsheetApp.openById(sid));
    purP6Require_(JSON.stringify(actual)===JSON.stringify(tables),'Obnovené řádky neodpovídají záloze.');
    const restoredCounts=Object.fromEntries(Object.entries(actual).map(([k,rows])=>[k,rows.length]));
    const ready={status:'READY',verification:'ok',requestId,environmentId,sheetId:sid,rootId:dest.getId(),manifestSha256:v.digest,counts:restoredCounts,restoredCounts};
    write(paths.backups,'restore-ready.json',purBytes_(JSON.stringify(ready)),'application/json');return ready;
  }
  return {capture,restore,findBackup(name){const f=getFolder(backups,name,false);return f?dir(f):null;},createBackup(name){return dir(makeFolder(backups,name));},openBackup(id){
    privateItem(id,backups.getId(),mimeFolder);return dir(DriveApp.getFolderById(id));
  }};
}


// ----- CloudReady04.gs -----
// Run only from the Apps Script editor. No new public RPC.
function purInstallOwnerTest_(){
  const p=PropertiesService.getScriptProperties(), email=purSecEmail_(Session.getActiveUser()?.getEmail());
  if(!/^[^\s@]+@gmail\.com$/.test(email)||email!==purSecEmail_(Session.getEffectiveUser()?.getEmail()))purForbidden_();
  cr02Lock_(()=>{
    const current=p.getProperty('CR04_OWNER_ONLY'), install=p.getProperty('CR02_INSTALL_OWNER');
    if((current&&current!==email)||(install&&install!==email)||Object.keys(purSecUsers_(p)).some(x=>x!==email)||p.getProperty('PUR_PROD_SHEET_ID')||p.getProperty('PUR_PROD_ROOT_ID'))purForbidden_();
    if(!current&&['ENVIRONMENT','PUR_TEST_BINDING','CR02_STATE','TEST_USERS'].some(k=>p.getProperty(k)!==null))purForbidden_();
    p.setProperties({CR04_OWNER_ONLY:email,CR02_INSTALL_OWNER:email});
  });
  const status=cloudReadyInstallTest_();
  p.setProperty('PUR_ENABLE_TEST_PROBE',status.environmentId);
  console.log(JSON.stringify(status));
  return status;
}

// Optional: exercise P6 on this disposable, synthetic TEST. Returns IDs, not contents.
function purOwnerBackupSmoke_(){
  const p=PropertiesService.getScriptProperties(), ctx=purP3Context_();
  if(ctx.actor.cr02Access!=='owner'||!p.getProperty('CR04_OWNER_ONLY'))purForbidden_();
  const b=rpc({operation:'createBackup',input:{environmentId:ctx.actor.environmentId},requestId:Utilities.getUuid().toLowerCase()});
  if(!b.ok)return b;
  const c=rpc({operation:'restoreToCopy',input:{backupId:b.data.backupId,manifestSha256:b.data.manifestSha256},requestId:Utilities.getUuid().toLowerCase()});
  return {ok:c.ok,backup:b.data,copy:c.ok?c.data:undefined,error:c.ok?undefined:c.error};
}


// ----- Code.gs -----

function purProbeContext_(){
  const ctx=purP3Context_();
  if(PropertiesService.getScriptProperties().getProperty('PUR_ENABLE_TEST_PROBE')!==ctx.actor.environmentId)purForbidden_('Testovací stránka není povolena.');
  return ctx;
}
function purM7Perf02Parts_(html) {
  const open = '<script>/*! pdfmake';
  const close = '</script>';
  const fontOpen = '<script>var vfs = {';
  const start = html.indexOf(open);
  const end = html.indexOf(close, start);
  const fontStart = html.indexOf(fontOpen, end + close.length);
  const fontEnd = html.indexOf(close, fontStart);
  if (start < 0 || end < 0 || fontStart < 0 || fontEnd < 0 ||
      html.slice(end + close.length, fontStart).trim() ||
      html.indexOf(open, start + open.length) !== -1 ||
      html.indexOf(fontOpen, fontStart + fontOpen.length) !== -1 ||
      !html.includes('<script id="purPerf02Pdf">')) {
    throw Error('Nesouhlasí instalační pár HTML a GS pro PDF.');
  }
  return {start, end, fontStart, fontEnd};
}
function purM7Perf05PdfSpec_(){
  return {digest:'cb68a59f946d2f0079889dc5386048f7a62e27203ea71868897f41378aab446a',length:1749977,chunk:24000};
}
function purM7Perf05PdfText_(text,spec){
  if(typeof text!=='string'||text.length!==spec.length||purShaBytes_(purBytes_(text))!==spec.digest) throw Error('PDF bundle integrity');
  const [engine,fonts]=JSON.parse(text);
  return {version:'M7-PERF-02',digest:spec.digest,engine,fonts};
}
function purM7Perf02Pdf() {
  try {
    const environment = purProbeContext_().actor.environmentId;
    if (!/^TEST-[a-z0-9-]{3,40}$/.test(environment) ||
        PropertiesService.getScriptProperties().getProperty('PUR_ENABLE_M7_TEST') !== environment) {
      throw Error('PDF není v tomto prostředí povoleno.');
    }
    const spec=purM7Perf05PdfSpec_();
    const keys=Array.from({length:Math.ceil(spec.length/spec.chunk)},(_,i)=>'pur-test-pdf:'+spec.digest+':'+i);
    let cache;
    try {
      cache=CacheService.getScriptCache();
      const segments=cache.getAll(keys);
      if(keys.every((k,i)=>typeof segments[k]==='string'&&segments[k].length===Math.min(spec.chunk,spec.length-i*spec.chunk)))
        return purM7Perf05PdfText_(keys.map(k=>segments[k]).join(''),spec);
    } catch (ignored) { /* Static cache is optional. */ }
    const html=HtmlService.createTemplateFromFile('PUR-M7-TEST').getRawContent();
    const p=purM7Perf02Parts_(html);
    const text=JSON.stringify([html.slice(p.start+8,p.end),html.slice(p.fontStart+8,p.fontEnd)]);
    const result=purM7Perf05PdfText_(text,spec);
    try {
      const entries=Object.fromEntries(keys.map((k,i)=>[k,text.slice(i*spec.chunk,(i+1)*spec.chunk)]));
      // Avoid splitting a UTF-16 surrogate pair across entries.
      if(Object.values(entries).every(piece=>!/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/.test(piece))) cache?.putAll(entries,1800);
    } catch (ignored) { /* Failure to populate does not block this response. */ }
    return result;
  } catch (error) {
    purSecAudit_('purM7Perf02Pdf', error.purCode);
    throw Error('PDF knihovna není v testu dostupná.');
  }
}
function doGet() {
  try {
    const ctx = purProbeContext_();
    const environment = ctx.actor.environmentId;
    const enabled = PropertiesService.getScriptProperties()
      .getProperty('PUR_ENABLE_M7_TEST') === environment;

    if (!enabled) {
      return HtmlService.createHtmlOutputFromFile('Probe');
    }

    if (!/^TEST-[a-z0-9-]{3,40}$/.test(environment)) {
      throw new Error('Neplatne TEST prostredi');
    }

    let html = HtmlService
      .createTemplateFromFile('PUR-M7-TEST')
      .getRawContent();

    const marker = '<?= purM7Config ?>';

    if (html.split(marker).length !== 2) {
      throw new Error('Chybi konfigurace PUR');
    }

    html = html.replace(marker, JSON.stringify({
      environmentId: environment
    }));

    const diagnostics = '<script id="purPerf0301">';
    if (html.split(diagnostics).length !== 2) throw Error('Nesouhlasí instalační pár PERF-03.01.');
    html = html.replace(diagnostics, '<script>window.PURPerf0301Test=true;</script>' + diagnostics);
    const pdfPin="const expected = '"+purM7Perf05PdfSpec_().digest+"';";
    if(html.split(pdfPin).length!==2) throw Error('Nesouhlasí instalační pár PERF-05.');
    const parts = purM7Perf02Parts_(html);
    html = html.slice(0, parts.start) + '<script>window.PURPerf02DeferredPdf=true;</script>' + html.slice(parts.fontEnd + 9);

    return HtmlService.createHtmlOutput(html)
      .setTitle('PUR M7 sloučený TEST');

  } catch(e) {
    if(console && typeof console.error==='function')console.error(String(e.message).slice(0,300));
    purSecAudit_('doGet', e.purCode);
    return HtmlService.createHtmlOutput(
      'Testovací stránka není dostupná.'
    );
  }
}
function probe(input){
  try{
    const {actor}=purProbeContext_();purKeys_(input,['fail','bytes']);
    purCheck_(typeof input.fail==='boolean'&&typeof input.bytes==='string'&&input.bytes.length<=4*Math.ceil(1024*1024/3));
    if(input.fail)purError_('RETRYABLE','Simulovaný výpadek.');
    purCheck_(/^[A-Za-z0-9+/]+={0,2}$/.test(input.bytes));
    const bytes=Utilities.base64Decode(input.bytes);
    purCheck_(bytes.length<=1024*1024&&bytes.length>=5&&Utilities.base64Encode(bytes)===input.bytes&&[37,80,68,70,45].every((x,i)=>(bytes[i]&255)===x));
    return {role:actor.role,bytes:input.bytes,size:bytes.length,sha256:purShaBytes_(bytes)};
  }catch(e){purSecAudit_('probe',e.purCode);throw Error(e.purCode||'VALIDATION');}
}


// ----- Documents.gs -----
// P4: PDF bytes are never regenerated or returned through a public Drive URL.
const PUR_DOC_FOLDERS=Object.freeze({OfferVersions:'offers',Jobs:'jobs',Messages:'mail',Drafts:'mail'});
const PUR_PDF_LIMIT=4*1024*1024;
const PUR_DOC_TYPES=Object.freeze({'application/pdf':{ext:'pdf',min:5},'image/png':{ext:'png',min:45},'image/jpeg':{ext:'jpg',min:12},'image/webp':{ext:'webp',min:20},'application/vnd.openxmlformats-officedocument.wordprocessingml.document':{ext:'docx',min:22},'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet':{ext:'xlsx',min:22},'application/vnd.openxmlformats-officedocument.presentationml.presentation':{ext:'pptx',min:22}});
const PUR_DOC_KINDS=Object.freeze({OfferVersions:['offer'],Jobs:['contract','draft','protocol','job','offer','photo','signature'],Messages:['attachment'],Drafts:['attachment']});
function purOfficeMime_(mime){return typeof mime==='string'&&['docx','xlsx','pptx'].includes(PUR_DOC_TYPES[mime]?.ext);}
// Bounded structural ZIP inspection without inflating untrusted data.
function purOfficeZip_(b,mime){
 const u=i=>b[i]&255, w=i=>u(i)+256*u(i+1), d=i=>w(i)+65536*w(i+2);
 const n=b.length; if(n<22||d(0)!==0x04034b50)return false;
 let e=n-22; while(e>=Math.max(0,n-65557)&&(d(e)!==0x06054b50||e+22+w(e+20)!==n))e--;
 if(e<Math.max(0,n-65557)||w(e+4)||w(e+6)||w(e+8)!==w(e+10))return false;
 const count=w(e+10), start=d(e+16); if(!count||count>1000||start+d(e+12)!==e)return false;
 const names=new Set(), spans=[];let p=start,total=0;
 for(let i=0;i<count;i++){
  if(p+46>e||d(p)!==0x02014b50)return false;
  const flags=w(p+8), method=w(p+10), packed=d(p+20), size=d(p+24), len=w(p+28), off=d(p+42), next=p+46+len+w(p+30)+w(p+32);
  if(!len||len>512||next>e||w(p+34)||(flags&~0x0806)||![0,8].includes(method)||size>8*1024*1024||packed>n||(!packed&&size)|| (method===0&&packed!==size))return false;
  total+=size;if(total>32*1024*1024)return false;
  const name=String.fromCharCode(...Array.from({length:len},(_,j)=>u(p+46+j)));
  if(!/^[A-Za-z0-9_./%\-\[\] ]+$/.test(name)||name.startsWith('/')||name.split('/').some(x=>x==='..'||x==='.')||names.has(name)||/vbaProject|activeX|embeddings|externalLinks|macrosheets/i.test(name))return false;
  if(off+30>start||d(off)!==0x04034b50||w(off+6)!==flags||w(off+8)!==method||d(off+14)!==d(p+16)||d(off+18)!==packed||d(off+22)!==size||w(off+26)!==len)return false;
  const data=off+30+len+w(off+28);if(data+packed>start||Array.from({length:len},(_,j)=>u(off+30+j)===u(p+46+j)).some(x=>!x))return false;
  spans.push([off,data+packed]);names.add(name);p=next;
 }
 spans.sort((a,b)=>a[0]-b[0]);if(spans[0][0]!==0||spans.some((s,i)=>i&&s[0]<spans[i-1][1]))return false;
 const main={docx:'word/document.xml',xlsx:'xl/workbook.xml',pptx:'ppt/presentation.xml'}[PUR_DOC_TYPES[mime]?.ext];
 return p===e&&names.has('[Content_Types].xml')&&names.has('_rels/.rels')&&names.has(main)&&['word/document.xml','xl/workbook.xml','ppt/presentation.xml'].filter(x=>names.has(x)).length===1;
}
function purDocMeta_(row){
  const type=Object.hasOwn(PUR_DOC_TYPES,row.mime)?PUR_DOC_TYPES[row.mime]:null;
  return Boolean(type&&Object.hasOwn(PUR_DOC_KINDS,row.ownerType)&&PUR_DOC_KINDS[row.ownerType].includes(row.kind)&&
    (row.kind==='photo'?['image/png','image/jpeg','image/webp'].includes(row.mime):row.kind==='signature'?row.mime==='image/png':row.mime==='application/pdf'||(['Messages','Drafts'].includes(row.ownerType)&&row.kind==='attachment'&&purOfficeMime_(row.mime)))&&
    Number.isSafeInteger(row.size)&&row.size>=type.min&&row.size<=PUR_PDF_LIMIT&&typeof row.sha256==='string'&&/^[0-9a-f]{64}$/.test(row.sha256));
}
function purWebpContainer_(bytes){
  const u=i=>bytes[i]&255;
  const tag=(i)=>String.fromCharCode(u(i),u(i+1),u(i+2),u(i+3));
  const size=i=>u(i)+256*u(i+1)+65536*u(i+2)+16777216*u(i+3);
  if(bytes.length<20||tag(0)!=='RIFF'||tag(8)!=='WEBP'||size(4)!==bytes.length-8)return false;
  let image=false, first=true, extended=false, p=12;
  while(p<bytes.length){
    if(p+8>bytes.length)return false;
    const t=tag(p), n=size(p+4), end=p+8+n, next=end+(n%2);
    if(next>bytes.length|| (n%2&&u(end)!==0))return false;
    if(first&&!['VP8 ','VP8L','VP8X'].includes(t))return false;
    if(t==='VP8X'){if(!first||n!==10||(u(p+8)&2))return false;extended=true;}
    if(t==='ANIM'||t==='ANMF')return false;
    if(t==='VP8 '||t==='VP8L'){
      if(image||(!first&&!extended))return false;
      if(t==='VP8 '&&(n<10||(u(p+8)&1)||u(p+11)!==157||u(p+12)!==1||u(p+13)!==42))return false;
      if(t==='VP8L'&&(n<5||u(p+8)!==47||(u(p+12)&224)))return false;
      image=true;
    }
    first=false;p=next;
  }
  return image&&p===bytes.length;
}
function purDocBytes_(bytes,row){
  purCheck_(purDocMeta_(row),'Nepovolená kombinace typu, účelu nebo velikosti dokumentu.');
  if(bytes.length!==row.size||purShaBytes_(bytes)!==row.sha256)purError_('HASH_MISMATCH','Velikost nebo SHA-256 dokumentu nesouhlasí.');
  const at=(off,seq)=>seq.every((v,i)=>(bytes[off+i]&255)===v);
  const valid=row.mime==='application/pdf'?at(0,[37,80,68,70,45]):row.mime==='image/png'?
    at(0,[137,80,78,71,13,10,26,10,0,0,0,13,73,72,68,82])&&at(bytes.length-12,[0,0,0,0,73,69,78,68,174,66,96,130]):
    row.mime==='image/webp'?purWebpContainer_(bytes):purOfficeMime_(row.mime)?purOfficeZip_(bytes,row.mime):at(0,[255,216,255])&&at(bytes.length-2,[255,217]);
  purCheck_(valid,'Bajty neodpovídají deklarovanému formátu dokumentu.');
  return bytes;
}
function purDocDrive_(ctx){
  const cache=new Map();
  function privateOwner(id){
    const info=Drive.Files.get(id,{fields:'id,ownedByMe,trashed,parents,mimeType,size'});
    const perms=Drive.Permissions.list(id,{pageSize:100,fields:'nextPageToken,permissions(type,role,deleted)'});
    if(info.ownedByMe!==true||info.trashed!==false||perms.nextPageToken||perms.permissions?.length!==1||perms.permissions[0].type!=='user'||perms.permissions[0].role!=='owner'||perms.permissions[0].deleted)
      purError_('FORBIDDEN','Úložiště dokumentů není soukromé a pod správou testovacího účtu.');
    return info;
  }
  const under=(info,id)=>info.parents?.length===1&&info.parents[0]===id;
  function folder(name){
    if(cache.has(name))return cache.get(name);
    const root=DriveApp.getFolderById(ctx.rootId), mime='application/vnd.google-apps.folder';
    if(!cache.has('_root')){
      const info=privateOwner(ctx.rootId);
      if(root.getName()!=='PUR-'+ctx.actor.environmentId||info.mimeType!==mime||!under(info,DriveApp.getRootFolder().getId()))purError_('FORBIDDEN','Složka TEST musí být přímo v soukromém Mém disku.');
      cache.set('_root',root);
    }
    const it=root.getFoldersByName(name);if(!it.hasNext())purError_('VALIDATION','Nejdříve inicializujte složky P2.');
    const f=it.next(), id=f.getId();
    if(it.hasNext())purError_('VALIDATION','Složka dokumentů je duplicitní.');
    const info=privateOwner(id);if(info.mimeType!==mime||!under(info,ctx.rootId))purError_('FORBIDDEN','Složka není uvnitř soukromého TEST.');
    cache.set(name,f);return f;
  }
  function check(row, allowed){
    const paths=allowed.map(folder), info=privateOwner(row.driveFileId);
    if(!paths.some(f=>under(info,f.getId())))purError_('FORBIDDEN','Soubor není na očekávaném místě v TEST.');
    if(info.mimeType!==row.mime||Number(info.size)!==row.size)purError_('HASH_MISMATCH','Typ nebo velikost uloženého souboru nesouhlasí.');
    const file=DriveApp.getFileById(row.driveFileId);
    return {file,bytes:purDocBytes_(file.getBlob().getBytes(),row),parent:info.parents[0]};
  }
  return {
    prepare(){folder('staging'); const id=Drive.Files.generateIds({count:1,space:'drive',type:'files'}).ids?.[0];if(!purId_(id))throw Error('Missing Drive ID');return id;},
    stage(row,bytes){
      const dest=folder('staging');
      // Replay against the preallocated ID even if the first create result was lost.
      let failure;
      try{const name='PUR-'+encodeURIComponent(row.id)+'.'+PUR_DOC_TYPES[row.mime].ext;purPrivateCreate_({id:row.driveFileId,name,mimeType:row.mime,parents:[dest.getId()]},dest.getId(),Utilities.newBlob(bytes,row.mime,name));}
      catch(error){failure=error;}
      try{return check(row,['staging']);}catch(error){if(error.purCode)throw error;throw failure||error;}
    },
    commit(row){const target=PUR_DOC_FOLDERS[row.ownerType], folderObj=folder(target);const current=check(row,['staging',target]);if(current.parent!==folderObj.getId())current.file.moveTo(folderObj);return check(row,[target]);},
    verify(row){return check(row,row.status==='committed'?[PUR_DOC_FOLDERS[row.ownerType]]:['staging',PUR_DOC_FOLDERS[row.ownerType]]);},
    read(row){return check(row,[PUR_DOC_FOLDERS[row.ownerType]]).bytes;}
  };
}
function purDocumentRpc_(store,drive,actor,req){
  purKeys_(req,['operation','input','requestId']);
  if(!['admin','office'].includes(actor.role))purError_('FORBIDDEN','Dokumenty nejsou pro vaši roli dostupné.');
  const a=req.input,op=req.operation;
  purKeys_(a,op==='stageDocument'?['documentId','ownerType','ownerId','kind','mime','size','sha256','bytes']:op==='commitDocument'?['documentId','expectedRevision']:['documentId']);
  purCheck_(purId_(a.documentId));
  const found=store.read('Documents').find(r=>r.id===a.documentId);
  function owner(row,required){
    if(!Object.hasOwn(PUR_DOC_FOLDERS,row.ownerType))purError_('NOT_FOUND','Dokument není dostupný.');
    const value=store.read(row.ownerType).find(r=>r.id===row.ownerId);
    if(!value&&!required)return null; // allow an upload before a business record exists
    if(!value||value.deleted)purError_('NOT_FOUND','Vlastník dokumentu není dostupný.');
    return value;
  }
  if(op==='getDocument'){
    if(found?.status!=='committed')purError_('NOT_FOUND','Dokument není dostupný.');
    const parent=owner(found,true), item=store.output(found.ownerType,parent);
    if(found.ownerType==='Drafts'&&item.payload?.purMailDraft===true&&!purMailLinksValid_(item,id=>store.read('Documents').find(r=>r.id===id)))purError_('NOT_FOUND','Chybná metadata příloh konceptu.');
     if(found.ownerType==='Drafts'&&item.payload?.mailDeleted)purError_('NOT_FOUND','Koncept byl odstraněn.');
    const linked=found.ownerType==='OfferVersions'?item.pdfDocumentId===found.id&&item.sha256===found.sha256:
      found.ownerType==='Messages'?item.documentIds?.includes(found.id):Array.isArray(item.payload?.documents)&&item.payload.documents.some(e=>e?.id===found.id);
    if(!linked)purError_('NOT_FOUND','Dokument není potvrzen ve vlastníkovi.');
    return {mime:found.mime,size:found.size,sha256:found.sha256,bytes:Utilities.base64Encode(drive.read(found))};
  }
  const requestId=req.requestId;
  purCheck_(typeof requestId==='string'&&/^(?:[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}|[0-9a-f]{64})$/.test(requestId));
  let decoded, identity, intended;
  if(op==='stageDocument'){
    purCheck_(Object.hasOwn(PUR_DOC_FOLDERS,a.ownerType)&&purId_(a.ownerId));
    const kind=a.kind??PUR_DOC_KINDS[a.ownerType][0];
    intended={id:a.documentId,ownerType:a.ownerType,ownerId:a.ownerId,kind,mime:a.mime,size:a.size,sha256:a.sha256};
    purCheck_(purDocMeta_(intended),'Podporujeme PDF, fotografie JPEG/PNG/WebP, obrazové podpisy PNG a kancelářské přílohy zpráv DOCX/XLSX/PPTX do 4 MiB.');
    purCheck_(typeof a.bytes==='string'&&a.bytes.length===4*Math.ceil(a.size/3)&&/^[A-Za-z0-9+/]+={0,2}$/.test(a.bytes),'Neplatný Base64 přenos.');
    decoded=Utilities.base64Decode(a.bytes);purCheck_(Utilities.base64Encode(decoded)===a.bytes,'Neplatný Base64 přenos.');purDocBytes_(decoded,intended);
    identity=intended;
  }else{
    purCheck_(op==='commitDocument'&&Number.isSafeInteger(a.expectedRevision)&&a.expectedRevision===1,'Potvrzení vyžaduje revizi 1.');
    identity=a;
  }
  const hash=store.sha(purCanonical_(identity));
  const prior=store.read('Requests').find(r=>r.requestId===requestId);
  if(prior){if(prior.actorId!==actor.id||prior.operation!==op||prior.payloadHash!==hash)purError_('IDEMPOTENCY_MISMATCH','Identifikátor požadavku má jiný obsah nebo uživatele.');return prior.result;}
  const now=store.now();let row=found,result, changed=false;
  if(op==='stageDocument'){
    const parent=owner(intended,false);
    if(parent&&intended.ownerType==='OfferVersions'&&(parent.pdfDocumentId!==intended.id||parent.sha256!==intended.sha256))purError_('CONFLICT','Vydaná verze již má jiné PDF.');
    if(row&&!Object.keys(intended).every(k=>intended[k]===row[k]))purError_('CONFLICT','Dokument s tímto ID má jiný obsah nebo vlastníka.');
    if(!row){
      row={...intended,driveFileId:drive.prepare(),status:'uploading',createdAt:now};
      // Journal the canonical metadata and Drive ID before touching binary storage.
      store.commit([{entity:'Documents',row}],[],null);
    }
    if(row.status==='uploading'){drive.stage(row,decoded);row={...row,status:'staged'};changed=true;}
    else if(['staged','committed'].includes(row.status))drive.verify(row);
    else purError_('CONFLICT','Dokument nelze připravit.');
    result={documentId:row.id,status:row.status,revision:row.status==='committed'?2:1};
  }else{
    if(!row||!['staged','committed'].includes(row.status))purError_('NOT_FOUND','Nejdříve dokončete nahrání souboru.');
    owner(row,false);
    if(row.status==='staged'){drive.commit(row);row={...row,status:'committed'};changed=true;}
    else drive.verify(row);
    result={documentId:row.id,sha256:row.sha256,status:'committed',revision:2};
  }
  const event={id:requestId+':0',entityId:row.id,actorId:actor.id,eventType:'Documents:'+op,timestamp:now,requestId};
  store.commit(changed?[{entity:'Documents',row}]:[],changed?[event]:[],{requestId,actorId:actor.id,operation:op,payloadHash:hash,result,status:'committed',createdAt:now});
  return result;
}


// ----- Repository.gs -----
// P3 domain logic. No Google services in this module.
const PUR_EDIT = Object.freeze({Customers:[], Threads:['customerId'], Messages:['threadId','direction','documentIds'], Drafts:['customerId','seriesId','sourceMessageId'], OfferSeries:['customerId','number','threadId'], OfferVersions:['seriesId','versionNo','baseVersionId','immutableSnapshot','pdfDocumentId','sha256','issuedAt'], Jobs:['acceptedVersionId','customerId','number'], Visits:['jobId','assignedUserId','startAt','endAt'], Settings:[]});
const PUR_FK = Object.freeze({Threads:{customerId:'Customers'}, Messages:{threadId:'Threads'}, Drafts:{customerId:'Customers',seriesId:'OfferSeries',sourceMessageId:'Messages'}, OfferSeries:{customerId:'Customers',threadId:'Threads'}, OfferVersions:{seriesId:'OfferSeries',baseVersionId:'OfferVersions',pdfDocumentId:'Documents'}, Jobs:{acceptedVersionId:'OfferVersions',customerId:'Customers'}, Visits:{jobId:'Jobs',assignedUserId:'Users'}});
const PUR_REQUIRED = Object.freeze({Messages:['threadId'],OfferSeries:['customerId'],OfferVersions:['seriesId','pdfDocumentId'],Jobs:['acceptedVersionId','customerId'],Visits:['jobId','assignedUserId']});
function purError_(code,message){throw Object.assign(new Error(message),{purCode:code});}
function purCheck_(ok,message='Neplatná data požadavku.'){if(!ok)purError_('VALIDATION',message);}
function purObject_(v){return v!==null && typeof v==='object' && !Array.isArray(v);}
function purKeys_(v,keys){purCheck_(purObject_(v)&&Object.keys(v).every(k=>keys.includes(k)));}
function purId_(id){return typeof id==='string'&&/^[A-Za-z0-9_-][A-Za-z0-9_:-]{0,179}$/.test(id);}
function purTime_(v){return typeof v==='string'&&/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(v)&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString()===v;}
function purNumber_(v){purCheck_(typeof v==='string'&&v.trim().length>0&&v.length<=120&&!/[\u0000-\u001f\u007f]/.test(v),'Neplatné číslo.');return v.trim();}
function purCanonicalNumber_(v){return v.trim().toUpperCase().replace(/^N0+(?=\d+$)/,'N');}
function purCanonical_(v,depth=0){
  purCheck_(depth<=40,'Data jsou příliš hluboká.');
  if(v===null||typeof v==='string'||typeof v==='boolean'||typeof v==='number'&&Number.isFinite(v))return JSON.stringify(v);
  if(Array.isArray(v))return '['+v.map(x=>purCanonical_(x,depth+1)).join(',')+']';
  purCheck_(purObject_(v));
  return '{'+Object.keys(v).sort().map(k=>JSON.stringify(k)+':'+purCanonical_(v[k],depth+1)).join(',')+'}';
}
function purCustomerIdentity_(p){
  const ico=String(p?.ico||'').replace(/\s/g,'');
  const email=String(p?.email||'').trim().toLowerCase();
  return {ico:/^\d{8}$/.test(ico)?ico:'',email:/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)?email:''};
}
function purCustomerDuplicate_(a,b){
  const x=purCustomerIdentity_(a),y=purCustomerIdentity_(b);
  if(x.ico&&x.ico===y.ico)return 'IČO';
  if(x.email&&x.email===y.email&&(!x.ico||!y.ico))return 'e-mail';
  return null;
}
function purUniqueBusinessKeys_(rows,key,label){
  const seen=new Set();for(const row of rows){const value=key(row);if(value==null||value==='')continue;if(seen.has(value))purError_('CONFLICT',label+' již existuje.');seen.add(value);}
}
function purJobBusinessKeys_(rows,payloadOf){
  purUniqueBusinessKeys_(rows,r=>purCanonicalNumber_(r.number),'Číslo zakázky');
  purUniqueBusinessKeys_(rows,r=>{const n=payloadOf(r)?.form?.no;return typeof n==='string'&&n.trim()?purCanonicalNumber_(n):null;},'Číslo smlouvy');
}
function purJobLinkConsistency_(row,payload){
  if(!payload||typeof payload!=='object')return false;
  return (!payload.id||payload.id===row.id)&&(!payload.reference||payload.reference===row.number)&&
    (!payload.archiveId||payload.archiveId===row.acceptedVersionId)&&
    (!payload.s?.offerVersion?.archiveId||payload.s.offerVersion.archiveId===row.acceptedVersionId);
}
function purDraftLinkConsistency_(row,get){
  const series=row.seriesId?get('OfferSeries',row.seriesId):null;
  const message=row.sourceMessageId?get('Messages',row.sourceMessageId):null;
  const thread=message?get('Threads',message.threadId):null;
  const ids=[row.customerId,series?.customerId,thread?.customerId].filter(Boolean);
  return new Set(ids).size<=1;
}
function purDispatch_(store,actor,req){
  purKeys_(req,['operation','input','requestId']); const op=req.operation,a=req.input===undefined?{}:req.input;
  if(op==='getSession'){purKeys_(a,[]);return {userId:actor.id,role:actor.role,environmentId:actor.environmentId};}
  if(!['admin','office'].includes(actor.role))purError_('FORBIDDEN','Datová vrstva P3 není dostupná této roli.');
  const entity=e=>purCheck_(Object.hasOwn(PUR_EDIT,e),'Nepovolená entita.');
  const tables={};
  const table=e=>{
    if(tables[e])return tables[e];
    const rows=new Map();for(const r of store.read(e)){
      const key=r.id??r.userId??r.requestId;
      if(!purId_(key)||rows.has(key))purError_('DATA_INTEGRITY','Neplatný nebo duplicitní identifikátor v evidenci '+e+'.');
      rows.set(key,r);
    }
    return tables[e]=rows;
  };
  const get=(e,id)=>table(e).get(id);
  const live=r=>Boolean(r&&!r.deleted);
  if(op==='getRecord'){
    purKeys_(a,['entity','id']);entity(a.entity);purCheck_(purId_(a.id));const r=get(a.entity,a.id);
    if(!live(r))purError_('NOT_FOUND','Záznam nebyl nalezen.');return {record:store.output(a.entity,r)};
  }
  if(op==='listChanges'){
    purKeys_(a,['entity','cursor','limit']);entity(a.entity);const limit=a.limit??100;purCheck_(Number.isInteger(limit)&&limit>=1&&limit<=100);
    const prefix='p3:'+actor.environmentId+':'+a.entity+':';let after='';
    if(a.cursor!=null){purCheck_(typeof a.cursor==='string'&&a.cursor.startsWith(prefix));after=a.cursor.slice(prefix.length);purCheck_(purId_(after));}
    const rows=[...table(a.entity).values()].sort((x,y)=>x.id<y.id?-1:x.id>y.id?1:0).filter(r=>r.id>after);
    let size=0;const records=[];
    for(const r of rows.slice(0,limit)) {const item=store.output(a.entity,r);size+=JSON.stringify(item).length;if(records.length&&size>4000000)break;records.push(item);}
    return {records,nextCursor:rows.length>records.length?prefix+records.at(-1).id:null};
  }
  purCheck_(['saveBatch','reserveOfferNumber'].includes(op),'Nepovolená operace.');
  const requestId=req.requestId;
  purCheck_(typeof requestId==='string'&&/^(?:[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}|[0-9a-f]{64})$/.test(requestId));
  const text=purCanonical_(a);purCheck_(store.byteLength(text)<=8*1024*1024,'Dávka překročila limit 8 MiB.');
  const hash=store.sha(text),prev=get('Requests',requestId);
  if(prev){
    if(prev.actorId!==actor.id||prev.operation!==op||prev.payloadHash!==hash)purError_('IDEMPOTENCY_MISMATCH','Identifikátor požadavku má jiný obsah nebo uživatele.');
    return prev.result;
  }
  const now=store.now(), changes=[];
  const customerIdentityChanges=new Set();
  function set(e,row){table(e).set(row.id,row);changes.push({entity:e,row});}
  let result;
  if(op==='reserveOfferNumber'){
    purKeys_(a,['seriesId','preferredNumber']);purCheck_(purId_(a.seriesId));
    const preferred=a.preferredNumber==null?null:purNumber_(a.preferredNumber),old=get('OfferSeries',a.seriesId);
    purUniqueBusinessKeys_([...table('OfferSeries').values()],r=>purCanonicalNumber_(r.number),'Číslo nabídky');
     const used=new Map([...table('OfferSeries').values()].map(r=>[purCanonicalNumber_(r.number),r.id]));
    if(old&&preferred&&purCanonicalNumber_(old.number)!==purCanonicalNumber_(preferred))purError_('CONFLICT','Řada již má jiné číslo.');
    let number=old?.number??preferred;
    if(!number){let top=0;for(const key of used.keys())if(/^N\d+$/.test(key)){const n=Number(key.slice(1));purCheck_(Number.isSafeInteger(n),'Číselná řada je mimo rozsah.');top=Math.max(top,n);}purCheck_(top<Number.MAX_SAFE_INTEGER);number='N'+(top+1);}
    if(used.has(purCanonicalNumber_(number))&&used.get(purCanonicalNumber_(number))!==a.seriesId)purError_('CONFLICT','Číslo patří jiné řadě.');
    if(!old)set('OfferSeries',{id:a.seriesId,customerId:null,threadId:null,number,revision:1,updatedAt:now});
    result={seriesId:a.seriesId,number};
  }else{
    purKeys_(a,['changes']);purCheck_(Array.isArray(a.changes)&&a.changes.length>0&&a.changes.length<=250);
    const seen=new Set();
    for(const c of a.changes){
      purKeys_(c,['entity','id','expectedRevision','payload']);const e=c.entity;entity(e);purCheck_(purId_(c.id)&&Number.isSafeInteger(c.expectedRevision)&&c.expectedRevision>=0&&c.expectedRevision<Number.MAX_SAFE_INTEGER);
      const key=e+':'+c.id;purCheck_(!seen.has(key),'Dávka má duplicitní záznam.');seen.add(key);
      const old=get(e,c.id), revision=old?(old.revision??1):0;
      if(e==='Drafts'&&old){const prior=typeof old.payload==='string'?store.output(e,old):old;if(prior.payload?.mailDeleted)purError_('CONFLICT','Koncept byl odstraněn.');}
       if(revision!==c.expectedRevision||old?.deleted)purError_('CONFLICT','Záznam se změnil nebo byl odstraněn.');
      if((e==='OfferVersions'&&old)|| (c.payload===null&&(!old||!['Customers','Threads','Messages','Drafts','Visits','Settings'].includes(e))))purError_('CONFLICT','Tuto operaci na záznamu nelze provést.');
      if(e==='Settings'&&actor.role!=='admin')purError_('FORBIDDEN','Společné nastavení upravuje správce.');
      if(c.payload===null){set(e,{...old,revision:revision+1,updatedAt:now,deleted:true,payload:null});continue;}
      const idx=PUR_EDIT[e];const hasPayload=!['OfferSeries','OfferVersions'].includes(e);
      purKeys_(c.payload,hasPayload?[...idx,'payload']:idx);
      const r={id:c.id};
      for(const k of idx)r[k]=c.payload[k]??null;
      if(hasPayload){purCheck_(purObject_(c.payload.payload));r.payload=c.payload.payload;}
      if(e!=='OfferVersions'){r.revision=revision+1;r.updatedAt=now;}
      for(const k of PUR_REQUIRED[e]||[])purCheck_(purId_(r[k]),'Chybí povinná vazba.');
      if(e==='Messages'){purCheck_(['in','out'].includes(r.direction));r.documentIds=r.documentIds??[];purCheck_(Array.isArray(r.documentIds)&&r.documentIds.every(purId_)&&new Set(r.documentIds).size===r.documentIds.length);}
      if(e==='OfferSeries'||e==='Jobs')r.number=purNumber_(r.number);
      if(e==='OfferSeries'&&old)purCheck_(old.number===r.number&&(!old.customerId||old.customerId===r.customerId)&&(!old.threadId||old.threadId===r.threadId),'Číslo a potvrzené vazby řady nelze změnit.');
      if(e==='Jobs'&&old)purCheck_(old.acceptedVersionId===r.acceptedVersionId&&old.customerId===r.customerId&&old.number===r.number,'Přijatou verzi, číslo a zákazníka nelze změnit.');
      if(e==='OfferVersions')purCheck_(Number.isSafeInteger(r.versionNo)&&r.versionNo>0&&purTime_(r.issuedAt)&&purObject_(r.immutableSnapshot)&&typeof r.sha256==='string'&&/^[a-f0-9]{64}$/.test(r.sha256));
      if(e==='Visits')purCheck_(purTime_(r.startAt)&&purTime_(r.endAt)&&r.startAt<r.endAt,'Neplatný termín návštěvy.');
      if(e==='Customers'){const before=old?store.output(e,old).payload:null;if(!old||JSON.stringify(purCustomerIdentity_(before))!==JSON.stringify(purCustomerIdentity_(r.payload)))customerIdentityChanges.add(r.id);}
      set(e,r);
    }
    for(const id of customerIdentityChanges){const row=get('Customers',id);if(!live(row))continue;for(const other of table('Customers').values()){if(other.id===id||!live(other))continue;const p=typeof other.payload==='string'?store.output('Customers',other).payload:other.payload;const reason=purCustomerDuplicate_(row.payload,p);if(reason)purError_('CONFLICT','Možná duplicita zákazníka: shodné '+reason+'. Otevřete existující kartu.');}}
    // Validate final graph, including reverse links on delete; batch order is irrelevant.
    // Every graph source is required; optional targets stay lazy.
    store.prime?.(Object.keys(PUR_FK));
    for(const [e,links] of Object.entries(PUR_FK))for(const r of table(e).values())if(live(r)){
      for(const [k,target] of Object.entries(links))if(r[k]!=null){purCheck_(purId_(r[k])&&live(get(target,r[k])),'Vazba odkazuje na neexistující záznam.');}
      const series=e==='OfferVersions'?get('OfferSeries',r.seriesId):null;
      if(e==='OfferSeries'&&r.threadId)purCheck_(get('Threads',r.threadId)?.customerId===r.customerId,'Vlákno patří jinému zákazníkovi.');
      if(e==='Drafts')purCheck_(purDraftLinkConsistency_(r,get),'Koncept, nabídka a zdrojová zpráva patří různým zákazníkům.');
      if(e==='OfferVersions'){
        const base=r.baseVersionId&&get('OfferVersions',r.baseVersionId),pdf=get('Documents',r.pdfDocumentId);
        purCheck_(series?.customerId&&(!base||base.seriesId===r.seriesId&&base.versionNo<r.versionNo)&&pdf?.status==='committed'&&pdf.ownerType==='OfferVersions'&&pdf.ownerId===r.id&&pdf.mime==='application/pdf'&&pdf.sha256===r.sha256,'Vydaná verze vyžaduje správný potvrzený PDF dokument.');
      }
      if(e==='Jobs'){
        purCheck_(get('OfferSeries',get('OfferVersions',r.acceptedVersionId)?.seriesId)?.customerId===r.customerId,'Zakázka nepatří zákazníkovi nabídky.');
        const row=typeof r.payload==='string'?store.output(e,r).payload:r.payload;
         purCheck_(purJobLinkConsistency_(r,row),'Vnitřní údaje zakázky odporují evidované zakázce nebo přijaté nabídce.');
        if(row?.documents!=null)purCheck_(Array.isArray(row.documents)&&new Set(row.documents.map(d=>d?.id)).size===row.documents.length&&row.documents.every(d=>purId_(d?.id)&&get('Documents',d.id)?.status==='committed'&&get('Documents',d.id)?.ownerId===r.id&&get('Documents',d.id)?.ownerType==='Jobs'&&(get('Documents',d.id)?.kind!=='offer'||get('Documents',d.id)?.sha256===get('OfferVersions',r.acceptedVersionId)?.sha256)),'Příloha zakázky není potvrzená.');
      }
      if(e==='Visits'){const assignee=get('Users',r.assignedUserId);purCheck_(assignee?.active===true&&assignee.role==='applicator'&&assignee.verifiedIdentity===r.assignedUserId&&/^test-[0-9a-f]{64}$/.test(r.assignedUserId),'Přiřazený účet aplikátora není aktivní v TEST.');}
      if(e==='Drafts'){const item=typeof r.payload==='string'?store.output(e,r):r;if(item.payload?.purMailDraft===true)purCheck_(purMailLinksValid_(item,id=>get('Documents',id)),'Chybná metadata příloh konceptu.');}
      if(e==='Messages')for(const id of r.documentIds||[]){const doc=get('Documents',id);purCheck_(doc?.status==='committed'&&((doc.ownerType==='Messages'&&doc.ownerId===r.id)||(doc.ownerType==='OfferVersions'&&get('OfferSeries',get('OfferVersions',doc.ownerId)?.seriesId)?.threadId===r.threadId)),'Příloha není potvrzená nebo nepatří vláknu.');}
    }
    for(const [e,key] of [['OfferSeries',r=>purCanonicalNumber_(r.number)],['OfferVersions',r=>JSON.stringify([r.seriesId,r.versionNo])],['Jobs',r=>r.acceptedVersionId]]){
      const unique=new Set();for(const r of table(e).values())if(live(r)){const k=key(r);if(unique.has(k))purError_('CONFLICT','Obchodní klíč už existuje.');unique.add(k);}
    }
    purJobBusinessKeys_([...table('Jobs').values()].filter(live),r=>typeof r.payload==='string'?store.output('Jobs',r).payload:r.payload);
    result={records:changes.map(({entity,row})=>({entity,id:row.id,revision:row.revision??1}))};
  }
  // Business writes, request receipt and audit land in the same Sheets batch.
  const events=changes.map(({entity,row},i)=>({id:requestId+':'+i,entityId:row.id,actorId:actor.id,eventType:entity+':'+(row.deleted?'delete':op),timestamp:now,requestId}));
  store.commit(changes,events,{requestId,actorId:actor.id,operation:op,payloadHash:hash,result,status:'committed',createdAt:now});
  return result;
}


// 06.06.01D: one read-only navigation batch, with the existing TEST lock and authorization.
function purNavValidate_(actor,req){
  if(!['admin','office'].includes(actor.role)||actor.cr02Access==='manager')purForbidden_();
  purCheck_(req.requestId===undefined);
  purKeys_(req.input,['entities']);
  const es=req.input.entities;
  purCheck_(Array.isArray(es)&&es.length>=1&&es.length<=3&&new Set(es).size===es.length&&es.every(e=>['Customers','Threads','Messages'].includes(e)));
  for(const entity of es)purSecAuthorize_(actor,{operation:'listChanges',input:{entity,cursor:null,limit:100}});
}
function purNavRead_(store,actor,req){
  const es=req.input.entities;
  store.prime(es);
  const pages={};let size=0;
  for(const entity of es){
    const page=purDispatch_(store,actor,{operation:'listChanges',input:{entity,cursor:null,limit:100}});
    size+=JSON.stringify(page).length;
    if(size>4000000)purError_('NAVIGATION_TOO_LARGE','Výpis se načte po jednotlivých listech.');
    pages[entity]=page;
  }
  return {pages};
}
// ----- Rpc.gs -----
// TEST only; no anonymous endpoint or arbitrary-operation dispatch.
function rpc(req){
  let requestId=null,held=false,lock, operation;
  try{
    operation=req?.operation;
    let ctx=purP3Context_();
    if(typeof req?.requestId==='string'&&/^(?:[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}|[0-9a-f]{64})$/.test(req.requestId))requestId=req.requestId;
    if(req&&Object.hasOwn(req,'binding')){
      const binding=req.binding;
      if(!binding||binding.environmentId!==ctx.actor.environmentId||binding.userId!==ctx.actor.id||binding.role!==ctx.actor.role)
        purError_('FORBIDDEN','Identita nebo prostředí se změnily.');
      req={...req};delete req.binding;
    }
    purSecAuthorize_(ctx.actor,req);
    const navigation=operation==='listNavigation';
    if(navigation)purNavValidate_(ctx.actor,req);
    const backupOp=PUR_P6_OPS.includes(operation);
    let store=null, book;
    if(req?.operation!=='getSession'){
      lock=LockService.getScriptLock();held=lock.tryLock(10000);
      if(!held)purError_('RETRYABLE','Evidence právě zpracovává jiný požadavek.');
      if(ctx.actor.cr02Access){
        // A role can change while this RPC waits for the lock used by role updates.
        const current=purP3Context_();
        if(current.actor.id!==ctx.actor.id||current.actor.environmentId!==ctx.actor.environmentId||current.actor.role!==ctx.actor.role||current.actor.cr02Access!==ctx.actor.cr02Access)purForbidden_();
        ctx=current;purSecAuthorize_(ctx.actor,req);if(navigation)purNavValidate_(ctx.actor,req);
      }
      book=purSecBook_(ctx);
      store=purSheetsStore_(book,ctx.rootId);
    }
    const documentOp=['stageDocument','commitDocument','getDocument'].includes(req?.operation);
    const data=navigation?purNavRead_(store,ctx.actor,req):ctx.actor.role==='applicator'&&operation!=='getSession'?purSecAssigned_(store,ctx.actor,req):backupOp?purP6Run_(ctx.actor,req,purP6Google_(ctx,book)):documentOp?purDocumentRpc_(store,purDocDrive_(ctx),ctx.actor,req):purDispatch_(store,ctx.actor,req);
    return {ok:true,data,requestId,serverTime:new Date().toISOString()};
  }catch(error){
    purSecAudit_(operation,error.purCode);
    return {ok:false,error:{code:error.purCode||'RETRYABLE',message:error.purCode?error.message:'Evidence výsledek nepotvrdila. Zopakujte týž požadavek se stejným ID.',retryable:!error.purCode||error.purCode==='RETRYABLE'},requestId};
  }finally{if(held)lock.releaseLock();}
}


// ----- Schema.gs -----
// Generated from schema/schema.json: setup
const PUR_SETUP_SCHEMA = {
  "sheetNames": {
    "Meta": [
      "environmentId",
      "schemaVersion",
      "createdAt"
    ],
    "Users": [
      "userId",
      "verifiedIdentity",
      "role",
      "active"
    ],
    "Customers": [
      "id",
      "revision",
      "updatedAt",
      "payload"
    ],
    "Threads": [
      "id",
      "customerId",
      "revision",
      "updatedAt",
      "payload"
    ],
    "Messages": [
      "id",
      "threadId",
      "direction",
      "revision",
      "updatedAt",
      "payload",
      "documentIds"
    ],
    "Drafts": [
      "id",
      "customerId",
      "seriesId",
      "sourceMessageId",
      "revision",
      "updatedAt",
      "payload"
    ],
    "OfferSeries": [
      "id",
      "customerId",
      "number",
      "threadId",
      "revision",
      "updatedAt"
    ],
    "OfferVersions": [
      "id",
      "seriesId",
      "versionNo",
      "baseVersionId",
      "immutableSnapshot",
      "pdfDocumentId",
      "sha256",
      "issuedAt"
    ],
    "Jobs": [
      "id",
      "acceptedVersionId",
      "customerId",
      "number",
      "revision",
      "updatedAt",
      "payload"
    ],
    "Visits": [
      "id",
      "jobId",
      "assignedUserId",
      "startAt",
      "endAt",
      "revision",
      "updatedAt",
      "payload"
    ],
    "Documents": [
      "id",
      "ownerType",
      "ownerId",
      "kind",
      "driveFileId",
      "mime",
      "size",
      "sha256",
      "status",
      "createdAt"
    ],
    "Settings": [
      "id",
      "revision",
      "updatedAt",
      "payload"
    ],
    "Events": [
      "id",
      "entityId",
      "actorId",
      "eventType",
      "timestamp",
      "requestId"
    ],
    "Requests": [
      "requestId",
      "operation",
      "actorId",
      "payloadHash",
      "result",
      "status",
      "createdAt"
    ]
  },
  "folderPaths": [
    "offers",
    "jobs",
    "mail",
    "snapshots",
    "staging",
    "backups"
  ]
};


// ----- Security.gs -----

// P7 authorization: the active Google subject is the only identity source.
const PUR_SEC_ROLES=['admin','office','applicator'];
const PUR_SEC_OPS=['getSession','listChanges','listNavigation','getRecord','saveBatch','reserveOfferNumber','stageDocument','commitDocument','getDocument','createBackup','restoreToCopy'];
function purForbidden_(message='Tato operace není dostupná pro váš účet.') { purError_('FORBIDDEN',message); }
function purSecEmail_(email){return typeof email==='string'?email.trim().toLowerCase():'';}
function purSecUsers_(p){
  let users;
  try{users=JSON.parse(p.getProperty('TEST_USERS')||'{}');}catch(e){purForbidden_('Konfigurace identity TEST není platná.');}
  if(!purObject_(users)||Object.keys(users).some(k=>k!==purSecEmail_(k)||!/^\S+@[^\s@]+$/.test(k)||!PUR_SEC_ROLES.includes(users[k])))purForbidden_('Konfigurace identity TEST není platná.');
  return users;
}
function purSecId_(environmentId,email){return 'test-'+purShaBytes_(purBytes_(environmentId+'\n'+email));}
function purP3Context_(){
  const p=PropertiesService.getScriptProperties(), email=purSecEmail_(Session.getActiveUser()?.getEmail());
  const users=purSecUsers_(p), only=p.getProperty('CR04_OWNER_ONLY');
  if(only!==null&&(!email||email!==only||email!==purSecEmail_(Session.getEffectiveUser()?.getEmail())||users[email]!=='admin'))purError_('UNAUTHENTICATED','Přihlaste se jako vlastník TEST.');
  if(!email||!Object.hasOwn(users,email))purError_('UNAUTHENTICATED','Přihlaste se schváleným testovacím účtem.');
  const role=users[email], environmentId=p.getProperty('PUR_TEST_INSTANCE'), sheetId=p.getProperty('PUR_TEST_SHEET_ID'), rootId=p.getProperty('PUR_TEST_ROOT_ID');
  if(p.getProperty('ENVIRONMENT')!=='TEST'||!/^TEST-[a-z0-9-]{3,40}$/.test(environmentId||'')||![sheetId,rootId].every(purId_)||sheetId===rootId||
     p.getProperty('PUR_TEST_BINDING')!==JSON.stringify([environmentId,sheetId,rootId])||[sheetId,rootId].some(x=>[p.getProperty('PUR_PROD_SHEET_ID'),p.getProperty('PUR_PROD_ROOT_ID')].includes(x)))
    purForbidden_('Nebyla ověřena konfigurace TEST.');
  return {actor:cr02Actor_(p,environmentId,email,role),sheetId,rootId};
}
function purSecAuthorize_(actor,req){
  purKeys_(req,['operation','input','requestId']);
  if(!PUR_SEC_OPS.includes(req.operation))purCheck_(false,'Nepovolená operace.');
  cr02Authorize_(actor,req);
  if(PUR_P6_OPS.includes(req.operation)&&actor.role!=='admin')purForbidden_();
  if(actor.role==='applicator'&&req.operation!=='getSession'&&(!['getRecord','listChanges'].includes(req.operation)||req.input?.entity!=='Visits'))purForbidden_();
}
// DriveApp.getSharingAccess() alone does not prove the absence of direct shares.
function purSecPrivate_(id,allowedParents,mime){
  const info=Drive.Files.get(id,{fields:'id,name,ownedByMe,trashed,parents,mimeType,size'});
  const acl=Drive.Permissions.list(id,{pageSize:100,fields:'nextPageToken,permissions(type,role,deleted)'}), permissions=acl.permissions;
  if(info.ownedByMe!==true||info.trashed!==false||acl.nextPageToken||permissions?.length!==1||permissions[0].type!=='user'||permissions[0].role!=='owner'||permissions[0].deleted||info.parents?.length!==1||!allowedParents.includes(info.parents[0])||(mime&&info.mimeType!==mime))
    purForbidden_('Soukromé úložiště TEST není ověřené.');
  return info;
}
function purSecBook_(ctx){
  const myDrive=DriveApp.getRootFolder().getId();
  purSecPrivate_(ctx.rootId,[myDrive],'application/vnd.google-apps.folder');
  purSecPrivate_(ctx.sheetId,[myDrive,ctx.rootId],'application/vnd.google-apps.spreadsheet');
  if(DriveApp.getFolderById(ctx.rootId).getName()!=='PUR-'+ctx.actor.environmentId)purForbidden_('Kořen TEST nesouhlasí.');
  const book=SpreadsheetApp.openById(ctx.sheetId), meta=book.getSheetByName('Meta');
  if(book.getName()!=='PUR-'+ctx.actor.environmentId+'-DATA'||meta?.getLastRow()!==2||meta.getRange(2,1,1,2).getValues()[0].join('|')!==ctx.actor.environmentId+'|0.1-proposal'||meta.getRange(2,1,1,2).getFormulas()[0].some(Boolean))
    purForbidden_('Nelze potvrdit identitu testovacího sešitu.');
  return book;
}
function purSecAudit_(operation,code){
  if(!['FORBIDDEN','UNAUTHENTICATED','NOT_FOUND','VALIDATION'].includes(code))return;
  // Never log request body, identifiers, e-mail, stack, tokens, or error text.
  console.warn(JSON.stringify({component:'PUR_SECURITY',operation:PUR_SEC_OPS.includes(operation)||['probe','doGet'].includes(operation)?operation:'unknown',code}));
}
function purSecAssigned_(store,actor,req){
  const a=req.input, single=req.operation==='getRecord';
  purKeys_(a,single?['entity','id']:['entity','cursor','limit']);
  if(a.entity!=='Visits')purForbidden_();
  const user=store.read('Users').find(u=>u.userId===actor.id);
  if(user?.active!==true||user.role!=='applicator'||user.verifiedIdentity!==actor.id)purForbidden_();
  const allowed=store.read('Visits').filter(r=>!r.deleted&&r.assignedUserId===actor.id);
  // Never return raw Visit payload, assignment IDs, documents, or a joined job/customer row.
  function project(r){
    const v=store.output('Visits',r).payload?.applicatorView, payload={};
    for(const [key,max] of [['customerName',160],['siteAddress',350],['scope',1000]]){
      if(typeof v?.[key]==='string'&&v[key].length<=max&&!/[\u0000-\u001f\u007f]/.test(v[key]))payload[key]=v[key];
    }
    return {id:r.id,jobId:r.jobId,startAt:r.startAt,endAt:r.endAt,revision:r.revision,updatedAt:r.updatedAt,payload};
  }
  if(single){
    purCheck_(purId_(a.id));const r=allowed.find(x=>x.id===a.id);
    if(!r)purError_('NOT_FOUND','Záznam nebyl nalezen.');return {record:project(r)};
  }
  const limit=a.limit??100,prefix='p7:'+actor.id+':Visits:';
  purCheck_(Number.isSafeInteger(limit)&&limit>=1&&limit<=100);
  let after='';
  if(a.cursor!=null){purCheck_(typeof a.cursor==='string'&&a.cursor.startsWith(prefix));after=a.cursor.slice(prefix.length);purCheck_(purId_(after));}
  const rows=allowed.filter(r=>r.id>after).sort((x,y)=>x.id<y.id?-1:x.id>y.id?1:0), page=rows.slice(0,limit);
  return {records:page.map(project),nextCursor:rows.length>page.length?prefix+page.at(-1).id:null};
}
// Editor only. No public mutation of Users. Call from a temporary editor function ending in _.
function purSetApplicatorAccess_(email,active){
  const ctx=purP3Context_(), p=PropertiesService.getScriptProperties();
  if(ctx.actor.role!=='admin')purForbidden_();
  email=purSecEmail_(email);
  purCheck_(/^\S+@[^\s@]+$/.test(email)&&typeof active==='boolean');
  if(active&&purSecUsers_(p)[email]!=='applicator')purForbidden_('Nejdříve přidejte testovací účet do TEST_USERS.');
  const lock=LockService.getScriptLock();if(!lock.tryLock(10000))purError_('RETRYABLE','Evidence právě zpracovává jiný požadavek.');
  try{
    const store=purSheetsStore_(purSecBook_(ctx),ctx.rootId), id=cr02ApplicatorId_(p,ctx.actor.environmentId,email);
    const old=store.read('Users').find(x=>x.userId===id);
    if(old?.active===active&&old.role==='applicator'&&old.verifiedIdentity===id)return {userId:id,active};
    if(!old&&!active)return {userId:id,active};
    const requestId=Utilities.getUuid().toLowerCase();
    store.commit([{entity:'Users',row:{userId:id,verifiedIdentity:id,role:'applicator',active}}],
      [{id:requestId+':0',entityId:id,actorId:ctx.actor.id,eventType:active?'Users:enableApplicator':'Users:disableApplicator',timestamp:store.now(),requestId}],null);
    return {userId:id,active};
  }finally{lock.releaseLock();}
}


// CLOUD-READY-02: owner-only editor setup, no new public RPC.
function cloudReadyInstallTest_(){
  const email=purSecEmail_(Session.getActiveUser()?.getEmail()), p=PropertiesService.getScriptProperties();
  if(!email||email!==purSecEmail_(Session.getEffectiveUser()?.getEmail())||email!==purSecEmail_(p.getProperty('CR02_INSTALL_OWNER')))purForbidden_();
  const s=cr02Lock_(()=>{
    let s=cr02State_(p);
    if(p.getProperty('PUR_PROD_SHEET_ID')||p.getProperty('PUR_PROD_ROOT_ID'))throw Error('NEW_TEST_PROJECT_REQUIRED');
    if(!s){
      if(['ENVIRONMENT','PUR_TEST_INSTANCE','PUR_TEST_SHEET_ID','PUR_TEST_ROOT_ID','PUR_TEST_BINDING','TEST_USERS'].some(k=>p.getProperty(k)!==null))throw Error('NEW_TEST_PROJECT_REQUIRED');
      s={owner:email,instance:'TEST-'+Utilities.getUuid().toLowerCase(),phase:'NEW'};
      p.setProperty('CR02_STATE',JSON.stringify(s));
    }
    if(s.owner!==email||!/^TEST-[a-z0-9-]{3,40}$/.test(s.instance))throw Error('INSTALL_STATE_MISMATCH');
    const prefix='PUR-'+s.instance, folder='application/vnd.google-apps.folder', sheet='application/vnd.google-apps.spreadsheet';
    function resource(key,mime,name,parent){
      if(!s[key]){
        const q=`trashed = false and mimeType = '${mime}' and appProperties has { key='purCr02' and value='${s.instance}' }`;
        const result=Drive.Files.list({q,fields:'incompleteSearch,nextPageToken,files(id)',pageSize:100}), fs=result.files||[];
        if(result.incompleteSearch||result.nextPageToken||fs.length>1)throw Error('AMBIGUOUS_RESOURCE');
        if(!fs.length){
          if(s.pending===key)throw Error('UNCERTAIN_CREATE');
          s.pending=key;p.setProperty('CR02_STATE',JSON.stringify(s));
        }
        s[key]=fs.length?fs[0].id:purPrivateCreate_({name,mimeType:mime,parents:[parent],appProperties:{purCr02:s.instance}},parent);
        if(!/^[A-Za-z0-9_-]{10,}$/.test(s[key]||''))throw Error('RESOURCE_ID_MISSING');
        delete s.pending;p.setProperty('CR02_STATE',JSON.stringify(s));
      }
      const m=Drive.Files.get(s[key],{fields:'name,appProperties'});
      if(m.name!==name||m.appProperties?.purCr02!==s.instance)throw Error('RESOURCE_MISMATCH');
      purSecPrivate_(s[key],[parent],mime);
    }
    resource('root',folder,prefix,DriveApp.getRootFolder().getId());
    resource('book',sheet,prefix+'-DATA',s.root);
    const config={ENVIRONMENT:'TEST',PUR_TEST_INSTANCE:s.instance,PUR_TEST_SHEET_ID:s.book,PUR_TEST_ROOT_ID:s.root,PUR_SETUP_CONFIRM:s.instance};
    for(const [key,value] of Object.entries(config)){const old=p.getProperty(key);if(old!==null&&old!==value)throw Error('CONFIG_MISMATCH');}
    const binding=p.getProperty('PUR_TEST_BINDING');
    if(binding&&binding!==cr02Binding_(s))throw Error('CONFIG_MISMATCH');
    const users=purSecUsers_(p);
    if(Object.hasOwn(users,email)&&users[email]!=='admin')purForbidden_();
    if(!Object.hasOwn(users,email))config.TEST_USERS=JSON.stringify({...users,[email]:'admin'});
    p.setProperties(config);return s;
  });
  // P2 uses the same ScriptLock. Never call it inside cr02Lock_.
  purSetupApply_();const plan=purSetupDryRun_();
  return cr02Lock_(()=>{
    if(plan.bookId!==s.book||plan.rootId!==s.root||plan.environmentId!==s.instance||plan.writeMeta||['missingSheets','missingHeaders','missingFolders'].some(k=>!Array.isArray(plan[k])||plan[k].length)||p.getProperty('PUR_TEST_BINDING')!==cr02Binding_(s))throw Error('P2_INCOMPLETE');
    if(!PUR_SETUP_SCHEMA.folderPaths.every(n=>purId_(plan.folderIds[n])))throw Error('P2_INCOMPLETE');
    for(const id of Object.values(plan.folderIds))purSecPrivate_(id,[s.root],'application/vnd.google-apps.folder');
    purSecBook_({actor:{environmentId:s.instance},sheetId:s.book,rootId:s.root});
    const latest=cr02State_(p);
    if(cr02Binding_(latest)!==cr02Binding_(s)||latest.owner!==email)throw Error('INSTALL_STATE_MISMATCH');
    latest.phase='READY';p.setProperty('CR02_STATE',JSON.stringify(latest));
    return {status:'READY',environmentId:s.instance,spreadsheetId:s.book,folderId:s.root};
  });
}
function cr02Lock_(fn){const l=LockService.getScriptLock();if(!l.tryLock(10000))purError_('RETRYABLE','Evidence je zaneprázdněná.');try{return fn();}finally{l.releaseLock();}}
function cr02Binding_(s){return JSON.stringify([s.instance,s.book,s.root]);}
function cr02State_(p){try{return JSON.parse(p.getProperty('CR02_STATE')||'null');}catch(e){purForbidden_();}}
function cr02ReadUser_(p,email){try{return JSON.parse(p.getProperty('CR02_USER_'+email)||'null');}catch(e){purForbidden_();}}
function cr02Wire_(role){return role==='manager'?'office':role;}
function cr02Actor_(p,environmentId,email,role){
  const s=cr02State_(p);
  if(!s&&!p.getProperty('CR02_INSTALL_OWNER'))return {id:purSecId_(environmentId,email),role,environmentId};
  if(!s||s.phase!=='READY'||s.instance!==environmentId||cr02Binding_(s)!==p.getProperty('PUR_TEST_BINDING'))purForbidden_('Instalace CLOUD-READY TEST není dokončena.');
  const row=cr02ReadUser_(p,email), owner=email===s.owner&&role==='admin';
  if(!owner&&(row?.enabled!==true||!['office','manager','applicator'].includes(row.role)||cr02Wire_(row.role)!==role||!/^test-[0-9a-f]{64}$/.test(row.id)))purForbidden_();
  const actor={id:owner?'test-'+purShaBytes_(purBytes_(environmentId+'\nOWNER')):row.id,role,environmentId};
  Object.defineProperty(actor,'cr02Access',{value:owner?'owner':row.role});return actor;
}
function cr02Authorize_(actor,req){
  if(actor.cr02Access!=='manager'||req.operation==='getSession')return;
  if(!['getRecord','listChanges'].includes(req.operation)||!['Customers','OfferSeries','OfferVersions','Jobs','Visits'].includes(req.input?.entity))purForbidden_();
}
function cloudReadySetUser_(email,role,enabled){return cr02Lock_(()=>{
  const ctx=purP3Context_(), active=purSecEmail_(Session.getActiveUser()?.getEmail());
  if(ctx.actor.cr02Access!=='owner'||active!==purSecEmail_(Session.getEffectiveUser()?.getEmail()))purForbidden_();
  email=purSecEmail_(email);
  if(email===active||!/^[^\s@]+@[^\s@]+$/.test(email)||!['office','manager','applicator'].includes(role)||typeof enabled!=='boolean')purForbidden_();
  const p=PropertiesService.getScriptProperties();
  if(p.getProperty('CR04_OWNER_ONLY')!==null)purForbidden_();
  const old=cr02ReadUser_(p,email), users=purSecUsers_(p);
  if(old&&old.role!==role&&(old.role==='applicator'||role==='applicator'))purForbidden_('Změna role aplikátora vyžaduje samostatnou kontrolu přidělení.');
  const id=old?.id||'test-'+[Utilities.getUuid(),Utilities.getUuid()].join('').replace(/-/g,'').toLowerCase();
  if(!/^test-[0-9a-f]{64}$/.test(id))purForbidden_();
  if(enabled)users[email]=cr02Wire_(role);else delete users[email];
  p.setProperties({['CR02_USER_'+email]:JSON.stringify({id,role,enabled}),TEST_USERS:JSON.stringify(users)});
  return {userId:id,role,enabled};
});}
function cr02ApplicatorId_(p,environmentId,email){
  if(!p.getProperty('CR02_STATE')&&!p.getProperty('CR02_INSTALL_OWNER'))return purSecId_(environmentId,email);
  const row=cr02ReadUser_(p,email);
  if(row?.role!=='applicator'||!/^test-[0-9a-f]{64}$/.test(row.id||''))purForbidden_();
  return row.id;
}

// CR04: apply a private destination and opt out of Workspace default visibility.
// A named folder must be checked against its expected parent by the caller.
function purPrivateCreate_(meta, parent, blob=null) {
  if(!meta?.name||!meta.mimeType||meta.parents?.length!==1||meta.parents[0]!==parent)purForbidden_();
  if(parent!==DriveApp.getRootFolder().getId()){
    const dest=Drive.Files.get(parent,{fields:'parents'});
    if(dest?.parents?.length!==1)purForbidden_();
    purSecPrivate_(parent,dest.parents,'application/vnd.google-apps.folder');
  }
  // Create an empty object first. A wrong returned ACL must never expose a payload.
  let id;
  try{id=Drive.Files.create(meta,null,{fields:'id',ignoreDefaultVisibility:true})?.id;}
  catch(e){if(!blob||!meta.id)throw e;id=meta.id;} // P4 has already journaled the reserved ID.
  if(!id||(meta.id&&id!==meta.id))purForbidden_();
  const info=purSecPrivate_(id,[parent],meta.mimeType);
  if(blob&&(!Number(info.size??0)))purPrivateFill_(id,parent,meta.name,meta.mimeType,blob);
  return id;
}
function purPrivateFill_(id,parent,name,mime,blob){
  const info=purSecPrivate_(id,[parent],mime);
  if(info.name!==name||Number(info.size??0)!==0)purForbidden_();
  Drive.Files.update({},id,blob,{fields:'id'});
  purSecPrivate_(id,[parent],mime);
}


// ----- Setup.gs -----
// These entry points are private to Apps Script; run manually from the editor.
function purSetupDryRun_() { return purSetup_(false); }
function purSetupApply_() { return purSetup_(true); }
function purSetup_(apply) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) throw Error('Inicializace již probíhá.');
  try {
    const p=PropertiesService.getScriptProperties();
    const env=p.getProperty('ENVIRONMENT'), instance=p.getProperty('PUR_TEST_INSTANCE');
    const bookId=p.getProperty('PUR_TEST_SHEET_ID'), rootId=p.getProperty('PUR_TEST_ROOT_ID');
    const actor=Session.getActiveUser().getEmail().trim().toLowerCase();
    const users=JSON.parse(p.getProperty('TEST_USERS') || '{}');
    if (!actor || !Object.prototype.hasOwnProperty.call(users,actor) || users[actor]!=='admin') throw Error('FORBIDDEN');
    if (env!=='TEST' || !/^TEST-[a-z0-9-]{3,40}$/.test(instance||'') ||
        ![bookId,rootId].every(x=>/^[A-Za-z0-9_-]{10,}$/.test(x||'')) || bookId===rootId ||
        [bookId,rootId].some(x=>[p.getProperty('PUR_PROD_SHEET_ID'),p.getProperty('PUR_PROD_ROOT_ID')].includes(x)))
      throw Error('Vyžaduje se samostatná konfigurace TEST.');
    if (apply && p.getProperty('PUR_SETUP_CONFIRM')!==instance) throw Error('Chybí potvrzení instalace pro toto TEST prostředí.');
    const book=SpreadsheetApp.openById(bookId), root=DriveApp.getFolderById(rootId);
    if(book.getName()!=='PUR-'+instance+'-DATA' || root.getName()!=='PUR-'+instance)
      throw Error('Názvy TEST prostředků neodpovídají konfiguraci.');
    if(root.getSharingAccess()!==DriveApp.Access.PRIVATE || DriveApp.getFileById(bookId).getSharingAccess()!==DriveApp.Access.PRIVATE)
      throw Error('TEST prostředky nesmí mít plošné sdílení.');
    const binding=JSON.stringify([instance,bookId,rootId]);
    const previous=p.getProperty('PUR_TEST_BINDING');
    if(previous && previous!==binding) throw Error('Projekt je již svázán s jiným prostředím TEST.');
    const sheets=PUR_SETUP_SCHEMA.sheetNames;
    const missing=[], headers=[];
    function cells(sheet,row,count){return sheet.getRange(row,1,1,count).getValues()[0];}
    function same(a,b){return JSON.stringify(a)===JSON.stringify(b);}
    for(const sheet of book.getSheets()) {
      const name=sheet.getName();
      if(!Object.prototype.hasOwnProperty.call(sheets,name)) {
        if(sheet.getLastRow()>0) throw Error('Sešit obsahuje neočekávaná data: '+name);
        continue;
      }
      const cols=sheets[name];
      if(!sheet.getLastRow()) { headers.push(name); continue; }
      if(sheet.getLastColumn()>cols.length || !same(cells(sheet,1,cols.length),cols) ||
         sheet.getRange(1,1,1,cols.length).getFormulas()[0].some(Boolean)) throw Error('Neodpovídá hlavička: '+name);
      if(!previous && name!=='Meta' && sheet.getLastRow()>1) throw Error('První instalaci proveďte v prázdném sešitu.');
    }
    for(const name of Object.keys(sheets)) if(!book.getSheetByName(name)) missing.push(name);
    const meta=book.getSheetByName('Meta'), hasMeta=Boolean(meta && meta.getLastRow()>1);
    if(hasMeta && (meta.getLastRow()!==2 || !same(cells(meta,2,2),[instance,'0.1-proposal']))) throw Error('Neshoda prostředí nebo verze schématu.');
    if(hasMeta && !previous) throw Error('Sešit již byl inicializován jiným projektem.');
    const folders=[], folderIds={};
    const it=root.getFolders();
    while(it.hasNext()){
      const f=it.next(), name=f.getName();
      if(!PUR_SETUP_SCHEMA.folderPaths.includes(name) || Object.prototype.hasOwnProperty.call(folderIds,name)) throw Error('Neočekávaná nebo duplicitní složka: '+name);
      if(f.getSharingAccess()!==DriveApp.Access.PRIVATE) throw Error('Nesoukromá složka: '+name);
      if(!previous && (f.getFiles().hasNext()||f.getFolders().hasNext())) throw Error('První instalaci proveďte v prázdné složce.');
      folderIds[name]=f.getId();
    }
    const rootFiles=root.getFiles();
    while(rootFiles.hasNext()) if(rootFiles.next().getId()!==bookId) throw Error('Neočekávaný soubor v kořeni TEST.');
    for(const name of PUR_SETUP_SCHEMA.folderPaths) if(!folderIds[name]) folders.push(name);
    const plan={dryRun:!apply,environmentId:instance,bookId,rootId,missingSheets:missing,missingHeaders:headers,missingFolders:folders,writeMeta:!hasMeta,folderIds};
    if(apply){
      // Persist binding before writes. A retry resumes against the same IDs.
      if(!previous) p.setProperty('PUR_TEST_BINDING',binding);
      for(const name of [...missing,...headers]){
        const sh=book.getSheetByName(name)||book.insertSheet(name);
        sh.getRange(1,1,1,sheets[name].length).setValues([sheets[name]]);
      }
      for(const name of folders) folderIds[name]=purPrivateCreate_({name,mimeType:'application/vnd.google-apps.folder',parents:[rootId]},rootId);
      if(!hasMeta) book.getSheetByName('Meta').getRange(2,1,1,3).setValues([[instance,'0.1-proposal',new Date().toISOString()]]);
      SpreadsheetApp.flush();
    }
    console.log(JSON.stringify(plan));
    return plan;
  } finally { lock.releaseLock(); }
}


// ----- SheetsStore.gs -----
// Requires the Advanced Sheets service. Only business JSON fields may spill to Drive.
const PUR_JSON_COLS = ['payload','immutableSnapshot','documentIds','result'];
const PUR_SPILL = '@pur-sha256:';
function purShaBytes_(bytes){return Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256,bytes).map(x=>(x&255).toString(16).padStart(2,'0')).join('');}
function purBytes_(text){return Utilities.newBlob(text,'application/json').getBytes();}
function purCell_(v){
  if(v===null||v===undefined)return {};
  const keys={string:'stringValue',number:'numberValue',boolean:'boolValue'};
  if(!Object.hasOwn(keys,typeof v))throw Error('Unsupported cell');
  return {userEnteredValue:{[keys[typeof v]]:v}};
}
function purSheetsStore_(book,rootId){
  const tabs=new Map(); let snapshots;
  function folder(){
    if(snapshots)return snapshots;
    const root=DriveApp.getFolderById(rootId), all=root.getFoldersByName('snapshots');
    if(!all.hasNext()||root.getSharingAccess()!==DriveApp.Access.PRIVATE)throw Error('Missing or shared snapshot root');
    const found=all.next();if(all.hasNext()||found.getSharingAccess()!==DriveApp.Access.PRIVATE)throw Error('Ambiguous or shared snapshot folder');
    purSecPrivate_(found.getId(),[rootId],'application/vnd.google-apps.folder');
    return snapshots=found;
  }
  function fileFor(hash){
    const it=folder().getFilesByName(hash+'.json');
    if(!it.hasNext())return null;
    const file=it.next();if(it.hasNext()||file.getSharingAccess()!==DriveApp.Access.PRIVATE)throw Error('Ambiguous or shared snapshot');
    purSecPrivate_(file.getId(),[folder().getId()],'application/json');
    return file;
  }
  function getText(file,hash){
    const blob=file.getBlob();if(purShaBytes_(blob.getBytes())!==hash)purError_('HASH_MISMATCH','Úplnost uloženého snapshotu nelze potvrdit.');
    return blob.getDataAsString('UTF-8');
  }
  function readJson(value){
    if(typeof value!=='string')throw Error('Invalid JSON cell');
    if(value.startsWith(PUR_SPILL)){
      const hash=value.slice(PUR_SPILL.length);if(!/^[0-9a-f]{64}$/.test(hash))throw Error('Invalid snapshot reference');
      const file=fileFor(hash);if(!file)purError_('HASH_MISMATCH','Uložený snapshot chybí.');
      return JSON.parse(getText(file,hash));
    }
    return JSON.parse(value);
  }
  function writeJson(v){
    const text=JSON.stringify(v), blob=Utilities.newBlob(text,'application/json'), bytes=blob.getBytes();
    purCheck_(bytes.length<=3*1024*1024,'Jeden JSON záznam překročil 3 MiB.');
    if(text.length<=30000)return text;
    const hash=purShaBytes_(bytes), existing=fileFor(hash);
    const dest=folder().getId();
    const file=existing||DriveApp.getFileById(purPrivateCreate_({name:hash+'.json',mimeType:'application/json',parents:[dest]},dest,blob.setName(hash+'.json')));
    const info=purSecPrivate_(file.getId(),[dest],'application/json');
    // Recover a previously allocated, still empty object after interrupted media write.
    if(existing&&Number(info.size??0)===0)purPrivateFill_(file.getId(),dest,hash+'.json','application/json',blob);
    if(file.getSharingAccess()!==DriveApp.Access.PRIVATE||getText(file,hash)!==text)purError_('HASH_MISMATCH','Úplnost snapshotu nelze potvrdit.');
    return PUR_SPILL+hash;
  }
  let uncertain=false;
  function cellValue(cell){
    const v=cell?.userEnteredValue;
    if(!v)return '';
    for(const k of ['stringValue','numberValue','boolValue'])if(Object.hasOwn(v,k))return v[k];
    throw Error('Invalid cell or formula');
  }
  function decode(entity,cols,values){
    const r=Object.fromEntries(cols.map((k,j)=>[k,values[j]===''||values[j]===undefined?null:values[j]]));
    if(r.payload==='null'){r.deleted=true;r.payload=null;}
    if(r.documentIds!==null&&Object.hasOwn(r,'documentIds'))r.documentIds=readJson(r.documentIds);
    if(entity==='Requests'){
      if(r.status!=='committed')throw Error('Unknown request state');
      r.result=readJson(r.result);
    }
    return r;
  }
  function parseTab(entity,sh){
    const cols=PUR_SETUP_SCHEMA.sheetNames[entity];
    const props=sh?.properties, grid=sh?.data?.[0];
    if(sh?.data?.length!==1||props?.title!==entity||!Number.isInteger(props.sheetId)||!Number.isInteger(props.gridProperties?.rowCount)||(grid.startRow??0)!==0||(grid.startColumn??0)!==0)throw Error('Invalid sheet grid');
    const rows=grid.rowData??[], cells=row=>(row?.values??[]).map(cellValue);
    if(JSON.stringify(cells(rows[0]).slice(0,cols.length))!==JSON.stringify(cols))throw Error('Invalid schema');
    const indices=new Map(),records=new Map();let next=1;
    for(let i=0;i<rows.length;i++){
      const values=cells(rows[i]);
      if(values.slice(cols.length).some(v=>v!==''))throw Error('Invalid schema width');
      if(i===0||!values.some(v=>v!==''))continue;
      const id=values[0];if(!purId_(id)||indices.has(id))throw Error('Corrupt or duplicate key');
      indices.set(id,i);records.set(id,decode(entity,cols,values));next=i+1;
    }
    const t={cols,sheetId:props.sheetId,capacity:props.gridProperties.rowCount,indices,records,next};
    return t;
  }
  function prime(entities){
    if(uncertain)throw Error('Uncertain Sheets write; retry with a new RPC');
    const names=[...new Set(entities)];
    if(names.some(entity=>typeof entity!=='string'||!Object.hasOwn(PUR_SETUP_SCHEMA.sheetNames,entity)||!/^[A-Za-z]+$/.test(entity)))throw Error('Invalid entity');
    const missing=names.filter(entity=>!tabs.has(entity)), loaded=new Map();
    // Small groups keep full-grid responses bounded by the number of sheets per call.
    for(let i=0;i<missing.length;i+=3){
      const group=missing.slice(i,i+3);
      const response=Sheets.Spreadsheets.get(book.getId(),{ranges:group.map(entity=>"'"+entity+"'"),fields:'sheets(properties(sheetId,title,gridProperties(rowCount)),data(startRow,startColumn,rowData(values(userEnteredValue))))'});
      const sheets=response?.sheets;
      if(!Array.isArray(sheets)||sheets.length!==group.length)throw Error('Invalid sheet grid');
      const byName=new Map(sheets.map(sh=>[sh?.properties?.title,sh]));
      if(byName.size!==group.length||group.some(entity=>!byName.has(entity)))throw Error('Invalid sheet grid');
      for(const entity of group)loaded.set(entity,parseTab(entity,byName.get(entity)));
    }
    for(const [entity,t] of loaded)tabs.set(entity,t);
  }
  function tab(entity){prime([entity]);return tabs.get(entity);}

  function output(entity,r){
    const out={...r};
    for(const field of ['payload','immutableSnapshot'])if(typeof out[field]==='string')out[field]=readJson(out[field]);
    if(entity==='OfferVersions')out.revision=1;
    return out;
  }
  function commit(changes,events,receipt){
    if(uncertain)throw Error('Uncertain Sheets write; retry with a new RPC');
    const requests=[], staged=new Map();
    const writes=[...changes,...events.map(row=>({entity:'Events',row})),...(receipt?[{entity:'Requests',row:receipt}]:[])];
    prime(writes.map(x=>x.entity));
    for(const {entity,row} of writes){
      const t=tab(entity), id=row[t.cols[0]];
      if(!purId_(id))throw Error('Invalid key');
      if(!staged.has(t))staged.set(t,{next:t.next,rows:new Map()});
      const plan=staged.get(t), existing=t.indices.get(id);
      if(plan.rows.has(id)||(existing!==undefined&&(entity==='Requests'||entity==='Events')))throw Error('Duplicate write key');
      const i=existing??plan.next++;
      const values=t.cols.map(k=>purCell_(PUR_JSON_COLS.includes(k)&&Object.hasOwn(row,k)?writeJson(row[k]):row[k]));
      const rec=decode(entity,t.cols,values.map(cellValue));
      plan.rows.set(id,{i,rec,values});
    }
    for(const [t,plan] of staged){
      let run;
      for(const {i,values} of [...plan.rows.values()].sort((a,b)=>a.i-b.i)){
        if(!run||i!==run.start.rowIndex+run.rows.length){
          run={start:{sheetId:t.sheetId,rowIndex:i,columnIndex:0},rows:[],fields:'userEnteredValue'};
          requests.push({updateCells:run});
        }
        run.rows.push({values});
      }
    }
    if(!requests.length)return;
    const grow=[];
    for(const [t,plan] of staged)if(plan.next>t.capacity)grow.push({appendDimension:{sheetId:t.sheetId,dimension:'ROWS',length:plan.next-t.capacity}});
    // No guessing after an ambiguous write: stop using this per-RPC store.
    uncertain=true;
    Sheets.Spreadsheets.batchUpdate({requests:grow.concat(requests)},book.getId());
    for(const [t,plan] of staged){
      for(const [id,{i,rec}] of plan.rows){t.indices.set(id,i);t.records.set(id,rec);}
      t.next=plan.next;t.capacity=Math.max(t.capacity,plan.next);
    }
    uncertain=false;
  }
  return {prime,read:entity=>JSON.parse(JSON.stringify([...tab(entity).records.values()])),output,commit,now:()=>new Date().toISOString(),sha:text=>purShaBytes_(purBytes_(text)),byteLength:text=>purBytes_(text).length};
}
function startM7Test() {
  const p = PropertiesService.getScriptProperties();

  if (p.getProperty('PUR_TEST_INSTANCE') ||
      p.getProperty('PUR_TEST_BINDING') ||
      p.getProperty('CR02_STATE') ||
      p.getProperty('PUR_TEST_SHEET_ID') ||
      p.getProperty('PUR_TEST_ROOT_ID')) {
    throw new Error('STOP: Projekt uz obsahuje TEST konfiguraci.');
  }

  const result = purInstallOwnerTest_();

  if (result.status !== 'READY') {
    throw new Error('TEST nebyl pripraven.');
  }

  p.setProperty('PUR_ENABLE_M7_TEST', result.environmentId);
  console.log('M7 TEST READY');
}