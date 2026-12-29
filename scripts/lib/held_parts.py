#!/usr/bin/env python3
"""Remove parts whose sources forbid commercial use from a staged catalog, in place.

Ink Build, private binaries and hosted Ink run this on the copy they ship. parts/held.json lists the terms. A part is held by the
rule `ink parts` uses to hide it (ink/catalog/ink-parts/src/search/scan.rs): its record, with
families.json defaults merged in and source ids resolved through the sources.json beside it, has
a held terms URL as a string.

Removed with the held parts: any model that imports one or reads its record, and the record-less
.ink files that only removed models use, since those hold the held geometry. A starter depending on anything held
is a packaging error. With --on-demand only the assemblies and notice stay.

Usage: held_parts.py [--on-demand | --hosted] CATALOG   (prints a JSON summary)
"""

import json
import os
import re
import shutil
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


def strings(value):
    """Names in records include source ids, family notes and geometry table references."""
    if isinstance(value, dict):
        for x in value.values():
            yield from strings(x)
    elif isinstance(value, list):
        for x in value:
            yield from strings(x)
    elif isinstance(value, str):
        yield value


def without_rows(value, keys):
    if isinstance(value, list):
        return [without_rows(x, keys) for x in value
                if not (isinstance(x, dict) and isinstance(x.get("row"), str)
                        and x["row"] in keys and x.get("name") == x["row"])]
    if isinstance(value, dict):
        return {k: without_rows(x, keys) for k, x in value.items() if k not in keys}
    return value


def reducer_interfaces(table, inputs):
    """Only the IEC dimensions the surviving reducers and geared motors use.
    No standalone motor, mount pattern, performance ratings or unused frame."""
    for row in table["gearmotors"].values():
        inputs[row["geometry"]["motor-frame"]].update((
            "body-radius", "body-length", "terminal-width", "terminal-length", "terminal-height", "terminal-z",
        ))
    return {size: {"geometry": {key: table["motors"][size]["geometry"][key] for key in sorted(keys)}}
            for size, keys in sorted(inputs.items())}


