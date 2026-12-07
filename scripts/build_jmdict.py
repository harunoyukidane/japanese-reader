#!/usr/bin/env python3
"""Build the reader's common core and on-demand English JMdict partitions."""

import argparse
import gzip
import hashlib
import io
import json
from pathlib import Path
import tarfile
from urllib.request import Request, urlopen


RELEASE = "3.6.2+20260406125001"
ASSET = f"jmdict-eng-{RELEASE}.json.tgz"
URL = f"https://github.com/scriptin/jmdict-simplified/releases/download/{RELEASE}/{ASSET}"
SHA256 = "1fcd972da8d9383cc07ecea6f6c43a684ca4f3cc8f3411ca92a32b72f5060ea3"
COMMON_MARKERS = ["news1", "ichi1", "spec1", "spec2", "gai1"]
SCHEMA = 1


def normalize(word):
    spellings = [form["text"] for form in word["kanji"]]
    readings = [[form["text"], form["appliesToKanji"]] for form in word["kana"]]
    senses = [
        [sense["appliesToKanji"], sense["appliesToKana"], sense["partOfSpeech"],
         [gloss["text"] for gloss in sense["gloss"] if gloss["lang"] == "eng"]]
        for sense in word["sense"]
    ]
    senses = [sense for sense in senses if sense[3]]
    entry_id = str(word["id"])
    if not entry_id.isascii() or not entry_id.isdigit() or not readings or not senses:
        raise ValueError(f"Invalid English JMdict entry {entry_id}")
    common = any(form["common"] for form in word["kanji"] + word["kana"])
    return common, [entry_id, spellings, readings, senses]


def partition(lemma, count):
    value = 2166136261
    for byte in lemma.encode("utf-8"):
        value = ((value ^ byte) * 16777619) & 0xffffffff
    return value % count


def json_bytes(value):
    return json.dumps(value, ensure_ascii=False, separators=(",", ":")).encode("utf-8")


def write_asset(directory, name, entries):
    buffer = io.BytesIO()
    with gzip.GzipFile(fileobj=buffer, mode="wb", compresslevel=9, mtime=0) as stream:
        stream.write(json_bytes(entries))
    data = buffer.getvalue()
    (directory / name).write_bytes(data)
    return {"file": name, "entries": len(entries), "bytes": len(data),
            "sha256": hashlib.sha256(data).hexdigest()}


def read_release(archive):
    if hashlib.sha256(archive).hexdigest() != SHA256:
        raise ValueError("Pinned JMdict release checksum mismatch")
    with tarfile.open(fileobj=io.BytesIO(archive), mode="r:gz") as release:
        member = next(item for item in release if item.isfile() and item.name.endswith(".json"))
        with release.extractfile(member) as data:
            source = json.load(data)
    if source["version"] not in {RELEASE, RELEASE.split("+")[0]} or len(source["words"]) < 100_000:
        raise ValueError(f"Unexpected JMdict release version {source['version']!r} "
                         f"or entry count {len(source['words'])}")
    return source


def build(source, output, count):
    core, ids = [], set()
    shards = [[] for _ in range(count)]
    extended = 0
    for word in sorted(source["words"], key=lambda row: int(row["id"])):
        common, entry = normalize(word)
        entry_id, spellings, readings, _ = entry
        if entry_id in ids:
            raise ValueError(f"Duplicate JMdict entry {entry_id}")
        ids.add(entry_id)
        if common:
            core.append(entry)
        else:
            extended += 1
            buckets = {partition(form, count) for form in spellings + [r[0] for r in readings]}
            for bucket in buckets:
                shards[bucket].append(entry)
    if not core or not extended:
        raise ValueError("JMdict must contain common and extended entries")

    output.mkdir(parents=True, exist_ok=True)
    # Hash logical content as well as the layout. A schema or source change gets
    # new asset URLs, independently of the reader service worker version.
    fingerprint = hashlib.sha256()
    for entries in [core, *shards]:
        fingerprint.update(json_bytes(entries))
    version = f"jmdict-{RELEASE}-s{SCHEMA}-{fingerprint.hexdigest()[:16]}"
    directory = output / version
    directory.mkdir(exist_ok=True)
    common = write_asset(directory, "common.json.gz", core)
    partitions = {
        str(i): write_asset(directory, f"part-{i}.json.gz", rows)
        for i, rows in enumerate(shards) if rows
    }
    manifest = {
        "schema": SCHEMA, "version": version, "upstreamVersion": RELEASE,
        "upstreamSha256": SHA256, "source": URL, "license": "CC-BY-SA-4.0",
        "partitionCount": count, "partitionAlgorithm": "fnv1a-utf8",
        "commonMarkers": COMMON_MARKERS, "entryCount": len(ids),
        "extendedEntryCount": extended, "common": common, "partitions": partitions,
    }
    temporary = output / "manifest.json.tmp"
    temporary.write_bytes(json_bytes(manifest) + b"\n")
    temporary.replace(output / "manifest.json")
    sizes = [asset["bytes"] for asset in partitions.values()]
    print(f"{version}: {len(core):,} common entries ({common['bytes']:,} bytes), "
          f"{extended:,} extended entries in {len(sizes)} partitions "
          f"({sum(sizes):,} bytes total, {min(sizes):,}–{max(sizes):,} bytes each)")
    return manifest


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, default=Path("jmdict"))
    parser.add_argument("--archive", type=Path, help="Use a local copy of the pinned release")
    parser.add_argument("--partitions", type=int, default=256)
    args = parser.parse_args()
    if not 1 <= args.partitions <= 4096:
        parser.error("--partitions must be between 1 and 4096")
    if args.archive:
        archive = args.archive.read_bytes()
    else:
        request = Request(URL, headers={"User-Agent": "JapaneseReaderDictionaryBuilder/1.1"})
        with urlopen(request, timeout=120) as response:
            archive = response.read()
    build(read_release(archive), args.output, args.partitions)


if __name__ == "__main__":
    main()
