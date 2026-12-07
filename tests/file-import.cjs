const assert=require('node:assert/strict');
const path=require('node:path');

async function fixture(page,protectedBook=false){
 const bytes=await page.evaluate(async protectedBook=>{
  const writer=new zip.ZipWriter(new zip.Uint8ArrayWriter(),{useWebWorkers:false});
  const files={
   'mimetype':'application/epub+zip',
   'META-INF/container.xml':'<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OPS/book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>',
   'OPS/book.opf':`<package xmlns="http://www.idpf.org/2007/opf">
    <metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>試験の本</dc:title></metadata>
    <manifest>
     <item id="second" href="a.xhtml" media-type="application/xhtml+xml"/>
     <item id="first" href="text/z%20one.xhtml" media-type="application/xhtml+xml"/>
     <item id="picture" href="cover.xhtml" media-type="application/xhtml+xml"/>
    </manifest>
    <spine><itemref idref="first"/><itemref idref="picture"/><itemref idref="second"/></spine>
   </package>`,
   'OPS/a.xhtml':'<html xmlns="http://www.w3.org/1999/xhtml"><body><h1>第二章</h1><p>作った。</p></body></html>',
   'OPS/text/z one.xhtml':`<html xmlns="http://www.w3.org/1999/xhtml"><body><h1>第一章</h1>
    <p><ruby>初<rp>（</rp><rt>はじ</rt><rp>）</rp></ruby>めて。</p>
    <p>お湯を作った。<br/>読んでいる。</p>
    <script>window.epubScriptExecuted = true;</script>
    <img src="https://epub-fixture.invalid/image.png" alt=""/>
   </body></html>`,
   'OPS/cover.xhtml':'<html xmlns="http://www.w3.org/1999/xhtml"><body><img src="cover.png" alt=""/></body></html>'
  };
  if(protectedBook)files['META-INF/encryption.xml']='<encryption><EncryptedData><EncryptionMethod Algorithm="http://www.w3.org/2001/04/xmlenc#aes128-cbc"/></EncryptedData></encryption>';
  for(const [name,text] of Object.entries(files))await writer.add(name,new zip.TextReader(text),{level:name==='mimetype'?0:6});
  return Array.from(await writer.close());
 },protectedBook);
 return {name:'test.epub',mimeType:'application/epub+zip',buffer:Buffer.from(bytes)};
}

async function pick(page,file){
 await page.locator('#tabPaste').click();
 const chooser=page.waitForEvent('filechooser');
 await page.getByRole('button',{name:'Import file',exact:true}).click();
 await (await chooser).setFiles(file);
}

async function readText(page){
 await page.locator('#readerView').waitFor();
 return page.locator('#reading').evaluate(el=>el._parts.map(part=>part.raw??part.w).join(''));
}

async function checkOfflineEpub(page){
 const requests=[];
 page.on('request',request=>requests.push(request.url()));
 const file=await fixture(page);
 await page.locator('#tabPaste').click();
 await page.getByRole('button',{name:'Paste text',exact:true}).click();
 await page.locator('#source').fill('貼り付けの下書き');
 await pick(page,file);
 await page.getByRole('button',{name:'Import chapters'}).waitFor();
 assert.equal(await page.locator('#fileImportTitle').innerText(),'試験の本');
 assert.match(await page.locator('#fileImportStatus').innerText(),/^2 chapters ready.*1 section/);
 const original='第一章\n\n初めて。\n\nお湯を作った。\n読んでいる。';
 assert.equal(await page.locator('#fileImportPreview').textContent(),original);
 await page.locator('#cancelImport').click();
 assert.equal(await page.locator('#source').inputValue(),'貼り付けの下書き');
 await page.locator('#tabCache').click();
 assert.equal(await page.locator('[data-open]').filter({hasText:'試験の本'}).count(),0);
 await page.locator('#closeLibrary').click();

 await pick(page,await fixture(page,true));
 await page.waitForFunction(()=>document.querySelector('#fileImportStatus').textContent.includes('DRM-free'));
 assert.equal(await page.locator('#saveImport').isVisible(),false);
 await page.locator('#cancelImport').click();
 await pick(page,{...file,buffer:Buffer.from('invalid')});
 await page.waitForFunction(()=>document.querySelector('#fileImportStatus').textContent.includes('readable EPUB archive'));
 await page.locator('#cancelImport').click();

 await pick(page,file);
 await page.getByRole('button',{name:'Import chapters'}).click();
 assert.equal(await readText(page),original);
 assert.equal(await page.locator('#readerTitle').innerText(),'試験の本 · 01 · 第一章');
 assert.equal(await page.evaluate(()=>window.epubScriptExecuted),undefined);
 assert.ok(!requests.some(url=>url.includes('epub-fixture.invalid')),'No requests for embedded content');
 await page.reload({waitUntil:'domcontentloaded'});
 assert.equal(await readText(page),original);
 assert.equal(await page.locator('#readerTitle').innerText(),'試験の本 · 01 · 第一章');
 await page.locator('#tabCache').click();
 const chapters=page.locator('[data-open]').filter({hasText:'試験の本'});
 assert.deepEqual(await chapters.evaluateAll(entries=>entries.map(entry=>entry.firstChild.textContent)),['試験の本 · 01 · 第一章','試験の本 · 02 · 第二章']);
 await chapters.nth(1).click();
 assert.equal(await readText(page),'第二章\n\n作った。');
}

