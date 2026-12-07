# Japanese Reader

Paste Japanese text, cache chapters, inspect morphology and possible grammar,
and keep adaptive furigana progress on the device.

The reader reopens your last chapter at its saved scroll position. Use **+** to
paste new text or import an EPUB, PDF, or photo, **☰** to browse saved chapters, and **⋮** to
change the reading preferences you chose on first use.

Choose **+ → Import file** to preview a DRM-free EPUB or a PDF with selectable
text. EPUB sections become chapters in book order. Each PDF page with text
becomes a chapter labeled with its original page number. Check the preview
when importing vertical or multi-column text, since PDF text extraction can
follow a different reading order. After you confirm, the first imported chapter
opens.

For scanned PDF pages and JPG, PNG, WebP, AVIF, or HEIC/HEIF photos, choose
the Japanese text direction and select **Recognize text**. Review and edit
each recognized page before importing. For mixed PDFs, OCR fills pages that
had no selectable text. The browser processes and stores text locally.
OCR and file import work offline after the app and its recognition models are cached.

Kuromoji 0.1.2/IPADIC supplies token surfaces, dictionary forms, grammatical
categories, and readings. `morphology.js` groups predicate/auxiliary chains;
it does not generate a table of inflected vocabulary exceptions. The bundled
OpenJLPT snapshots supply 7,811 vocabulary entries and 526 grammar records.
Classifications are community data, not official JLPT lists.

## Offline use

Open the site online and check **Offline status and data sources** under **⋮**
for the tokenizer and the downloaded JMdict common core. The fantasy/SF glossary
is bundled with the reader. The service worker caches the shell, bundled JLPT
data, pinned Kuromoji script and all twelve tokenizer files.
The reader checks for updates while open and reloads after you finish editing
or close the current dialog. Offline visits use the installed release.
Kuromoji's dictionary path is a same-origin worker route; this avoids its
filesystem path-joining bug with absolute CDN URLs. Offline support requires
a secure origin, service workers, IndexedDB, and sufficient browser storage.
Browser storage eviction can remove cached resources; export backups.

Chapters are saved before preparation. **Ready offline** means the annotations
and required resources have been stored. An unclassified level or a word absent
from the dictionary can still appear in a prepared chapter. **Partially prepared**
means a resource or annotation could not be saved or retrieved. Reconnect and
use **Retry chapter preparation** to finish it.

## Build and publish dictionary data

```sh
python scripts/build_jmdict.py --output jmdict
```

The build verifies the pinned English JMdict release checksum and produces a
manifest, a gzip common core and versioned extended partitions. Common entries
use the EDRDG `news1`, `ichi1`, `spec1`, `spec2` and `gai1` priority flags
preserved by the upstream JSON conversion. The release contains 22,580 common
entries (1,010,166 bytes gzip) and 193,593 extended entries. Its 256 partitions
range from 76,964 to 91,940 bytes gzip, with 21,253,429 bytes total if each
partition is downloaded once. Chapters fetch only partitions for unresolved
lemma/reading pairs, and the reader stores only matched entries and lookup
results in IndexedDB.

On a fresh local cache, the seven specification examples resolved 21 of 21
tokens with one partition (85,398 bytes). A 239-character original fantasy/SF
sample resolved 109 of 112 tokens with ten partitions (832,950 bytes) after the
examples ran. These measurements exclude the initial core and are reproducible
with `npm run test:dictionary -- jmdict`.

The first chapter of *銀河鉄道の夜*, with editorial ruby removed, resolved 861
of 906 tokens. It fetched 31 partitions totaling 2,591,430 bytes after the two
samples above. Pass a UTF-8 chapter file as the next argument to measure another
chapter. [Aozora Bunko edition](https://www.aozora.gr.jp/cards/000081/files/456_15050.html)

For GitHub Pages, select **GitHub Actions** as the publishing source. The
**Build and deploy Japanese Reader** workflow stages the shell and validated
dataset together, then publishes the artifact after a successful build.

## Repeatable tests

```sh
npm install
python scripts/build_jmdict.py --output jmdict
npx playwright install --with-deps chromium
npm test
```

`test:morphology` executes the actual Kuromoji dictionary and verifies readings,
lemmas, inflections, grouping, and exact preservation of input text.
`test:dictionary` covers dataset installation, deduplicated partition requests,
offline cache reuse, sense restrictions, and annotation persistence with fixtures.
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
inventing a gloss. Vocabulary coverage combines the glossary, JMdict, and the
starter supplement. Literal
grammar matches are possible constructions, not exhaustive syntactic analysis.
Unsupported browsers keep the text readable with analysis explicitly unavailable.

Existing `jp-reader-v2` chapter storage and v1 backup imports remain supported.
V2 exports also include reading preferences and saved positions. The reader requests
static partition numbers from GitHub Pages and obtains Kuromoji from jsDelivr.
See [data notices](THIRD_PARTY.md).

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