def prune(catalog, on_demand=False, hosted=False):
    catalog = Path(catalog)
    # The private runtime stages every assembly. Team 1678 shared the CAD for viewing,
    # without a verified grant to redistribute the converted parts or the release data.
    robot = catalog / "assemblies/frc-limestone"
    if robot.is_dir():
        shutil.rmtree(robot)
    rules = read_json(catalog / "parts/held.json").get("held")
    if not isinstance(rules, list) or not rules or any(not h.get("terms") for h in rules):
        raise SystemExit("Missing or invalid parts/held.json")
    urls = {h["terms"] for h in rules}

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
    for name in virtual:
        loads[name].add(name[:-4] + ".json")

    def find(name, path):
        for base in (os.path.dirname(name), ""):
            at = os.path.normpath(os.path.join(base, path)).replace(os.sep, "/")
            if at in paths or at in virtual:
                return at
            if at.endswith(".json") and at[:-5] + ".ink" in virtual:
                return at
        return None

    # A .json beside a helper can be its shared table (coax, vesa-mounts), not a
    # part record. Like ink parts, only a body or assembly makes a standalone part.
    standalone = set()
    for name in files:
        text = paths[name].read_text(encoding="utf-8")
        if re.search(r"\(\s*(?:body|assembly)\s", text):
            standalone.add(name)
        for match in LOADS.finditer(text):
            if match[1] and (at := find(name, match[1])):
                loads[name].add(at)
    users = defaultdict(set)
    for name, loaded in loads.items():
        for x in loaded:
            users[x].add(name)

    def with_records(models):
        return models | {m[:-4] + ".json" for m in models if m in virtual or m[:-4] + ".json" in paths}

    held = {n for n, r in records.items() if cites(resolve(r, sources.get(os.path.dirname(n), {})), urls)}

    # Work out what ink.parts withholds without letting a starter keep a private helper alive.
    assemblies = {n for n in files if n.startswith("assemblies/")}
    for readers in users.values():
        readers -= assemblies
    gone = set()
    more = with_records(held)
    while more:
        gone = reach(gone | more, users)
        more = with_records({n for n in gone if n.endswith(".ink")}) - gone
    helpers = set()
    while found := {n for n in files - gone - (records.keys() & standalone) if users[n] and users[n] <= gone}:
        gone |= found
        helpers |= found

    for name in sorted(assemblies):
        for target in loads[name]:
            users[target].add(name)
        if blocked := loads[name] & gone:
            raise SystemExit(f"{name} loads withheld catalog files: {', '.join(sorted(blocked))}")

    if on_demand:
        # After the starter is copied elsewhere, ../../parts paths no longer reach the catalog.
        for name in assemblies:
            def named(match):
                target = match[1] and find(name, match[1])
                if target and target.startswith("parts/"):
                    return match[0].replace(f'"{match[1]}"', f'"{target}"')
                return match[0]

            text = paths[name].read_text(encoding="utf-8")
            new = LOADS.sub(named, text)
            if new != text:
                paths[name].write_text(new, encoding="utf-8", newline="\n")
        if (catalog / "parts").is_dir():
            shutil.rmtree(catalog / "parts")
        return {"on_demand": True, "held": len(held)}

    # Ship only records, runtime tables and explicit reads. Generator inputs such as
    # frc-motor/standalone.json can contain another copy of an entire withheld model.
    remove = gone & paths.keys()
    # A refused assembly can still share usable dimensions with another part (SDS plates).
    # Remove only geometry from held sources, not rows for models which merely import one.
    names, rows, sections, references = (defaultdict(set) for _ in range(4))
    inputs = defaultdict(set)
    profiles = defaultdict(set)
    for name in gone & records.keys():
        folder = os.path.dirname(name)
        names[folder].add(Path(name).stem)
        if name in held:
            rows[folder].add(Path(name).stem)
            record = records[name]
            if not isinstance(record, dict):
                continue
            geometry = record.get("geometry", {})
            if isinstance(geometry, dict):
                for key in ("profile", "profiles", "hub-profiles", "through-sections"):
                    profiles[folder].update(strings(geometry.get(key)))
            if table := record.get("geometry-table"):
                file, _, section = table.partition("#")
                if section and "/" not in section:
                    sections[f"{folder}/{file}"].add(section)
    for name, record in records.items():
        folder = os.path.dirname(name)
        if name not in gone and folder in names and (name in virtual or name in standalone):
            references[folder].update(strings(record))
            references[folder].add(Path(name).stem)
            if folder == "parts/industrial" and record.get("family") == "reducers":
                geometry = record["geometry"]
                if "input-mount" in geometry:
                    inputs[geometry["frame"]].update(("D", "E", "F", geometry["input-mount"]))
    # ink bom reads these by name for stock items without a named SKU.
    # No model import points to them. Keep their source receipts as well.
    for name in ("parts/cable/hook-up-wire.json", "parts/cable/cable-ties.json", "parts/pulley/open-belt.json"):
        if name in paths:
            folder = os.path.dirname(name)
            table = read_json(paths[name])
            if cites(resolve(table, sources.get(folder, {})), urls):
                raise SystemExit(f"{name} uses a withheld source")
            users[name].add("ink bom")
            references[folder].update(strings(table))

    # Shared profiles can have a different name from the held part that uses them.
    for folder, keys in profiles.items():
        rows[folder].update(keys - references[folder])
    if inputs:
        references["parts/industrial"].update(("56", "weg", "neri"))

    def write(path, value):
        path.write_text(json.dumps(value, ensure_ascii=False, indent=1) + "\n", encoding="utf-8", newline="\n")

    for name, path in paths.items():
        if not name.startswith("parts/") or not name.endswith(".json") or name in gone:
            continue
        folder = os.path.dirname(name)
        if name == "parts/mass-known.json":
            write(path, {k: v for k, v in read_json(path).items() if k[:-5] + ".ink" not in gone})
        elif name in ("parts/held.json", "parts/source-tiers.json", "parts/old-names.json"):
            continue
        elif path.name == "families.json":
            if folder in names:
                table = {k: without(v, names[folder]) for k, v in tables[folder].items()}
                write(path, {k: v for k, v in table.items() if v})
        elif path.name in ("sources.json", "notes.json"):
            if folder in names:
                write(path, {k: v for k, v in read_json(path).items() if k in references[folder]})
        elif not users[name] - gone:
            remove.add(name)
        elif folder in rows and name[:-5] + ".ink" not in standalone:
            before = read_json(path)
            after = without_rows(before, rows[folder])
            if isinstance(after, dict):
                for section in sections[name]:
                    after.pop(section, None)
            if name == "parts/industrial/catalog.json" and inputs:
                after["motors"] = reducer_interfaces(after, inputs)
            if after != before:
                write(path, after)
    for name in remove:
        paths[name].unlink()
        if not any(paths[name].parent.iterdir()):
            paths[name].parent.rmdir()
    if hosted:
        # The server needs names alone to explain a refusal after the models are gone.
        write(catalog / "parts/withheld.json", sorted(gone))
    return {
        "held": len(held),
        "dependents": len({n for n in gone if n.endswith(".ink")} - held - helpers),
        "helpers": len(helpers),
        "files_removed": len(remove),
    }


if __name__ == "__main__":
    args = [a for a in sys.argv[1:] if a not in ("--on-demand", "--hosted")]
    if len(args) != 1:
        sys.exit(__doc__)
    print(json.dumps(prune(args[0], "--on-demand" in sys.argv, "--hosted" in sys.argv)))
