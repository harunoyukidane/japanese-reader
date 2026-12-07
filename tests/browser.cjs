const {chromium}=require('playwright');
const assert=require('node:assert/strict'),fs=require('node:fs'),http=require('node:http'),path=require('node:path');
const {checkOfflineEpub,checkOfflinePdf,checkOfflineOcr}=require('./file-import.cjs');
const cases=[
 ['初めて','初めて','はじめて','first time'],['始めて','始める','はじめて','begin'],['作った','作る','つくった','make'],
 ['お湯を作った','作る','つくった','make'],['食べられなかった','食べる','たべられなかった','eat'],['読んでいる','読む','よんでいる','read'],
 ['行った','行く','いった','go'],['しなければならない','する','しなければならない',null],['見つけられなかった','見つける','みつけられなかった','to find'],
 ['使わせられた','使う','つかわせられた','use'],['高くなかった','高い','たかくなかった',null],['静かだった','静か','しずかだった','quiet'],
 ['勉強してしまった','勉強する','べんきょうしてしまった',null],['来られなかった','来る','こられなかった','come'],
 ['死んだ','死ぬ','しんだ','die'],['書かせられた','書く','かかせられた','write'],['泳いでいた','泳ぐ','およいでいた','swim']
];
const report={target:process.env.BASE_URL||'local',commit:process.env.GITHUB_SHA,results:[]};
let browser,server,nextPageVersion,nextWorkerVersion;
function pass(name,detail){report.results.push({name,status:'PASS',detail});console.log('PASS',name,detail?JSON.stringify(detail):'')}
async function readingParts(page,status='Ready offline'){
 await page.locator('#readerView').waitFor();
 await page.waitForFunction(status=>document.querySelector('#chapterStatus').textContent.startsWith(status),status);
 return page.locator('#reading').evaluate(el=>el._parts);
}
async function read(page,text,title='Browser regression',status){
 await choosePaste(page);await page.locator('#title').fill(title);await page.locator('#source').fill(text);await page.locator('#openText').click();
 return readingParts(page,status);
}
async function choosePaste(page){
 await page.locator('#tabPaste').click();
 await page.getByRole('button',{name:'Paste text',exact:true}).click();
}
async function finishSetup(page){
 await page.locator('#preferences').waitFor({state:'visible'});
 await page.locator('#closeSettings').click();
}
async function setPreference(page,id,value){
 await page.locator('#openSettings').click();
 await page.locator(id).selectOption(value);
 await page.locator('#closeSettings').click();
}
async function ready(page,url){
 await page.goto(url,{waitUntil:'domcontentloaded',timeout:60000});
 await page.waitForFunction(()=>typeof engine!=='undefined'&&engine!==null,null,{timeout:120000});
 await page.waitForFunction(()=>document.querySelector('#offlineStatus').textContent==='Offline reader and tokenizer ready'&&
  document.querySelector('#dataStatus').textContent.includes('stored offline'),null,{timeout:120000});
}
async function popup(page,parts,lemma){const index=parts.findIndex(p=>p.lemma===lemma);assert.ok(index>=0,'lemma '+lemma);const token=page.locator(`[data-index="${index}"]`);if(await page.evaluate(()=>navigator.maxTouchPoints>0))await token.tap();else await token.click();await page.locator('#panel').waitFor({state:'visible'});return page.locator('#panel').innerText()}
(async()=>{
 fs.mkdirSync('evidence',{recursive:true});
 let url=process.env.BASE_URL;
 if(!url){
  server=http.createServer((req,res)=>{
   let pathname=decodeURIComponent(new URL(req.url,'http://localhost').pathname).replace(/^\/japanese-reader\//,'/');
   if(pathname==='/')pathname='/index.html';const file=path.resolve('.'+pathname);
   if(pathname==='/legacy-worker.js'){
    res.setHeader('Content-Type','application/javascript');return res.end("self.addEventListener('install',e=>e.waitUntil(caches.open('jp-reader-shell-v22').then(()=>self.skipWaiting())));self.addEventListener('activate',e=>e.waitUntil(self.clients.claim()));self.addEventListener('fetch',e=>e.respondWith(fetch(e.request)));");
   }
   if(!file.startsWith(process.cwd()+path.sep)){res.writeHead(403);return res.end()}
   fs.readFile(file,(e,body)=>{
    if(e){res.writeHead(404);res.end('Not found');return}
    res.setHeader('Content-Type',/\.m?js$/.test(file)?'application/javascript':file.endsWith('.html')?'text/html':'application/octet-stream');
    if(nextPageVersion&&pathname==='/app.js'){
     body=body.toString().replace(/const RELEASE = 'reader-v\d+';/,"const RELEASE = 'reader-v"+nextPageVersion+"';");
    }else if(nextPageVersion&&pathname==='/index.html'){
     body=body.toString().replace(/Build reader-v\d+/,'Build reader-v'+nextPageVersion).replace(/app\.js\?v=\d+/g,'app.js?v='+nextPageVersion);
    }else if(nextWorkerVersion&&pathname==='/sw.js'){
     body=body.toString().replace(/const VERSION=\d+;/,'const VERSION='+nextWorkerVersion+';');
    }
    res.end(body);
   });
  });await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));url='http://127.0.0.1:'+server.address().port+'/japanese-reader/';
 }
 browser=await chromium.launch();
 if(server){
  const oldContext=await browser.newContext(),oldPage=await oldContext.newPage();
  const appScript=/\/app\.js\?/;
  await oldPage.route(appScript,r=>r.fulfill({contentType:'application/javascript',body:''}));
  await oldPage.goto(url,{waitUntil:'load'});
  await oldPage.evaluate(async()=>{
   await navigator.serviceWorker.register('./legacy-worker.js');await navigator.serviceWorker.ready;
   if(!navigator.serviceWorker.controller)await new Promise(resolve=>navigator.serviceWorker.addEventListener('controllerchange',resolve,{once:true}));
   await(await caches.open('unrelated-reader')).put('./unrelated',new Response('preserve me'));
   localStorage.setItem('jp-vocab-v2',JSON.stringify({'初めて|はじめて':{familiarity:'Known'}}));
   await new Promise((resolve,reject)=>{const r=indexedDB.open('jp-reader-v2',1);r.onupgradeneeded=()=>r.result.createObjectStore('texts',{keyPath:'id'});r.onsuccess=()=>{const db=r.result,tx=db.transaction('texts','readwrite');tx.objectStore('texts').put({id:'pre-upgrade',title:'Old cached chapter',text:'初めてお湯を作った。',updated:1});tx.oncomplete=()=>{db.close();resolve()};tx.onerror=reject};r.onerror=reject});
  });
  await oldPage.unroute(appScript);await ready(oldPage,url);await finishSetup(oldPage);
  await oldPage.getByRole('heading',{name:'Old cached chapter'}).waitFor();
  const oldParts=await readingParts(oldPage);await popup(oldPage,oldParts,'初めて');assert.equal(await oldPage.locator('#wordFamiliarity').inputValue(),'Known');assert.equal(await oldPage.evaluate(()=>vocab['初めて|はじめて'].familiarity),'Known');
  const keys=await oldPage.evaluate(()=>caches.keys());assert.ok(keys.includes('unrelated-reader'));assert.ok(!keys.includes('jp-reader-shell-v22'));
  pass('Upgrade from active v22 worker preserves old IndexedDB chapter and familiarity, removes only own old cache');await oldContext.close();
 }
 for(const device of [{name:'desktop',viewport:{width:1280,height:900}},{name:'android',viewport:{width:412,height:915},isMobile:true,hasTouch:true,userAgent:'Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Mobile Safari/537.36'}]){
  const {name,...options}=device;const context=await browser.newContext({...options,acceptDownloads:true});const page=await context.newPage();page.setDefaultTimeout(15000);
  const errors=[],network=[];page.on('pageerror',e=>errors.push(e.message));page.on('response',r=>{if(/kuromoji|dat.gz/.test(r.url()))network.push({url:r.url(),status:r.status(),serviceWorker:r.fromServiceWorker()})});
  page.on('dialog',d=>d.accept());
  await ready(page,url);
  assert.equal(await page.evaluate(()=>RELEASE),await page.evaluate(()=>'reader-v'+new URL(document.querySelector('script[src^="./app.js"]').src).searchParams.get('v')));
  await finishSetup(page);
  await page.locator('#pasteView').waitFor();
  const counts=await page.evaluate(()=>engine.counts);assert.equal(counts.vocabulary,7811);assert.equal(counts.grammar,526);
  pass(name+': tokenizer and actual bundled OpenJLPT data loaded',{counts,network});
  const partitionRoute=/\/jmdict\/[^/]+\/part-\d+\.json\.gz$/;
  const requestedPartitions=[];
  let failPartition=true;
  await page.route(partitionRoute,route=>{
   requestedPartitions.push(route.request().url());
   return failPartition?route.abort():route.continue();
  });
  const extendedText='魔法陣が発動した。石壁が軋んだ。';
  let extendedParts=await read(page,extendedText,'Extended chapter','Partially prepared');
  assert.ok(extendedParts.some(p=>p.lookupStatus==='unavailable'));
  assert.ok(requestedPartitions.length>=2);
  failPartition=false;
  requestedPartitions.length=0;
  await page.locator('#retryChapter').click();
  extendedParts=await readingParts(page);
  assert.ok(extendedParts.find(p=>p.lemma==='軋む').senses.some(s=>s.source==='JMdict'));
  assert.equal(extendedParts[0].senses[0].source,'Fantasy / SF glossary');
  const fetched=requestedPartitions.length;
  assert.ok(fetched>0);
  await read(page,extendedText,'Repeated extended chapter');
  assert.equal(requestedPartitions.length,fetched);
  await page.unroute(partitionRoute);
  pass(name+': interrupted JMdict lookups retry and matched entries are reused',{fetched});
  for(const [input,lemma,reading,meaning] of cases){
   const parts=await read(page,input);assert.equal(parts.map(p=>p.raw??p.w).join(''),input);const p=parts.find(p=>p.lemma===lemma);assert.ok(p,lemma);assert.equal(p.r,reading);
   if(input==='お湯を作った')assert.deepEqual(parts.map(p=>p.w),['お湯','を','作った']);
   const text=await popup(page,parts,lemma);assert.ok(text.includes(input==='お湯を作った'?'作った':input));assert.ok(text.includes(reading));assert.ok(text.includes(lemma));
   if(meaning)assert.ok(p.senses.some(s=>s.m.includes(meaning)),JSON.stringify(p.senses));
   assert.equal(await page.locator('#wordFamiliarity').count(),1);assert.equal(await page.locator('#dismiss').innerText(),'×');
   if(meaning)assert.equal(await page.locator('#onlineLookup').count(),0);
   await page.locator('#dismiss').click();pass(name+': '+input,{parts,popup:text});
  }
  for(const [word,level] of [['会う','N5'],['浅い','N4'],['愛情','N3'],['青白い','N2'],['愛憎','N1']]){
   const parts=await read(page,word);assert.equal(parts[0].level,level);const text=await popup(page,parts,word);assert.ok(text.includes(level+' · OpenJLPT'));await page.locator('#dismiss').click();pass(name+': OpenJLPT '+level,{word});
  }
  let parts=await read(page,'リョウは蒼焔竜ヴァルゼリアに会った。');
  assert.equal(parts.map(p=>p.raw??p.w).join(''),'リョウは蒼焔竜ヴァルゼリアに会った。');
  assert.ok(parts.some(p=>p.level==='Unclassified'));pass(name+': fantasy text and unknown classifications preserved',parts);
  parts=await read(page,'食べられなかった');let text=await popup(page,parts,'食べる');assert.match(text,/Potential \/ passive \/ honorific/);assert.match(text,/context determines/);await page.locator('#dismiss').click();pass(name+': ambiguity explicitly displayed');
  parts=await read(page,'読んでいる');text=await popup(page,parts,'読む');assert.match(text,/Progressive/);assert.match(text,/OpenJLPT/);assert.match(text,/〜ている/);await page.locator('#dismiss').click();pass(name+': grammar construction and data source displayed');
  for(const [input,pattern,level] of [['しなければならない','なければならない','N5'],['勉強してしまった','てしまう','N4'],['行くわけではない','わけではない','N3'],['行ったものの','ものの','N2'],['とはいえ、行く','とはいえ','N1']]) {
   const grammarParts=await read(page,input);const p=grammarParts.find(p=>p.grammar?.some(g=>g.pattern.includes(pattern)&&g.level===level));assert.ok(p,'grammar '+pattern+' '+level);
   text=await popup(page,grammarParts,p.lemma);assert.ok(text.includes(pattern));assert.ok(text.includes(level+' · OpenJLPT'));await page.locator('#dismiss').click();pass(name+': actual grammar '+level,{input,pattern});
  }
  parts=await read(page,'作った。作る。','Persistence fixture');await popup(page,parts,'作る');
  await page.locator('#wordFamiliarity').selectOption('Familiar');
  await page.locator('#wordFurigana').check();await page.locator('#wordFurigana').uncheck();await page.locator('#dismiss').click();
  await page.locator('#openSettings').click();
  await page.locator('#showFuri').selectOption('none');await page.locator('#jlptLevel').selectOption('N3');await page.locator('#katakanaHelper').uncheck();
  await page.locator('#closeSettings').click();
  await page.reload({waitUntil:'domcontentloaded'});await page.waitForFunction(()=>typeof engine!=='undefined'&&engine!==null,null,{timeout:120000});
  await page.getByRole('heading',{name:'Persistence fixture'}).waitFor();
  assert.equal(await page.locator('#preferences').isVisible(),false);
  assert.equal(await page.locator('#jlptLevel').inputValue(),'N3');assert.equal(await page.locator('#katakanaHelper').isChecked(),false);assert.equal(await page.locator('#showFuri').inputValue(),'none');
  parts=await readingParts(page);text=await popup(page,parts,'作る');assert.equal(await page.locator('#wordFamiliarity').inputValue(),'Familiar');assert.equal(await page.locator('#wordFurigana').isChecked(),false);assert.equal(await page.evaluate(()=>vocab['作る|つくる'].furiganaOverride),false);await page.locator('#dismiss').click();
  assert.equal(await page.locator('#reading rt').first().evaluate(el=>getComputedStyle(el).visibility),'hidden');
  await setPreference(page,'#showFuri','all');assert.equal(await page.locator('#reading rt').first().evaluate(el=>getComputedStyle(el).visibility),'visible');
  await popup(page,parts,'作る');assert.equal(await page.locator('#wordFurigana').isChecked(),true);await page.locator('#wordFurigana').uncheck();assert.equal(await page.locator('#showFuri').inputValue(),'adaptive');await page.locator('#dismiss').click();assert.equal(await page.locator('#reading rt').first().evaluate(el=>getComputedStyle(el).visibility),'hidden');
  await setPreference(page,'#showFuri','none');await popup(page,parts,'作る');assert.equal(await page.locator('#wordFurigana').isChecked(),false);await page.locator('#wordFurigana').check();await page.locator('#dismiss').click();assert.equal(await page.locator('#showFuri').inputValue(),'adaptive');assert.equal(await page.locator('#reading rt').first().evaluate(el=>getComputedStyle(el).visibility),'visible');pass(name+': checkbox reflects displayed furigana and works directly after global show/hide');
  pass(name+': chapter, furigana choice and reading preferences persist');
  await setPreference(page,'#showFuri','adaptive');await popup(page,parts,'作る');await page.locator('#wordFurigana').check();assert.equal(await page.evaluate(()=>vocab['作る|つくる'].encounters),0);await page.locator('#dismiss').click();assert.equal(await page.locator('#reading rt').first().evaluate(el=>getComputedStyle(el).visibility),'visible');pass(name+': checking furigana restores reading and resets repetition count');
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'no horizontal overflow');
  await page.screenshot({path:`evidence/${name}-reader.png`,fullPage:true});
  await page.locator('#tabCache').click();const downloadPromise=page.waitForEvent('download');await page.locator('#exportBackup').click();const download=await downloadPromise;const filename=`evidence/${name}-backup.json`;await download.saveAs(filename);const backup=JSON.parse(fs.readFileSync(filename));assert.equal(backup.version,2);assert.equal(backup.prefs.level,'N3');assert.equal(backup.vocab['作る|つくる'].encounters,0);assert.equal(backup.vocab['作る|つくる'].readingReset,true);pass(name+': real backup download includes chapter, vocabulary and preferences');
  await page.locator('#closeLibrary').click();
  // Import into a separate browser context with empty storage.
  const clean=await browser.newContext(options),importPage=await clean.newPage();const dialogs=[];importPage.on('dialog',async d=>{dialogs.push(d.message());await d.accept()});await ready(importPage,url);await finishSetup(importPage);
  await importPage.locator('#backupFile').setInputFiles(filename);await importPage.waitForFunction(()=>document.querySelector('#jlptLevel').value==='N3');await importPage.locator('#tabCache').click();await importPage.locator('.entry').filter({hasText:'Persistence fixture'}).locator('[data-open]').click();
  const imported=await readingParts(importPage);text=await popup(importPage,imported,'作る');assert.equal(await importPage.locator('#wordFurigana').isChecked(),true);assert.equal(await importPage.locator('#wordFamiliarity').inputValue(),'Familiar');await importPage.locator('#dismiss').click();pass(name+': backup imports into clean storage');
  const old={version:1,docs:[{id:'legacy-chapter',title:'Previously cached chapter',text:'初めてお湯を作った。',updated:1}],vocab:{'初めて|はじめて':{familiarity:'Known',readingKnown:true}}};
  await importPage.locator('#backupFile').setInputFiles({name:'legacy.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(old))});
  await importPage.locator('#tabCache').click();await importPage.locator('.entry').filter({hasText:'Previously cached chapter'}).locator('[data-open]').click();
  const legacyParts=await readingParts(importPage);text=await popup(importPage,legacyParts,'初めて');assert.equal(await importPage.locator('#wordFamiliarity').inputValue(),'Known');assert.equal(await importPage.locator('#wordFurigana').isChecked(),false);await importPage.locator('#dismiss').click();pass(name+': legacy backup and chapter compatibility');
  const countBefore=await importPage.evaluate(async()=>(await store('readonly','all')).length);
  const invalid={version:2,docs:[{id:'partial',title:'Must not import',text:'読む'},{id:4,text:'invalid'}]};
  await importPage.locator('#backupFile').setInputFiles({name:'invalid.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(invalid))});
  await importPage.waitForTimeout(250);assert.equal(await importPage.evaluate(async()=>(await store('readonly','all')).length),countBefore);assert.ok(dialogs.some(x=>x.startsWith('Import failed:')));pass(name+': invalid import does not partly modify chapters');await clean.close();
  // Repetition means an occurrence scrolled into view, not an incidental render.
  await setPreference(page,'#jlptLevel','none');
  await read(page,'作った。','Repetition reset');
  await setPreference(page,'#showFuri','adaptive');
  parts=await page.locator('#reading').evaluate(el=>el._parts);await popup(page,parts,'作る');
  await page.locator('#wordFurigana').uncheck();await page.locator('#wordFurigana').check();
  assert.equal(await page.evaluate(()=>vocab['作る|つくる'].encounters),0);
  const box=await page.locator('#dismiss').boundingBox(),panelBox=await page.locator('#panel').boundingBox();
  assert.ok(box.x+box.width>panelBox.x+panelBox.width-65&&box.y<panelBox.y+25,'X at top right');
  await page.screenshot({path:`evidence/${name}-popup.png`,fullPage:true});
  if(options.hasTouch)await page.locator('#popupBackdrop').tap({position:{x:4,y:4}});else await page.locator('#popupBackdrop').click({position:{x:4,y:4}});
  await page.locator('#panel').waitFor({state:'hidden'});pass(name+': top-right X and outside-tap dismissal, simplified helper');
  const count=await page.evaluate(()=>vocab['作る|つくる'].encounters);
  await setPreference(page,'#showFuri','all');await setPreference(page,'#showFuri','adaptive');
  await page.waitForTimeout(150);assert.equal(await page.evaluate(()=>vocab['作る|つくる'].encounters),count);
  for(let n=1;n<=5;n++){
    await read(page,'作った。');await page.locator('#reading .token').first().scrollIntoViewIfNeeded();
    await page.waitForFunction(n=>vocab['作る|つくる'].encounters===n,n);
    assert.equal(await page.locator('#reading rt').first().evaluate(el=>getComputedStyle(el).visibility),n<5?'visible':'hidden');
  }
  pass(name+': five visible occurrences hide furigana; rerenders do not add encounters');
  parts=await page.locator('#reading').evaluate(el=>el._parts);await popup(page,parts,'作る');
  assert.equal(await page.locator('#wordFurigana').isChecked(),false);await page.locator('#wordFurigana').check();
  assert.equal(await page.evaluate(()=>vocab['作る|つくる'].encounters),0);assert.equal(await page.locator('#onlineLookup').count(),0);await page.locator('#dismiss').click();
  assert.equal(await page.locator('#reading rt').first().evaluate(el=>getComputedStyle(el).visibility),'visible');
  pass(name+': automatic hiding can be reset with the single checkbox');
  await page.locator('#openSettings').click();await page.locator('#katakanaHelper').check();await page.locator('#closeSettings').click();
  const unknownParts=await read(page,'ヴァルゼリア');const unknown=unknownParts.find(p=>p.w&&p.m.startsWith('Meaning not available'));assert.ok(unknown,'unknown fantasy vocabulary');await popup(page,unknownParts,unknown.lemma);assert.equal(await page.locator('#onlineLookup').count(),1);await page.locator('#dismiss').click();
  assert.equal(await page.locator('#retryTokenizer').isVisible(),false);pass(name+': dictionary search only for missing meanings; retry hidden after successful loading');
  await read(page,'ひらがな。\n'.repeat(100),'Long chapter');
  await read(page,'別の文章。','Newer chapter');
  await page.locator('#tabCache').click();
  await page.locator('[data-open]').filter({hasText:'Long chapter'}).click();
  await readingParts(page);
  await page.evaluate(()=>window.scrollTo(0,1800));
  await choosePaste(page);
  await page.locator('#pasteView').waitFor();
  assert.equal(await page.locator('#source').inputValue(),'');
  await page.locator('#back').click();
  assert.equal(await page.evaluate(()=>window.scrollY),1800);
  await page.locator('#tabCache').click();
  assert.equal(await page.locator('#tabCache').getAttribute('aria-expanded'),'true');
  assert.match(await page.locator('[aria-current="true"][data-open]').innerText(),/^Long chapter\b/);
  await page.locator('#closeLibrary').click();
  await page.locator('#libraryView').waitFor({state:'hidden'});
  await page.waitForFunction(()=>document.querySelector('#tabCache').getAttribute('aria-expanded')==='false');
  assert.equal(await page.evaluate(()=>window.scrollY),1800);
  pass(name+': paste and collapsible sidebar preserve reading position');
  // A fresh page while the entire browser context is offline must recreate its
  // tokenizer from cached resources and reopen the stored chapter.
  await context.setOffline(true);await page.close();const offline=await context.newPage();offline.on('dialog',d=>d.accept());offline.on('pageerror',e=>errors.push(e.message));
  await ready(offline,url);
  await offline.getByRole('heading',{name:'Long chapter'}).waitFor();
  await offline.waitForFunction(()=>window.scrollY===1800);
  assert.equal(await offline.locator('#preferences').isVisible(),false);
  await offline.locator('#tabCache').click();await offline.locator('.entry').filter({hasText:'Persistence fixture'}).locator('[data-open]').click();parts=await readingParts(offline);assert.equal(parts.map(p=>p.raw??p.w).join(''),'作った。作る。');text=await popup(offline,parts,'作る');assert.match(text,/つくった/);assert.equal(await offline.locator('#wordFamiliarity').inputValue(),'Familiar');assert.match(text,/OpenJLPT/);await offline.locator('#dismiss').click();
  await offline.locator('#tabCache').click();await offline.locator('[data-open]').filter({hasText:'Repeated extended chapter'}).click();
  const cachedParts=await readingParts(offline);
  assert.ok(cachedParts.find(p=>p.lemma==='軋む').senses.some(s=>s.source==='JMdict'));
  await offline.screenshot({path:`evidence/${name}-offline.png`,fullPage:true});pass(name+': new offline page loads shell, Kuromoji, dictionary, chapter, popup and familiarity');
  await checkOfflineEpub(offline);
  pass(name+': offline EPUB preview, local import, first chapter, and book order after reload');
  await checkOfflinePdf(offline);
  pass(name+': offline PDF preview and selectable Japanese text import, with page numbers preserved after reload');
  await checkOfflineOcr(offline);
  pass(name+': offline Japanese OCR for scanned PDFs and phone photos, with editable page previews');
  assert.deepEqual(errors,[]);pass(name+': no uncaught JavaScript errors');await context.close();
 }
 const fallbackContext=await browser.newContext();const fallback=await fallbackContext.newPage();
 await fallback.route('**/build/kuromoji.js',r=>r.abort());await fallback.goto(url,{waitUntil:'domcontentloaded'});
 await fallback.waitForFunction(()=>document.querySelector('#tokenizerStatus').textContent.startsWith('Tokenizer unavailable'),null,{timeout:20000});
 await finishSetup(fallback);
 const fallbackParts=await read(fallback,'蒼焔竜は食べられなかった。','Fallback chapter','Partially prepared');assert.ok(fallbackParts.every(p=>p.raw!==undefined||(!p.r&&p.level==='Unclassified')));pass('Tokenizer download failure: readable text, no invented readings or classifications');assert.equal(await fallback.locator('#retryTokenizer').isVisible(),true);await fallback.unroute('**/build/kuromoji.js');await fallback.locator('#retryTokenizer').click();await fallback.waitForFunction(()=>engine!==null&&document.querySelector('#offlineStatus').textContent==='Offline reader and tokenizer ready',null,{timeout:120000});assert.equal(await fallback.locator('#retryTokenizer').isVisible(),false);await readingParts(fallback);pass('Retry is available only on failure and actually restores analysis');await fallbackContext.close();

 if(server){
  const updateContext=await browser.newContext(),page=await updateContext.newPage();
  await ready(page,url);await finishSetup(page);
  await read(page,'ひらがな。\n'.repeat(100),'Chapter during update');
  await page.evaluate(()=>window.scrollTo(0,1200));
  await choosePaste(page);
  await page.locator('#title').fill('Unfinished chapter');
  await page.locator('#source').fill('まだ書いています。');
  const originalRelease=await page.evaluate(()=>RELEASE);
  nextPageVersion=Number(originalRelease.slice('reader-v'.length))+1;
  const nextRelease='reader-v'+nextPageVersion;

  // Online navigation serves fresh HTML even while the installed worker is old.
  const fresh=await updateContext.newPage();
  await ready(fresh,url);
  assert.equal(await fresh.evaluate(()=>RELEASE),nextRelease);
  assert.ok((await fresh.evaluate(()=>caches.keys())).includes('jp-reader-shell-v'+(nextPageVersion-1)));
  pass('Online navigation serves a new release on the first load with the previous worker active');

  await page.evaluate(()=>{
   window.workerChanged=false;
   navigator.serviceWorker.addEventListener('controllerchange',()=>{window.workerChanged=true},{once:true});
  });
  nextWorkerVersion=nextPageVersion;
  await page.bringToFront();
  await page.evaluate(()=>window.dispatchEvent(new Event('online')));
  await page.waitForFunction(()=>window.workerChanged);
  assert.equal(await page.evaluate(()=>RELEASE),originalRelease);
  assert.equal(await page.locator('#source').inputValue(),'まだ書いています。');
  await page.locator('#source').blur();
  await page.waitForFunction(version=>typeof RELEASE!=='undefined'&&RELEASE===version,nextRelease);
  await page.locator('#pasteView').waitFor();
  assert.equal(await page.locator('#title').inputValue(),'Unfinished chapter');
  assert.equal(await page.locator('#source').inputValue(),'まだ書いています。');
  await page.locator('#back').click();
  assert.equal(await page.evaluate(()=>window.scrollY),1200);
  await updateContext.setOffline(true);
  await ready(page,url);
  assert.equal(await page.evaluate(()=>RELEASE),nextRelease);
  await page.getByRole('heading',{name:'Chapter during update'}).waitFor();
  pass('Open tab updates automatically after editing and keeps its draft, reading position, and offline assets');
  await updateContext.close();
 }
 report.status='PASS';
})().catch(error=>{report.status='FAIL';report.error=error.stack;console.error('BROWSER-FAIL',error);process.exitCode=1}).finally(async()=>{
 if(browser)await browser.close();if(server)await new Promise(resolve=>server.close(resolve));
 fs.mkdirSync('evidence',{recursive:true});fs.writeFileSync('evidence/browser-report.json',JSON.stringify(report,null,2));console.log('BROWSER-SUMMARY',JSON.stringify({target:report.target,status:report.status,passed:report.results.length,error:report.error}));
});
