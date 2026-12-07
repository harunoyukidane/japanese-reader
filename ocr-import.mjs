import './vendor/tesseract-6.0.1/tesseract.min.js';

const asset = path => new URL('./vendor/' + path, import.meta.url).href;
const maxPhotoBytes = 50 * 1024 * 1024;

async function openPhoto(file) {
  if (file.size > maxPhotoBytes) throw Error('Choose a photo under 50 MB.');
  try {
    return await createImageBitmap(file);
  } catch {
    if (!/\.hei[cf]$/i.test(file.name)) throw Error('This photo could not be opened.');
    try {
      const {heicTo} = await import('./vendor/heic-to-1.6.7/heic-to.min.mjs');
      return await createImageBitmap(await heicTo({blob: file, type: 'image/png'}));
    } catch {
      throw Error('This HEIC photo could not be opened. Try saving it as JPEG.');
    }
  }
}

async function readPhoto(file, signal, recognize) {
  const bitmap = await openPhoto(file);
  const canvas = document.createElement('canvas');
  try {
    signal.throwIfAborted();
    const scale = Math.min(1, 3000 / Math.max(bitmap.width, bitmap.height));
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const context = canvas.getContext('2d', {alpha: false});
    context.fillStyle = '#fff';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    await recognize(canvas, 1);
  } finally {
    bitmap.close();
    canvas.width = canvas.height = 0;
  }
}

export async function recognizeScan(file, pages, vertical, signal, report) {
  signal.throwIfAborted();
  const {createWorker, OEM, PSM} = globalThis.Tesseract;
  let stop;
  const failure = new Promise((_,reject) => { stop = reject; });
  const abort = () => stop(signal.reason);
  signal.addEventListener('abort', abort, {once: true});
  let worker;
  let stopped = false;
  async function recognize() {
    worker = await createWorker(vertical ? 'jpn_vert' : 'jpn', OEM.LSTM_ONLY, {
      workerPath: asset('tesseract-6.0.1/worker.min.js'),
      corePath: asset('tesseract-core-6.1.2/'),
      langPath: asset('tesseract-data-1.0.0/'),
      workerBlobURL: false,
      cacheMethod: 'none',
      errorHandler: error => stop(Error(String(error))),
    });
    if (stopped) {
      await worker.terminate();
      return [];
    }
    await worker.setParameters({tessedit_pageseg_mode: vertical ? PSM.SINGLE_BLOCK_VERT_TEXT : PSM.AUTO});
    const chapters = [];
    let scanned = 0;
    const read = async (canvas, page) => {
      signal.throwIfAborted();
      report(++scanned, pages?.length || 1);
      const {data} = await worker.recognize(canvas);
      const text = data.text.replace(/([\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]) +(?=[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}。、！？])/gu, '$1').trim();
      if (text) chapters.push({page, text});
    };
    if (pages) {
      const {scanPdfPages} = await import('./pdf-import.mjs?v=32');
      await scanPdfPages(file, pages, signal, read);
    } else {
      await readPhoto(file, signal, read);
    }
    return chapters;
  }
  try {
    return await Promise.race([recognize(), failure]);
  } finally {
    stopped = true;
    signal.removeEventListener('abort', abort);
    await worker?.terminate();
  }
}