async function checkOfflinePdf(page){
 const pdfFixture=name=>path.join(__dirname,'fixtures',name+'.pdf');
 for(const [file,message] of [['image-only','no selectable text'],['password-protected','requires a password']]){
  await pick(page,pdfFixture(file));
  await page.waitForFunction(message=>document.querySelector('#fileImportStatus').textContent.includes(message),message);
  assert.equal(await page.locator('#saveImport').isVisible(),false);
  await page.locator('#cancelImport').click();
 }
 await pick(page,{name:'broken.pdf',mimeType:'application/pdf',buffer:Buffer.from('invalid')});
 await page.waitForFunction(()=>document.querySelector('#fileImportStatus').textContent.includes('not a readable PDF'));
 await page.locator('#cancelImport').click();

 const file=pdfFixture('selectable-japanese');
 await pick(page,file);
 await page.getByRole('button',{name:'Import chapters'}).waitFor();
 assert.equal(await page.locator('#fileImportTitle').innerText(),'日本語の資料');
 assert.match(await page.locator('#fileImportStatus').innerText(),/^2 chapters ready.*2 pages/);
 const firstPage='初めて。\nお湯を作った。';
 assert.equal(await page.locator('#fileImportPreview').textContent(),firstPage);
 await page.getByRole('button',{name:'Import chapters'}).click();
 assert.equal(await readText(page),firstPage);
 assert.equal(await page.locator('#readerTitle').innerText(),'日本語の資料 · Page 2');
 await page.reload({waitUntil:'domcontentloaded'});
 assert.equal(await readText(page),firstPage);
 assert.equal(await page.locator('#readerTitle').innerText(),'日本語の資料 · Page 2');
 await page.locator('#tabCache').click();
 const chapters=page.locator('[data-open]').filter({hasText:'日本語の資料'});
 assert.deepEqual(await chapters.evaluateAll(entries=>entries.map(entry=>entry.firstChild.textContent)),['日本語の資料 · Page 2','日本語の資料 · Page 4']);
 await chapters.nth(1).click();
 assert.equal(await readText(page),'読んでいる。');
}

async function checkOfflineOcr(page){
 const fixture=name=>path.join(__dirname,'fixtures',name);
 const text=page.getByRole('textbox',{name:'Review and edit recognized text'});
 const direction=page.getByLabel('Japanese text direction');
 async function recognize(file,vertical=false){
  await pick(page,fixture(file));
  await direction.selectOption(vertical?'vertical':'horizontal');
  await page.getByRole('button',{name:'Recognize text'}).click();
  await page.waitForFunction(()=>!/^(Starting Japanese OCR|Recognizing image)/.test(document.querySelector('#fileImportStatus').textContent),null,{timeout:90000});
  assert.equal(await text.isVisible(),true,await page.locator('#fileImportStatus').textContent());
  return (await text.inputValue()).replace(/\s/g,'');
 }

 for(const file of ['ocr-japanese.jpg','ocr-japanese.heic']){
  assert.match(await recognize(file),/日本語/);
  const preview=await text.inputValue();
  await page.getByRole('button',{name:'Import chapters'}).click();
  await page.locator('#fileImport').waitFor({state:'hidden'});
  assert.equal(await readText(page),preview);
  assert.equal(await page.locator('#readerTitle').innerText(),'ocr-japanese · Page 1');
  await page.reload({waitUntil:'domcontentloaded'});
  assert.equal(await readText(page),preview);
 }
 const vertical=await recognize('ocr-vertical.jpg',true);
 assert.match(vertical,/東京.*大阪/);
 await page.locator('#cancelImport').click();

 assert.match(await recognize('ocr-scanned-japanese.pdf'),/日本語/);
 const edited='日本語を読みます。\nこれは確認した文章です。';
 await text.fill(edited);
 const previewPage=page.getByLabel('Preview page');
 await previewPage.selectOption({label:'Page 2'});
 assert.match((await text.inputValue()).replace(/\s/g,''),/東京/);
 await previewPage.selectOption({label:'Page 1'});
 assert.equal(await text.inputValue(),edited);
 await page.getByRole('button',{name:'Import chapters'}).click();
 await page.locator('#fileImport').waitFor({state:'hidden'});
 assert.equal(await readText(page),edited);
 await page.reload({waitUntil:'domcontentloaded'});
 assert.equal(await readText(page),edited);
 await page.locator('#tabCache').click();
 const chapters=page.locator('[data-open]').filter({hasText:'OCR test scan'});
 assert.deepEqual(await chapters.evaluateAll(entries=>entries.map(entry=>entry.firstChild.textContent)),['OCR test scan · Page 1','OCR test scan · Page 2']);
}

module.exports={checkOfflineEpub,checkOfflinePdf,checkOfflineOcr};
