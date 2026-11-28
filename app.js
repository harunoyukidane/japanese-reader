'use strict';
const $ = id => document.getElementById(id);
const DB = 'jp-reader-v2'; // Keep existing chapters and IDs intact.
const RELEASE = 'reader-v25';
const CDN = 'https://cdn.jsdelivr.net/npm/kuromoji@0.1.2/';
const esc = s => String(s ?? '').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const readJSON = (key,fallback) => {try{return JSON.parse(localStorage.getItem(key)) ?? fallback}catch{return fallback}};
const saveJSON = (key,value) => {try{localStorage.setItem(key,JSON.stringify(value))}catch{$('storageStatus').textContent='Changes are in memory. Export a backup to keep them.'}};
let db, current=null, selected=null, engine=null;
const HIDE_AFTER=5;
let observedOccurrences=new Set(), exposureObserver;
let tokenizerFailed=false, offlineFailed=false;
function updateRetry(){ $('retryTokenizer').hidden=!(tokenizerFailed||offlineFailed) }
const previousPrefs=readJSON('jp-reader-prefs',null);
let prefs={level:'N5',katakana:true,furigana:'adaptive',...previousPrefs};
// Existing saved choices count as completed setup when upgrading.
prefs.setupComplete=prefs.setupComplete===true||!!(previousPrefs&&typeof previousPrefs.level==='string');
let activeView='paste', restoringPosition=false, restoreFrame=0, progressTimer, renderedWithEngine=false;
let readingSession=readJSON('jp-reader-session-v1',{lastId:null,positions:{}});
if(!readingSession||typeof readingSession!=='object')readingSession={lastId:null,positions:{}};
if(!readingSession.positions||typeof readingSession.positions!=='object')readingSession.positions={};
function saveSession(){saveJSON('jp-reader-session-v1',readingSession)}
let vocab=readJSON('jp-vocab-v2',{});
if(!vocab || typeof vocab!=='object'||Array.isArray(vocab))vocab={};
let tokenizerStatus='Loading Japanese tokenizer…';
const jlptStatus=`OpenJLPT: ${(window.OPENJLPT_VOCAB||[]).length} vocabulary entries · ${(window.OPENJLPT_GRAMMAR||[]).length} grammar entries · CC BY-SA 4.0`;
$('dataStatus').textContent=jlptStatus;
const RANK={none:0,N5:1,N4:2,N3:3,N2:4,N1:5};
function persist(){saveJSON('jp-vocab-v2',vocab)}
function savePrefs(){saveJSON('jp-reader-prefs',prefs)}
function keyOf(p){return (p.lemma||p.w)+'|'+(p.lemmaReading||p.r||'')}
function stateOf(p){
 const key=keyOf(p);
 if(!Object.hasOwn(vocab,key)) {
   // Migrate the old surface-form entry when that word is next encountered.
   const old=vocab[p.w+'|'+p.r];
   vocab[key]=old?{...old}:{};
 }
 return vocab[key];
}
function initDB(){return new Promise((resolve,reject)=>{
 const r=indexedDB.open(DB,1);
 r.onupgradeneeded=()=>r.result.createObjectStore('texts',{keyPath:'id'});
 r.onsuccess=()=>{db=r.result;resolve()};r.onerror=()=>reject(r.error);
})}
function store(mode,val){return new Promise((resolve,reject)=>{
 const tx=db.transaction('texts',mode),s=tx.objectStore('texts');
 const r=mode==='readonly'?(val==='all'?s.getAll():s.get(val)):s.put(val);
 let result;r.onsuccess=()=>{result=r.result};
 tx.oncomplete=()=>resolve(result);tx.onerror=()=>reject(tx.error);tx.onabort=()=>reject(tx.error||Error('Storage transaction aborted'));
})}
function remove(id){return new Promise((resolve,reject)=>{
 const tx=db.transaction('texts','readwrite');tx.objectStore('texts').delete(id);
 tx.oncomplete=resolve;tx.onerror=()=>reject(tx.error);
})}
function capturePosition(){
 if(!current||activeView!=='reader'||restoringPosition||$('preferences').open||!renderedWithEngine)return null;
 const position={scrollY:window.scrollY};
 const rect=$('reading').getBoundingClientRect();
 const token=document.elementFromPoint(Math.max(8,rect.left+12),82)?.closest('[data-index]');
 if(engine&&token&&$('reading').contains(token)){
   position.anchor=Number(token.dataset.index);position.offset=token.getBoundingClientRect().top;
 }
 return position;
}
function saveReadingPosition(){
 const position=capturePosition();
 if(position){readingSession.positions[current.id]=position;saveSession()}
}
function restorePosition(id,position){
 cancelAnimationFrame(restoreFrame);restoringPosition=true;
 restoreFrame=requestAnimationFrame(()=>{restoreFrame=requestAnimationFrame(()=>{
   if(current?.id===id&&activeView==='reader'){
     const token=engine&&Number.isInteger(position.anchor)?$('reading').querySelector('[data-index="'+position.anchor+'"]'):null;
     const top=token&&Number.isFinite(position.offset)?window.scrollY+token.getBoundingClientRect().top-position.offset:Number(position.scrollY)||0;
     window.scrollTo(0,Math.max(0,top));
   }
   restoringPosition=false;
 })});
}
function tab(which){
 if(which!==activeView)saveReadingPosition();
 if(which!=='reader')exposureObserver?.disconnect();
 activeView=which;
 $('pasteView').hidden=which!=='paste';$('readerView').hidden=which!=='reader';
 closePopup();closeSettings();
}
function closeSettings(){ $('settingsMenu').hidden=true;$('settingsButton').setAttribute('aria-expanded','false') }
function closeLibrary(restoreFocus=false){
 $('libraryView').hidden=true;$('navBackdrop').hidden=true;
 $('tabCache').setAttribute('aria-expanded','false');$('mainContent').inert=false;document.body.classList.remove('drawerOpen');
 if(restoreFocus)$('tabCache').focus();
}
async function refreshLibrary(){
 const docs=await store('readonly','all');docs.sort((a,b)=>(b.updated||0)-(a.updated||0));
 $('library').innerHTML=docs.length?docs.map(d=>'<div class="entry"><button data-open="'+esc(d.id)+'"'+(current?.id===d.id?' aria-current="page"':'')+'>'+esc(d.title)+'</button><button data-delete="'+esc(d.id)+'" aria-label="Delete '+esc(d.title)+'">×</button></div>').join(''):'<p class="muted">No saved texts yet. Use + to add one.</p>';
 return docs;
}
async function library(){
 if(!$('libraryView').hidden){closeLibrary(true);return}
 saveReadingPosition();closeSettings();closePopup();await refreshLibrary();
 $('libraryView').hidden=false;$('navBackdrop').hidden=false;$('tabCache').setAttribute('aria-expanded','true');
 $('mainContent').inert=true;document.body.classList.add('drawerOpen');$('closeLibrary').focus();
}
function openPreferences(){
 saveReadingPosition();closeSettings();closeLibrary();syncPreferences();
 $('firstTimeHint').hidden=prefs.setupComplete;$('closePreferences').hidden=!prefs.setupComplete;
 $('savePreferences').textContent=prefs.setupComplete?'Done':'Start reading';
 if(!$('preferences').open)$('preferences').showModal();
}
function parse(text){
 // Without morphology, preserve text and offer manual lookup without guessed
 // readings, dictionary forms, or fabricated JLPT levels.
 if(!engine)return [...text.matchAll(/\s+|[^\s。、！？「」『』（）]+|[。、！？「」『』（）]/gu)].map(m=>
   /^[\s。、！？「」『』（）]+$/.test(m[0])?{raw:m[0]}:{w:m[0],r:'',lemma:m[0],m:'Morphological analysis unavailable. Reconnect and retry the tokenizer.',level:'Unclassified',source:'Not classified by OpenJLPT',notes:[],grammar:[],unknown:true});
 return engine.analyze(text);
}
function wordNeedsFurigana(p){
 const x=stateOf(p);
 if(x.furiganaOverride===false||x.readingKnown===true)return false;
 if(x.encounters>=HIDE_AFTER)return false;
 // A manual request for help takes priority over the confident JLPT level.
 return x.furiganaOverride===true||x.help||x.readingReset===true||!(RANK[p.level]&&RANK[p.level]<=RANK[prefs.level]);
}
function visibleFurigana(p){
 if(prefs.furigana==='all')return true;
 if(prefs.furigana==='none')return false;
 return wordNeedsFurigana(p);
}
function refreshFurigana(){
 const parts=$('reading')._parts||[];
 $('reading').querySelectorAll('[data-index]').forEach(node=>{
   const p=parts[Number(node.dataset.index)],rt=node.querySelector('rt');
   if(rt)rt.style.visibility=visibleFurigana(p)?'visible':'hidden';
 });
 if($('wordFurigana')&&selected)$('wordFurigana').checked=visibleFurigana(selected);
}
function observeReading(){
 exposureObserver?.disconnect();
 if(!engine||!('IntersectionObserver' in window))return;
 exposureObserver=new IntersectionObserver(entries=>{
   let changed=false;
   for(const entry of entries){
     if(!entry.isIntersecting||document.visibilityState!=='visible'||$('preferences').open||!$('libraryView').hidden)continue;
     const index=Number(entry.target.dataset.index),p=$('reading')._parts[index];
     if(!p?.r||! /\p{Script=Han}/u.test(p.w))continue;
     const id=index+'|'+keyOf(p);
     if(observedOccurrences.has(id))continue;
     observedOccurrences.add(id);
     const x=stateOf(p);x.encounters=(Number.isSafeInteger(x.encounters)&&x.encounters>0?x.encounters:0)+1;
     changed=true;
   }
   if(changed){persist();refreshFurigana()}
 },{threshold:0.5});
 $('reading').querySelectorAll('[data-index]').forEach(node=>exposureObserver.observe(node));
}
function render(position){
 if(!current)return;
 const savedPosition=position||capturePosition()||readingSession.positions[current.id]||{scrollY:0};
 $('readerTitle').textContent=current.title;
 const parts=parse(current.text);
 $('reading').innerHTML=parts.map((p,i)=>{
   if(p.raw!==undefined)return esc(p.raw);
   if(p.katakana&&!prefs.katakana)return esc(p.w);
   const ruby=p.r&&/\p{Script=Han}/u.test(p.w)?'<ruby>'+esc(p.w)+'<rt'+(visibleFurigana(p)?'':' style="visibility:hidden"')+'>'+esc(p.r)+'</rt></ruby>':esc(p.w);
   return '<span class="token" role="button" tabindex="0" data-index="'+i+'" aria-label="'+esc(p.w)+'">'+ruby+'</span>';
 }).join('');
 $('reading')._parts=parts;renderedWithEngine=!!engine;$('showFuri').value=prefs.furigana;closePopup();observeReading();
 if(activeView==='reader')restorePosition(current.id,savedPosition);
}
async function openDoc(id){
 saveReadingPosition();const doc=await store('readonly',id);if(!doc)return false;
 current=doc;observedOccurrences=new Set();tab('reader');closeLibrary();
 readingSession.lastId=id;saveSession();$('editText').disabled=false;
 render(readingSession.positions[id]||{scrollY:0});await refreshLibrary();return true;
}
let lastToken;
function closePopup(){ $('panel').style.display='none';$('popupBackdrop').style.display='none' }
function showWord(p,countTap=true){
 selected=p;const x=stateOf(p);if(countTap)x.taps=(x.taps||0)+1;persist();
 const panel=$('panel');panel.style.display='block';$('popupBackdrop').style.display='block';
 panel.innerHTML='<div class="popupHeading"><div><strong>'+esc(p.w)+'</strong><div id="wordReading">'+esc(p.r||'Reading unavailable — no reading guessed')+'</div></div><button id="dismiss" aria-label="Close word helper">×</button></div>'+
   (p.proper?'<p class="muted">Proper name: this dictionary reading may differ in the story.</p>':'')+
   '<p>'+esc(p.m)+'</p><p>Dictionary form: <b>'+esc(p.lemma||p.w)+'</b>'+((p.lemmaReading&&p.lemma!==p.w)?' ('+esc(p.lemmaReading)+')':'')+'</p>'+
   '<p id="wordLevel">Vocabulary: '+esc(p.level)+' · '+esc(p.source)+'</p>'+
   (p.notes?.length?'<p id="conjugation">'+p.notes.map(esc).join(' · ')+'</p>':'')+
   (p.grammar||[]).map(g=>'<div class="grammar"><b>Possible grammar: '+esc(g.pattern)+' · '+esc(g.level)+' · OpenJLPT</b><p>'+esc(g.meaning)+'</p><p>'+esc(g.formation)+'</p><p class="muted">'+esc(g.notes)+'</p></div>').join('')+
   (p.morphology?'<details><summary>Morphological analysis</summary>'+p.morphology.map(t=>'<div>'+esc(t.surface)+' → '+esc(t.lemma)+' · '+esc([t.pos,t.detail,t.type,t.form].filter(v=>v&&v!=='*').join(' / '))+'</div>').join('')+'</details>':'')+
   (p.r&&/\p{Script=Han}/u.test(p.w)?'<label><input id="wordFurigana" type="checkbox" '+(visibleFurigana(p)?'checked':'')+'> Show furigana</label>':'')+
   ((!p.m||p.m.startsWith('Meaning not available')||p.m.startsWith('Morphological analysis unavailable'))&&!x.meaningKnown?'<div class="actions"><button id="onlineLookup">Search dictionary online</button></div>':'');
 if($('wordFurigana'))$('wordFurigana').onchange=e=>{
   const show=e.target.checked;
   // A direct word choice should work even after global Show all / Hide all.
   if(prefs.furigana!=='adaptive'){prefs.furigana='adaptive';savePrefs();$('showFuri').value='adaptive'}
   x.encounters=show?0:x.encounters||0;
   x.readingReset=show;x.furiganaOverride=show?undefined:false;
   delete x.readingKnown;delete x.help;delete x.known;delete x.seen;
   persist();refreshFurigana();
 };
 if($('onlineLookup'))$('onlineLookup').onclick=()=>{if(!navigator.onLine){alert('Online lookup needs a connection.');return}window.open('https://jisho.org/search/'+encodeURIComponent(p.lemma||p.w),'_blank','noopener,noreferrer')};
 $('dismiss').onclick=()=>{closePopup();lastToken?.focus()};$('dismiss').focus();
}
async function loadTokenizer(){
 $('retryTokenizer').disabled=true;tokenizerFailed=false;updateRetry();tokenizerStatus='Loading Japanese tokenizer…';$('tokenizerStatus').textContent=tokenizerStatus;
 try{
   if(!window.kuromoji) {
     await new Promise((resolve,reject)=>{const s=document.createElement('script');const timer=setTimeout(()=>reject(Error('Kuromoji script loading timed out')),30000);s.src=CDN+'build/kuromoji.js';s.onload=()=>{clearTimeout(timer);resolve()};s.onerror=()=>{clearTimeout(timer);reject(Error('Kuromoji script unavailable'))};document.head.append(s)});
   }
   // Kuromoji uses path.join, which corrupts absolute CDN URLs. The worker
   // exposes a same-origin dictionary route backed by pinned, cached CDN bytes.
   await workerReady;
   const tokenizer=await new Promise((resolve,reject)=>{
     const timeout=setTimeout(()=>reject(Error('Dictionary loading timed out')),90000);
     window.kuromoji.builder({dicPath:new URL('./kuromoji-dict/',location.href).pathname}).build((e,t)=>{clearTimeout(timeout);e?reject(e):resolve(t)});
   });
   engine=window.JapaneseMorphology.create(tokenizer,window.JP_WORDS,window.OPENJLPT_VOCAB,window.OPENJLPT_GRAMMAR);
   tokenizerStatus='Japanese morphological tokenizer ready';if(current)render();
 }catch(e){tokenizerFailed=true;tokenizerStatus='Tokenizer unavailable: '+e.message+'. Text remains readable; analysis is unverified.'}
 $('tokenizerStatus').textContent=tokenizerStatus;$('retryTokenizer').disabled=false;updateRetry();
}
let resolveWorker, rejectWorker, workerReady;
function resetWorkerReady(){
 workerReady=new Promise((resolve,reject)=>{resolveWorker=resolve;rejectWorker=reject});
 workerReady.catch(()=>{});
}
resetWorkerReady();
async function cacheOffline(){
 offlineFailed=false;updateRetry();
 try{
   if(!('serviceWorker' in navigator))throw Error('Service workers not supported');
   const registration=await navigator.serviceWorker.register('./sw.js',{updateViaCache:'none'});
   // .ready can resolve to the old v22 worker while the update is installing.
   const incoming=registration.installing||registration.waiting;
   if(incoming&&incoming.state!=='activated')await new Promise((resolve,reject)=>{
     const timer=setTimeout(()=>reject(Error('Service worker update timed out')),60000);
     const check=()=>{if(incoming.state==='activated'){clearTimeout(timer);resolve()}else if(incoming.state==='redundant'){clearTimeout(timer);reject(Error('Service worker installation failed'))}};
     incoming.addEventListener('statechange',check);check();
   });
   await navigator.serviceWorker.ready;
   if(navigator.serviceWorker.controller!==registration.active)await new Promise((resolve,reject)=>{
     const timer=setTimeout(()=>reject(Error('Service worker control timed out')),30000);
     const check=()=>{if(navigator.serviceWorker.controller===registration.active){clearTimeout(timer);navigator.serviceWorker.removeEventListener('controllerchange',check);resolve()}};
     navigator.serviceWorker.addEventListener('controllerchange',check);check();
   });
   resolveWorker();
   const channel=new MessageChannel();
   channel.port1.onmessage=e=>{offlineFailed=!e.data.ok;updateRetry();channel.port1.close();$('offlineStatus').textContent=e.data.ok?'Offline resources ready (tokenizer, dictionaries and reader).':'Offline resources incomplete: '+e.data.error};
   registration.active.postMessage({type:'CACHE_MORPHOLOGY'},[channel.port2]);
 }catch(e){offlineFailed=true;updateRetry();rejectWorker(e);$('offlineStatus').textContent='Offline resources unavailable: '+e.message}
}
$('popupBackdrop').onclick=closePopup;
$('reading').addEventListener('click',e=>{const node=e.target.closest('[data-index]');if(node){lastToken=node;showWord($('reading')._parts[Number(node.dataset.index)])}});
$('reading').addEventListener('keydown',e=>{if(e.key==='Enter'||e.key===' '){const node=e.target.closest('[data-index]');if(node){e.preventDefault();node.click()}}});
// Keep focus within the helper while it is open.
$('panel').addEventListener('keydown',e=>{if(e.key!=='Tab')return;const els=[...$('panel').querySelectorAll('button,input,summary')];const first=els[0],last=els.at(-1);if(e.shiftKey&&document.activeElement===first){e.preventDefault();last.focus()}else if(!e.shiftKey&&document.activeElement===last){e.preventDefault();first.focus()}});
document.addEventListener('keydown',e=>{if(e.key==='Escape'&&!$('preferences').open){if(!$('libraryView').hidden)closeLibrary(true);else if(!$('settingsMenu').hidden){closeSettings();$('settingsButton').focus()}else{closePopup();lastToken?.focus()}}});
$('openText').onclick=async()=>{
 try{const text=$('source').value;if(!text.trim())return alert('Paste Japanese text first.');
 const doc={id:crypto.randomUUID(),title:$('title').value.trim()||'Untitled text',text,updated:Date.now()};
 await store('readwrite',doc);await openDoc(doc.id)}catch(e){alert('Could not cache text: '+e.message)}
};
$('tabPaste').onclick=()=>{$('title').value='';$('source').value='';tab('paste');closeLibrary();$('source').focus()};$('tabCache').onclick=library;
$('closeLibrary').onclick=()=>closeLibrary(true);$('navBackdrop').onclick=()=>closeLibrary(true);
$('settingsButton').onclick=()=>{const open=$('settingsMenu').hidden;closeLibrary();$('settingsMenu').hidden=!open;$('settingsButton').setAttribute('aria-expanded',String(open))};
$('openPreferences').onclick=openPreferences;
$('savePreferences').onclick=()=>{prefs.setupComplete=true;savePrefs();$('preferences').close()};
$('closePreferences').onclick=()=>$('preferences').close();
$('preferences').addEventListener('cancel',e=>{if(!prefs.setupComplete)e.preventDefault()});
$('preferences').addEventListener('close',()=>{if(current&&activeView==='reader')render();$('settingsButton').focus()});
document.addEventListener('click',e=>{if(!e.target.closest('#settingsMenu,#settingsButton'))closeSettings()});
$('libraryView').addEventListener('keydown',e=>{if(e.key!=='Tab')return;const buttons=[...$('libraryView').querySelectorAll('button:not(:disabled)')];const first=buttons[0],last=buttons.at(-1);if(e.shiftKey&&document.activeElement===first){e.preventDefault();last.focus()}else if(!e.shiftKey&&document.activeElement===last){e.preventDefault();first.focus()}});
window.addEventListener('scroll',()=>{clearTimeout(progressTimer);progressTimer=setTimeout(saveReadingPosition,150)},{passive:true});
window.addEventListener('pagehide',saveReadingPosition);
document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='hidden')saveReadingPosition();else if(activeView==='reader')observeReading()});
$('showFuri').onchange=e=>{prefs.furigana=e.target.value;savePrefs();render()};
$('editText').onclick=()=>{if(!current)return;$('title').value=current.title;$('source').value=current.text;tab('paste');closeLibrary()};
$('library').onclick=async e=>{
 const b=e.target.closest('button');if(!b)return;
 if(b.dataset.open)await openDoc(b.dataset.open);
 if(b.dataset.delete&&confirm('Delete this saved text?')){
   const id=b.dataset.delete;await remove(id);delete readingSession.positions[id];
   if(readingSession.lastId===id)readingSession.lastId=null;
   if(current?.id===id){current=null;$('editText').disabled=true;tab('paste')}
   saveSession();await refreshLibrary();
 }
};
$('clearAll').onclick=async()=>{
 if(confirm('Delete all saved texts?')){
   for(const d of await store('readonly','all'))await remove(d.id);
   current=null;readingSession={lastId:null,positions:{}};saveSession();$('editText').disabled=true;tab('paste');await refreshLibrary();
 }
};
function validateBackup(data){
 if(!data||![1,2].includes(data.version)||!Array.isArray(data.docs))throw Error('Invalid backup format');
 if(!data.docs.every(d=>d&&typeof d.id==='string'&&typeof d.text==='string'&&typeof d.title==='string'))throw Error('Invalid chapter in backup');
 if(data.vocab!==undefined&&(!data.vocab||typeof data.vocab!=='object'||Array.isArray(data.vocab)))throw Error('Invalid vocabulary in backup');
 if(Object.entries(data.vocab||{}).some(([k,v])=>['__proto__','constructor','prototype'].includes(k)||!v||typeof v!=='object'||Array.isArray(v)))throw Error('Invalid vocabulary entry');
 if(data.prefs&&(!Object.hasOwn(RANK,data.prefs.level)||typeof data.prefs.katakana!=='boolean'||!['adaptive','all','none'].includes(data.prefs.furigana)))throw Error('Invalid reading preferences');
 return data;
}
$('exportBackup').onclick=async()=>{
 const docs=await store('readonly','all');const a=document.createElement('a');
 a.href=URL.createObjectURL(new Blob([JSON.stringify({version:2,docs,vocab,prefs},null,2)],{type:'application/json'}));a.download='japanese-reader-backup.json';a.click();setTimeout(()=>URL.revokeObjectURL(a.href),1000);
};
$('importBackup').onclick=()=>$('backupFile').click();
$('backupFile').onchange=async e=>{
 try{const file=e.target.files[0];if(!file)return;const data=validateBackup(JSON.parse(await file.text()));
 // A single chapter transaction makes invalid/quota-failed imports atomic.
 await new Promise((resolve,reject)=>{const tx=db.transaction('texts','readwrite');for(const d of data.docs)tx.objectStore('texts').put(d);tx.oncomplete=resolve;tx.onerror=()=>reject(tx.error);tx.onabort=()=>reject(tx.error||Error('Import aborted'))});
 vocab={...vocab,...data.vocab};persist();if(data.prefs){prefs={...prefs,...data.prefs};savePrefs();syncPreferences()}if(current)render();await refreshLibrary();alert('Backup imported.');
 }catch(e){alert('Import failed: '+e.message)}finally{e.target.value=''}
};
function syncPreferences(){$('jlptLevel').value=prefs.level;$('katakanaHelper').checked=prefs.katakana;$('showFuri').value=prefs.furigana}
syncPreferences();
$('jlptLevel').onchange=e=>{prefs.level=e.target.value;savePrefs();render()};
$('katakanaHelper').onchange=e=>{prefs.katakana=e.target.checked;savePrefs();render()};
$('retryTokenizer').onclick=()=>{resetWorkerReady();cacheOffline();loadTokenizer()};
initDB().then(async()=>{
 const docs=await refreshLibrary();
 const resumed=readingSession.lastId&&await openDoc(readingSession.lastId);
 if(!resumed){if(docs.length)await openDoc(docs[0].id);else tab('paste')}
 $('openText').disabled=false;$('tabCache').disabled=false;
 if(!prefs.setupComplete)openPreferences();
}).catch(e=>{$('storageStatus').textContent='Chapter storage unavailable: '+e.message});
loadTokenizer();cacheOffline();
