const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict');
const kuromoji=require('kuromoji'),{create}=require('../morphology.js');
const context={window:{}};vm.createContext(context);
for(const file of ['dictionary.js','openjlpt-vocab.js','openjlpt-grammar.js'])vm.runInContext(fs.readFileSync(file,'utf8'),context);
const cases=[
 ['初めて','初めて','はじめて',null],['始めて','始める','はじめて','Te-form'],['作った','作る','つくった','Past'],
 ['お湯を作った','作る','つくった','Past'],['食べられなかった','食べる','たべられなかった','Potential'],
 ['読んでいる','読む','よんでいる','Progressive'],['行った','行く','いった','Past'],
 ['しなければならない','する','しなければならない','Obligation'],
 ['見つけられなかった','見つける','みつけられなかった','Potential'],['使わせられた','使う','つかわせられた','Causative-passive'],
 ['高くなかった','高い','たかくなかった','Negative'],['静かだった','静か','しずかだった','Past'],
 ['勉強してしまった','勉強する','べんきょうしてしまった','Completion'],
 ['来られなかった','来る','こられなかった','Potential'],['帰らなかった','帰る','かえらなかった','Negative'],
 ['泳いでいた','泳ぐ','およいでいた','Progressive'],['書かせられた','書く','かかせられた','Causative-passive'],
 ['話しました','話す','はなしました','Polite'],['待って','待つ','まって','Te-form'],['死んだ','死ぬ','しんだ','Past'],
 ['遊ばない','遊ぶ','あそばない','Negative'],['飲めば','飲む','のめば','Conditional'],
 ['食べたい','食べる','たべたい','Desire'],['書こう','書く','かこう','Volitional'],
 ['走れ','走る','はしれ','Imperative'],['美しかった','美しい','うつくしかった','Past'],
 ['起きている','起きる','おきている','Progressive'],['読んでしまった','読む','よんでしまった','Completion'],
 ['されなかった','する','されなかった','Potential'],['来なかった','来る','こなかった','Negative'],
 ['読めなかった','読む','よめなかった','Potential'],['書けなかった','書く','かけなかった','Potential'],
 ['取り戻した','取り戻す','とりもどした','Past'],['覗き込んだ','覗き込む','のぞきこんだ','compound']
];
(async()=>{
 const tokenizer=await new Promise((resolve,reject)=>kuromoji.builder({dicPath:'node_modules/kuromoji/dict/'}).build((e,t)=>e?reject(e):resolve(t)));
 const engine=create(tokenizer,context.window.JP_WORDS,context.window.OPENJLPT_VOCAB,context.window.OPENJLPT_GRAMMAR);
 let failed=0;
 for(const [input,lemma,reading,note] of cases) {
  const parts=engine.analyze(input);
  try {
   assert.equal(parts.map(p=>p.raw??p.w).join(''),input,'surface text preserved');
   const p=parts.find(p=>p.lemma===lemma);assert.ok(p,'expected lemma '+lemma);
   assert.equal(p.r,reading,'surface reading');
   if(note)assert.ok(p.notes.some(n=>n.includes(note)),JSON.stringify(p.notes));
   if(input==='お湯を作った')assert.deepEqual(parts.map(p=>p.w),['お湯','を','作った']);
   console.log('PASS',input,JSON.stringify(parts));
  }catch(e){failed++;console.log('FAIL',input,e.message,JSON.stringify(parts));console.log('RAW',input,JSON.stringify(tokenizer.tokenize(input)))}
 }
 for(const input of [' \nお湯を作った。\n　初めて！','魔法使いリョウは深淵を覗き込んだ。','生物を見た。生ビールを飲む。','とはいえ、行くわけではない。','学校に行くものの、勉強にすぎない。','魑魅魍魎と蒼焔竜ヴァルゼリア']) {
  const parts=engine.analyze(input);try{assert.equal(parts.map(p=>p.raw??p.w).join(''),input);console.log('PASS-CONTEXT',input,JSON.stringify(parts))}catch(e){failed++;console.log('FAIL-CONTEXT',e.message)}
 }
 console.log('MORPHOLOGY-SUMMARY',JSON.stringify({cases:cases.length+6,failed,counts:engine.counts}));
 process.exitCode=failed?1:0;
})().catch(e=>{console.error(e);process.exit(1)});
