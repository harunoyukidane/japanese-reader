const { chromium } = require('playwright');
const kuromoji = require('kuromoji');
const fs = require('node:fs');
const inputs = ['初めて','始めて','作った','お湯を作った','食べられなかった','読んでいる','行った','しなければならない','見つけられなかった','使わせられた','高くなかった','静かだった','勉強してしまった','来られなかった','泳いでいた','帰らなかった','書かせられた','魔法使いのリョウは深淵を覗き込んだ。'];
(async () => {
  fs.mkdirSync('evidence', { recursive: true });
  const tokenizer = await new Promise((resolve,reject)=>kuromoji.builder({dicPath:'node_modules/kuromoji/dict/'}).build((e,t)=>e?reject(e):resolve(t)));
  for(const input of inputs) console.log('MORPHOLOGY',JSON.stringify({input,tokens:tokenizer.tokenize(input).map(t=>[t.surface_form,t.basic_form,t.reading,t.pos,t.pos_detail_1,t.conjugated_type,t.conjugated_form,t.word_type])}));
  const browser = await chromium.launch();
  for(const viewport of [{width:1280,height:900},{width:412,height:915}]) {
    const context=await browser.newContext({viewport});
    const page=await context.newPage();
    const errors=[],failed=[];
    page.on('pageerror',e=>errors.push(e.message));
    page.on('requestfailed',r=>failed.push([r.url(),r.failure()]));
    await page.goto('https://harunoyukidane.github.io/japanese-reader/',{waitUntil:'networkidle'});
    await page.waitForFunction(()=>typeof tokenizerStatus!=='undefined'&&!tokenizerStatus.startsWith('Loading'),{},{timeout:120000});
    console.log('LIVE-STATUS',JSON.stringify(await page.evaluate(()=>({tokenizerStatus,jlptStatus,vocab:jlptWords.size,grammar:jlptGrammar.size,bundled:!!window.OPENJLPT_VOCAB}))));
    for(const input of inputs) {
      await page.locator('#source').fill(input);
      await page.locator('#openText').click();
      console.log('LIVE-PARSE',viewport.width,input,JSON.stringify(await page.locator('#reading').evaluate(el=>el._parts)));
      await page.locator('#reading .token').first().click();
      console.log('POPUP',viewport.width,input,await page.locator('#panel').innerText());
      await page.locator('#dismiss').click();
      await page.locator('#tabPaste').click();
    }
    await page.screenshot({path:`evidence/baseline-${viewport.width}.png`,fullPage:true});
    console.log('BROWSER-ERRORS',JSON.stringify({viewport,errors,failed}));
    await context.close();
  }
  await browser.close();
})().catch(e=>{console.error(e);process.exitCode=1});
