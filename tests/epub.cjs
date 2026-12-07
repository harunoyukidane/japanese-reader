const assert=require('node:assert/strict');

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

module.exports=async function checkOfflineEpub(page){
 const requests=[];
 page.on('request',request=>requests.push(request.url()));
 const file=await fixture(page);
 await page.locator('#tabPaste').click();
 await page.getByRole('button',{name:'Paste text',exact:true}).click();
 await page.locator('#source').fill('貼り付けの下書き');
 await pick(page,file);
 await page.getByRole('button',{name:'Import chapters'}).waitFor();
 assert.equal(await page.locator('#epubTitle').innerText(),'試験の本');
 assert.match(await page.locator('#epubStatus').innerText(),/^2 chapters ready.*1 section/);
 const original='第一章\n\n初めて。\n\nお湯を作った。\n読んでいる。';
 assert.equal(await page.locator('#epubPreview').textContent(),original);
 await page.locator('#cancelEpub').click();
 assert.equal(await page.locator('#source').inputValue(),'貼り付けの下書き');
 await page.locator('#tabCache').click();
 assert.equal(await page.locator('[data-open]').filter({hasText:'試験の本'}).count(),0);
 await page.locator('#closeLibrary').click();

 await pick(page,await fixture(page,true));
 await page.waitForFunction(()=>document.querySelector('#epubStatus').textContent.includes('DRM-free'));
 assert.equal(await page.locator('#saveEpub').isVisible(),false);
 await page.locator('#cancelEpub').click();
 await pick(page,{...file,buffer:Buffer.from('invalid')});
 await page.waitForFunction(()=>document.querySelector('#epubStatus').textContent.includes('readable EPUB archive'));
 await page.locator('#cancelEpub').click();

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
 assert.deepEqual((await chapters.allTextContents()).map(text=>text.replace(/\d+ characters$/,'')),['試験の本 · 01 · 第一章','試験の本 · 02 · 第二章']);
 await chapters.nth(1).click();
 assert.equal(await readText(page),'第二章\n\n作った。');
};
