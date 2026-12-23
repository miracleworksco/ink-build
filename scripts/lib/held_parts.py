#!/usr/bin/env python3
"""Remove parts whose sources forbid commercial use from a staged catalog, in place.

Both packagers run this on the copy they ship: copyCatalogLightweight in ink-binaries.mjs and
tools/release/package-private-binaries.py. parts/held.json lists the terms. A part is held by the
rule `ink parts` uses to hide it (ink/catalog/ink-parts/src/search/scan.rs): its record, with
families.json defaults merged in and source ids resolved through the sources.json beside it, has
a held terms URL as a string.

Removed with the held parts: any model that imports one or reads its record, and the record-less
.ink files that only removed models use, since those hold the held geometry. Every staged assembly
keeps the files it loads, held or not.

Usage: held_parts.py CATALOG   (prints a JSON summary)
"""

import json
import os
import re
import sys
from collections import defaultdict
from pathlib import Path

# Comments and strings are matched first so a form inside one is not read as a form.
LOADS = re.compile(r';[^\n]*|\(\s*(?:import|read-json)\s+"([^"\n]+)"|"(?:\\.|[^"\\])*"')


def read_json(path):
    return json.loads(path.read_text(encoding="utf-8")) if path.is_file() else {}


def merge(outer, inner):
    if isinstance(outer, dict) and isinstance(inner, dict):
        return outer | {k: merge(outer[k], v) if k in outer else v for k, v in inner.items()}
    return inner


def resolve(value, sources):
    if isinstance(value, list):
        return [resolve(x, sources) for x in value]
    if not isinstance(value, dict):
        return value
    out = {}
    for key, x in value.items():
        if key == "source" and isinstance(x, str):
            x = sources.get(x, x)
        elif key == "sources" and isinstance(x, list):
            x = [sources.get(i, i) if isinstance(i, str) else i for i in x]
        out[key] = resolve(x, sources)
    return out


def cites(value, urls):
    if isinstance(value, str):
        return value in urls
    if isinstance(value, dict):
        return any(k in urls or cites(x, urls) for k, x in value.items())
    return isinstance(value, list) and any(cites(x, urls) for x in value)


def members(group, outer):
    """Each member of a families.json table with its full record."""
    record = merge(outer, group.get("record", {}))
    for name, own in group.get("members", {}).items():
        yield name, merge(record, own)
    for inner in group.get("groups", []):
        yield from members(inner, record)


def without(group, gone):
    """A families.json table less the members in `gone`, or None when no member is left."""
    out = dict(group)
    out["members"] = {k: v for k, v in group.get("members", {}).items() if k not in gone}
    out["groups"] = [g for g in (without(g, gone) for g in group.get("groups", [])) if g]
    out = {k: v for k, v in out.items() if v or k == "record"}
    return out if "members" in out or "groups" in out else None


def reach(start, edges):
    seen, todo = set(start), list(start)
    while todo:
        for x in edges[todo.pop()] - seen:
            seen.add(x)
            todo.append(x)
    return seen


def prune(catalog):
    catalog = Path(catalog)
    urls = {h["terms"] for h in read_json(catalog / "parts/held.json").get("held", []) if "terms" in h}
    if not urls:
        return {"held": 0, "dependents": 0, "helpers": 0, "files_removed": 0, "kept_for_assemblies": []}

    # What each file loads, by catalog path. A family member has no file: its record is in
    # families.json and the family's .ink draws it, so MEMBER.ink stands for it and loads that.
    paths = {p.relative_to(catalog).as_posix(): p for p in catalog.rglob("*") if p.is_file()}
    files = {p for p in paths if p.endswith(".ink")}
    tables, sources, records, loads = {}, {}, {}, defaultdict(set)
    for name in paths:
        folder = os.path.dirname(name)
        if name.endswith("/families.json"):
            tables[folder] = read_json(paths[name])
            for stem, table in tables[folder].items():
                for member, record in members(table, {}):
                    records[f"{folder}/{member}.ink"] = record
                    loads[f"{folder}/{member}.ink"].add(f"{folder}/{stem}.ink")
        elif name.endswith(".json") and name[:-5] + ".ink" in files:
            records[name[:-5] + ".ink"] = read_json(paths[name])
            loads[name[:-5] + ".ink"].add(name)
        elif name.endswith("/sources.json"):
            sources[folder] = read_json(paths[name])
    virtual = records.keys() - files

    def find(name, path):
        for base in (os.path.dirname(name), ""):
            at = os.path.normpath(os.path.join(base, path)).replace(os.sep, "/")
            if at in paths or at in virtual:
                return at
            if at.endswith(".json") and at[:-5] + ".ink" in virtual:
                return at[:-5] + ".ink"
        return None

    for name in files:
        for match in LOADS.finditer(paths[name].read_text(encoding="utf-8")):
            if match[1] and (at := find(name, match[1])):
                loads[name].add(at)
    users = defaultdict(set)
    for name, loaded in loads.items():
        for x in loaded:
            users[x].add(name)

    def with_records(models):
        return models | {m[:-4] + ".json" for m in models} & paths.keys()

    held = {n for n, r in records.items() if cites(resolve(r, sources.get(os.path.dirname(n), {})), urls)}
    kept = reach({n for n in files if n.startswith("assemblies/")}, loads)
    gone = set()
    more = with_records(held) - kept
    while more:
        gone = reach(gone | more, users)
        more = with_records({n for n in gone if n.endswith(".ink")}) - kept - gone
    dependents = {n for n in gone if n.endswith(".ink")} - held
    helpers = set()
    while found := {n for n in files - gone - kept - records.keys() if users[n] and users[n] <= gone}:
        gone |= found
        helpers |= found

    remove = gone & paths.keys()
    for folder in {os.path.dirname(n) for n in gone}:
        if not any(os.path.dirname(n) == folder for n in (files | virtual) - gone):
            # No part is left here for the folder's shared tables to describe.
            remove |= {n for n in paths if os.path.dirname(n) == folder and n.endswith(".json") and n not in kept and users[n] <= gone}
        elif folder in tables:
            names = {Path(n).stem for n in gone & virtual if os.path.dirname(n) == folder}
            table = {stem: without(t, names) for stem, t in tables[folder].items()}
            text = json.dumps({k: v for k, v in table.items() if v}, ensure_ascii=False, indent=1)
            paths[f"{folder}/families.json"].write_text(text + "\n", encoding="utf-8", newline="\n")
    for name in remove:
        paths[name].unlink()
        if not any(paths[name].parent.iterdir()):
            paths[name].parent.rmdir()
    return {
        "held": len(held & gone),
        "dependents": len(dependents),
        "helpers": len(helpers),
        "files_removed": len(remove),
        "kept_for_assemblies": sorted(with_records(held) & kept),
    }


if __name__ == "__main__":
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    print(json.dumps(prune(sys.argv[1])))
