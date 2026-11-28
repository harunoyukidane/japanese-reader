const $=id=>document.getElementById(id);const DB='jp-reader-v2';let db,current=null,showAll=true,selected=null;const wordMap=new Map(window.JP_WORDS.map(([w,r,m])=>[w,{r,m}]));const grammarMap=new Map((window.JP_GRAMMAR||[]).map(g=>[g.pattern,g]));const katakanaMap=new Map([["ファイ","Phi — name of the fantasy world"],["ロンド","Rondo — name of the forest"],["ミカエル","Michael — character name"],["ドラゴン","dragon"],["イメージ","mental image"],["ナイフ","knife"],["レンズ","lens"],["スキル","skill"],["コップ","cup"],["ベッド","bed"],["サバイバル","survival"]]);const sorted=[...new Set([...wordMap.keys(),...grammarMap.keys()])].filter(w=>!(/^[ァ-ヺー・]+$/.test(w))).sort((a,b)=>b.length-a.length);// Dictionary-form conjugations. These are heuristic candidates, not full morphology.
const inflected=new Map();
function registerInflection(form,lemma,reading,meaning,formName){
 if(!form||wordMap.has(form)||inflected.has(form))return;
 inflected.set(form,{w:form,r:reading,m:meaning+' ('+formName+' of '+lemma+')',lemma,formName});
}
const godan={
 'う':['った','って','わない','える','います','いました','おう'],
 'つ':['った','って','たない','てる','ちます','ちました','とう'],
 'る':['った','って','らない','れる','ります','りました','ろう'],
 'む':['んだ','んで','まない','める','みます','みました','もう'],
 'ぶ':['んだ','んで','ばない','べる','びます','びました','ぼう'],
 'ぬ':['んだ','んで','なない','ねる','にます','にました','のう'],
 'く':['いた','いて','かない','ける','きます','きました','こう'],
 'ぐ':['いだ','いで','がない','げる','ぎます','ぎました','ごう'],
 'す':['した','して','さない','せる','します','しました','そう']
};
for(const [lemma,entry] of wordMap){
 const end=lemma.slice(-1),stem=lemma.slice(0,-1),rs=entry.r.slice(0,-1);
 if(!entry.r||!end)continue;
 if(lemma==='する'||lemma.endsWith('する')){
  const base=lemma.slice(0,-2),rb=entry.r.slice(0,-2);
  [['した','した','past'],['して','して','te-form'],['しない','しない','negative'],['します','します','polite'],['しました','しました','polite past'],['できる','できる','potential'],['される','される','passive'],['しよう','しよう','volitional']].forEach(([s,r,n])=>registerInflection(base+s,lemma,rb+r,entry.m,n));
 }else if(lemma==='来る'){
  [['来た','きた','past'],['来て','きて','te-form'],['来ない','こない','negative'],['来ます','きます','polite'],['来られる','こられる','potential/passive'],['来よう','こよう','volitional']].forEach(([s,r,n])=>registerInflection(s,lemma,r,entry.m,n));
 }else if(end==='る'&&/[いえきけしせちてにねひへみめりれぎげじぜぢでびべぴぺ]/.test(entry.r.slice(-2,-1))&&!['入る','走る','帰る','切る','知る','要る','滑る','減る','喋る','焦る'].includes(lemma)){
  [['た','た','past'],['て','て','te-form'],['ない','ない','negative'],['ます','ます','polite'],['ました','ました','polite past'],['られる','られる','potential/passive'],['られた','られた','past potential/passive'],['よう','よう','volitional'],['れば','れば','conditional'],['ろ','ろ','imperative'],['させる','させる','causative']].forEach(([suffix,r,n])=>registerInflection(stem+suffix,lemma,rs+r,entry.m,n));
 }else if(godan[end]){
  const labels=['past','te-form','negative','potential','polite','polite past','volitional'];
  godan[end].forEach((suffix,i)=>registerInflection(stem+suffix,lemma,rs+suffix,entry.m,labels[i]));
  if(lemma==='行く'){registerInflection('行った',lemma,'いった',entry.m,'past');registerInflection('行って',lemma,'いって',entry.m,'te-form')}
 }else if(end==='い'&&entry.r.endsWith('い')){
  [['かった','かった','past'],['くない','くない','negative'],['くなかった','くなかった','negative past'],['くて','くて','te-form'],['ければ','ければ','conditional'],['そう','そう','appearance']].forEach(([suffix,r,n])=>registerInflection(stem+suffix,lemma,rs+r,entry.m,n));
 }
}
// 初めて is commonly an adverb, distinct from 始めて (the verb te-form).
inflected.delete('初めて');
const inflectedSorted=[...inflected.keys()].sort((a,b)=>b.length-a.length);
const esc=s=>String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));const JLPT_RANK={none:0,N5:1,N4:2,N3:3,N2:4,N1:5};const COMMON_LEVELS={水:'N5',火:'N5',山:'N5',家:'N5',本:'N5',紙:'N5',手:'N5',目:'N5',日本:'N5',学校:'N5',時間:'N5',世界:'N4',生活:'N4',自分:'N4',必要:'N4',最初:'N4',最後:'N4',気持ち:'N4',料理:'N4',食事:'N4',問題:'N4',方法:'N4',考える:'N4',始める:'N5',終わる:'N5',読む:'N5',書く:'N5',作る:'N5',思う:'N5',行く:'N5',来る:'N5',入る:'N5',出る:'N5',分かる:'N5',見える:'N4',使う:'N4',続ける:'N4',成功:'N3',失敗:'N3',準備:'N3',説明:'N3',研究:'N3',技術:'N3',自然:'N3',危険:'N3',原因:'N3',結果:'N3'};const ESTIMATED_LEVELS={用意:'N4',植物:'N3',図鑑:'N2',周囲:'N3',以内:'N3',実験:'N3',呪文:'Fantasy',翌日:'N3',疑問:'N3',知識:'N3',利用:'N3',理解:'N3',目的:'N3',理由:'N4',状況:'N3',判断:'N3',行動:'N3',発見:'N3',経験:'N3',重要:'N3',突然:'N3',普通:'N4',特別:'N4',安全:'N4',可能性:'N3',表現:'N3',主人公:'N3',試行錯誤:'N1',質素:'N2',浴室:'N3',浴槽:'N2',貯蔵庫:'N2',摩擦:'N2',分子:'N2',原子:'N2',振動:'N2',温度:'N4',湿度:'N2',砂漠:'N3',乾燥:'N3',物質:'N2',質量:'N2',水素結合:'Specialized',絶対零度:'Specialized',凸レンズ:'Specialized',魔法:'Fantasy',魔物:'Fantasy',異世界:'Fantasy',転生:'Fantasy',水属性:'Fantasy',水魔法:'Fantasy',結界:'Fantasy',詠唱:'Fantasy',膨大:'N2',深淵:'N1',謎:'N3',能力:'N3'};function levelOf(p){return p.grammar?p.grammar.level||'Unclassified':p.katakana?'Katakana / name':p.unknown?'Unclassified':ESTIMATED_LEVELS[p.w]||COMMON_LEVELS[p.w]||'Unclassified'};
// OpenJLPT (CC BY-SA 4.0): community JLPT levels, not official exam lists.
// Download once, keep compact ratings locally for subsequent offline reading.
const OPENJLPT_BASE='https://cdn.jsdelivr.net/gh/evanclan/OpenJLPT@main/data/json/';
const jlptWords=new Map(),jlptGrammar=new Map();
let jlptStatus='Loading OpenJLPT ratings…';
function addJLPT(data,type){
  for(const item of data){
    if(type==='vocab'){
      for(const spelling of [item.word,...(item.other_forms||[])]){
        if(!spelling)continue;
        const key=spelling;
        const prev=jlptWords.get(key);
        if(!prev||JLPT_RANK[item.level]<JLPT_RANK[prev.level])jlptWords.set(key,{level:item.level,reading:item.reading});
      }
    }else{
      const key=(item.pattern||'').replace(/^[〜～~]+/,'').trim();
      if(key)jlptGrammar.set(key,{level:item.level,meaning:item.meaning,formation:item.formation,notes:item.notes});
    }
  }
}
async function loadJLPT(){
  try{
    const cached=JSON.parse(localStorage.getItem('jp-openjlpt-ratings-v1')||'null');
    if(cached&&cached.v&&cached.g){
      cached.v.forEach(([k,level,reading])=>jlptWords.set(k,{level,reading}));
      cached.g.forEach(([k,level,meaning,formation,notes])=>jlptGrammar.set(k,{level,meaning,formation,notes}));
      jlptStatus='OpenJLPT · saved offline';return;
    }
  }catch{}
  try{
    const levels=['n5','n4','n3','n2','n1'];
    const files=await Promise.all(['vocab','grammar'].flatMap(type=>levels.map(async level=>{
      const response=await fetch(OPENJLPT_BASE+type+'/'+level+'.json');
      if(!response.ok)throw Error('HTTP '+response.status);
      return {type,data:await response.json()};
    })));
    files.forEach(({type,data})=>addJLPT(data,type));
    jlptStatus='OpenJLPT · CC BY-SA 4.0';
    try{localStorage.setItem('jp-openjlpt-ratings-v1',JSON.stringify({
      v:[...jlptWords].map(([k,x])=>[k,x.level,x.reading]),
      g:[...jlptGrammar].map(([k,x])=>[k,x.level,x.meaning,x.formation,x.notes])
    }))}catch{}
  }catch{jlptStatus='OpenJLPT unavailable offline · retry when connected'}
}
function rating(p){
  if(p.katakana)return {level:'Katakana / name',source:'Local'};
  if(p.grammar){
    const g=jlptGrammar.get(p.w)||jlptGrammar.get(p.w.replace(/^[〜～~]+/,''));
    if(g)return {level:g.level,source:'OpenJLPT',detail:g};
    return {level:'Unclassified',source:'Not listed in OpenJLPT'};
  }
  const found=jlptWords.get(p.lemma||p.w)||jlptWords.get(p.w);
  if(found)return {level:found.level,source:'OpenJLPT'};
  return {level:/^(魔法|魔物|異世界|転生|結界|詠唱|水属性|水魔法)$/.test(p.w)?'Fantasy':'Unclassified',source:'Not listed in OpenJLPT'};
}
function userRating(x){return x.familiarity||'Not rated'}
let prefs={level:'N5',katakana:true};try{prefs={...prefs,...JSON.parse(localStorage.getItem('jp-reader-prefs')||'{}')}}catch{}function savePrefs(){try{localStorage.setItem('jp-reader-prefs',JSON.stringify(prefs))}catch{}}let vocab={};try{vocab=JSON.parse(localStorage.getItem('jp-vocab-v2')||'{}')}catch{}function persist(){try{localStorage.setItem('jp-vocab-v2',JSON.stringify(vocab))}catch{}}function initDB(){return new Promise((resolve,reject)=>{let r=indexedDB.open(DB,1);r.onupgradeneeded=()=>r.result.createObjectStore('texts',{keyPath:'id'});r.onsuccess=()=>{db=r.result;resolve()};r.onerror=()=>reject(r.error)})}function store(mode,val){return new Promise((resolve,reject)=>{let t=db.transaction('texts',mode),s=t.objectStore('texts'),r;if(mode==='readonly')r=val==='all'?s.getAll():s.get(val);else r=s.put(val);r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error)})}function remove(id){return new Promise((resolve,reject)=>{let r=db.transaction('texts','readwrite').objectStore('texts').delete(id);r.onsuccess=resolve;r.onerror=()=>reject(r.error)})}function tab(which){$('pasteView').style.display=which==='paste'?'block':'none';$('libraryView').style.display=which==='library'?'block':'none';$('readerView').style.display=which==='reader'?'block':'none';$('tabPaste').classList.toggle('active',which==='paste');$('tabCache').classList.toggle('active',which==='library')}async function library(){tab('library');let docs=await store('readonly','all');docs.sort((a,b)=>b.updated-a.updated);$('library').innerHTML=docs.length?docs.map(d=>'<div class="entry"><div><strong>'+esc(d.title)+'</strong><div class="muted">'+new Date(d.updated).toLocaleString()+' · '+d.text.length+' characters</div></div><div class="actions"><button data-open="'+esc(d.id)+'">Read</button><button data-delete="'+esc(d.id)+'">Delete</button></div></div>').join(''):'<p class="muted">No cached text yet.</p>'}// Split unknown kanji from following grammatical particles instead of swallowing e.g. 湯を.
const PARTICLES=new Set(['を','が','は','に','へ','で','と','も','の','や','か','ね','よ']);
function unknownChunk(rest){
  const m=rest.match(/^[\\p{Script=Han}]+/u);
  if(!m)return null;
  let w=m[0],tail=rest.slice(w.length);
  const kana=tail.match(/^[ぁ-ゖ]+/);
  if(kana){
    const suffix=kana[0];
    // Unknown inflections remain together, but sentence particles stay separate.
    if(!PARTICLES.has(suffix[0]))w+=suffix;
  }
  return w;
}
let tokenizer=null,tokenizerStatus='Loading Japanese tokenizer…';
const kataToHira=s=>s.replace(/[ァ-ヶ]/g,c=>String.fromCharCode(c.charCodeAt(0)-96));
function parse(text){
 if(!tokenizer)return legacyParse(text);
 const result=[];
 for(const t of tokenizer.tokenize(text)){
  const w=t.surface_form,lemma=t.basic_form&&t.basic_form!=='*'?t.basic_form:w;
  if(/^\\s+$/.test(w)||/^[、。！？「」『』（）,.!?]+$/.test(w)){result.push({raw:w});continue}
  const direct=wordMap.get(w),base=wordMap.get(lemma),g=grammarMap.get(w);
  const reading=t.reading&&t.reading!=='*'?kataToHira(t.reading):'';
  const p=g?{w,r:g.reading||reading,m:g.meaning,grammar:g}:
    {w,r:reading||direct?.r||base?.r||'',m:direct?.m||base?.m||'Meaning not available in the offline dictionary.',lemma,formName:t.conjugated_form&&t.conjugated_form!=='*'?t.conjugated_form:'',partOfSpeech:t.pos||''};
  if(!g&&!direct&&!base)p.unknown=true;
  if(/^[ァ-ヺー・]+$/.test(w)){p.katakana=true;p.m=katakanaMap.get(w)||p.m}
  result.push(p);
 }
 return result;
}
function legacyParse(text){let parts=[];let i=0;while(i<text.length){let match=[...sorted,...inflectedSorted].filter(w=>text.startsWith(w,i)).sort((a,b)=>b.length-a.length)[0];if(match){parts.push(inflected.has(match)?inflected.get(match):grammarMap.has(match)?{w:match,r:grammarMap.get(match).reading,m:grammarMap.get(match).meaning,grammar:grammarMap.get(match)}:{w:match,...wordMap.get(match)});i+=match.length}else{let rest=text.slice(i),kat=rest.match(/^[ァ-ヺー・]+/);if(kat){let w=kat[0];parts.push({w,r:'',m:katakanaMap.get(w)||'Meaning not available in the offline dictionary.',katakana:true});i+=w.length}else{let unknown=unknownChunk(rest);if(unknown){parts.push({w:unknown,r:'',m:'Meaning not available in the offline dictionary.',unknown:true});i+=unknown.length}else{parts.push({raw:text[i++]})}}}return parts}
function loadTokenizer(){
 return new Promise(resolve=>{
  if(!window.kuromoji){tokenizerStatus='Tokenizer unavailable; basic fallback active';resolve();return}
  window.kuromoji.builder({dicPath:'https://cdn.jsdelivr.net/npm/kuromoji@0.1.2/dict/'}).build((err,instance)=>{
   if(err){console.warn('Japanese tokenizer:',err);tokenizerStatus='Tokenizer unavailable; basic fallback active'}
   else{tokenizer=instance;tokenizerStatus='Japanese morphological tokenizer ready';if(current)render()}
   resolve();
  });
 });
}
function render(){if(!current)return;$('readerTitle').textContent=current.title;let parts=parse(current.text);$('reading').innerHTML=parts.map((p,i)=>{if(p.raw!==undefined)return esc(p.raw);let k=p.w+'|'+p.r;let x=vocab[k]||{};let level=rating(p).level;let familiar=JLPT_RANK[level]&&JLPT_RANK[level]<=JLPT_RANK[prefs.level];let defaultHidden=familiar||x.readingKnown===true||((x.known||0)>=2&&(x.seen||0)>=3);let hide=!showAll||(x.furiganaOverride===true?false:x.furiganaOverride===false?true:(!x.help&&defaultHidden));return p.unknown?'<span class="token" data-index="'+i+'">'+esc(p.w)+'</span>':p.katakana?(prefs.katakana?'<span class="token" data-index="'+i+'">'+esc(p.w)+'</span>':esc(p.w)):'<span class="token" data-index="'+i+'"><ruby>'+esc(p.w)+'<rt'+(hide?' style="visibility:hidden"':'')+'>'+esc(p.r)+'</rt></ruby></span>'}).join('');$('reading')._parts=parts;$('showFuri').textContent=showAll?'Hide all furigana':'Show all furigana';closePopup()}async function openDoc(id){current=await store('readonly',id);if(!current)return;tab('reader');render();window.scrollTo(0,0)}function closePopup(){$('panel').style.display='none';$('popupBackdrop').style.display='none'}function showWord(p){selected=p;let k=p.w+'|'+p.r;let x=vocab[k]||{seen:0,taps:0,known:0,help:false};x.taps++;vocab[k]=x;persist();let panel=$('panel');panel.style.display='block';$('popupBackdrop').style.display='block';let level=rating(p).level;let familiar=JLPT_RANK[level]&&JLPT_RANK[level]<=JLPT_RANK[prefs.level];let defaultVisible=!(familiar||x.readingKnown===true||((x.known||0)>=2&&(x.seen||0)>=3))||!!x.help;let enabled=x.furiganaOverride===undefined?defaultVisible:x.furiganaOverride;const grade=rating(p);panel.innerHTML='<strong>'+esc(p.w)+(p.katakana||p.unknown||!p.r?'':'（'+esc(p.r)+'）')+'</strong><div class="muted">Estimated level: '+esc(levelOf(p))+'</div><div>'+esc(p.m)+'</div>'+(p.lemma&&p.lemma!==p.w?'<p class="muted">Dictionary form: '+esc(p.lemma)+'</p>':'')+(p.grammar?'<p><b>Grammar · '+esc(p.grammar.level)+'</b></p><p>'+esc(p.grammar.explanation)+'</p>':'')+'<div class="actions">'+(p.katakana||p.unknown?'':'<label><input id="wordFurigana" type="checkbox" '+(enabled?'checked':'')+'> Furigana</label>')+((p.unknown||p.m==='Meaning not available in the offline dictionary.')?'<button id="onlineLookup" type="button">Search online</button>':'')+'<button id="dismiss">Close</button></div>';panel.querySelectorAll('[data-familiarity]').forEach(b=>b.onclick=()=>{x.familiarity=b.dataset.familiarity;persist();$('familiarityLabel').textContent=x.familiarity});panel.querySelectorAll('[data-familiarity]').forEach(b=>b.onclick=()=>{x.familiarity=b.dataset.familiarity;persist();$('familiarityLabel').textContent=x.familiarity});if(!p.katakana&&!p.unknown){$('wordFurigana').onchange=e=>{x.furiganaOverride=e.target.checked;x.help=e.target.checked;x.readingKnown=!e.target.checked;persist();const parts=$('reading')._parts;for(let i=0;i<parts.length;i++){if(parts[i].w===p.w&&parts[i].r===p.r){const rt=$('reading').querySelector('[data-index="'+i+'"] rt');if(rt)rt.style.visibility=showAll&&e.target.checked?'visible':'hidden'}}}}if($('onlineLookup'))$('onlineLookup').onclick=()=>{if(!navigator.onLine){alert('You appear to be offline. Try again when connected.');return}window.open('https://jisho.org/search/'+encodeURIComponent(p.w),'_blank','noopener,noreferrer')};$('dismiss').onclick=closePopup};$('popupBackdrop').addEventListener('click',closePopup);document.addEventListener('keydown',e=>{if(e.key==='Escape')closePopup});$('reading').addEventListener('click',e=>{let node=e.target.closest('[data-index]');if(!node)return;let p=$('reading')._parts[Number(node.dataset.index)];if(p)showWord(p)});$('openText').onclick=async()=>{let text=$('source').value.trim();if(!text)return alert('Paste Japanese text first.');let id=crypto.randomUUID?crypto.randomUUID():String(Date.now());let doc={id,title:$('title').value.trim()||'Untitled text',text,updated:Date.now()};await store('readwrite',doc);await openDoc(id)};$('tabPaste').onclick=()=>tab('paste');$('tabCache').onclick=library;$('back').onclick=library;$('showFuri').onclick=()=>{showAll=!showAll;render()};$('editText').onclick=()=>{$('title').value=current.title;$('source').value=current.text;tab('paste')};$('library').onclick=async e=>{let b=e.target.closest('button');if(!b)return;if(b.dataset.open)await openDoc(b.dataset.open);if(b.dataset.delete&&confirm('Delete this cached text?')){await remove(b.dataset.delete);library()}};$('clearAll').onclick=async()=>{if(!confirm('Delete all cached texts?'))return;let docs=await store('readonly','all');for(let d of docs)await remove(d.id);library()};$('exportBackup').onclick=async()=>{let docs=await store('readonly','all');let blob=new Blob([JSON.stringify({version:1,docs,vocab},null,2)],{type:'application/json'}),a=document.createElement('a');a.href=URL.createObjectURL(blob);a.download='japanese-reader-backup.json';a.click();setTimeout(()=>URL.revokeObjectURL(a.href),1000)};$('importBackup').onclick=()=>$('backupFile').click();$('backupFile').onchange=async e=>{try{let data=JSON.parse(await e.target.files[0].text());if(!Array.isArray(data.docs))throw Error('Invalid backup');for(let d of data.docs){if(typeof d.id==='string'&&typeof d.text==='string')await store('readwrite',d)}if(data.vocab&&typeof data.vocab==='object'){vocab={...vocab,...data.vocab};persist()}alert('Backup imported.')}catch(e){alert('Import failed: '+e.message)}};loadJLPT().then(()=>{if(current)render()});loadTokenizer();initDB().then(()=>tab('paste')).catch(()=>alert('This browser does not allow local storage.'));if('serviceWorker'in navigator)navigator.serviceWorker.register('./sw.js').catch(()=>{});
;
$('jlptLevel').value=prefs.level;$('katakanaHelper').checked=prefs.katakana;$('jlptLevel').onchange=e=>{prefs.level=e.target.value;savePrefs();render()};$('katakanaHelper').onchange=e=>{prefs.katakana=e.target.checked;savePrefs();render()};