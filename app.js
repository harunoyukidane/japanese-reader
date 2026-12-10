'use strict';
const $ = id => document.getElementById(id);
const DB = 'jp-reader-v2'; // Keep existing chapters and IDs intact.
const RELEASE = 'reader-v40';
const CDN = 'https://cdn.jsdelivr.net/npm/kuromoji@0.1.2/';
const esc = s => String(s ?? '').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const readJSON = (key,fallback) => {try{return JSON.parse(localStorage.getItem(key)) ?? fallback}catch{return fallback}};
const saveJSON = (key,value) => {try{localStorage.setItem(key,JSON.stringify(value))}catch{$('storageStatus').textContent='Changes are in memory. Export a backup to keep them.'}};
let db, current=null, selected=null, engine=null;
let pendingWrites=0;
let dictionary, currentAnnotation, indexedEngine, indexingCore, shellPreparation;
const preparing = new Map();
let docs=[], view, scrollTimer, clampedScroll;
const progressKey='jp-reader-progress';
let progress=readJSON(progressKey,{});
if(!progress || typeof progress!=='object' || Array.isArray(progress))progress={};
let positions=new Map(Object.entries(progress.positions||{}));
let needsSetup=readJSON('jp-reader-prefs',null)===null;
history.scrollRestoration='manual';
const HIDE_AFTER=5;
let observedOccurrences=new Set(), exposureObserver;
let tokenizerFailed=false, offlineFailed=false;
function updateRetry(){ $('retryTokenizer').hidden=!(tokenizerFailed||offlineFailed) }
const appearances=['light','dark','paper'];
let prefs={level:'N5',katakana:true,furigana:'adaptive',appearance:'light',...readJSON('jp-reader-prefs',{})};
if(!appearances.includes(prefs.appearance))prefs.appearance='light';
let vocab=readJSON('jp-vocab-v2',{});
if(!vocab || typeof vocab!=='object'||Array.isArray(vocab))vocab={};
let tokenizerStatus='Loading Japanese tokenizer…';
const bundledData=`Fantasy/SF: ${(window.GENRE_WORDS||[]).length} entries · OpenJLPT: ${(window.OPENJLPT_VOCAB||[]).length} vocabulary entries · ${(window.OPENJLPT_GRAMMAR||[]).length} grammar entries`;
function showDataStatus(status){$('dataStatus').textContent=status+' · '+bundledData}
showDataStatus('Checking JMdict data…');
const RANK={none:0,N5:1,N4:2,N3:3,N2:4,N1:5};
function persist(keys=Object.keys(vocab)){
 const updatedAt=Date.now();
 for(const key of keys)vocab[key].updatedAt=updatedAt;
 saveJSON('jp-vocab-v2',vocab);
 if(db)ReaderJMdict.transaction(db,['readingProgress'],'readwrite',({readingProgress})=>{
   for(const key of keys)readingProgress.put({key,state:vocab[key]},key);
 }).catch(error=>{$('storageStatus').textContent='Could not save word progress to IndexedDB: '+error.message});
}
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
 const r=indexedDB.open(DB,3);
 r.onupgradeneeded=()=>ChapterPreparation.upgrade(r.result,r.transaction);
 r.onsuccess=()=>{
   db=r.result;
   db.onversionchange=()=>db.close();
   dictionary=ReaderJMdict.create(db,new URL('./jmdict/',location.href),showDataStatus);
   resolve();
 };
 r.onblocked=()=>{$('storageStatus').textContent='Close other Japanese Reader tabs to finish upgrading storage.'};
 r.onerror=()=>reject(r.error);
})}
function store(mode,val){return new Promise((resolve,reject)=>{
 const tx=db.transaction('chapters',mode),s=tx.objectStore('chapters');
 const r=mode==='readonly'?(val==='all'?s.getAll():s.get(val)):s.put(val);
 let result;r.onsuccess=()=>{result=r.result};
 tx.oncomplete=()=>resolve(result);tx.onerror=()=>reject(tx.error);tx.onabort=()=>reject(tx.error||Error('Storage transaction aborted'));
})}
function remove(id){
 return ReaderJMdict.transaction(db,['chapters','annotations'],'readwrite',({chapters,annotations})=>{
   if(id===undefined){chapters.clear();annotations.clear()}
   else {chapters.delete(id);annotations.delete(IDBKeyRange.bound([id],[id,Number.MAX_SAFE_INTEGER]))}
 });
}
async function loadDictionary(targetEngine=engine){
 try{
   const {manifest,entries}=await dictionary.initialize();
   if(targetEngine && indexedEngine!==targetEngine){
     if(indexingCore?.engine!==targetEngine){
       const pending=targetEngine.setCommon(entries).then(()=>{indexedEngine=targetEngine});
       indexingCore={engine:targetEngine,pending};
     }
     await indexingCore.pending;
   }
   showDataStatus(`JMdict common: ${manifest.common.entries.toLocaleString()} entries · ${ReaderJMdict.formatBytes(manifest.common.bytes)} · stored offline`);
   return {dictionary,manifest};
 }catch(error){
   showDataStatus('JMdict unavailable: '+error.message);
   throw error;
 }
}
function showChapterStatus(status,error){
 $('chapterStatus').textContent=status+(error?' · '+error:'');
 $('retryChapter').hidden=status!=='Partially prepared';
}
async function prepareCurrent(retry=false){
 const doc=current;
 if(!doc)return;
 const selectedChapter=()=>current?.id===doc.id&&current.text===doc.text;
 const report=(status,error)=>{if(selectedChapter())showChapterStatus(status,error)};
 try{
   const saved=await ChapterPreparation.load(db,doc);
   if(!selectedChapter())return;
   if(saved){
     currentAnnotation=saved;
     refreshReader();
     if(!retry){report(saved.status,saved.error);return}
   }
   if(!engine){
     if(tokenizerFailed)report('Partially prepared','Reconnect and retry the tokenizer.');
     return;
   }
   const targetEngine=engine;
   let job=preparing.get(doc.id);
   if(job?.text!==doc.text){
     const pending=ChapterPreparation.prepare(doc,targetEngine,()=>loadDictionary(targetEngine),shellPreparation,
       detail=>report('Preparing',detail),parts=>{
         if(selectedChapter()&&!currentAnnotation){currentAnnotation={parts};refreshReader()}
       }).then(async result=>{
       try{
         if(!await ChapterPreparation.save(db,doc,result))return ChapterPreparation.load(db,doc);
       }catch(error){
         return {...result,status:'Partially prepared',error:'Could not save annotations: '+error.message};
       }
       return result;
     });
     job={text:doc.text,pending};
     preparing.set(doc.id,job);
   }
   report('Preparing');
   let result;
   try{result=await job.pending}
   finally{if(preparing.get(doc.id)===job)preparing.delete(doc.id)}
   if(selectedChapter()&&result){
     currentAnnotation=result;
     refreshReader();
     report(result.status,result.error);
   }
 }catch(error){report('Partially prepared','Could not prepare chapter: '+error.message)}
}
function showView(which){
 view=which;
 if(which!=='reader')exposureObserver?.disconnect();
 $('pasteView').hidden=which!=='paste';
 $('readerView').hidden=which!=='reader';
 $('back').hidden=!current;
 closePopup();
}
function readingPosition(){
 return clampedScroll?.actual===window.scrollY?clampedScroll.requested:window.scrollY;
}
function saveProgress(){
 clearTimeout(scrollTimer);
 if(current&&view==='reader')positions.set(current.id,readingPosition());
 saveJSON(progressKey,{id:current?.id,positions:Object.fromEntries(positions)});
}
function renderAt(position){
 render();
 window.scrollTo(0,position);
 clampedScroll=window.scrollY<position?{actual:window.scrollY,requested:position}:null;
}
function showPaste(focus=false){
 if(current&&view==='reader')saveProgress();
 showView('paste');
 window.scrollTo(0,0);
 if(focus)$('pasteHeading').focus({preventScroll:true});
}
async function refreshLibrary(){
 docs=await store('readonly','all');
 docs.sort((a,b)=>(b.updated||0)-(a.updated||0));
}
function renderLibrary(){
 $('library').innerHTML=docs.length?docs.map(d=>
   '<div class="entry"><button data-open="'+esc(d.id)+'"'+(d.id===current?.id?' aria-current="true"':'')+'>'+
   esc(d.title)+'<span class="muted">'+d.text.length+' characters</span></button>'+
   '<button data-delete="'+esc(d.id)+'" aria-label="Delete '+esc(d.title)+'">Delete</button></div>'
 ).join(''):'<p class="muted">No cached text yet.</p>';
 $('clearAll').disabled=!docs.length;
}
function openDialog(id){
 closePopup();
 $(id).showModal();
}
function showLibrary(){
 renderLibrary();
 openDialog('libraryView');
 $('tabCache').setAttribute('aria-expanded','true');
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
 if(!currentAnnotation||!('IntersectionObserver' in window))return;
 exposureObserver=new IntersectionObserver(entries=>{
   const changed=new Set();
   for(const entry of entries){
     if(!entry.isIntersecting||document.visibilityState!=='visible')continue;
     const index=Number(entry.target.dataset.index),p=$('reading')._parts[index];
     if(!p?.r||! /\p{Script=Han}/u.test(p.w))continue;
     const id=index+'|'+keyOf(p);
     if(observedOccurrences.has(id))continue;
     observedOccurrences.add(id);
     const x=stateOf(p);x.encounters=(Number.isSafeInteger(x.encounters)&&x.encounters>0?x.encounters:0)+1;
     changed.add(keyOf(p));
   }
   if(changed.size){persist(changed);refreshFurigana()}
 },{threshold:0.5});
 $('reading').querySelectorAll('[data-index]').forEach(node=>exposureObserver.observe(node));
}
function render(){
 if(!current)return;
 $('readerTitle').textContent=current.title;
 const parts=currentAnnotation?.parts|| (engine ? [{raw:current.text}] : parse(current.text));
 $('reading').innerHTML=parts.map((p,i)=>{
   if(p.raw!==undefined)return esc(p.raw);
   if(p.katakana&&!prefs.katakana)return esc(p.w);
   const ruby=p.r&&/\p{Script=Han}/u.test(p.w)?'<ruby>'+esc(p.w)+'<rt'+(visibleFurigana(p)?'':' style="visibility:hidden"')+'>'+esc(p.r)+'</rt></ruby>':esc(p.w);
   return '<span class="token" role="button" tabindex="0" data-index="'+i+'" aria-label="'+esc(p.w)+'">'+ruby+'</span>';
 }).join('');
 $('reading')._parts=parts;$('showFuri').value=prefs.furigana;closePopup();observeReading();
}
function openDoc(doc,focus=false){
 if(current&&view==='reader')saveProgress();
 if(current?.id!==doc.id||current.text!==doc.text){
   observedOccurrences=new Set();
   currentAnnotation=null;
   showChapterStatus('Preparing');
 }
 current=doc;
 showView('reader');
 const saved=positions.get(doc.id);
 renderAt(Number.isFinite(saved)&&saved>0?saved:0);
 saveProgress();
 if(focus)$('readerTitle').focus({preventScroll:true});
 prepareCurrent();
}
function refreshReader(){
 if(current&&view==='reader')renderAt(readingPosition());
}
window.addEventListener('scroll',()=>{
 if(!current||view!=='reader')return;
 clearTimeout(scrollTimer);
 scrollTimer=setTimeout(saveProgress,150);
},{passive:true});
window.addEventListener('pagehide',()=>{if(current&&view==='reader')saveProgress()});
let lastToken;
function closePopup(){ $('panel').style.display='none';$('popupBackdrop').style.display='none' }
function showWord(p,countTap=true){
 selected=p;const x=stateOf(p),key=keyOf(p);if(countTap)x.taps=(x.taps||0)+1;persist([key]);
 const panel=$('panel');panel.style.display='block';$('popupBackdrop').style.display='block';
 panel.innerHTML='<div class="popupHeading"><div><strong>'+esc(p.w)+'</strong><div id="wordReading">'+esc(p.r||'Reading unavailable — no reading guessed')+'</div></div><button id="dismiss" aria-label="Close word helper">×</button></div>'+
   (p.proper?'<p class="muted">Proper name: this dictionary reading may differ in the story.</p>':'')+
   '<p>'+esc(p.m)+(p.senses?.length?' <small>'+esc(p.senses[0].source)+'</small>':'')+'</p>'+
   (p.senses?.length>1?'<details><summary>Other possible meanings</summary><ul>'+p.senses.slice(1).map(s=>'<li>'+esc(s.m)+' <small>'+esc(s.source)+'</small></li>').join('')+'</ul></details>':'')+
   (p.alternateReadings?.length?'<p class="muted">Other dictionary readings: '+p.alternateReadings.map(esc).join(' · ')+'</p>':'')+
   (p.lookupStatus==='unavailable'?'<p class="muted">Extended dictionary lookup incomplete. Retry chapter preparation when online.</p>':'')+
   '<p>Dictionary form: <b>'+esc(p.lemma||p.w)+'</b>'+((p.lemmaReading&&p.lemma!==p.w)?' ('+esc(p.lemmaReading)+')':'')+'</p>'+
   '<p id="wordLevel">Vocabulary: '+esc(p.level)+' · '+esc(p.source)+'</p>'+
   (p.notes?.length?'<p id="conjugation">'+p.notes.map(esc).join(' · ')+'</p>':'')+
   (p.grammar||[]).map(g=>'<div class="grammar"><b>Possible grammar: '+esc(g.pattern)+' · '+esc(g.level)+' · OpenJLPT</b><p>'+esc(g.meaning)+'</p><p>'+esc(g.formation)+'</p><p class="muted">'+esc(g.notes)+'</p></div>').join('')+
   (p.morphology?'<details><summary>Morphological analysis</summary>'+p.morphology.map(t=>'<div>'+esc(t.surface)+' → '+esc(t.lemma)+' · '+esc([t.pos,t.detail,t.type,t.form].filter(v=>v&&v!=='*').join(' / '))+'</div>').join('')+'</details>':'')+
   (p.r&&/\p{Script=Han}/u.test(p.w)?'<label><input id="wordFurigana" type="checkbox" '+(visibleFurigana(p)?'checked':'')+'> Show furigana</label>':'')+
   ' <label>Familiarity <select id="wordFamiliarity">'+['','New','Learning','Familiar','Known'].map(rating=>'<option value="'+rating+'"'+((x.familiarity||'')===rating?' selected':'')+'>'+(rating||'Not rated')+'</option>').join('')+'</select></label>'+
   ((!p.m||p.m.startsWith('Meaning not available')||p.m.startsWith('Morphological analysis unavailable'))&&!x.meaningKnown?'<div class="actions"><button id="onlineLookup">Search dictionary online</button></div>':'');
 if($('wordFurigana'))$('wordFurigana').onchange=e=>{
   const show=e.target.checked;
   // A direct word choice should work even after global Show all / Hide all.
   if(prefs.furigana!=='adaptive'){prefs.furigana='adaptive';savePrefs();$('showFuri').value='adaptive'}
   x.encounters=show?0:x.encounters||0;
   x.readingReset=show;x.furiganaOverride=show?undefined:false;
   delete x.readingKnown;delete x.help;delete x.known;delete x.seen;
   persist([key]);refreshFurigana();
 };
 $('wordFamiliarity').onchange=e=>{
   if(e.target.value)x.familiarity=e.target.value;
   else delete x.familiarity;
   persist([key]);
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
   engine=window.JapaneseMorphology.create(tokenizer,window.JP_WORDS,window.OPENJLPT_VOCAB,window.OPENJLPT_GRAMMAR,window.GENRE_WORDS||[]);
   tokenizerStatus='Japanese morphological tokenizer ready';
 }catch(e){tokenizerFailed=true;tokenizerStatus='Tokenizer unavailable: '+e.message+'. Text remains readable; analysis is unverified.'}
 $('tokenizerStatus').textContent=tokenizerStatus;$('retryTokenizer').disabled=false;updateRetry();
 if(current)prepareCurrent();
}
let resolveWorker, rejectWorker, workerReady;
function resetWorkerReady(){
 workerReady=new Promise((resolve,reject)=>{resolveWorker=resolve;rejectWorker=reject});
 workerReady.catch(()=>{});
}
resetWorkerReady();
const updateDraftKey='jp-reader-update-draft';
const updateAttemptKey='jp-reader-update-attempt';
let updateRegistration, reloadTimer;
function reloadForRelease(nextRelease){
 clearTimeout(reloadTimer);
 const editing=['title','source'].includes(document.activeElement?.id);
 if(!view||pendingWrites||editing||document.querySelector('dialog[open]')||$('panel').style.display==='block'){
   reloadTimer=setTimeout(()=>reloadForRelease(nextRelease),1000);
   return;
 }
 try{
   const attempt=RELEASE+'→'+nextRelease;
   if(sessionStorage.getItem(updateAttemptKey)===attempt)return;
   sessionStorage.setItem(updateDraftKey,JSON.stringify({
     title:$('title').value, text:$('source').value, paste:view==='paste'
   }));
   sessionStorage.setItem(updateAttemptKey,attempt);
 }catch{return}
 if(current&&view==='reader')saveProgress();
 location.reload();
}
function restoreUpdateDraft(){
 try{
   const draft=JSON.parse(sessionStorage.getItem(updateDraftKey));
   sessionStorage.removeItem(updateDraftKey);
   if(!draft)return;
   $('title').value=draft.title;
   $('source').value=draft.text;
   if(draft.paste)showPaste();
 }catch{}
}
function checkControllerRelease(){
 const controller=navigator.serviceWorker.controller;
 if(!controller)return;
 const channel=new MessageChannel();
 const timer=setTimeout(()=>channel.port1.close(),2000);
 channel.port1.onmessage=({data})=>{
   clearTimeout(timer);
   channel.port1.close();
   if(controller!==navigator.serviceWorker.controller)return;
   const version=/^reader-v(\d+)$/.exec(data?.release);
   if(version&&Number(version[1])>Number(RELEASE.slice('reader-v'.length)))reloadForRelease(data.release);
 };
 try{controller.postMessage({type:'GET_RELEASE'},[channel.port2])}catch{clearTimeout(timer);channel.port1.close()}
}
function watchForUpdates(registration){
 if(updateRegistration)return;
 updateRegistration=registration;
 navigator.serviceWorker.addEventListener('controllerchange',checkControllerRelease);
 const check=()=>{
   if(navigator.onLine&&document.visibilityState==='visible')registration.update().catch(()=>{});
 };
 window.addEventListener('online',check);
 document.addEventListener('visibilitychange',check);
 setInterval(check,5*60*1000);
 checkControllerRelease();
}
async function cacheOffline(){
 offlineFailed=false;updateRetry();
 try{
   if(!('serviceWorker' in navigator))throw Error('Service workers not supported');
   const registration=await navigator.serviceWorker.register('./sw.js',{updateViaCache:'none'});
   watchForUpdates(registration);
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
   await new Promise((resolve,reject)=>{
     const channel=new MessageChannel();
     const timer=setTimeout(()=>{channel.port1.close();reject(Error('Offline storage timed out'))},60000);
     channel.port1.onmessage=e=>{
       clearTimeout(timer);channel.port1.close();
       if(e.data.ok)resolve();else reject(Error(e.data.error));
     };
     registration.active.postMessage({type:'CACHE_MORPHOLOGY'},[channel.port2]);
   });
   $('offlineStatus').textContent='Offline reader and tokenizer ready';
   return true;
 }catch(e){offlineFailed=true;updateRetry();rejectWorker(e);$('offlineStatus').textContent='Offline resources unavailable: '+e.message;return false}
}
$('popupBackdrop').onclick=closePopup;
$('reading').addEventListener('click',e=>{const node=e.target.closest('[data-index]');if(node){lastToken=node;showWord($('reading')._parts[Number(node.dataset.index)])}});
$('reading').addEventListener('keydown',e=>{if(e.key==='Enter'||e.key===' '){const node=e.target.closest('[data-index]');if(node){e.preventDefault();node.click()}}});
// Keep focus within the helper while it is open.
$('panel').addEventListener('keydown',e=>{if(e.key!=='Tab')return;const els=[...$('panel').querySelectorAll('button,input,select,summary')];const first=els[0],last=els.at(-1);if(e.shiftKey&&document.activeElement===first){e.preventDefault();last.focus()}else if(!e.shiftKey&&document.activeElement===last){e.preventDefault();first.focus()}});
document.addEventListener('keydown',e=>{
 if(e.key==='Escape'&&$('panel').style.display==='block'){closePopup();lastToken?.focus()}
});
$('openText').onclick=async()=>{
 const text=$('source').value;
 if(!text.trim())return alert('Paste Japanese text first.');
 $('openText').disabled=true;
 pendingWrites++;
 try{
   const doc={id:crypto.randomUUID(),title:$('title').value.trim()||'Untitled text',text,updated:Date.now()};
   await store('readwrite',doc);
   docs.unshift(doc);
   $('title').value='';$('source').value='';
   $('libraryView').close();
   openDoc(doc,true);
 }catch(e){alert('Could not cache text: '+e.message)}
 finally{pendingWrites--;$('openText').disabled=false}
};
$('tabPaste').onclick=()=>openDialog('addReading');
$('choosePaste').onclick=()=>{
 $('addReading').close();
 showPaste(true);
};
$('chooseImport').onclick=()=>$('readingFile').click();

