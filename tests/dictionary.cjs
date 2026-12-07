const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createHash } = require('node:crypto');
const { gzipSync } = require('node:zlib');
const { indexedDB } = require('fake-indexeddb');
const kuromoji = require('kuromoji');
const dict = require('../jmdict.js');
const chapters = require('../chapter-preparation.js');
const morphology = require('../morphology.js');

const entry = (id, lemma, reading, pos, gloss) => [id,[lemma],[[reading,['*']]],[[['*'],['*'],[pos],[gloss]]]];
const query = (lemma, reading) => ({lemma,reading});
const key = ({lemma,reading}) => dict.pairKey(lemma,reading);
const root = 'https://example.test/jmdict/';
const manifest = {schema:1,version:'jmdict-fixture',partitionCount:256,partitionAlgorithm:'fnv1a-utf8',partitions:{}};
const files = new Map();
function asset(file, entries) {
  const bytes = gzipSync(JSON.stringify(entries));
  files.set(manifest.version+'/'+file,bytes);
  return {file,entries:entries.length,bytes:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex')};
}
const near = query('近づく','ちかづく');
const nearAlias = query('近付く','ちかづく');
const fire = query('発動','はつどう');
const missing = query(near.lemma,'ほかのよみ');
const fuel = query('燃料','ねんりょう');
const fuelBucket = dict.partition(fuel.lemma,256);
const nearEntry = entry('5',near.lemma,near.reading,'v5k','to approach');
nearEntry[1].push(nearAlias.lemma);
manifest.common = asset('common.json.gz',[
  entry('1','作る','つくる','v5r','to make'),
  entry('2','魔力','まりょく','n','magical power'),
  entry('3','で','で','n','outflow'),
  entry('4','で','で','prt','by means of'),
]);
for (const [q,row] of [
  [near,nearEntry],
  [fire,entry('6',fire.lemma,fire.reading,'vs','activation')],
  [fuel,entry('7',fuel.lemma,fuel.reading,'n','fuel')],
]) {
  const bucket = dict.partition(q.lemma,256);
  assert.ok(!manifest.partitions[bucket]);
  manifest.partitions[bucket] = asset('part-'+bucket+'.json.gz',[row]);
}
files.set('manifest.json',JSON.stringify(manifest));

function openDB(name,version,upgrade) {
  return new Promise((resolve,reject) => {
    const request = indexedDB.open(name,version);
    request.onupgradeneeded = () => upgrade(request.result,request.transaction);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function engine() {
  const context = vm.createContext({window:{}});
  for (const name of ['dictionary','openjlpt-vocab','openjlpt-grammar','genre-dictionary']) {
    vm.runInContext(fs.readFileSync(name+'.js','utf8'),context);
  }
  const t = await new Promise((resolve,reject) => {
    kuromoji.builder({dicPath:'node_modules/kuromoji/dict/'}).build((error,tokenizer) =>
      error ? reject(error) : resolve(tokenizer));
  });
  const data = context.window;
  const pairs = new Set();
  assert.equal(data.GENRE_WORDS.length,281);
  for (const [lemma,reading,gloss] of data.GENRE_WORDS) {
    const spelling = dict.pairKey(lemma,reading);
    assert.ok(lemma.trim() && gloss.trim() && /^[ぁ-ゖー]+$/.test(reading) && !pairs.has(spelling),lemma);
    pairs.add(spelling);
  }
  return morphology.create(t,data.JP_WORDS,data.OPENJLPT_VOCAB,data.OPENJLPT_GRAMMAR,data.GENRE_WORDS);
}

async function main() {
  const legacyChapter = {id:'legacy',title:'Legacy chapter',text:' \nお湯を作った。\n'};
  const legacy = await openDB('dictionary-test',1,database =>
    database.createObjectStore('texts',{keyPath:'id'}).put(legacyChapter));
  legacy.close();
  const db = await openDB('dictionary-test',3,chapters.upgrade);
  assert.deepEqual(await dict.read(db,'chapters',legacyChapter.id),legacyChapter);
  const requests = new Map();
  let offline = false, failedPart = true;
  globalThis.fetch = async url => {
    assert.ok(url.href.startsWith(root));
    const path = url.href.slice(root.length);
    requests.set(path,(requests.get(path)||0)+1);
    await new Promise(resolve => setTimeout(resolve,10));
    if (offline || (failedPart && path.endsWith('/part-'+fuelBucket+'.json.gz'))) {
      return new Response(null,{status:503});
    }
    return new Response(files.get(path),{status:files.has(path)?200:404});
  };
  const reader = dict.create(db,new URL(root));
  const installed = await reader.initialize();
  assert.equal(installed.entries.length,4);
  assert.equal(requests.size,2,'startup fetches manifest and core only');

  const [first, second] = await Promise.all([
    reader.lookup([near,near,missing,fuel]), reader.lookup([near,fire]),
  ]);
  assert.equal(first.results.get(key(near))[0][0],'5');
  assert.deepEqual(first.results.get(key(missing)),[]);
  assert.equal(first.errors.has(key(fuel)),true);
  assert.equal(second.results.get(key(near))[0][0],'5');
  const nearPath = manifest.version+'/part-'+dict.partition(near.lemma,256)+'.json.gz';
  assert.equal(requests.get(nearPath),1,'concurrent requests share the shard');
  const fuelPath = manifest.version+'/part-'+fuelBucket+'.json.gz';
  assert.equal(requests.get(fuelPath),2,'failed shard is retried');
  failedPart = false;
  assert.equal((await reader.lookup([fuel])).results.get(key(fuel))[0][0],'7');
  offline = true;
  assert.equal((await reader.lookup([missing,near,fuel])).results.size,3);
  assert.equal(requests.get(nearPath),1);
  const offlineReader = dict.create(db,new URL(root));
  assert.equal((await offlineReader.initialize()).entries.length,4);
  assert.equal((await offlineReader.lookup([near,missing])).results.size,2);
  assert.equal((await offlineReader.lookup([nearAlias])).results.get(key(nearAlias))[0][0],'5');
  assert.equal(requests.get(nearPath),1);
  offline = false;
  const quotaBase = await openDB('quota-test',3,chapters.upgrade);
  const quotaDB = {transaction(names,mode) {
    if (mode==='readwrite' && names.includes('vocabulary')) throw new DOMException('Disk full','QuotaExceededError');
    return quotaBase.transaction(names,mode);
  }};
  const quotaReader = dict.create(quotaDB,new URL(root));
  const quotaLookup = await quotaReader.lookup([near]);
  assert.equal(quotaLookup.results.get(key(near))[0][0],'5','downloaded gloss is still available for reading');
  assert.equal(quotaLookup.errors.get(key(near)).name,'QuotaExceededError');
  quotaBase.close();
  offline = true;

  const analyzer = await engine();
  await analyzer.setCommon(installed.entries);
  const samples = ['お湯を作った','初めて日本に来た','近づいてきた','魔力を込めて詠唱した',
    '魔法陣が発動した','宇宙船が超光速で移動した','食べられなかった'];
  for (const text of samples) {
    const parts = analyzer.analyze(text);
    assert.equal(parts.map(p=>p.raw??p.w).join(''),text);
    for (const p of parts) assert.equal(text.slice(p.start,p.end),p.raw??p.w);
  }
  assert.equal(analyzer.analyze(samples[4])[0].m,'magic circle');
  assert.equal(analyzer.analyze(samples[5]).find(p=>p.w==='で').m,'by means of');
  const magic = analyzer.analyze(samples[3])[0];
  assert.equal(magic.senses[0].source,'Fantasy / SF glossary');
  assert.ok(magic.senses.some(sense=>sense.source==='JMdict'));
  assert.equal(magic.level,'Unclassified');
  assert.equal(analyzer.analyze('作った')[0].senses[0].source,'JMdict');
  assert.equal(analyzer.analyze('愛憎')[0].level,'N1');
  assert.ok(analyzer.analyze('愛憎')[0].senses.every(sense=>sense.source!=='OpenJLPT'));
  assert.deepEqual(dict.matches(['99',['表','裏'],[['おもて',['表']]],
    [[['裏'],['*'],['n'],['back']]]],'表','おもて'),[]);

  const doc = {id:'cached',title:'Cached chapter',text:samples[2]};
  await dict.transaction(db,['chapters'],'readwrite',({chapters})=>chapters.put(doc));
  const prepare = shell => chapters.prepare(doc,analyzer,
    async()=>({manifest,dictionary:offlineReader}),Promise.resolve(shell),()=>{});
  const annotation = await prepare(true);
  assert.equal(annotation.status,'Ready offline');
  assert.equal(annotation.parts[0].m,'to approach');
  assert.ok(annotation.parts[0].grammar.some(g=>g.id==='te-kuru'&&g.level==='N4'));
  assert.equal(await chapters.save(db,doc,annotation),true);
  assert.deepEqual(await chapters.load(db,doc),structuredClone(annotation));
  const partial = await prepare(false);
  assert.equal(partial.status,'Partially prepared');
  assert.equal(await chapters.save(db,doc,partial),false,'a competing partial run preserves a ready chapter');
  assert.equal(await chapters.save(db,{...doc,text:'stale'},annotation),false);
  db.close();
  console.log('Dictionary checks passed: core, partitions, retries, offline lookup, senses, offsets and persisted annotations.');
  if (process.argv[2]) await measureRelease(process.argv[2],analyzer,samples);
}

async function measureRelease(directory,analyzer,samples) {
  const db = await openDB('measured-release',3,chapters.upgrade);
  let transfers;
  globalThis.fetch = async url => {
    assert.ok(url.href.startsWith(root));
    const relative = decodeURIComponent(url.href.slice(root.length));
    const contents = fs.readFileSync(path.join(directory,relative));
    transfers.push({file:relative,bytes:contents.length});
    return new Response(contents);
  };
  const reader = dict.create(db,new URL(root));
  transfers = [];
  const installed = await reader.initialize();
  assert.equal(transfers.length,2);
  await analyzer.setCommon(installed.entries);
  const chapter = [
    '黄昏どき、見習い冒険者の澪は廃墟の入口で足を止めた。石造りの階段には薄紫色の苔が生え、湿った風が地底から吹き上がっていた。',
    '「封印が解けかけている」彼女は杖を握り直し、魔力を込めて詠唱した。足元の魔法陣が発動し、石壁の向こうで何かが軋んだ。',
    '通信機から短い雑音が聞こえた。軌道上の宇宙船では技師が重力制御装置を調整していた。次の跳躍まで残り三分だった。',
    '狭い通路を抜けると、半透明の結晶が天井から垂れ下がっていた。澪が近づいた瞬間、結晶は砕け散り、その破片が宙に浮かんだ。',
  ].join('\n\n');
  const measurementInputs = [['spec sentences',samples.join('\n')],['original genre sample',chapter]];
  if (process.argv[3]) measurementInputs.push(['supplied chapter',fs.readFileSync(process.argv[3],'utf8')]);
  for (const [name,text] of measurementInputs) {
    transfers = [];
    const input = {id:name,text};
    const {status,parts,error} = await chapters.prepare(input,analyzer,async()=>({
      dictionary:reader,manifest:installed.manifest,
    }),Promise.resolve(true),()=>{});
    assert.equal(status,'Ready offline',error);
    const words = parts.filter(p=>p.w);
    const withGloss = words.filter(p=>p.senses.length);
    if (name==='spec sentences') {
      assert.ok(withGloss.some(p=>p.lemma==='近づく'));
      assert.ok(withGloss.some(p=>p.lemma==='発動する'));
      assert.ok(withGloss.some(p=>p.lemma==='魔法陣' && p.senses[0].source==='Fantasy / SF glossary'));
      assert.ok(words.filter(p=>p.w==='で').every(p=>p.senses.every(s=>!s.m.includes('outflow'))));
    }
    assert.ok(transfers.every(({file})=>/part-\d+\.json\.gz$/.test(file)));
    console.log('RELEASE SAMPLE',JSON.stringify({name,characters:text.length,
      tokens:words.length,withGloss:withGloss.length,requests:transfers.length,
      transferredBytes:transfers.reduce((sum,{bytes})=>sum+bytes,0)}));
  }
  db.close();
}

main().catch(error=>{console.error(error);process.exitCode=1});
