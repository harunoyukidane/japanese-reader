(function (root) {
  'use strict';
  const ACTIVE = 'jmdict-active';
  const CHECKSUM = /^[0-9a-f]{64}$/;
  const hira = value => value.normalize('NFC').replace(/[ァ-ヶ]/g, c =>
    String.fromCharCode(c.charCodeAt(0) - 96));
  const pairKey = (lemma, reading) => JSON.stringify([lemma, hira(reading)]);
  const versionedPair = (version, key) => version + '/' + key;

  function partition(lemma, count) {
    let hash = 2166136261;
    for (const byte of new TextEncoder().encode(lemma)) hash = Math.imul(hash ^ byte, 16777619);
    return (hash >>> 0) % count;
  }

  function matches(entry, lemma, reading) {
    const [, spellings, readings, senses] = entry;
    const matched = [];
    for (const [kana, appliesToKanji] of readings) {
      if (hira(kana) !== hira(reading)) continue;
      const asKana = lemma === kana;
      if (!asKana && (!spellings.includes(lemma) ||
          (!appliesToKanji.includes('*') && !appliesToKanji.includes(lemma)))) continue;
      for (const [written, spoken, pos, glosses] of senses) {
        if (!spoken.includes('*') && !spoken.includes(kana)) continue;
        if (!written.includes('*') && (asKana
          ? !written.some(form => spellings.includes(form) &&
            (appliesToKanji.includes('*') || appliesToKanji.includes(form)))
          : !written.includes(lemma))) continue;
        matched.push({ id: entry[0], pos, glosses });
      }
    }
    return matched;
  }

  function cacheEntry(version, entry) {
    const pairs = new Set();
    for (const [kana] of entry[2]) {
      const reading = hira(kana);
      for (const lemma of new Set([kana,...entry[1]])) {
        if (matches(entry,lemma,reading).length) pairs.add(versionedPair(version,pairKey(lemma,reading)));
      }
    }
    return {entry,pairs:Array.from(pairs)};
  }

  function transaction(db, names, mode, operation) {
    return new Promise((resolve, reject) => {
      const tx = db.transaction(names, mode);
      const stores = Object.fromEntries(names.map(name => [name, tx.objectStore(name)]));
      let result;
      tx.oncomplete = () => resolve(result);
      tx.onabort = () => reject(tx.error || Error('Dictionary storage transaction aborted'));
      try {
        operation(stores, value => { result = value; });
      } catch (error) {
        tx.abort();
        reject(error);
      }
    });
  }

  const read = (db, name, key) => transaction(db, [name], 'readonly', (stores, result) => {
    const request = stores[name].get(key);
    request.onsuccess = () => result(request.result);
  });

  function validateManifest(manifest) {
    const { schema, version, partitionCount, partitionAlgorithm, common, partitions } = manifest;
    const validAsset = (asset, file) => asset?.file === file && CHECKSUM.test(asset.sha256) &&
      Number.isSafeInteger(asset.bytes) && asset.bytes > 0 &&
      Number.isSafeInteger(asset.entries) && asset.entries > 0;
    if (schema !== 1 || !/^jmdict-[\w.+-]+$/.test(version) ||
        partitionAlgorithm !== 'fnv1a-utf8' || !Number.isInteger(partitionCount) ||
        partitionCount < 1 || partitionCount > 4096 || !validAsset(common, 'common.json.gz') ||
        !partitions || !Object.keys(partitions).length ||
        !Object.entries(partitions).every(([key, asset]) =>
          /^(0|[1-9][0-9]*)$/.test(key) && Number(key) < partitionCount &&
          validAsset(asset, 'part-' + key + '.json.gz'))) throw Error('Invalid JMdict manifest');
    return manifest;
  }

  async function decode(bytes, asset) {
    const sha = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
    const digest = Array.from(sha, byte => byte.toString(16).padStart(2, '0')).join('');
    if (bytes.byteLength !== asset.bytes || digest !== asset.sha256) {
      throw Error('JMdict checksum mismatch for ' + asset.file);
    }
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
    const entries = await new Response(stream).json();
    if (!Array.isArray(entries) || entries.length !== asset.entries) {
      throw Error('JMdict entry count mismatch for ' + asset.file);
    }
    return entries;
  }

  // Parse compressed datasets off the main thread in browsers. Reuse the
  // same decoder for verification scripts and browsers without Worker.
  let decoder, sequence = 0;
  const decoding = new Map();
  function decodeAsset(bytes, asset) {
    if (typeof Worker !== 'function' || typeof document === 'undefined') return decode(bytes, asset);
    if (!decoder) {
      decoder = new Worker(new URL('./jmdict.js?v=29', location.href));
      decoder.onmessage = ({ data }) => {
        const pending = decoding.get(data.id);
        decoding.delete(data.id);
        if (data.error) pending.reject(Error(data.error));
        else pending.resolve(data.entries);
      };
      decoder.onerror = () => {
        for (const pending of decoding.values()) pending.reject(Error('JMdict decoding worker failed'));
        decoding.clear();
        decoder.terminate();
        decoder = undefined;
      };
    }
    const id = ++sequence;
    return new Promise((resolve,reject) => {
      decoding.set(id, { resolve, reject });
      decoder.postMessage({ id, bytes, asset });
    });
  }

  function create(db, base, report = () => {}) {
    let active, initialization, running = 0;
    const queue = [], inFlight = new Map();
    function next() {
      while (running < 4 && queue.length) {
        const { task, resolve, reject } = queue.shift();
        running++;
        task().then(resolve, reject).finally(() => { running--; next(); });
      }
    }
    function schedule(task) {
      return new Promise((resolve, reject) => { queue.push({ task, resolve, reject }); next(); });
    }
    async function request(path) {
      const response = await fetch(new URL(path, base), {cache:'no-store', signal:AbortSignal.timeout(15000)});
      if (!response.ok) throw Error('HTTP ' + response.status + ' loading ' + path);
      return response;
    }
    async function fetchAsset(manifest, asset) {
      const path = manifest.version + '/' + asset.file;
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          if (globalThis.navigator?.onLine === false) throw Error('Reconnect to download JMdict data');
          const bytes = await (await request(path)).arrayBuffer();
          return { bytes, entries: await decodeAsset(bytes, asset) };
        } catch (error) {
          if (attempt || globalThis.navigator?.onLine === false) throw error;
          await new Promise(resolve => setTimeout(resolve, 350));
        }
      }
    }
    async function initialize() {
      if (active) return active;
      if (!initialization) initialization = (async () => {
        const saved = await read(db, 'dictionaryMetadata', ACTIVE);
        if (globalThis.navigator?.onLine === false && saved) {
          return { manifest: saved.manifest, entries: await decodeAsset(saved.bytes, saved.manifest.common) };
        }
        try {
          report('Checking JMdict data…');
          const manifest = validateManifest(await (await request('manifest.json')).json());
          if (saved?.manifest.version === manifest.version) {
            try {
              return { manifest, entries: await decodeAsset(saved.bytes, manifest.common) };
            } catch {
              report('Repairing cached JMdict data…');
            }
          }
          report('Downloading JMdict common core (' + formatBytes(manifest.common.bytes) + ')…');
          const { bytes, entries } = await fetchAsset(manifest, manifest.common);
          await transaction(db, ['dictionaryMetadata'], 'readwrite', ({ dictionaryMetadata }) => {
            dictionaryMetadata.put({ manifest, bytes }, ACTIVE);
          });
          return { manifest, entries };
        } catch (error) {
          if (!saved) throw error;
          return { manifest: saved.manifest, entries: await decodeAsset(saved.bytes, saved.manifest.common) };
        }
      })().then(value => { active = value; return active; }).finally(() => { initialization = null; });
      return initialization;
    }

    function cached(version, keys) {
      return transaction(db, ['dictionaryMetadata', 'vocabulary'], 'readonly',
        ({ dictionaryMetadata, vocabulary }, result) => {
          const found = new Map();
          for (const key of keys) {
            const request = dictionaryMetadata.get([version, key]);
            request.onsuccess = () => {
              const ids = request.result;
              if (ids === undefined) {
                const aliases = vocabulary.index('byPair').getAll(versionedPair(version,key));
                aliases.onsuccess = () => {
                  if (aliases.result.length) found.set(key,aliases.result.map(row=>row.entry));
                };
                return;
              }
              const entries = [];
              let pending = ids.length;
              if (!pending) found.set(key, entries);
              for (const id of ids) {
                const value = vocabulary.get([version, id]);
                value.onsuccess = () => {
                  if (value.result) entries.push(value.result.entry || value.result);
                  if (!--pending && entries.length === ids.length) found.set(key, entries);
                };
              }
            };
          }
          result(found);
        });
    }

    async function loadPartition(manifest, bucket, pairs, results) {
      const asset = manifest.partitions[bucket];
      let flight = inFlight.get(bucket);
      if (!flight) {
        flight = { users: 0, entries: asset
          ? schedule(async () => (await fetchAsset(manifest, asset)).entries)
          : Promise.resolve([]) };
        inFlight.set(bucket, flight);
      }
      flight.users++;
      try {
        const entries = await flight.entries;
        const matched = new Map(pairs.map(([key, { lemma, reading }]) =>
          [key, entries.filter(entry => matches(entry, lemma, reading).length)]));
        for (const [key, rows] of matched) results.set(key, rows);
        await transaction(db, ['dictionaryMetadata', 'vocabulary'], 'readwrite',
          ({ dictionaryMetadata, vocabulary }) => {
            const written = new Set();
            for (const [key, rows] of matched) {
              dictionaryMetadata.put(rows.map(row => row[0]), [manifest.version, key]);
              for (const row of rows) {
                if (!written.has(row[0])) vocabulary.put(cacheEntry(manifest.version,row), [manifest.version, row[0]]);
                written.add(row[0]);
              }
            }
          });
      } finally {
        if (!--flight.users) inFlight.delete(bucket);
      }
    }

    async function lookup(queries) {
      const { manifest } = await initialize();
      const pairs = new Map(queries.map(query => [pairKey(query.lemma, query.reading), query]));
      if (!pairs.size) return {results:new Map(), errors:new Map()};
      const results = await cached(manifest.version, pairs.keys());
      const grouped = new Map(), errors = new Map();
      for (const [key, query] of pairs) {
        if (results.has(key)) continue;
        const bucket = partition(query.lemma, manifest.partitionCount);
        if (!grouped.has(bucket)) grouped.set(bucket, []);
        grouped.get(bucket).push([key, query]);
      }
      await Promise.all(Array.from(grouped, async ([bucket, pending]) => {
        try {
          await loadPartition(manifest, bucket, pending, results);
        } catch (error) {
          for (const [key] of pending) errors.set(key, error);
        }
      }));
      return { results, errors };
    }
    return { initialize, lookup };
  }

  function formatBytes(bytes) {
    return bytes < 1024 * 1024
      ? (bytes / 1024).toFixed(0) + ' KiB'
      : (bytes / (1024 * 1024)).toFixed(2) + ' MiB';
  }

  const api = { create, matches, pairKey, partition, formatBytes, transaction, read };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else if (typeof document === 'undefined') {
    root.addEventListener('message', async ({ data }) => {
      const {id, bytes, asset} = data;
      try { root.postMessage({id, entries:await decode(bytes,asset)}); }
      catch (error) { root.postMessage({id, error:error.message}); }
    });
  } else root.ReaderJMdict = api;
})(globalThis);