let importAttempt=null;
const photoExtensions=new Set(['jpg','jpeg','png','webp','avif','heic','heif']);

function showImportPreview(attempt,book,review=false){
 attempt.book=book;
 attempt.review=review;
 $('fileImportTitle').textContent=book.title;
 const {chapters,skipped}=book;
 const count=chapters.length===1?'1 chapter':chapters.length+' chapters';
 const unit=attempt.format==='EPUB'?'section':'page';
 const skippedMessage=skipped===1?' 1 '+unit+' has no readable text.':skipped?' '+skipped+' '+unit+'s have no readable text.':'';
 $('fileImportStatus').textContent=count+' ready to import.'+skippedMessage;
 $('fileImportPreview').hidden=review;
 $('fileOcrReview').hidden=!review;
 if(review){
   $('fileOcrPage').replaceChildren(...chapters.map((chapter,index)=>new Option('Page '+chapter.page,index)));
   $('fileOcrText').value=chapters[0].text;
 }else{
   const preview=Array.from(chapters[0].text.slice(0,1000));
   $('fileImportPreview').textContent=preview.slice(0,500).join('')+(preview.length>500?'…':'');
 }
 $('fileImportDetails').hidden=false;
 $('saveImport').disabled=false;
 $('saveImport').hidden=false;
}

