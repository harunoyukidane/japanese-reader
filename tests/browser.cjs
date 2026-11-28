const {chromium}=require('playwright');
const assert=require('node:assert/strict'),fs=require('node:fs'),http=require('node:http'),path=require('node:path');
const cases=[
 ['初めて','初めて','はじめて','first time'],['始めて','始める','はじめて','begin'],['作った','作る','つくった','make'],
 ['お湯を作った','作る','つくった','make'],['食べられなかった','食べる','たべられなかった','eat'],['読んでいる','読む','よんでいる','read'],
 ['行った','行く','いった','go'],['しなければならない','する','しなければならない',null],['見つけられなかった','見つける','みつけられなかった','discover'],
 ['使わせられた','使う','つかわせられた','use'],['高くなかった','高い','たかくなかった',null],['静かだった','静か','しずかだった','quiet'],
 ['勉強してしまった','勉強する','べんきょうしてしまった',null],['来られなかった','来る','こられなかった','come'],
 ['死んだ','死ぬ','しんだ','die'],['書かせられた','書く','かかせられた','write'],['泳いでいた','泳ぐ','およいでいた','swim']
];
const report={target:process.env.BASE_URL||'local',commit:process.env.GITHUB_SHA,results:[]};
let browser,server;
function pass(name,detail){report.results.push({name,status:'PASS',detail});console.log('PASS',name,detail?JSON.stringify(detail):'')}
async function read(page,text,title='Browser regression'){
 await page.locator('#tabPaste').click();await page.locator('#title').fill(title);await page.locator('#source').fill(text);await page.locator('#openText').click();await page.locator('#reading .token').first().waitFor();await page.waitForFunction(()=>!restoringPosition);
 return page.locator('#reading').evaluate(el=>el._parts);
}
async function ready(page,url){
 await page.goto(url,{waitUntil:'domcontentloaded',timeout:60000});
 await page.waitForFunction(()=>typeof engine!=='undefined'&&engine!==null,null,{timeout:120000});
 await page.waitForFunction(()=>document.querySelector('#offlineStatus').textContent.startsWith('Offline resources ready'),null,{timeout:120000});
 await page.waitForFunction(()=>!!db&&!document.querySelector('#openText').disabled);
 if(await page.evaluate(()=>!prefs.setupComplete)){await page.locator('#preferences').waitFor({state:'visible'});assert.equal(await page.locator('#firstTimeHint').isVisible(),true);await page.locator('#savePreferences').click();}
}
async function openPrefs(page){
 if(await page.locator('#libraryView').isVisible())await page.locator('#closeLibrary').click();
 if(!await page.locator('#preferences').evaluate(el=>el.open)){
   await page.locator('#settingsButton').click();await page.locator('#openPreferences').click();
 }
}
async function preference(page,id,value){
 await openPrefs(page);
 if(typeof value==='boolean')await page.locator('#'+id).setChecked(value);else await page.locator('#'+id).selectOption(value);
 await page.locator('#savePreferences').click();
 await page.locator('#preferences').waitFor({state:'hidden'});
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
   fs.readFile(file,(e,body)=>{if(e){res.writeHead(404);res.end('Not found');return}res.setHeader('Content-Type',file.endsWith('.js')?'application/javascript':file.endsWith('.html')?'text/html':'application/octet-stream');res.end(body)});
  });await new Promise(resolve=>server.listen(8080,'127.0.0.1',resolve));url='http://127.0.0.1:8080/japanese-reader/';
 }
 browser=await chromium.launch();
 if(server){
  const oldContext=await browser.newContext(),oldPage=await oldContext.newPage();
  await oldPage.route('**/app.js?v=25',r=>r.fulfill({contentType:'application/javascript',body:''}));
  await oldPage.goto(url,{waitUntil:'load'});
  await oldPage.evaluate(async()=>{
   await navigator.serviceWorker.register('./legacy-worker.js');await navigator.serviceWorker.ready;
   if(!navigator.serviceWorker.controller)await new Promise(resolve=>navigator.serviceWorker.addEventListener('controllerchange',resolve,{once:true}));
   await(await caches.open('unrelated-reader')).put('./unrelated',new Response('preserve me'));
   localStorage.setItem('jp-vocab-v2',JSON.stringify({'初めて|はじめて':{familiarity:'Known'}}));
   await new Promise((resolve,reject)=>{const r=indexedDB.open('jp-reader-v2',1);r.onupgradeneeded=()=>r.result.createObjectStore('texts',{keyPath:'id'});r.onsuccess=()=>{const db=r.result,tx=db.transaction('texts','readwrite');tx.objectStore('texts').put({id:'pre-upgrade',title:'Old cached chapter',text:'初めてお湯を作った。',updated:1});tx.oncomplete=()=>{db.close();resolve()};tx.onerror=reject};r.onerror=reject});
  });
  await oldPage.unroute('**/app.js?v=25');await ready(oldPage,url);
  await oldPage.locator('#tabCache').click();await oldPage.locator('[data-open="pre-upgrade"]').click();
  const oldParts=await oldPage.locator('#reading').evaluate(el=>el._parts);const oldText=await popup(oldPage,oldParts,'初めて');assert.ok(!oldText.includes('Personal familiarity'));assert.equal(await oldPage.evaluate(()=>vocab['初めて|はじめて'].familiarity),'Known');
  const keys=await oldPage.evaluate(()=>caches.keys());assert.ok(keys.includes('unrelated-reader'));assert.ok(!keys.includes('jp-reader-shell-v22'));
  pass('Upgrade from active v22 worker preserves old IndexedDB chapter and familiarity, removes only own old cache');await oldContext.close();
 }
 for(const device of [{name:'desktop',viewport:{width:1280,height:900}},{name:'android',viewport:{width:412,height:915},isMobile:true,hasTouch:true,userAgent:'Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Mobile Safari/537.36'}]){
  const {name,...options}=device;const context=await browser.newContext({...options,acceptDownloads:true});const page=await context.newPage();page.setDefaultTimeout(15000);
  const errors=[],network=[];page.on('pageerror',e=>errors.push(e.message));page.on('response',r=>{if(/kuromoji|dat.gz/.test(r.url()))network.push({url:r.url(),status:r.status(),serviceWorker:r.fromServiceWorker()})});
  page.on('dialog',d=>d.accept());
  await ready(page,url);
  assert.equal(await page.evaluate(()=>RELEASE),'reader-v25');
  const counts=await page.evaluate(()=>engine.counts);assert.equal(counts.vocabulary,7811);assert.equal(counts.grammar,526);
  pass(name+': tokenizer and actual bundled OpenJLPT data loaded',{counts,network});
  assert.equal(await page.locator('#preferences').isVisible(),false);assert.equal(await page.locator('#settingsMenu').isVisible(),false);assert.equal(await page.locator('#libraryView').isVisible(),false);
  await page.reload({waitUntil:'domcontentloaded'});await page.waitForFunction(()=>engine!==null&&!!db&&!document.querySelector('#openText').disabled);
  assert.equal(await page.locator('#preferences').isVisible(),false);pass(name+': first-use preferences saved once; later visits keep them hidden');
  await openPrefs(page);assert.equal(await page.locator('#preferences').isVisible(),true);await page.locator('#savePreferences').click();pass(name+': three-dot settings opens reading preferences');
  const resumeText=Array.from({length:90},(_,i)=>'第'+(i+1)+'段落。初めてお湯を作った。今日は本を読んでいる。').join('\n\n');
  await read(page,resumeText,'Resume this chapter');
  await page.evaluate(()=>window.scrollTo(0,1600));await page.waitForTimeout(300);
  const before=await page.evaluate(()=>({id:current.id,y:scrollY}));assert.ok(before.y>1000);
  await page.reload({waitUntil:'domcontentloaded'});await page.waitForFunction(()=>engine!==null&&current?.title==='Resume this chapter'&&!restoringPosition);
  await page.waitForFunction(y=>Math.abs(scrollY-y)<100,before.y);assert.equal(await page.locator('#pasteView').isVisible(),false);assert.equal(await page.locator('#preferences').isVisible(),false);
  pass(name+': reopening restores last chapter and reading position',{scrollY:await page.evaluate(()=>scrollY)});
  await page.locator('#tabCache').click();assert.equal(await page.locator('#libraryView').isVisible(),true);assert.equal(await page.locator('#tabCache').getAttribute('aria-expanded'),'true');
  await page.screenshot({path:`evidence/${name}-sidebar.png`,fullPage:true});
  await page.locator('#closeLibrary').click();assert.equal(await page.locator('#libraryView').isVisible(),false);assert.equal(await page.locator('#readerTitle').innerText(),'Resume this chapter');
  await page.locator('#tabCache').click();if(options.hasTouch)await page.locator('#navBackdrop').tap({position:{x:options.viewport.width-4,y:100}});else await page.locator('#navBackdrop').click({position:{x:options.viewport.width-4,y:100}});assert.equal(await page.locator('#libraryView').isVisible(),false);
  await page.locator('#tabPaste').click();assert.equal(await page.locator('#pasteView').isVisible(),true);assert.equal(await page.locator('#source').inputValue(),'');
  pass(name+': plus opens paste; saved texts sidebar expands, collapses and dismisses outside');
  for(const [input,lemma,reading,meaning] of cases){
   const parts=await read(page,input);assert.equal(parts.map(p=>p.raw??p.w).join(''),input);const p=parts.find(p=>p.lemma===lemma);assert.ok(p,lemma);assert.equal(p.r,reading);
   if(input==='お湯を作った')assert.deepEqual(parts.map(p=>p.w),['お湯','を','作った']);
   const text=await popup(page,parts,lemma);assert.ok(text.includes(input==='お湯を作った'?'作った':input));assert.ok(text.includes(reading));assert.ok(text.includes(lemma));
   if(meaning)assert.ok(text.includes(meaning),text);
   assert.equal(await page.locator('[data-familiarity],#meaningKnown,#readingKnown,#needHelp').count(),0);assert.ok(!text.includes('Personal familiarity'));assert.equal(await page.locator('#dismiss').innerText(),'×');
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
  await page.locator('#wordFurigana').check();await page.locator('#wordFurigana').uncheck();await page.locator('#dismiss').click();
  await preference(page,'showFuri','none');await preference(page,'jlptLevel','N3');await preference(page,'katakanaHelper',false);
  await page.reload({waitUntil:'domcontentloaded'});await page.waitForFunction(()=>typeof engine!=='undefined'&&engine!==null,null,{timeout:120000});
  await page.locator('#tabCache').click();await page.locator('.entry').filter({hasText:'Persistence fixture'}).locator('[data-open]').click();
  assert.equal(await page.locator('#jlptLevel').inputValue(),'N3');assert.equal(await page.locator('#katakanaHelper').isChecked(),false);assert.equal(await page.locator('#showFuri').inputValue(),'none');
  parts=await page.locator('#reading').evaluate(el=>el._parts);text=await popup(page,parts,'作る');assert.ok(!text.includes('Personal familiarity'));assert.equal(await page.locator('#wordFurigana').isChecked(),false);assert.equal(await page.evaluate(()=>vocab['作る|つくる'].furiganaOverride),false);await page.locator('#dismiss').click();
  assert.equal(await page.locator('#reading rt').first().evaluate(el=>getComputedStyle(el).visibility),'hidden');
  await preference(page,'showFuri','all');assert.equal(await page.locator('#reading rt').first().evaluate(el=>getComputedStyle(el).visibility),'visible');
  await popup(page,parts,'作る');assert.equal(await page.locator('#wordFurigana').isChecked(),true);await page.locator('#wordFurigana').uncheck();assert.equal(await page.locator('#showFuri').inputValue(),'adaptive');await page.locator('#dismiss').click();assert.equal(await page.locator('#reading rt').first().evaluate(el=>getComputedStyle(el).visibility),'hidden');
  await preference(page,'showFuri','none');await popup(page,parts,'作る');assert.equal(await page.locator('#wordFurigana').isChecked(),false);await page.locator('#wordFurigana').check();await page.locator('#dismiss').click();assert.equal(await page.locator('#showFuri').inputValue(),'adaptive');assert.equal(await page.locator('#reading rt').first().evaluate(el=>getComputedStyle(el).visibility),'visible');pass(name+': checkbox reflects displayed furigana and works directly after global show/hide');
  pass(name+': chapter, furigana choice and reading preferences persist');
  await preference(page,'showFuri','adaptive');await popup(page,parts,'作る');await page.locator('#wordFurigana').check();assert.equal(await page.evaluate(()=>vocab['作る|つくる'].encounters),0);await page.locator('#dismiss').click();assert.equal(await page.locator('#reading rt').first().evaluate(el=>getComputedStyle(el).visibility),'visible');pass(name+': checking furigana restores reading and resets repetition count');
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'no horizontal overflow');
  await page.screenshot({path:`evidence/${name}-reader.png`,fullPage:true});
  await page.locator('#tabCache').click();const downloadPromise=page.waitForEvent('download');await page.locator('#exportBackup').click();const download=await downloadPromise;const filename=`evidence/${name}-backup.json`;await download.saveAs(filename);const backup=JSON.parse(fs.readFileSync(filename));assert.equal(backup.version,2);assert.equal(backup.prefs.level,'N3');assert.equal(backup.vocab['作る|つくる'].encounters,0);assert.equal(backup.vocab['作る|つくる'].readingReset,true);pass(name+': real backup download includes chapter, vocabulary and preferences');
  // Import into a separate browser context with empty storage.
  const clean=await browser.newContext(options),importPage=await clean.newPage();const dialogs=[];importPage.on('dialog',async d=>{dialogs.push(d.message());await d.accept()});await ready(importPage,url);
  await importPage.locator('#backupFile').setInputFiles(filename);await importPage.waitForFunction(()=>document.querySelector('#jlptLevel').value==='N3');await importPage.locator('#tabCache').click();await importPage.locator('.entry').filter({hasText:'Persistence fixture'}).locator('[data-open]').click();
  const imported=await importPage.locator('#reading').evaluate(el=>el._parts);text=await popup(importPage,imported,'作る');assert.equal(await importPage.locator('#wordFurigana').isChecked(),true);await importPage.locator('#dismiss').click();pass(name+': backup imports into clean storage');
  const old={version:1,docs:[{id:'legacy-chapter',title:'Previously cached chapter',text:'初めてお湯を作った。',updated:1}],vocab:{'初めて|はじめて':{familiarity:'Known',readingKnown:true}}};
  await importPage.locator('#backupFile').setInputFiles({name:'legacy.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(old))});
  await importPage.locator('#tabCache').click();await importPage.locator('.entry').filter({hasText:'Previously cached chapter'}).locator('[data-open]').click();
  const legacyParts=await importPage.locator('#reading').evaluate(el=>el._parts);text=await popup(importPage,legacyParts,'初めて');assert.ok(!text.includes('Personal familiarity'));assert.equal(await importPage.locator('#wordFurigana').isChecked(),false);await importPage.locator('#dismiss').click();pass(name+': legacy backup and chapter compatibility');
  const countBefore=await importPage.evaluate(async()=>(await store('readonly','all')).length);
  const invalid={version:2,docs:[{id:'partial',title:'Must not import',text:'読む'},{id:4,text:'invalid'}]};
  await importPage.locator('#backupFile').setInputFiles({name:'invalid.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(invalid))});
  await importPage.waitForTimeout(250);assert.equal(await importPage.evaluate(async()=>(await store('readonly','all')).length),countBefore);assert.ok(dialogs.some(x=>x.startsWith('Import failed:')));pass(name+': invalid import does not partly modify chapters');await clean.close();
  // Repetition means an occurrence scrolled into view, not an incidental render.
  await preference(page,'jlptLevel','none');
  await read(page,'作った。','Repetition reset');
  await preference(page,'showFuri','adaptive');
  parts=await page.locator('#reading').evaluate(el=>el._parts);await popup(page,parts,'作る');
  await page.locator('#wordFurigana').uncheck();await page.locator('#wordFurigana').check();
  assert.equal(await page.evaluate(()=>vocab['作る|つくる'].encounters),0);
  const box=await page.locator('#dismiss').boundingBox(),panelBox=await page.locator('#panel').boundingBox();
  assert.ok(box.x+box.width>panelBox.x+panelBox.width-65&&box.y<panelBox.y+25,'X at top right');
  await page.screenshot({path:`evidence/${name}-popup.png`,fullPage:true});
  if(options.hasTouch)await page.locator('#popupBackdrop').tap({position:{x:4,y:4}});else await page.locator('#popupBackdrop').click({position:{x:4,y:4}});
  await page.locator('#panel').waitFor({state:'hidden'});pass(name+': top-right X and outside-tap dismissal, simplified helper');
  const count=await page.evaluate(()=>vocab['作る|つくる'].encounters);
  await preference(page,'showFuri','all');await preference(page,'showFuri','adaptive');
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
  const unknownParts=await read(page,'蒼焔竜');const unknown=unknownParts.find(p=>p.w&&p.m.startsWith('Meaning not available'));assert.ok(unknown,'unknown fantasy vocabulary');await popup(page,unknownParts,unknown.lemma);assert.equal(await page.locator('#onlineLookup').count(),1);await page.locator('#dismiss').click();
  assert.equal(await page.locator('#retryTokenizer').isVisible(),false);pass(name+': dictionary search only for missing meanings; retry hidden after successful loading');
  await read(page,'初めて。','Delete last reading');const doomed=await page.evaluate(()=>current.id);await page.locator('#tabCache').click();await page.locator('[data-delete="'+doomed+'"]').click();
  assert.equal(await page.locator('#pasteView').isVisible(),true);await page.locator('#closeLibrary').click();
  await page.reload({waitUntil:'domcontentloaded'});await page.waitForFunction(()=>engine!==null&&!!db&&!document.querySelector('#openText').disabled);
  assert.equal(await page.evaluate(async()=>!current||!!await store('readonly',current.id)),true);assert.equal(await page.evaluate(id=>current?.id===id,doomed),false);
  pass(name+': deleting the last-read text leaves a usable app on reopening');
  await page.locator('#tabCache').click();await page.locator('.entry').filter({hasText:'Persistence fixture'}).locator('[data-open]').click();
  // A fresh page while the entire browser context is offline must recreate its
  // tokenizer from cached resources and reopen the stored chapter.
  await context.setOffline(true);await page.close();const offline=await context.newPage();offline.on('dialog',d=>d.accept());offline.on('pageerror',e=>errors.push(e.message));
  await ready(offline,url);assert.equal(await offline.locator('#readerTitle').innerText(),'Persistence fixture');assert.equal(await offline.locator('#pasteView').isVisible(),false);parts=await offline.locator('#reading').evaluate(el=>el._parts);assert.equal(parts.map(p=>p.raw??p.w).join(''),'作った。作る。');text=await popup(offline,parts,'作る');assert.match(text,/つくった/);assert.ok(!text.includes('Personal familiarity'));assert.match(text,/OpenJLPT/);await offline.locator('#dismiss').click();
  await offline.screenshot({path:`evidence/${name}-offline.png`,fullPage:true});pass(name+': new offline page loads shell, Kuromoji, dictionary, chapter, popup and familiarity');
  assert.deepEqual(errors,[]);pass(name+': no uncaught JavaScript errors');await context.close();
 }
 const fallbackContext=await browser.newContext();const fallback=await fallbackContext.newPage();
 await fallback.route('**/build/kuromoji.js',r=>r.abort());await fallback.goto(url,{waitUntil:'domcontentloaded'});
 await fallback.waitForFunction(()=>document.querySelector('#tokenizerStatus').textContent.startsWith('Tokenizer unavailable'),null,{timeout:20000});
 await fallback.waitForFunction(()=>!!db&&!document.querySelector('#openText').disabled);if(await fallback.locator('#preferences').evaluate(el=>el.open))await fallback.locator('#savePreferences').click();
 const fallbackParts=await read(fallback,'蒼焔竜は食べられなかった。');assert.ok(fallbackParts.every(p=>p.raw!==undefined||(!p.r&&p.level==='Unclassified')));pass('Tokenizer download failure: readable text, no invented readings or classifications');assert.equal(await fallback.locator('#retryTokenizer').isVisible(),true);await fallback.unroute('**/build/kuromoji.js');await fallback.locator('#retryTokenizer').click();await fallback.waitForFunction(()=>engine!==null&&document.querySelector('#offlineStatus').textContent.startsWith('Offline resources ready'),null,{timeout:120000});assert.equal(await fallback.locator('#retryTokenizer').isVisible(),false);pass('Retry is available only on failure and actually restores analysis');await fallbackContext.close();
 report.status='PASS';
})().catch(error=>{report.status='FAIL';report.error=error.stack;console.error('BROWSER-FAIL',error);process.exitCode=1}).finally(async()=>{
 if(browser)await browser.close();if(server)await new Promise(resolve=>server.close(resolve));
 fs.mkdirSync('evidence',{recursive:true});fs.writeFileSync('evidence/browser-report.json',JSON.stringify(report,null,2));console.log('BROWSER-SUMMARY',JSON.stringify({target:report.target,status:report.status,passed:report.results.length,error:report.error}));
});
