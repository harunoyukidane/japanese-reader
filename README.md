# Japanese Reader

Paste Japanese text, cache chapters, inspect morphology and possible grammar,
and keep adaptive furigana progress on the device.

Kuromoji 0.1.2/IPADIC supplies token surfaces, dictionary forms, grammatical
categories, and readings. `morphology.js` groups predicate/auxiliary chains;
it does not generate a table of inflected vocabulary exceptions. The bundled
OpenJLPT snapshots supply 7,811 vocabulary entries and 526 grammar records.
Classifications are community data, not official JLPT lists.

## Offline use

Open the site online and wait for both **Japanese morphological tokenizer
ready** and **Offline resources ready**. The service worker caches the shell,
bundled JLPT data, pinned Kuromoji script and all twelve dictionary files.
Kuromoji's dictionary path is a same-origin worker route; this avoids its
filesystem path-joining bug with absolute CDN URLs. Offline support requires
a secure origin, service workers, IndexedDB, and sufficient browser storage.
Browser storage eviction can remove cached resources; export backups.

## Repeatable tests

```sh
npm install
npx playwright install --with-deps chromium
npm test
```

`test:morphology` executes the actual Kuromoji dictionary and verifies readings,
lemmas, inflections, grouping, and exact preservation of input text.
`test:browser` starts a local HTTP server, drives actual desktop and Android-sized
Chromium through the interface, and writes JSON/screenshot/backup evidence under
`evidence/`. It tests dictionary loading, taps, sources, ratings, persistence,
backup round trips and legacy imports, furigana modes, and a fresh offline page.

Set `BASE_URL=https://harunoyukidane.github.io/japanese-reader/` to execute the
same browser suite against GitHub Pages. Android tests emulate viewport, touch,
and user agent; they do not replace physical Android device testing.

## Limits

IPADIC is not a semantic parser. Context can change potential/passive/honorific
interpretation, progressive/resulting state, proper-name readings, homographs,
and compound meanings. These are shown as ambiguous or unavailable rather than
inventing a gloss. Vocabulary coverage is limited to the bundled data. Literal
grammar matches are possible constructions, not exhaustive syntactic analysis.
Unsupported browsers keep the text readable with analysis explicitly unavailable.

Existing `jp-reader-v2` chapter storage and v1 backup imports remain supported.
V2 exports also include reading preferences. No chapter text is sent to a server;
the initial static resource download contacts jsDelivr. See [data notices](THIRD_PARTY.md).

## Adaptive furigana

The helper has a single **Show furigana** checkbox. In adaptive mode, furigana
hides after five visible occurrences of the same dictionary word, shared across
conjugations and chapters. Re-enabling the checkbox resets that word’s count.
Rerenders do not count as encounters. Existing confident-JLPT preferences still
reduce initial hints; explicitly checking a word takes priority over that level.
The global Show all / Hide all settings override adaptive display. Changing a
word’s checkbox returns to adaptive mode so the choice takes effect immediately.

The helper offers online dictionary search only when no definition is available
(and no legacy explicit meaning-known flag is set). The × button, Escape, or a
tap outside closes it. Download retry appears only after analysis/caching fails.

## Reading-first navigation

On first use, choose reading preferences once. Afterwards they live under the
three-dot settings button, together with edit and download information. Existing
saved preferences are reused when upgrading. The + button opens a blank paste
page; the menu button opens a collapsible saved-text sidebar.

Opening the app resumes the last saved text and its reading position, including
offline. Positions stay on the current device. If no last-read record exists,
the most recently saved chapter opens; an empty collection opens the paste page.
Deleted chapters are removed from the resume record.
