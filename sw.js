'use strict';
const VERSION=37;
const CACHE='jp-reader-shell-v'+VERSION;
const PDF_ASSETS='./vendor/pdfjs-6.5.438/';
const SHELL=['./','./index.html','./app.js?v='+VERSION,'./morphology.js?v=29','./jmdict.js?v=29','./chapter-preparation.js?v=29','./dictionary.js?v=25','./grammar.js?v=25','./openjlpt-vocab.js?v=25','./openjlpt-grammar.js?v=25','./genre-dictionary.js?v=29','./epub-import.js?v=30','./vendor/zip-2.25.1.min.js','./pdf-import.mjs?v=32',...['pdf.min.mjs','pdf.worker.min.mjs','text-assets.zip','render-assets.zip'].map(file=>PDF_ASSETS+file),'./manifest.webmanifest','./THIRD_PARTY.md'];
const OCR_ASSETS=[
 './ocr-import.mjs?v=32',
 './vendor/tesseract-6.0.1/tesseract.min.js',
 './vendor/tesseract-6.0.1/worker.min.js',
 './vendor/tesseract-core-6.1.2/tesseract-core-lstm.wasm.js',
 './vendor/tesseract-core-6.1.2/tesseract-core-simd-lstm.wasm.js',
 './vendor/tesseract-data-1.0.0/jpn.traineddata.gz',
 './vendor/tesseract-data-1.0.0/jpn_vert.traineddata.gz',
 './vendor/heic-to-1.6.7/heic-to.min.mjs'
];
const CDN='https://cdn.jsdelivr.net/npm/kuromoji@0.1.2/';
const MORPH=[CDN+'build/kuromoji.js',...['base','cc','check','tid','tid_map','tid_pos','unk','unk_char','unk_compat','unk_invoke','unk_map','unk_pos'].map(f=>CDN+'dict/'+f+'.dat.gz')];
self.addEventListener('install',event=>event.waitUntil((async()=>{
 const cache=await caches.open(CACHE);
 await cache.addAll([...SHELL,...OCR_ASSETS].map(url=>new Request(url,{cache:'reload'})));
 // The tokenizer assets are pinned and can be reused by the next shell.
 const oldCacheNames=(await caches.keys()).filter(name=>name.startsWith('jp-reader-shell-')&&name!==CACHE);
 await Promise.all(MORPH.map(async url=>{
  for(const name of oldCacheNames){
   const saved=await caches.match(url,{cacheName:name});
   if(saved){await cache.put(url,saved);break}
  }
 })).catch(()=>{});
 await self.skipWaiting();
})()));
self.addEventListener('activate',event=>event.waitUntil((async()=>{
 // Never delete unrelated applications' caches on this github.io origin.
 for(const key of await caches.keys())if(key.startsWith('jp-reader-shell-')&&key!==CACHE)await caches.delete(key);
 await self.clients.claim();
})()));
let preparation;
self.addEventListener('message',event=>{
 if(event.data?.type==='GET_RELEASE'){
  event.ports[0]?.postMessage({release:'reader-v'+VERSION});
  return;
 }
 if(event.data?.type!=='CACHE_MORPHOLOGY')return;
 event.waitUntil((async()=>{
  try{
   if(!preparation)preparation=(async()=>{const cache=await caches.open(CACHE);await Promise.all(MORPH.map(async url=>{
    if(await cache.match(url))return;
    const response=await fetch(url,{mode:'cors'});if(!response.ok)throw Error('HTTP '+response.status+' loading '+url);
    await cache.put(url,response);
   }))})();
   await preparation;event.ports[0]?.postMessage({ok:true});
  }catch(error){preparation=null;event.ports[0]?.postMessage({ok:false,error:error.message})}
 })());
});
self.addEventListener('fetch',event=>{
 if(event.request.method!=='GET')return;
 const url=new URL(event.request.url),scope=new URL(self.registration.scope);
 // JMdict verifies assets and stores the core and matching extended entries in
 // IndexedDB. Caching responses here would retain entire extended partitions.
 if(url.origin===scope.origin&&url.pathname.startsWith(scope.pathname+'jmdict/'))return;
 const dictionaryPath=scope.pathname+'kuromoji-dict/';
 const dictionaryFile=url.origin===scope.origin&&url.pathname.startsWith(dictionaryPath)?url.pathname.slice(dictionaryPath.length):null;
 const remote=dictionaryFile&&MORPH.includes(CDN+'dict/'+dictionaryFile)?CDN+'dict/'+dictionaryFile:null;
 const own=url.origin===scope.origin&&url.pathname.startsWith(scope.pathname);
 if(!own&&!MORPH.includes(url.href))return;
 event.respondWith((async()=>{
  const cache=await caches.open(CACHE);
  if(event.request.mode==='navigate'&&own&&(url.pathname===scope.pathname||url.pathname===scope.pathname+'index.html')){
   try{
    const response=await fetch(event.request,{cache:'no-store'});
    if(response.ok)return response;
   }catch{}
   return await cache.match('./index.html')||new Response('Resource unavailable offline',{status:503});
  }
  // Versioned shell and tokenizer assets stay consistent until worker upgrade.
  const key=remote||event.request;
  const saved=await cache.match(key);if(saved)return saved;
  try{
   const response=await fetch(key);
   if(response.ok)await cache.put(key,response.clone());
   return response;
  }catch(error){
   if(event.request.mode==='navigate'){const shell=await cache.match('./index.html');if(shell)return shell}
   return new Response('Resource unavailable offline',{status:503});
  }
 })());
});
