#!/usr/bin/env python3
"""Build compact, redistributable JMdict English lookup from EDRDG's JMdict_e.gz."""
import gzip, json, urllib.request, xml.etree.ElementTree as ET
from pathlib import Path

URL = "https://ftp.edrdg.org/pub/Nihongo/JMdict_e.gz"
OUT = Path("jmdict-data.js")
MAX_SENSES = 5
def main():
    req = urllib.request.Request(URL, headers={"User-Agent":"JapaneseReaderDictionaryBuilder/1.0"})
    with urllib.request.urlopen(req, timeout=180) as response:
        payload = gzip.decompress(response.read())
    rows = []
    seen = set()
    # iterparse streaming avoids building entire XML tree
    import io
    for _,entry in ET.iterparse(io.BytesIO(payload),events=("end",)):
        if entry.tag != "entry":
            continue
        kanji = [x.text for x in entry.findall("./k_ele/keb") if x.text]
        readings = [(x.findtext("reb"),[y.text for y in x.findall("re_restr") if y.text]) for x in entry.findall("./r_ele")]
        glosses=[]
        for sense in entry.findall("sense"):
            for g in sense.findall("gloss"):
                if g.attrib.get("{http://www.w3.org/XML/1998/namespace}lang","eng")=="eng" and g.text:
                    glosses.append(g.text.strip())
            if len(glosses)>=MAX_SENSES:break
        gloss = "; ".join(dict.fromkeys(glosses[:MAX_SENSES]))
        if gloss:
            for reading, restrictions in readings:
                if not reading:continue
                for spelling in (kanji or [reading]):
                    if restrictions and spelling not in restrictions:continue
                    key=(spelling,reading)
                    if key not in seen:
                        rows.append([spelling,reading,gloss]);seen.add(key)
                if kanji and not restrictions and (reading,reading) not in seen:
                    rows.append([reading,reading,gloss]);seen.add((reading,reading))
        entry.clear()
    OUT.write_text("window.JMDICT_WORDS="+json.dumps(rows,ensure_ascii=False,separators=(",",":"))+";\n",encoding="utf-8")
    print(f"Built {len(rows)} JMdict spelling/reading pairs, {OUT.stat().st_size:,} bytes")
if __name__=="__main__":main()
