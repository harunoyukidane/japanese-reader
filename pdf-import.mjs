import {getDocument, GlobalWorkerOptions} from './vendor/pdfjs-6.5.438/pdf.min.mjs';

const pdfAssets = new URL('./vendor/pdfjs-6.5.438/', import.meta.url);
GlobalWorkerOptions.workerSrc = new URL('pdf.worker.min.mjs', pdfAssets).href;

const maxFileBytes = 100 * 1024 * 1024;
const maxPages = 1000;
const maxPageChars = 200000;
const maxTotalChars = 8000000;
const assetPacks = new Map();

async function loadAssets(pack) {
  const response = await fetch(new URL(pack, pdfAssets));
  if (!response.ok) throw Error('PDF resources are unavailable.');
  const archive = new zip.ZipReader(new zip.BlobReader(await response.blob()), {useWebWorkers: false});
  try {
    return new Map((await archive.getEntries()).map(entry => [entry.filename, entry]));
  } finally {
    await archive.close();
  }
}

class TextAssets {
  async fetch({kind, filename}) {
    const folder = {cMapUrl:'cmaps', standardFontDataUrl:'standard_fonts', wasmUrl:'wasm'}[kind];
    if (!folder) throw Error('Unsupported PDF resource.');
    const pack = folder === 'wasm' ? 'render-assets.zip' : 'text-assets.zip';
    if (!assetPacks.has(pack)) {
      assetPacks.set(pack,loadAssets(pack).catch(error=>{
        assetPacks.delete(pack);
        throw error;
      }));
    }
    const entry = (await assetPacks.get(pack)).get(folder + '/' + filename);
    if (!entry?.getData) throw Error('Unsupported PDF resource.');
    return entry.getData(new zip.Uint8ArrayWriter());
  }
}

async function readPage(page, remainingChars) {
  const reader = page.streamTextContent().getReader();
  const parts = [];
  let count = 0;
  try {
    for (;;) {
      const {value, done} = await reader.read();
      if (done) break;
      for (const item of value.items) {
        if (typeof item.str !== 'string') continue;
        count += item.str.length + (item.hasEOL ? 1 : 0);
        if (count > Math.min(maxPageChars, remainingChars)) {
          throw Error('This PDF contains too much text to import.');
        }
        parts.push(item.str);
        if (item.hasEOL) parts.push('\n');
      }
    }
  } finally {
    reader.releaseLock();
  }
  return parts.join('').replace(/[\t ]+\n/g, '\n').trim();
}

async function withPdf(file, signal, useWasm, read) {
  if (file.size > maxFileBytes) throw Error('Choose a PDF under 100 MB.');
  signal.throwIfAborted();
  const data = new Uint8Array(await file.arrayBuffer());
  signal.throwIfAborted();
  const task = getDocument({
    data,
    BinaryDataFactory: TextAssets,
    useWorkerFetch: false,
    useWasm,
    enableXfa: false,
  });
  let destroying;
  const destroy = () => destroying ??= task.destroy().catch(() => {});
  signal.addEventListener('abort', destroy, {once: true});
  try {
    return await read(await task.promise);
  } catch (error) {
    if (error.name === 'PasswordException') throw Error('This PDF requires a password. Choose an unlocked PDF.');
    if (error.name === 'InvalidPDFException' || error.name === 'FormatError') throw Error('This file is not a readable PDF.');
    throw error;
  } finally {
    signal.removeEventListener('abort', destroy);
    await destroy();
  }
}

export function readPdf(file, signal) {
  return withPdf(file, signal, false, async pdf => {
    if (pdf.numPages > maxPages) throw Error('Choose a PDF with 1,000 pages or fewer.');
    const metadata = await pdf.getMetadata().catch(() => null);
    const name = metadata?.info?.Title;
    const title = (typeof name === 'string' && name.trim()) || file.name.replace(/\.pdf$/i, '') || 'Untitled PDF';
    const chapters = [];
    const scannedPages = [];
    let chars = 0;
    for (let page = 1; page <= pdf.numPages; page++) {
      signal.throwIfAborted();
      const source = await pdf.getPage(page);
      const text = await readPage(source, maxTotalChars - chars);
      source.cleanup();
      if (text) {
        chapters.push({page, text});
        chars += text.length;
      } else scannedPages.push(page);
    }
    return {title, chapters, scannedPages, skipped: scannedPages.length};
  });
}

export function scanPdfPages(file, pages, signal, recognize) {
  return withPdf(file, signal, true, async pdf => {
    for (const number of pages) {
      signal.throwIfAborted();
      const page = await pdf.getPage(number);
      const natural = page.getViewport({scale: 1});
      const scale = Math.min(4, 3000 / Math.max(natural.width, natural.height));
      const viewport = page.getViewport({scale});
      const canvas = document.createElement('canvas');
      canvas.width = Math.ceil(viewport.width);
      canvas.height = Math.ceil(viewport.height);
      try {
        await page.render({canvas, viewport, background: '#fff'}).promise;
        await recognize(canvas, number);
      } finally {
        canvas.width = canvas.height = 0;
        page.cleanup();
      }
    }
  });
}
