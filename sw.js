'use strict';
const CACHE='jp-reader-shell-v26';
const SHELL=['./','./index.html','./app.js?v=26','./morphology.js?v=25','./dictionary.js?v=25','./grammar.js?v=25','./openjlpt-vocab.js?v=25','./openjlpt-grammar.js?v=25','./genre-dictionary.js?v=25','./jmdict-data.js?v=25','./manifest.webmanifest','./THIRD_PARTY.md'];
const CDN='https://cdn.jsdelivr.net/npm/kuromoji@0.1.2/';
const MORPH=[CDN+'build/kuromoji.js',...['base','cc','check','tid','tid_map','tid_pos','unk','unk_char','unk_compat','unk_invoke','unk_map','unk_pos'].map(f=>CDN+'dict/'+f+'.dat.gz')];
self.addEventListener('install',event=>event.waitUntil((async()=>{
 const cache=await caches.open(CACHE);await cache.addAll(SHELL);await self.skipWaiting();
})()));
self.addEventListener('activate',event=>event.waitUntil((async()=>{
 // Never delete unrelated applications' caches on this github.io origin.
 for(const key of await caches.keys())if(key.startsWith('jp-reader-shell-')&&key!==CACHE)await caches.delete(key);
 await self.clients.claim();
})()));
let preparation;
self.addEventListener('message',event=>{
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
 const dictionaryPath=scope.pathname+'kuromoji-dict/';
 const dictionaryFile=url.origin===scope.origin&&url.pathname.startsWith(dictionaryPath)?url.pathname.slice(dictionaryPath.length):null;
 const remote=dictionaryFile&&MORPH.includes(CDN+'dict/'+dictionaryFile)?CDN+'dict/'+dictionaryFile:null;
 const own=url.origin===scope.origin&&url.pathname.startsWith(scope.pathname);
 if(!own&&!MORPH.includes(url.href))return;
 event.respondWith((async()=>{
  const cache=await caches.open(CACHE);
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
