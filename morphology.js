/* Kuromoji/IPADIC supplies lexical analysis; this layer groups grammatical
 * continuations without generating a dictionary of inflected word strings. */
(function (root) {
  'use strict';
  const hira = s => (s || '').normalize('NFC').replace(/[ァ-ヶ]/g, c => String.fromCharCode(c.charCodeAt(0) - 96));
  const han = s => /\p{Script=Han}/u.test(s);
  const valid = s => s && s !== '*';
  const lemmaOf = t => valid(t.basic_form) ? t.basic_form : t.surface_form;
  const dictionary = root.ReaderJMdict || (typeof require === 'function' && require('./jmdict.js'));
  const grammatical = t => t.pos === '助動詞' ||
    (t.pos === '動詞' && ['接尾', '非自立'].includes(t.pos_detail_1)) ||
    (t.pos === '形容詞' && t.pos_detail_1 === '非自立');

  function create(tokenizer, localWords = [], openWords = [], grammar = [], genreWords = []) {
    const lexicon = new Map(), lemmaReadings = new Map();
    const genrePrefixes = new Set();
    let common = new Map();
    function add(w, r, m, level, source) {
      if (!w || !r) return;
      const rows = lexicon.get(w) || [];
      rows.push({ w, r: hira(r), m, level, source });
      lexicon.set(w, rows);
    }
    localWords.forEach(([w,r,m]) => add(w,r,m,null,'Starter dictionary'));
    genreWords.forEach(([w,r,m]) => {
      add(w,r,m,null,'Fantasy / SF glossary');
      for (let i = 1; i < w.length; i++) genrePrefixes.add(w.slice(0,i));
    });
    openWords.forEach(([w,r,,level]) => add(w,r,null,level,'OpenJLPT'));
    function lookup(w, reading) {
      return reading ? (lexicon.get(w) || []).filter(x => x.r === hira(reading)) : [];
    }
    async function setCommon(entries) {
      const index = new Map();
      for (let i = 0; i < entries.length; i++) {
        const entry = entries[i];
        for (const form of new Set([...entry[1], ...entry[2].map(reading => reading[0])])) {
          if (!index.has(form)) index.set(form, []);
          index.get(form).push(entry);
        }
        if (i % 2048 === 2047) await new Promise(resolve => setTimeout(resolve, 0));
      }
      common = index;
    }
    function partOfSpeechMatches(tags, pos) {
      if (!tags.length) return pos !== '助詞';
      switch (pos) {
        case '助詞': return tags.includes('prt');
        case '助動詞': return tags.some(tag => tag.startsWith('aux') || tag === 'cop');
        case '動詞': return tags.some(tag => tag.startsWith('v'));
        case '形容詞': return tags.some(tag => tag.startsWith('adj') || tag === 'aux-adj');
        case '副詞': return tags.some(tag => tag.startsWith('adv') || tag === 'adj-f');
        case '連体詞': return tags.some(tag => tag.startsWith('adj') || tag === 'pn');
        case '接続詞': return tags.includes('conj');
        case '接頭詞': return tags.includes('pref');
        case '名詞': return tags.some(tag => /^(n($|-)|vs|adj-(na|no)|pn$|ctr$|suf$)/.test(tag));
        default: return true;
      }
    }
    const queriesFor = p => [
      { lemma: p.lemma, reading: p.lemmaReading },
      ...(p.noun ? [p.noun] : []),
    ].filter(query => query.reading && /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(query.lemma));
    function jmdictSenses(p, queries, extended) {
      return queries.flatMap(({ lemma, reading }) => {
        const rows = extended ? extended.get(dictionary.pairKey(lemma, reading)) : common.get(lemma);
        return (rows || []).flatMap(entry => dictionary.matches(entry, lemma, reading))
          .filter(sense => partOfSpeechMatches(sense.pos, p.pos))
          .map(sense => ({ ...sense, source: 'JMdict', m: sense.glosses.join('; ') }));
      });
    }
    function definitions(p, extended) {
      const queries = queriesFor(p);
      const local = queries.flatMap(({ lemma, reading }) => lookup(lemma, reading));
      const grade = local.find(row => row.level);
      const curated = local.filter(row => row.source === 'Fantasy / SF glossary');
      const core = jmdictSenses(p, queries);
      const extra = extended ? jmdictSenses(p, queries, extended) : [];
      // The starter data has no reliable POS. A kana particle must not inherit
      // a matching noun gloss from that supplement.
      const starter = p.pos === '助詞' ? [] : local.filter(row => row.source === 'Starter dictionary');
      const distinct = new Map();
      for (const sense of [...curated, ...core, ...extra, ...starter]) {
        const key = JSON.stringify([sense.source, sense.id, sense.m]);
        if (!distinct.has(key)) distinct.set(key, sense);
      }
      const senses = Array.from(distinct.values());
      const alternatives = new Set();
      for (const row of common.get(p.lemma) || []) {
        for (const [kana, appliesToKanji] of row[2]) {
          if (row[1].includes(p.lemma) &&
              (appliesToKanji.includes('*') || appliesToKanji.includes(p.lemma))) alternatives.add(hira(kana));
        }
      }
      alternatives.delete(p.lemmaReading);
      return {
        level: grade?.level || 'Unclassified',
        source: grade ? 'OpenJLPT' : 'Not classified by OpenJLPT',
        m: senses[0]?.m || 'Meaning not available in the offline dictionary.',
        senses, alternateReadings: Array.from(alternatives),
        unresolved: !curated.length && !core.length && !extra.length ? queries : [],
      };
    }
    function dictionaryReading(w) {
      if (!lemmaReadings.has(w)) {
        const ts = tokenizer.tokenize(w);
        lemmaReadings.set(w, ts.every(t=>valid(t.reading)||!han(t.surface_form)) ? ts.map(t => valid(t.reading) ? hira(t.reading) : t.surface_form).join('') : '');
      }
      return lemmaReadings.get(w);
    }
    const grammarById = new Map(grammar.map(g => [g.id, g]));
    const literals = grammar.flatMap(g => g.pattern.split(/\s*\/\s*/).map(s =>
      ({ key: s.replace(/^[〜～~]+/, '').replace(/[（(].*$/, '').trim(), g })
    )).filter(({key}) => key && /^[ぁ-ゖァ-ヺー一-龯]+$/.test(key));

    function analyze(text) {
      const ts = tokenizer.tokenize(text), groups = [];
      let cursor = 0;
      for (let i = 0; i < ts.length;) {
        const first = ts[i], start = text.indexOf(first.surface_form, cursor);
        if (start < 0) { i++; continue; }
        if (start > cursor) groups.push({ raw: text.slice(cursor, start), start: cursor, end: start });
        if (first.pos === '記号' || /^\s+$/.test(first.surface_form)) {
          groups.push({raw:first.surface_form, start, end:start+first.surface_form.length});
          cursor=start+first.surface_form.length; i++; continue;
        }
        let end = i + 1, compound = false, genreCompound = false;
        let phrase = first.surface_form;
        for (let j = end; genrePrefixes.has(phrase) && j < ts.length; j++) {
          phrase += ts[j].surface_form;
          if (!text.startsWith(phrase,start)) break;
          const reading = ts.slice(i,j+1).map(t => valid(t.reading) ? hira(t.reading) :
            /^[ぁ-ゖァ-ヺー]+$/.test(t.surface_form) ? hira(t.surface_form) : '').join('');
          if (lookup(phrase,reading).some(row => row.source === 'Fantasy / SF glossary')) {
            end = j+1;
            genreCompound = true;
          }
        }
        // Honorific prefix plus a noun is one lexical unit only with a dictionary entry.
        if (!genreCompound && first.pos === '接頭詞' && ts[end]?.pos === '名詞' &&
            text.startsWith(first.surface_form + ts[end].surface_form,start) &&
            (lexicon.has(first.surface_form + ts[end].surface_form) ||
              common.has(first.surface_form + ts[end].surface_form))) end++;
        if (!genreCompound && first.pos === '名詞' && first.pos_detail_1 === 'サ変接続' &&
            lemmaOf(ts[end] || {}) === 'する' &&
            text.startsWith(first.surface_form + ts[end].surface_form,start)) end++;
        // Productive compound tails are grammatical constructions, not a table
        // of individually patched words. Require a continuative-looking stem.
        const tails=new Set(['込む','出す','続ける','始める','終わる','終える','切る','抜く','合う','上げる','直す']);
        if(!genreCompound && ts[end]?.pos==='動詞' && tails.has(lemmaOf(ts[end])) &&
           text.startsWith(first.surface_form + ts[end].surface_form,start) &&
           ((first.pos==='動詞'&&(first.conjugated_form||'').startsWith('連用')) ||
            (first.pos==='名詞'&&first.pos_detail_1!=='固有名詞'&&/\p{Script=Han}.*[ぁ-ゖ]$/u.test(first.surface_form)))) {
          compound=true;end++;
        }
        const predicate = !genreCompound && (compound || ['動詞','形容詞'].includes(first.pos) ||
          first.pos_detail_1 === '形容動詞語幹' || end > i+1 && lemmaOf(ts[end-1]) === 'する');
        if (predicate) {
          while (end < ts.length) {
            const next = ts[end], prev = ts[end-1];
            // Do not bridge punctuation, whitespace, or independent lexical verbs.
            if (!text.startsWith(next.surface_form,start+ts.slice(i,end).reduce((n,t)=>n+t.surface_form.length,0))) break;
            if (grammatical(next)) { end++; continue; }
            if (next.pos === '助詞' && next.pos_detail_1 === '接続助詞' && ['て','で','ば'].includes(next.surface_form)) { end++; continue; }
            // Obligation: negative conditional + ば + なる + negative auxiliary.
            if (lemmaOf(next) === 'なる' && prev.surface_form === 'ば' &&
                ts.slice(i,end).some(t=>lemmaOf(t)==='ない') && lemmaOf(ts[end+1] || {}) === 'ない') { end+=2; continue; }
            break;
          }
        }
        const tokens = ts.slice(i,end), w = tokens.map(t=>t.surface_form).join('');
        let lemma = lemmaOf(first);
        if(genreCompound)lemma=w;
        else if(compound)lemma=first.surface_form+lemmaOf(tokens[1]);
        else if (end > i+1 && first.pos === '名詞' && first.pos_detail_1 === 'サ変接続' && lemmaOf(tokens[1]) === 'する') lemma=first.surface_form+'する';
        else if (first.pos === '接頭詞' && tokens[1]?.pos === '名詞') lemma=w;
        let r = tokens.every(t=>valid(t.reading) || !han(t.surface_form)) ?
          tokens.map(t=>valid(t.reading)?hira(t.reading):t.surface_form).join('') : '';
        const proper = tokens.some(t=>t.pos_detail_1==='固有名詞');
        const unknown = tokens.some(t=>t.word_type==='UNKNOWN');
        if (unknown && han(w)) r='';
        let baseR = lemma===w ? hira(r) : dictionaryReading(lemma);
        const hasWord = (word, reading) => lookup(word,reading).length > 0 ||
          jmdictSenses({pos:first.pos}, [{lemma:word, reading}]).length > 0;
        const hasEntry = baseR && hasWord(lemma,baseR);
        let potentialCandidate=false;
        // Recover productive godan potential stems only when the surface lemma
        // has no lexical entry and the proposed base is itself verified as godan.
        const eu={'え':'う','け':'く','げ':'ぐ','せ':'す','て':'つ','ね':'ぬ','べ':'ぶ','め':'む','れ':'る'};
        if(!hasEntry&&first.conjugated_type==='一段'&&lemma.endsWith('る')&&eu[lemma.at(-2)]) {
          const candidate=lemma.slice(0,-2)+eu[lemma.at(-2)],ct=tokenizer.tokenize(candidate);
          if(ct.length===1&&ct[0].pos==='動詞'&&(ct[0].conjugated_type||'').startsWith('五段')) {
            const cr=hira(ct[0].reading);
            if(cr && hasWord(candidate,cr)){lemma=candidate;baseR=cr;potentialCandidate=true}
          }
        }
        // A suru noun keeps its dictionary meaning even when the compound is absent.
        const noun = lemma.endsWith('する') && first.pos==='名詞'
          ? {lemma:first.surface_form, reading:valid(first.reading) ? hira(first.reading) : ''} : null;
        const notes=[], ids=new Set();
        const addNote = (note,id) => {if(!notes.includes(note))notes.push(note);if(id)ids.add(id)};
        if(potentialCandidate)addNote('Potential form (possible source verb; context can affect meaning)','eru-rareru-potential');
        if(compound)addNote('Possible compound verb');
        if(first.pos==='助詞'&&valid(first.pronunciation)&&hira(first.pronunciation)!==r)addNote('Particle pronunciation: '+hira(first.pronunciation));
        const bases=tokens.slice(1).map(lemmaOf);
        const causative=bases.some(x=>['せる','させる','せられる','させられる'].includes(x));
        const passive=bases.some(x=>['れる','られる','せられる','させられる'].includes(x));
        if(causative && passive) addNote('Causative-passive: be made to do','serareru-saserareru');
        else {
          if(causative)addNote('Causative: make / let someone do','seru-saseru');
          if(passive)addNote('Potential / passive / honorific; context determines the interpretation','reru-rareru-passive');
          if(bases.includes('られる'))ids.add('eru-rareru-potential');
        }
        if(bases.includes('ない') || bases.includes('ぬ'))addNote('Negative');
        if(tokens.slice(1).some(t=>t.conjugated_type==='特殊・タ'))addNote('Past / completed');
        if(bases.includes('ます'))addNote('Polite');
        if(bases.includes('たい'))addNote('Desire: want to do');
        if(tokens.some(t=>['て','で'].includes(t.surface_form)&&t.pos==='助詞')) {
          if(bases.includes('いる'))addNote('Progressive / resulting state / habitual; context determines the interpretation','te-iru');
          else if(bases.includes('しまう'))addNote('Completion / regret / unintended outcome; context determines the interpretation','te-shimau-chau');
          else if(bases.some(base=>base==='くる'||base==='来る'))addNote('Movement toward a point or change up to now; context determines the interpretation','te-kuru');
          else if(bases.some(base=>base==='いく'||base==='行く'))addNote('Movement away from a point or change going forward; context determines the interpretation','te-iku');
          else addNote('Te-form / connective');
        }
        if(/なければなら/.test(w))addNote('Obligation: must / have to','nakereba-naranai-nakute-wa-ikenai');
        else if(tokens.some(t=>t.surface_form==='ば' && t.pos==='助詞'))addNote('Conditional: if');
        if(tokens.some(t=>(t.conjugated_form||'').includes('命令')))addNote('Imperative');
        if(tokens.some(t=>(t.conjugated_form||'').includes('未然ウ')))addNote('Volitional');
        if(first.pos==='動詞' && lemma!==w && !notes.length)addNote('Inflected / connective form');
        if(first.pos_detail_1==='形容動詞語幹' && bases.includes('だ'))addNote('Na-adjective + copula');
        const part = {w,r,lemma,lemmaReading:baseR,pos:genreCompound?'名詞':compound?'動詞':first.pos,noun,
          unknown,proper,katakana:/^[ァ-ヺー・]+$/.test(w),notes,
          grammar:[...ids].map(id=>grammarById.get(id)).filter(Boolean),
          morphology:tokens.map(t=>({surface:t.surface_form,lemma:lemmaOf(t),reading:valid(t.reading)?hira(t.reading):'',pos:t.pos,detail:t.pos_detail_1,type:t.conjugated_type,form:t.conjugated_form})),start,end:start+w.length};
        groups.push({...part,...definitions(part)});
        cursor=start+w.length;i=end;
      }
      if(cursor<text.length)groups.push({raw:text.slice(cursor),start:cursor,end:text.length});
      // Exact grammar spans respect token boundaries and are labelled as possible
      // readings, since matching a written pattern alone cannot disambiguate it.
      const boundaries=new Set(groups.flatMap(g=>[g.start,g.end]));
      for(const {key,g} of literals) {
        let at=text.indexOf(key);
        while(at>=0) {
          if(boundaries.has(at)&&boundaries.has(at+key.length))for(const p of groups) {
            if(p.w&&p.start<at+key.length&&p.end>at&&!p.grammar.some(x=>x.id===g.id))p.grammar.push(g);
          }
          at=text.indexOf(key,at+key.length);
        }
      }
      return groups;
    }
    function resolve(parts, results, errors) {
      return parts.map(p => {
        if (!p.w) return p;
        const resolved = definitions(p, results);
        const unavailable = p.unresolved.some(({lemma,reading}) => errors.has(dictionary.pairKey(lemma,reading)));
        return {...p,...resolved,lookupStatus:unavailable ? 'unavailable' :
          resolved.senses.length ? 'resolved' : 'unresolved'};
      });
    }
    return {analyze,setCommon,resolve,counts:{vocabulary:openWords.length,grammar:grammar.length}};
  }
  const api={create,hira};
  if(typeof module!=='undefined'&&module.exports)module.exports=api;
  else root.JapaneseMorphology=api;
})(typeof window!=='undefined'?window:globalThis);