$('readingFile').onchange=async e=>{
 const file=e.target.files[0];
 e.target.value='';
 if(!file)return;
 const extension=file.name.split('.').pop().toLowerCase();
 const format=extension==='pdf'?'PDF':extension==='epub'?'EPUB':photoExtensions.has(extension)?'photo':null;
 importAttempt?.controller.abort();
 const attempt={file,format,book:null,sourceBook:null,saving:false,controller:new AbortController()};
 importAttempt=attempt;
 $('addReading').close();
 $('fileImportHeading').textContent=format?'Import '+format:'Import file';
 $('fileImportStatus').textContent=format?'Reading '+format+'…':'Choose an EPUB, PDF, or supported photo.';
 $('fileOcrOptions').hidden=format!=='photo';
 $('startOcr').disabled=false;
 $('fileImportDetails').hidden=true;
 $('saveImport').hidden=true;
 openDialog('fileImport');
 if(!format)return;
 if(format==='photo'){
   $('fileImportStatus').textContent=file.name;
   return;
 }
 try{
   const book=format==='PDF'
     ? await (await import('./pdf-import.mjs?v=32')).readPdf(file,attempt.controller.signal)
     : await ReaderEpub.readBook(file);
   if(importAttempt!==attempt||!$('fileImport').open)return;
   attempt.sourceBook=book;
   $('fileOcrOptions').hidden=!book.scannedPages?.length;
   if(book.chapters.length)showImportPreview(attempt,book);
   else $('fileImportStatus').textContent='This PDF has no selectable text. Use OCR to read the scanned pages.';
 }catch(error){
   if(importAttempt===attempt)$('fileImportStatus').textContent=error.message;
 }
};
$('startOcr').onclick=async()=>{
 const attempt=importAttempt;
 if(!attempt||attempt.saving||$('startOcr').disabled)return;
 const signal=attempt.controller.signal;
 const vertical=$('fileOcrDirection').value==='vertical';
 const pages=attempt.sourceBook?.scannedPages ?? null;
 $('startOcr').disabled=true;
 $('saveImport').hidden=true;
 $('fileImportDetails').hidden=true;
 $('fileImportStatus').textContent='Starting Japanese OCR…';
 try{
   const {recognizeScan}=await import('./ocr-import.mjs?v=32');
   const recognized=await recognizeScan(attempt.file,pages,vertical,signal,(number,total)=>{
     if(importAttempt===attempt)$('fileImportStatus').textContent='Recognizing image '+number+' of '+total+'…';
   });
   if(importAttempt!==attempt||signal.aborted)return;
   if(!recognized.length)throw Error('OCR found no text. Try a clearer image or a different text direction.');
   const source=attempt.sourceBook;
   const title=source?.title||attempt.file.name.replace(/\.[^.]+$/,'')||'Photo';
   const chapters=[...(source?.chapters||[]).map(chapter=>({...chapter})),...recognized].sort((a,b)=>a.page-b.page);
   const skipped=(pages?.length||1)-recognized.length;
   showImportPreview(attempt,{title,chapters,skipped},true);
 }catch(error){
   if(importAttempt===attempt&&!signal.aborted){
     if(attempt.book)showImportPreview(attempt,attempt.book,attempt.review);
     $('fileImportStatus').textContent=error.message;
   }
 }finally{
   if(importAttempt===attempt)$('startOcr').disabled=false;
 }
};
$('fileOcrPage').onchange=()=>{
 $('fileOcrText').value=importAttempt.book.chapters[$('fileOcrPage').value].text;
};
$('fileOcrText').oninput=()=>{
 const {chapters}=importAttempt.book;
 chapters[$('fileOcrPage').value].text=$('fileOcrText').value;
 $('saveImport').disabled=!chapters.some(chapter=>chapter.text.trim());
};
$('cancelImport').onclick=()=>$('fileImport').close();
$('fileImport').addEventListener('cancel',event=>{
 if(importAttempt?.saving)event.preventDefault();
});
$('fileImport').addEventListener('close',()=>{
 if($('fileImport').open)return;
 importAttempt?.controller.abort();
 importAttempt=null;
});
$('saveImport').onclick=async()=>{
 const attempt=importAttempt;
 if(!attempt?.book||attempt.saving)return;
 const {title}=attempt.book;
 const chapters=attempt.book.chapters.filter(chapter=>chapter.text.trim());
 if(!chapters.length)return;
 attempt.saving=true;
 $('saveImport').disabled=true;
 $('cancelImport').disabled=true;
 $('startOcr').disabled=true;
 const batch=crypto.randomUUID();
 const updated=Date.now();
 const width=Math.max(2,String(chapters.length).length);
 const imported=chapters.map((chapter,index)=>{
   const number=String(index+1).padStart(width,'0');
   const suffix=chapter.page?'Page '+chapter.page:number+(chapter.title?' · '+chapter.title:'');
   const chapterTitle=title+' · '+suffix;
   // IndexedDB orders equal-timestamp chapters by their IDs before the library's stable sort.
   return {id:batch+'-'+number,title:chapterTitle,text:chapter.text,updated};
 });
 try{
   await ReaderJMdict.transaction(db,['chapters'],'readwrite',({chapters})=>{
     for(const doc of imported)chapters.add(doc);
   });
 }catch(error){
   $('fileImportStatus').textContent='Could not save chapters. '+error.message;
   return;
 }finally{
   attempt.saving=false;
   $('saveImport').disabled=false;
   $('cancelImport').disabled=false;
   $('startOcr').disabled=false;
 }
 docs.unshift(...imported);
 $('fileImport').close();
 openDoc(imported[0],true);
};
$('tabCache').onclick=showLibrary;
$('closeLibrary').onclick=()=>$('libraryView').close();
$('libraryView').addEventListener('close',()=>$('tabCache').setAttribute('aria-expanded','false'));
$('libraryView').onclick=e=>{
 if(e.target!==$('libraryView'))return;
 const bounds=$('libraryView').getBoundingClientRect();
 if(e.clientX>bounds.right)$('libraryView').close();
};
$('back').onclick=()=>openDoc(current,true);
$('editText').onclick=()=>{$('title').value=current.title;$('source').value=current.text;showPaste(true)};
async function deleteTexts(id){
 pendingWrites++;
 try{
   await remove(id);
   docs=id===undefined?[]:docs.filter(doc=>doc.id!==id);
   if(id===undefined)positions.clear();else positions.delete(id);
   if(current&&(id===undefined||current.id===id)){
     current=null;
     if(docs.length)openDoc(docs[0]);
     else showPaste();
   }
   saveProgress();
   renderLibrary();
   $('closeLibrary').focus();
 }catch(e){alert('Could not delete cached text: '+e.message)}finally{pendingWrites--}
}
$('library').onclick=e=>{
 const button=e.target.closest('button');
 if(!button)return;
 if(button.hasAttribute('data-open')){
   const doc=docs.find(d=>d.id===button.dataset.open);
   if(doc){$('libraryView').close();openDoc(doc,true)}
 }
 if(button.hasAttribute('data-delete')&&confirm('Delete this cached text?'))deleteTexts(button.dataset.delete);
};
$('clearAll').onclick=()=>{if(confirm('Delete all cached texts?'))deleteTexts()};
function validateBackup(data){
 if(!data||![1,2].includes(data.version)||!Array.isArray(data.docs))throw Error('Invalid backup format');
 if(!data.docs.every(d=>d&&typeof d.id==='string'&&typeof d.text==='string'&&typeof d.title==='string'))throw Error('Invalid chapter in backup');
 if(data.vocab!==undefined&&(!data.vocab||typeof data.vocab!=='object'||Array.isArray(data.vocab)))throw Error('Invalid vocabulary in backup');
 if(Object.entries(data.vocab||{}).some(([k,v])=>['__proto__','constructor','prototype'].includes(k)||!v||typeof v!=='object'||Array.isArray(v)))throw Error('Invalid vocabulary entry');
 if(data.prefs&&(!Object.hasOwn(RANK,data.prefs.level)||typeof data.prefs.katakana!=='boolean'||!['adaptive','all','none'].includes(data.prefs.furigana)||('appearance' in Object(data.prefs)&&!appearances.includes(data.prefs.appearance))))throw Error('Invalid reading preferences');
 return data;
}
$('exportBackup').onclick=async()=>{
 if(current&&view==='reader')saveProgress();
 const docs=(await store('readonly','all')).map(({id,title,text,updated})=>({id,title,text,updated}));
 const a=document.createElement('a');
 const backup={version:2,docs,vocab,prefs,progress:{id:current?.id,positions:Object.fromEntries(positions)}};
 a.href=URL.createObjectURL(new Blob([JSON.stringify(backup,null,2)],{type:'application/json'}));a.download='japanese-reader-backup.json';a.click();setTimeout(()=>URL.revokeObjectURL(a.href),1000);
};
$('importBackup').onclick=()=>$('backupFile').click();
$('backupFile').onchange=async e=>{
 const file=e.target.files[0];
 if(!file)return;
 pendingWrites++;
 try{const data=validateBackup(JSON.parse(await file.text()));
 // A single chapter transaction makes invalid/quota-failed imports atomic.
 await ReaderJMdict.transaction(db,['chapters'],'readwrite',({chapters})=>{
   for(const {id,title,text,updated} of data.docs)chapters.put({id,title,text,updated});
 });
 vocab={...vocab,...data.vocab};persist();
 if(data.progress?.positions && typeof data.progress.positions==='object'){
   for(const [id,position] of Object.entries(data.progress.positions)){
     if(Number.isFinite(position)&&position>=0)positions.set(id,position);
   }
 }
 if(data.prefs){
   prefs={...prefs,...data.prefs};savePrefs();syncPreferences();
   if(needsSetup)$('preferences').close();
   needsSetup=false;
 }
 await refreshLibrary();
 if(current){
   current=docs.find(doc=>doc.id===current.id)||current;
   currentAnnotation=null;
   observedOccurrences=new Set();
   if(view==='reader')renderAt(positions.get(current.id)||0);
   prepareCurrent();
 }else if(typeof data.progress?.id==='string'){
   const restored=docs.find(doc=>doc.id===data.progress.id);
   if(restored)openDoc(restored);
 }
 saveProgress();
 renderLibrary();
 alert('Backup imported.');
 }catch(e){alert('Import failed: '+e.message)}finally{pendingWrites--;e.target.value=''}
};
const appearanceDropdown=$('appearance');
const appearanceToggle=$('appearanceToggle');
const themeButtons=[...appearanceDropdown.querySelectorAll('[data-theme]')];
function applyAppearance(){
 const root=document.documentElement;
 root.dataset.appearance=prefs.appearance;
 document.querySelector('meta[name="theme-color"]').content=getComputedStyle(root).getPropertyValue('--header').trim();
 const theme=themeButtons.find(button=>button.dataset.theme===prefs.appearance).textContent.trim();
 const label='Appearance: '+theme;
 appearanceToggle.setAttribute('aria-label',label);
 appearanceToggle.title=label;
 for(const button of themeButtons)button.setAttribute('aria-pressed',button.dataset.theme===prefs.appearance);
}
function syncPreferences(){
 $('jlptLevel').value=prefs.level;
 $('katakanaHelper').checked=prefs.katakana;
 $('showFuri').value=prefs.furigana;
 applyAppearance();
}
syncPreferences();
function changePreference(key,value){
 prefs[key]=value;
 if(!needsSetup)savePrefs();
 if(key==='katakana')refreshReader();else refreshFurigana();
}
$('jlptLevel').onchange=e=>changePreference('level',e.target.value);
$('katakanaHelper').onchange=e=>changePreference('katakana',e.target.checked);
$('showFuri').onchange=e=>changePreference('furigana',e.target.value);
function closeAppearance(){
 appearanceDropdown.open=false;
 appearanceToggle.focus();
}
for(const button of themeButtons)button.onclick=()=>{
 prefs.appearance=button.dataset.theme;
 applyAppearance();
 if(!needsSetup)savePrefs();
 closeAppearance();
};
function dismissAppearanceOutside(e){
 if(appearanceDropdown.open&&!appearanceDropdown.contains(e.target))appearanceDropdown.open=false;
}
document.addEventListener('pointerdown',dismissAppearanceOutside);
document.addEventListener('focusin',dismissAppearanceOutside);
appearanceDropdown.addEventListener('keydown',e=>{
 if(e.key==='Escape'&&appearanceDropdown.open){
   e.preventDefault();
   e.stopPropagation();
   closeAppearance();
 }
});
$('openSettings').onclick=()=>openDialog('preferences');
$('closeSettings').onclick=()=>{
 savePrefs();needsSetup=false;
 $('preferences').close();
};
$('preferences').addEventListener('cancel',e=>{if(needsSetup)e.preventDefault()});
$('retryTokenizer').onclick=()=>{resetWorkerReady();shellPreparation=cacheOffline();loadTokenizer()};
$('retryChapter').onclick=async()=>{
 if(!engine||offlineFailed){resetWorkerReady();shellPreparation=cacheOffline();if(!engine)await loadTokenizer()}
 await prepareCurrent(true);
};
if(needsSetup)openDialog('preferences');
initDB().then(async()=>{
 loadDictionary().catch(()=>{});
 try{
   const words=await ReaderJMdict.transaction(db,['readingProgress'],'readonly',({readingProgress},result)=>{
     const request=readingProgress.getAll();
     request.onsuccess=()=>result(request.result);
   });
   const existing=new Set(words.map(({key})=>key));
   const legacy=Object.keys(vocab).filter(key=>!existing.has(key));
   for(const {key,state} of words){
     if(!Object.hasOwn(vocab,key)||(state.updatedAt||0)>(vocab[key].updatedAt||0))vocab[key]=state;
   }
   if(legacy.length)persist(legacy);
 }catch(error){$('storageStatus').textContent='Could not load word progress from IndexedDB: '+error.message}
 await refreshLibrary();
 const doc=docs.find(d=>d.id===progress.id)||docs[0];
 if(doc)openDoc(doc);else showPaste();
 restoreUpdateDraft();
 $('tabCache').disabled=false;
 $('openText').disabled=false;
}).catch(e=>{
 $('storageStatus').textContent='Chapter storage unavailable: '+e.message;
 showPaste();
 restoreUpdateDraft();
}).finally(()=>{$('tabPaste').disabled=false});
shellPreparation=cacheOffline();loadTokenizer();
