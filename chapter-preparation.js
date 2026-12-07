(function (root) {
  'use strict';
  const SCHEMA = 1;
  const ANALYSIS = 'reader-analysis-1';
  const key = ({id, schema, version}) => [id, schema, version];
  const dictionary = root.ReaderJMdict || (typeof require === 'function' && require('./jmdict.js'));

  function upgrade(database, transaction) {
    if (database.objectStoreNames.contains('texts')) transaction.objectStore('texts').name = 'chapters';
    else if (!database.objectStoreNames.contains('chapters')) database.createObjectStore('chapters',{keyPath:'id'});
    for (const name of ['annotations','vocabulary','dictionaryMetadata','readingProgress']) {
      if (!database.objectStoreNames.contains(name)) database.createObjectStore(name);
    }
    const vocabulary = transaction.objectStore('vocabulary');
    if (!vocabulary.indexNames.contains('byPair')) vocabulary.createIndex('byPair','pairs',{multiEntry:true});
  }

  async function prepare(doc, engine, loadDictionary, shell, report, preview = () => {}) {
    let release, error;
    try {
      release = await loadDictionary();
    } catch (failure) {
      error = 'JMdict setup: ' + failure.message;
    }
    let parts = engine.analyze(doc.text);
    preview(parts);
    if (release) {
      const queries = parts.flatMap(part => part.unresolved || []);
      report(queries.length ? 'Checking extended JMdict…' : 'Saving annotations…');
      try {
        const { results, errors } = await release.dictionary.lookup(queries);
        parts = engine.resolve(parts, results, errors);
        if (errors.size) error = errors.size + ' lookups incomplete. ' + errors.values().next().value.message;
      } catch (failure) {
        error = 'JMdict lookup: ' + failure.message;
      }
    }
    if (!await shell) error ||= 'Offline reader resources are incomplete.';
    return {
      id: doc.id, schema: SCHEMA, version: ANALYSIS + '/' + (release?.manifest.version || 'no-jmdict'),
      status: error ? 'Partially prepared' : 'Ready offline', error, parts,
    };
  }

  async function save(db, doc, annotation) {
    return dictionary.transaction(db, ['chapters', 'annotations'], 'readwrite',
      ({ chapters, annotations }, result) => {
        const request = chapters.get(doc.id);
        request.onsuccess = () => {
          const chapter = request.result;
          if (!chapter || chapter.text !== doc.text) { result(false); return; }
          function commit() {
            annotations.put(annotation, key(annotation));
            chapters.put({...chapter, annotation: {schema: annotation.schema, version: annotation.version}});
            result(true);
          }
          if (annotation.status === 'Ready offline' || !chapter.annotation) { commit(); return; }
          const previous = annotations.get(key({id: chapter.id, ...chapter.annotation}));
          previous.onsuccess = () => {
            if (previous.result?.status === 'Ready offline') result(false);
            else commit();
          };
        };
      });
  }

  async function load(db, doc) {
    return dictionary.transaction(db, ['chapters', 'annotations'], 'readonly',
      ({ chapters, annotations }, result) => {
        const request = chapters.get(doc.id);
        request.onsuccess = () => {
          const chapter = request.result;
          if (chapter?.text !== doc.text || !chapter.annotation) return;
          const stored = annotations.get(key({id: doc.id, ...chapter.annotation}));
          stored.onsuccess = () => result(stored.result);
        };
      });
  }

  const api = { upgrade, prepare, save, load };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.ChapterPreparation = api;
})(globalThis);
