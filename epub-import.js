'use strict';

const ReaderEpub = (() => {
  const MiB = 1024 * 1024;
  const maxEntryBytes = 4 * MiB;
  const maxBookTextBytes = 24 * MiB;
  const archiveOrigin = 'https://epub.invalid';
  const fontObfuscation = new Set(['http://www.idpf.org/2008/embedding', 'http://ns.adobe.com/pdf/enc#RC']);
  const textTypes = new Set(['application/xhtml+xml', 'text/html']);
  const blocks = new Set(['address', 'article', 'aside', 'blockquote', 'div', 'dl', 'dt', 'dd', 'figcaption', 'figure', 'footer', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'header', 'li', 'main', 'ol', 'p', 'pre', 'section', 'table', 'tr', 'ul']);
  const ignored = new Set(['audio', 'head', 'iframe', 'math', 'nav', 'noscript', 'object', 'rp', 'rt', 'rtc', 'script', 'style', 'svg', 'template', 'title', 'video']);

  const elements = (root, name) => Array.from(root.getElementsByTagNameNS('*', name));
  const compact = text => text.replace(/[\t\r\n ]+/g, ' ').trim();
  const pathURL = path => archiveOrigin + '/' + path.split('/').map(encodeURIComponent).join('/');

  function archivePath(href, base = '') {
    if (!href) return null;
    try {
      const url = new URL(href, pathURL(base));
      if (url.origin === archiveOrigin) return decodeURIComponent(url.pathname.slice(1));
    } catch {
      // Invalid references have no matching local entry.
    }
    return null;
  }

  function xml(source, rootName) {
    const doc = new DOMParser().parseFromString(source, 'application/xml');
    if (doc.documentElement?.localName !== rootName || elements(doc, 'parsererror').length) {
      throw Error('This EPUB has invalid ' + rootName + ' information.');
    }
    return doc;
  }

  function chapterBody(source) {
    const doc = new DOMParser().parseFromString(source, 'application/xml');
    const body = elements(doc, 'body')[0];
    if (body && !elements(doc, 'parsererror').length) return body;
    // The inert template also handles HTML entities found in older books.
    const template = document.createElement('template');
    template.innerHTML = source;
    return template.content;
  }

  function plainText(root) {
    const parts = [];
    function visit(node) {
      if (node.nodeType === Node.TEXT_NODE || node.nodeType === Node.CDATA_SECTION_NODE) {
        const value = node.nodeValue;
        if (!/^[\t\r\n ]*$/.test(value) || !/[\r\n]/.test(value)) {
          parts.push(value.replace(/[\t\r\n ]+/g, ' '));
        }
        return;
      }
      const tag = node.localName;
      if (ignored.has(tag) || node.hasAttribute?.('hidden')) return;
      if (tag === 'br') parts.push('\n');
      const block = blocks.has(tag);
      if (block) parts.push('\n\n');
      for (const child of node.childNodes) visit(child);
      if (block) parts.push('\n\n');
    }
    visit(root);
    return parts.join('').replace(/ +/g, ' ').replace(/ *\n */g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  }

  async function readBook(file) {
    if (file.size > 100 * MiB) throw Error('Choose an EPUB under 100 MB.');
    const archive = new zip.ZipReader(new zip.BlobReader(file), {useWebWorkers: false});
    try {
      return await extractBook(archive, file.name);
    } finally {
      await archive.close();
    }
  }

  async function extractBook(archive, filename) {
    const entries = new Map();
    try {
      let entryCount = 0;
      for await (const entry of archive.getEntriesGenerator()) {
        if (++entryCount > 10000) throw Error('Too many EPUB entries');
        if (entry.directory) continue;
        if (entries.has(entry.filename)) throw Error('Duplicate EPUB entry');
        entries.set(entry.filename, entry);
      }
    } catch {
      throw Error('This file is not a readable EPUB archive.');
    }

    let totalBytes = 0;
    async function read(path) {
      const entry = entries.get(path);
      if (!entry) throw Error('A required file is missing from this EPUB.');
      if (entry.encrypted) throw Error('This EPUB is protected. Choose a DRM-free copy.');
      if (entry.uncompressedSize > maxEntryBytes || totalBytes + entry.uncompressedSize > maxBookTextBytes) {
        throw Error('This EPUB contains too much text to import.');
      }
      const bytes = new Uint8Array(entry.uncompressedSize);
      let entryBytes = 0;
      try {
        await entry.getData(new WritableStream({
          write(chunk) {
            bytes.set(chunk, entryBytes);
            entryBytes += chunk.length;
          }
        }), {checkCrc32: true});
        if (entryBytes !== bytes.length) throw Error('Unexpected EPUB entry size');
      } catch {
        throw Error('A file inside this EPUB could not be read.');
      }
      totalBytes += entryBytes;
      // EPUB XML can use UTF-16. Its byte order mark precedes the document.
      if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes);
      if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes);
      return new TextDecoder().decode(bytes);
    }

    if (entries.has('META-INF/encryption.xml')) {
      const encryption = xml(await read('META-INF/encryption.xml'), 'encryption');
      for (const data of elements(encryption, 'EncryptedData')) {
        const algorithm = elements(data, 'EncryptionMethod')[0]?.getAttribute('Algorithm');
        if (!fontObfuscation.has(algorithm)) throw Error('This EPUB is protected. Choose a DRM-free copy.');
      }
    }

    const container = xml(await read('META-INF/container.xml'), 'container');
    const rootfile = elements(container, 'rootfile').find(file => file.getAttribute('media-type') === 'application/oebps-package+xml');
    const packagePath = archivePath(rootfile?.getAttribute('full-path'));
    const pkg = xml(await read(packagePath), 'package');
    const title = compact(elements(pkg, 'title')[0]?.textContent || '') || filename.replace(/\.epub$/i, '') || 'Untitled book';
    const manifest = new Map(elements(pkg, 'item').map(item => [item.getAttribute('id'), item]));
    const spine = elements(pkg, 'spine')[0];
    if (!spine) throw Error('This EPUB does not specify a reading order.');

    const chapters = [];
    let skipped = 0;
    for (const ref of elements(spine, 'itemref')) {
      if (ref.getAttribute('linear') === 'no') continue;
      const item = manifest.get(ref.getAttribute('idref'));
      if (!item) throw Error('This EPUB references a missing section.');
      if (item.getAttribute('properties')?.split(/\s+/).includes('nav')) continue;
      if (!textTypes.has(item.getAttribute('media-type'))) {
        skipped++;
        continue;
      }
      const body = chapterBody(await read(archivePath(item.getAttribute('href'), packagePath)));
      const text = plainText(body);
      if (!text) {
        skipped++;
        continue;
      }
      const heading = body.querySelector('h1,h2,h3,h4,h5,h6');
      chapters.push({title: heading ? compact(plainText(heading)) : '', text});
    }
    if (!chapters.length) throw Error('This EPUB contains no readable text chapters.');
    return {title, chapters, skipped};
  }

  return {readBook};
})();
