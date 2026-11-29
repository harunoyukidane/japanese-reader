/* Kuromoji/IPADIC supplies lexical analysis; this layer groups grammatical
 * continuations without generating a dictionary of inflected word strings. */
(function (root) {
  'use strict';
  const hira = s => (s || '').replace(/[ァ-ヶ]/g, c => String.fromCharCode(c.charCodeAt(0) - 96));
  const han = s => /\p{Script=Han}/u.test(s);
  const valid = s => s && s !== '*';
  const lemmaOf = t => valid(t.basic_form) ? t.basic_form : t.surface_form;
  const grammatical = t => t.pos === '助動詞' ||
    (t.pos === '動詞' && ['接尾', '非自立'].includes(t.pos_detail_1)) ||
    (t.pos === '形容詞' && t.pos_detail_1 === '非自立');

  function create(tokenizer, localWords = [], openWords = [], grammar = [], jmdict = [], genreWords = []) {
    const lexicon = new Map(), lemmaReadings = new Map();
    function add(w, r, m, level, source) {
      if (!w || !r) return;
      const rows = lexicon.get(w) || [];
      rows.push({ w, r: hira(r), m, level, source });
      lexicon.set(w, rows);
    }
    jmdict.forEach(([w,r,m]) => add(w,r,m,null,'JMdict'));
    localWords.forEach(([w,r,m]) => add(w,r,m,null,'Starter dictionary'));
    genreWords.forEach(([w,r,m]) => add(w,r,m,null,'Fantasy / SF glossary'));
    openWords.forEach(([w,r,m,level]) => add(w,r,m,level,'OpenJLPT'));
    function lookup(w, reading) {
      const rows = lexicon.get(w) || [];
      // A spelling-only match must not select a different homograph reading.
      const matches = reading ? rows.filter(x => x.r === reading) : [];
      if (matches.length) {
        const graded = matches.find(x => x.source === 'OpenJLPT');
        const preferred = matches.find(x => x.source === 'Fantasy / SF glossary') || matches.find(x => x.source === 'Starter dictionary') || matches.find(x => x.source === 'JMdict') || graded;
        return { ...preferred, level:graded?.level||null, m:preferred.m };
      }
      return null;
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
        if (start > cursor) groups.push({ raw: text.slice(cursor, start), start: cursor, end: start });
        if (first.pos === '記号' || /^\s+$/.test(first.surface_form)) {
          groups.push({raw:first.surface_form, start, end:start+first.surface_form.length});
          cursor=start+first.surface_form.length; i++; continue;
        }
        let end = i + 1, compound = false;
        // Honorific prefix plus a noun is one lexical unit only with a dictionary entry.
        if (first.pos === '接頭詞' && ts[end]?.pos === '名詞' && lexicon.has(first.surface_form + ts[end].surface_form)) end++;
        if (first.pos === '名詞' && first.pos_detail_1 === 'サ変接続' && lemmaOf(ts[end] || {}) === 'する') end++;
        // Productive compound tails are grammatical constructions, not a table
        // of individually patched words. Require a continuative-looking stem.
        const tails=new Set(['込む','出す','続ける','始める','終わる','終える','切る','抜く','合う','上げる','直す']);
        if(ts[end]?.pos==='動詞' && tails.has(lemmaOf(ts[end])) &&
           ((first.pos==='動詞'&&(first.conjugated_form||'').startsWith('連用')) ||
            (first.pos==='名詞'&&first.pos_detail_1!=='固有名詞'&&/\p{Script=Han}.*[ぁ-ゖ]$/u.test(first.surface_form)))) {
          compound=true;end++;
        }
        const predicate = compound || ['動詞','形容詞'].includes(first.pos) ||
          first.pos_detail_1 === '形容動詞語幹' || end > i+1 && lemmaOf(ts[end-1]) === 'する';
        if (predicate) {
          while (end < ts.length) {
            const next = ts[end], prev = ts[end-1];
            // Do not bridge punctuation, whitespace, or independent lexical verbs.
            if (text.indexOf(next.surface_form, start + ts.slice(i,end).reduce((n,t)=>n+t.surface_form.length,0)) !== start + ts.slice(i,end).reduce((n,t)=>n+t.surface_form.length,0)) break;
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
        if(compound)lemma=first.surface_form+lemmaOf(tokens[1]);
        else if (end > i+1 && first.pos === '名詞' && first.pos_detail_1 === 'サ変接続' && lemmaOf(tokens[1]) === 'する') lemma=first.surface_form+'する';
        else if (first.pos === '接頭詞' && tokens[1]?.pos === '名詞') lemma=w;
        let r = tokens.every(t=>valid(t.reading) || !han(t.surface_form)) ?
          tokens.map(t=>valid(t.reading)?hira(t.reading):t.surface_form).join('') : '';
        const proper = tokens.some(t=>t.pos_detail_1==='固有名詞');
        const unknown = tokens.some(t=>t.word_type==='UNKNOWN');
        if (unknown && han(w)) r='';
        let baseR = lemma===w ? r : dictionaryReading(lemma);
        let entry = lookup(lemma,baseR);
        let potentialCandidate=false;
        // Recover productive godan potential stems only when the surface lemma
        // has no lexical entry and the proposed base is itself verified as godan.
        const eu={'え':'う','け':'く','げ':'ぐ','せ':'す','て':'つ','ね':'ぬ','べ':'ぶ','め':'む','れ':'る'};
        if(!entry&&first.conjugated_type==='一段'&&lemma.endsWith('る')&&eu[lemma.at(-2)]) {
          const candidate=lemma.slice(0,-2)+eu[lemma.at(-2)],ct=tokenizer.tokenize(candidate);
          if(ct.length===1&&ct[0].pos==='動詞'&&(ct[0].conjugated_type||'').startsWith('五段')) {
            const cr=hira(ct[0].reading),found=lookup(candidate,cr);
            if(found){lemma=candidate;baseR=cr;entry=found;potentialCandidate=true}
          }
        }
        // A suru noun keeps its dictionary meaning even when the compound is absent.
        if (!entry && lemma.endsWith('する') && first.pos==='名詞') entry=lookup(first.surface_form,hira(first.reading));
        const notes=[], ids=new Set();
        const addNote = (note,id) => {if(!notes.includes(note))notes.push(note);if(id)ids.add(id)};
        if(potentialCandidate)addNote('Potential form (possible source verb; context can affect meaning)','eru-rareru-potential');
        if(compound)addNote(entry?'Compound verb':'Possible compound verb; combined lexical meaning unavailable');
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
          else addNote('Te-form / connective');
        }
        if(/なければなら/.test(w))addNote('Obligation: must / have to','nakereba-naranai-nakute-wa-ikenai');
        else if(tokens.some(t=>t.surface_form==='ば' && t.pos==='助詞'))addNote('Conditional: if');
        if(tokens.some(t=>(t.conjugated_form||'').includes('命令')))addNote('Imperative');
        if(tokens.some(t=>(t.conjugated_form||'').includes('未然ウ')))addNote('Volitional');
        if(first.pos==='動詞' && lemma!==w && !notes.length)addNote('Inflected / connective form');
        if(first.pos_detail_1==='形容動詞語幹' && bases.includes('だ'))addNote('Na-adjective + copula');
        groups.push({w,r,lemma,lemmaReading:baseR,m:entry?.m || 'Meaning not available in the offline dictionary.',
          level:entry?.level || 'Unclassified',source:entry?.source ? entry.source+(entry.level?' · OpenJLPT level':' · JLPT unclassified') : 'Not classified by OpenJLPT',
          unknown,proper,katakana:/^[ァ-ヺー・]+$/.test(w),notes,
          grammar:[...ids].map(id=>grammarById.get(id)).filter(Boolean),
          morphology:tokens.map(t=>({surface:t.surface_form,lemma:lemmaOf(t),reading:valid(t.reading)?hira(t.reading):'',pos:t.pos,detail:t.pos_detail_1,type:t.conjugated_type,form:t.conjugated_form})),start,end:start+w.length});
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
    return {analyze,lookup,counts:{vocabulary:openWords.length,grammar:grammar.length}};
  }
  const api={create,hira};
  if(typeof module!=='undefined'&&module.exports)module.exports=api;
  else root.JapaneseMorphology=api;
})(typeof window!=='undefined'?window:globalThis);
