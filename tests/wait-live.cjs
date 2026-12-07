// Wait for the actual Pages responses to match this checkout, not merely for a
// deployment status or a commit to exist. The browser suite runs afterwards.
const fs=require('node:fs'),crypto=require('node:crypto');
const base='https://harunoyukidane.github.io/japanese-reader/';
const files=['index.html','app.js','morphology.js','sw.js','openjlpt-grammar.js',
 'jmdict.js','chapter-preparation.js','epub-import.js','vendor/zip-2.25.1.min.js','pdf-import.mjs',
 'vendor/pdfjs-6.5.438/pdf.min.mjs','vendor/pdfjs-6.5.438/pdf.worker.min.mjs',
 'vendor/pdfjs-6.5.438/text-assets.zip','vendor/pdfjs-6.5.438/render-assets.zip',
 'ocr-import.mjs','vendor/tesseract-6.0.1/tesseract.min.js','vendor/tesseract-6.0.1/worker.min.js',
 'vendor/tesseract-core-6.1.2/tesseract-core-lstm.wasm.js','vendor/tesseract-core-6.1.2/tesseract-core-simd-lstm.wasm.js',
 'vendor/tesseract-data-1.0.0/jpn.traineddata.gz','vendor/tesseract-data-1.0.0/jpn_vert.traineddata.gz',
 'vendor/heic-to-1.6.7/heic-to.min.mjs','jmdict/manifest.json'];
const hash=s=>crypto.createHash('sha256').update(s).digest('hex');
(async()=>{
 const expected=Object.fromEntries(files.map(f=>[f,hash(fs.readFileSync(f))]));
 const deadline=Date.now()+8*60*1000;
 while(Date.now()<deadline){
  const actual={};
  for(const f of files){try{const r=await fetch(base+f+'?verify='+Date.now(),{cache:'no-store',signal:AbortSignal.timeout(20000)});actual[f]=r.ok?hash(Buffer.from(await r.arrayBuffer())):'HTTP '+r.status}catch(e){actual[f]=e.message}}
  if(files.every(f=>actual[f]===expected[f])){
   fs.mkdirSync('evidence',{recursive:true});fs.writeFileSync('evidence/deployment-hashes.json',JSON.stringify({url:base,commit:process.env.GITHUB_SHA,verifiedAt:new Date().toISOString(),expected,actual},null,2));
   console.log('LIVE-DEPLOYMENT-HASHES-MATCH',JSON.stringify({commit:process.env.GITHUB_SHA,actual}));return;
  }
  console.log('Waiting for Pages',JSON.stringify(actual));await new Promise(resolve=>setTimeout(resolve,10000));
 }
 throw Error('Actual GitHub Pages files did not match this checkout before deadline');
})().catch(e=>{console.error(e);process.exit(1)});
