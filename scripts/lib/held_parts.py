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

With --on-demand, for an installer whose Ink asks https://ink.parts for parts, no parts/ is left at
all. ink.parts sends no held part, nor what loads one (ink/platform/app/src/bundles.ts), so those an
assembly needs are put in a parts/ of its own, laid out as the catalog's, with what else it uses of
the same folders: `ink bom` looks for a folder's records in the first parts/ that has the folder.
What they load from other folders is named as the catalog's, and fetched.

Usage: held_parts.py [--on-demand] CATALOG   (prints a JSON summary)
"""

import json
import os
import re
import shutil
import sys
from collections import defaultdict
from pathlib import Path

# Comments and strings are matched first so a form inside one is not read as a form.
MEMBERS = re.compile(r"^\(members ([^\s()]+)(?: ([^\s()]+))?\)[ \t]*$", re.MULTILINE)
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


def prune(catalog, on_demand=False):
    catalog = Path(catalog)
    urls = {h["terms"] for h in read_json(catalog / "parts/held.json").get("held", []) if "terms" in h}
    if not urls and not on_demand:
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

    def withheld(kept):
        gone = set()
        more = with_records(held) - kept
        while more:
            gone = reach(gone | more, users)
            more = with_records({n for n in gone if n.endswith(".ink")}) - kept - gone
        helpers = set()
        while found := {n for n in files - gone - kept - records.keys() if users[n] and users[n] <= gone}:
            gone |= found
            helpers |= found
        return gone, helpers

    if on_demand:
        # As ink.parts sees it, which has no assemblies.
        for of in users.values():
            of -= {n for n in of if n.startswith("assemblies/")}
        return keep_starters(catalog, find, withheld(set())[0], loads, records, virtual)
    kept = reach({n for n in files if n.startswith("assemblies/")}, loads)
    gone, helpers = withheld(kept)
    dependents = {n for n in gone if n.endswith(".ink")} - held - helpers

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


def keep_tables(catalog, home, folders):
    """Give an assembly's own parts/ the catalog's tables about them: those rows alone."""

    def keep(name, wanted):
        rows = {k: v for k, v in read_json(catalog / name).items() if wanted(k)}
        if rows:
            (home / name).write_text(json.dumps(rows, ensure_ascii=False, indent=1) + "\n", encoding="utf-8", newline="\n")
        return rows

    hashes = []
    for folder in folders:
        said = "".join(p.read_text(encoding="utf-8") for p in (home / folder).glob("*.json"))
        sources = keep(f"{folder}/sources.json", lambda k: json.dumps(k, ensure_ascii=False) in said)
        hashes += [s.get("sha256") for s in sources.values() if isinstance(s, dict)]
        keep(f"{folder}/notes.json", lambda k: json.dumps(k, ensure_ascii=False) in said)
    keep("parts/source-tiers.json", hashes.__contains__)
    keep("parts/mass-known.json", lambda k: (home / k).is_file())
    keep("parts/held.json", lambda k: True)


def keep_starters(catalog, find, withheld, loads, records, virtual):
    """Leave the assemblies and the notice, each assembly with the withheld files it loads."""
    moved = {}
    for home in sorted(p for p in (catalog / "assemblies").iterdir() if p.is_dir()):
        prefix = f"assemblies/{home.name}/"
        own = {n for n in loads if n.startswith(prefix)}
        used = {n for n in reach(own, loads) if n.startswith("parts/")}
        folders = {os.path.dirname(n) for n in used & withheld}
        needs = {n for n in used if os.path.dirname(n) in folders}
        # A family's file is its members', each written out below: unless another loads it, it stays behind.
        needs -= {n for n in needs if (by := {m for m in needs | own if n in loads[m]}) and by <= virtual}
        at = {n: f"{prefix}{n}" for n in needs}

        def named(name, text, to):
            def one(match):
                target = match[1] and find(name, match[1])
                if not target or not target.startswith("parts/"):
                    return match[0]
                new = os.path.relpath(at[target], os.path.dirname(to)) if target in at else target
                return match[0].replace(f'"{match[1]}"', f'"{new.replace(os.sep, "/")}"')

            return LOADS.sub(one, text)

        for name in sorted(needs | own):
            place = at.get(name, name)
            to = catalog / place
            to.parent.mkdir(parents=True, exist_ok=True)
            if name in virtual:
                stem = Path(name).stem
                family = next(iter(loads[name]))
                text, n = MEMBERS.subn(
                    lambda m: f'(def {m[1]} (read-json "{stem}.json"))' + (f'\n(def {m[2]} "{stem}")' if m[2] else ""),
                    named(family, (catalog / family).read_text(encoding="utf-8"), place),
                    count=1,
                )
                if n != 1:
                    raise SystemExit(f"{name}: {family} does not read its record by a (members ...) line")
                to.write_text(text, encoding="utf-8", newline="\n")
                to.with_suffix(".json").write_text(json.dumps(records[name], ensure_ascii=False, indent=1) + "\n", encoding="utf-8", newline="\n")
            elif name.endswith(".ink"):
                text = (catalog / name).read_text(encoding="utf-8")
                new = named(name, text, place)
                if name in at or new != text:
                    to.write_text(new, encoding="utf-8", newline="\n")
            else:
                shutil.copyfile(catalog / name, to)
        if needs:
            keep_tables(catalog, home, folders)
            moved[home.name] = sorted(needs & withheld)
    if (catalog / "parts").is_dir():
        shutil.rmtree(catalog / "parts")
    return {"on_demand": True, "held_with_assemblies": moved}


if __name__ == "__main__":
    args = [a for a in sys.argv[1:] if a != "--on-demand"]
    if len(args) != 1:
        sys.exit(__doc__)
    print(json.dumps(prune(args[0], "--on-demand" in sys.argv)))
