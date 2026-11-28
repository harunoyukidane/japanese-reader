'use strict';
const $ = id => document.getElementById(id);
const DB = 'jp-reader-v2'; // Keep existing chapters and IDs intact.
const RELEASE = 'morphology-v23';
const CDN = 'https://cdn.jsdelivr.net/npm/kuromoji@0.1.2/';
const esc = s => String(s ?? '').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const readJSON = (key,fallback) => {try{return JSON.parse(localStorage.getItem(key)) ?? fallback}catch{return fallback}};
const saveJSON = (key,value) => {try{localStorage.setItem(key,JSON.stringify(value))}catch{$('storageStatus').textContent='Changes are in memory. Export a backup to keep them.'}};
let db, current=null, selected=null, engine=null;
let prefs={level:'N5',katakana:true,furigana:'adaptive',...readJSON('jp-reader-prefs',{})};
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
function tab(which){
 for(const name of ['paste','library','reader'])$(name+'View').style.display=which===name?'block':'none';
 $('tabPaste').classList.toggle('active',which==='paste');$('tabCache').classList.toggle('active',which==='library');closePopup();
}
async function library(){
 tab('library');const docs=await store('readonly','all');docs.sort((a,b)=>(b.updated||0)-(a.updated||0));
 $('library').innerHTML=docs.length?docs.map(d=>'<div class="entry"><strong>'+esc(d.title)+'</strong><div class="muted">'+d.text.length+' characters</div><button data-open="'+esc(d.id)+'">Read</button><button data-delete="'+esc(d.id)+'">Delete</button></div>').join(''):'<p class="muted">No cached text yet.</p>';
}
function parse(text){
 // Without morphology, preserve text and offer manual lookup without guessed
 // readings, dictionary forms, or fabricated JLPT levels.
 if(!engine)return [...text.matchAll(/\s+|[^\s。、！？「」『』（）]+|[。、！？「」『』（）]/gu)].map(m=>
   /^[\s。、！？「」『』（）]+$/.test(m[0])?{raw:m[0]}:{w:m[0],r:'',lemma:m[0],m:'Morphological analysis unavailable. Reconnect and retry the tokenizer.',level:'Unclassified',source:'Not classified by OpenJLPT',notes:[],grammar:[],unknown:true});
 return engine.analyze(text);
}
function visibleFurigana(p){
 if(prefs.furigana==='all')return true;
 if(prefs.furigana==='none')return false;
 const x=stateOf(p);
 if(typeof x.furiganaOverride==='boolean')return x.furiganaOverride;
 return !!x.help || !(x.readingKnown===true || (x.known>=2&&x.seen>=3) || (RANK[p.level]&&RANK[p.level]<=RANK[prefs.level]));
}
function render(){
 if(!current)return;
 $('readerTitle').textContent=current.title;
 const parts=parse(current.text);
 $('reading').innerHTML=parts.map((p,i)=>{
   if(p.raw!==undefined)return esc(p.raw);
   if(p.katakana&&!prefs.katakana)return esc(p.w);
   const ruby=p.r&&/\p{Script=Han}/u.test(p.w)?'<ruby>'+esc(p.w)+'<rt'+(visibleFurigana(p)?'':' style="visibility:hidden"')+'>'+esc(p.r)+'</rt></ruby>':esc(p.w);
   return '<span class="token" role="button" tabindex="0" data-index="'+i+'" aria-label="'+esc(p.w)+'">'+ruby+'</span>';
 }).join('');
 $('reading')._parts=parts;$('showFuri').value=prefs.furigana;closePopup();
}
async function openDoc(id){current=await store('readonly',id);if(!current)return;tab('reader');render();window.scrollTo(0,0)}
let lastToken;
function closePopup(){ $('panel').style.display='none';$('popupBackdrop').style.display='none' }
function showWord(p,countTap=true){
 selected=p;const x=stateOf(p);if(countTap)x.taps=(x.taps||0)+1;persist();
 const panel=$('panel');panel.style.display='block';$('popupBackdrop').style.display='block';
 panel.innerHTML='<strong>'+esc(p.w)+'</strong><div id="wordReading">'+esc(p.r||'Reading unavailable — no reading guessed')+'</div>'+
   (p.proper?'<p class="muted">Proper name: this dictionary reading may differ in the story.</p>':'')+
   '<p>'+esc(p.m)+'</p><p>Dictionary form: <b>'+esc(p.lemma||p.w)+'</b>'+((p.lemmaReading&&p.lemma!==p.w)?' ('+esc(p.lemmaReading)+')':'')+'</p>'+
   '<p id="wordLevel">Vocabulary: '+esc(p.level)+' · '+esc(p.source)+'</p>'+
   (p.notes?.length?'<p id="conjugation">'+p.notes.map(esc).join(' · ')+'</p>':'')+
   (p.grammar||[]).map(g=>'<div class="grammar"><b>Possible grammar: '+esc(g.pattern)+' · '+esc(g.level)+' · OpenJLPT</b><p>'+esc(g.meaning)+'</p><p>'+esc(g.formation)+'</p><p class="muted">'+esc(g.notes)+'</p></div>').join('')+
   (p.morphology?'<details><summary>Morphological analysis</summary>'+p.morphology.map(t=>'<div>'+esc(t.surface)+' → '+esc(t.lemma)+' · '+esc([t.pos,t.detail,t.type,t.form].filter(v=>v&&v!=='*').join(' / '))+'</div>').join('')+'</details>':'')+
   '<p>Personal familiarity: <span id="familiarityLabel">'+esc(x.familiarity||'Not rated')+'</span></p><div class="actions">'+['New','Learning','Familiar','Known'].map(v=>'<button data-familiarity="'+v+'">'+v+'</button>').join('')+'</div>'+
   '<div class="actions"><button id="meaningKnown">I know the meaning</button><button id="readingKnown">I know the reading</button><button id="needHelp">Need reading help</button></div>'+
   (p.r&&/\p{Script=Han}/u.test(p.w)?'<label><input id="wordFurigana" type="checkbox" '+(visibleFurigana(p)?'checked':'')+'> Show this word’s furigana in adaptive mode</label>':'')+
   '<div class="actions"><button id="onlineLookup">Search dictionary online</button><button id="dismiss">Close</button></div>';
 panel.querySelectorAll('[data-familiarity]').forEach(b=>b.onclick=()=>{x.familiarity=b.dataset.familiarity;persist();$('familiarityLabel').textContent=x.familiarity});
 function updateReading(known){x.readingKnown=known;x.furiganaOverride=!known;x.help=!known;if(!known)x.helpEvents=(x.helpEvents||0)+1;persist();render();showWord(p,false)}
 $('meaningKnown').onclick=()=>{x.meaningKnown=true;persist();$('meaningKnown').textContent='Meaning marked known'};
 $('readingKnown').onclick=()=>updateReading(true);$('needHelp').onclick=()=>updateReading(false);
 if($('wordFurigana'))$('wordFurigana').onchange=e=>updateReading(!e.target.checked);
 $('onlineLookup').onclick=()=>{if(!navigator.onLine){alert('Online lookup needs a connection.');return}window.open('https://jisho.org/search/'+encodeURIComponent(p.lemma||p.w),'_blank','noopener,noreferrer')};
 $('dismiss').onclick=()=>{closePopup();lastToken?.focus()};$('dismiss').focus();
}
async function loadTokenizer(){
 $('retryTokenizer').disabled=true;tokenizerStatus='Loading Japanese tokenizer…';$('tokenizerStatus').textContent=tokenizerStatus;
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
 }catch(e){tokenizerStatus='Tokenizer unavailable: '+e.message+'. Text remains readable; analysis is unverified.'}
 $('tokenizerStatus').textContent=tokenizerStatus;$('retryTokenizer').disabled=false;
}
let resolveWorker, rejectWorker;
const workerReady=new Promise((resolve,reject)=>{resolveWorker=resolve;rejectWorker=reject});
// Avoid an unhandled rejection if the script download fails before the worker.
workerReady.catch(()=>{});
async function cacheOffline(){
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
   channel.port1.onmessage=e=>{$('offlineStatus').textContent=e.data.ok?'Offline resources ready (tokenizer, dictionaries and reader).':'Offline resources incomplete: '+e.data.error};
   registration.active.postMessage({type:'CACHE_MORPHOLOGY'},[channel.port2]);
 }catch(e){rejectWorker(e);$('offlineStatus').textContent='Offline resources unavailable: '+e.message}
}
$('popupBackdrop').onclick=closePopup;
$('reading').addEventListener('click',e=>{const node=e.target.closest('[data-index]');if(node){lastToken=node;showWord($('reading')._parts[Number(node.dataset.index)])}});
$('reading').addEventListener('keydown',e=>{if(e.key==='Enter'||e.key===' '){const node=e.target.closest('[data-index]');if(node){e.preventDefault();node.click()}}});
// Keep focus within the helper while it is open.
$('panel').addEventListener('keydown',e=>{if(e.key!=='Tab')return;const els=[...$('panel').querySelectorAll('button,input,summary')];const first=els[0],last=els.at(-1);if(e.shiftKey&&document.activeElement===first){e.preventDefault();last.focus()}else if(!e.shiftKey&&document.activeElement===last){e.preventDefault();first.focus()}});
document.addEventListener('keydown',e=>{if(e.key==='Escape'){closePopup();lastToken?.focus()}});
$('openText').onclick=async()=>{
 try{const text=$('source').value;if(!text.trim())return alert('Paste Japanese text first.');
 const doc={id:crypto.randomUUID(),title:$('title').value.trim()||'Untitled text',text,updated:Date.now()};
 await store('readwrite',doc);await openDoc(doc.id)}catch(e){alert('Could not cache text: '+e.message)}
};
$('tabPaste').onclick=()=>tab('paste');$('tabCache').onclick=library;$('back').onclick=library;
$('showFuri').onchange=e=>{prefs.furigana=e.target.value;savePrefs();render()};
$('editText').onclick=()=>{$('title').value=current.title;$('source').value=current.text;tab('paste')};
$('library').onclick=async e=>{const b=e.target.closest('button');if(!b)return;if(b.dataset.open)await openDoc(b.dataset.open);if(b.dataset.delete&&confirm('Delete this cached text?')){await remove(b.dataset.delete);await library()}};
$('clearAll').onclick=async()=>{if(confirm('Delete all cached texts?')){for(const d of await store('readonly','all'))await remove(d.id);await library()}};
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
 vocab={...vocab,...data.vocab};persist();if(data.prefs){prefs={...prefs,...data.prefs};savePrefs();syncPreferences()}if(current)render();alert('Backup imported.');
 }catch(e){alert('Import failed: '+e.message)}finally{e.target.value=''}
};
function syncPreferences(){$('jlptLevel').value=prefs.level;$('katakanaHelper').checked=prefs.katakana;$('showFuri').value=prefs.furigana}
syncPreferences();
$('jlptLevel').onchange=e=>{prefs.level=e.target.value;savePrefs();render()};
$('katakanaHelper').onchange=e=>{prefs.katakana=e.target.checked;savePrefs();render()};
$('retryTokenizer').onclick=()=>{loadTokenizer();cacheOffline()};
initDB().then(()=>{tab('paste');$('openText').disabled=false}).catch(e=>{$('storageStatus').textContent='Chapter storage unavailable: '+e.message});
loadTokenizer();cacheOffline();
