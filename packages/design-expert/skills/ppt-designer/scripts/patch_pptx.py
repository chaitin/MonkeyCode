#!/usr/bin/env python3
"""Insert or replace selected slides without rebuilding unrelated PPTX parts."""

from __future__ import annotations

import argparse
import hashlib
import json
import posixpath
import re
import shutil
import tempfile
import zipfile
from pathlib import Path, PurePosixPath
from xml.etree import ElementTree as ET

PML = "http://schemas.openxmlformats.org/presentationml/2006/main"
REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
PKG_REL = "http://schemas.openxmlformats.org/package/2006/relationships"
CT = "http://schemas.openxmlformats.org/package/2006/content-types"
SLIDE_REL = f"{REL}/slide"

ET.register_namespace("p", PML)
ET.register_namespace("r", REL)
ET.register_namespace("", PKG_REL)


def fail(message: str) -> None:
    raise SystemExit(f"pptx_patch_error: {message}")


def xml(data: bytes) -> ET.Element:
    return ET.fromstring(data)


def encoded(root: ET.Element) -> bytes:
    return ET.tostring(root, encoding="utf-8", xml_declaration=True)


def rels_path(part: str) -> str:
    path = PurePosixPath(part)
    return str(path.parent / "_rels" / f"{path.name}.rels")


def resolve_target(part: str, target: str) -> str:
    if target.startswith("/"):
        return target.lstrip("/")
    return posixpath.normpath(posixpath.join(posixpath.dirname(part), target))


def relative_target(part: str, target: str) -> str:
    return posixpath.relpath(target, posixpath.dirname(part))


def digest(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def read_package(path: Path) -> tuple[dict[str, bytes], dict[str, zipfile.ZipInfo]]:
    with zipfile.ZipFile(path) as archive:
        return ({name: archive.read(name) for name in archive.namelist()}, {info.filename: info for info in archive.infolist()})


def relationships(entries: dict[str, bytes], part: str) -> ET.Element:
    path = rels_path(part)
    return xml(entries[path]) if path in entries else ET.Element(f"{{{PKG_REL}}}Relationships")


def relationship_map(entries: dict[str, bytes], part: str) -> dict[str, ET.Element]:
    return {item.attrib["Id"]: item for item in relationships(entries, part)}


def presentation_slides(entries: dict[str, bytes]) -> tuple[ET.Element, ET.Element, list[dict[str, object]]]:
    presentation = xml(entries["ppt/presentation.xml"])
    presentation_rels = relationships(entries, "ppt/presentation.xml")
    rel_by_id = {item.attrib["Id"]: item for item in presentation_rels}
    slide_list = presentation.find(f"{{{PML}}}sldIdLst")
    if slide_list is None:
        fail("presentation has no slide list")
    slides = []
    for index, item in enumerate(list(slide_list), 1):
        rid = item.attrib.get(f"{{{REL}}}id")
        relation = rel_by_id.get(rid or "")
        if relation is None or relation.attrib.get("Type") != SLIDE_REL:
            fail(f"slide {index} has no valid presentation relationship")
        slides.append({
            "index": index,
            "slide_id": int(item.attrib["id"]),
            "rid": rid,
            "part": resolve_target("ppt/presentation.xml", relation.attrib["Target"]),
            "element": item,
        })
    return presentation, presentation_rels, slides


def next_part_name(source: str, occupied: set[str]) -> str:
    path = PurePosixPath(source)
    match = re.match(r"^(.*?)(\d+)?(\.[^.]+)$", path.name)
    stem, suffix = (match.group(1), match.group(3)) if match else (path.stem, path.suffix)
    number = max([int(value) for value in re.findall(r"\d+", " ".join(name for name in occupied if name.startswith(f"{path.parent}/{stem}")))] or [0]) + 1
    candidate = str(path.parent / f"{stem}{number}{suffix}")
    while candidate in occupied:
        number += 1
        candidate = str(path.parent / f"{stem}{number}{suffix}")
    return candidate


class PartCloner:
    def __init__(self, source: dict[str, bytes], destination: dict[str, bytes]):
        self.source = source
        self.destination = destination
        self.mapping: dict[str, str] = {}
        self.occupied = set(destination)

    def clone(self, source_part: str, destination_part: str | None = None) -> str:
        if source_part in self.mapping:
            return self.mapping[source_part]
        if source_part not in self.source:
            fail(f"generated package is missing {source_part}")
        destination_part = destination_part or next_part_name(source_part, self.occupied)
        self.mapping[source_part] = destination_part
        self.occupied.add(destination_part)
        self.destination[destination_part] = self.source[source_part]

        source_rels_path = rels_path(source_part)
        if source_rels_path not in self.source:
            return destination_part
        root = xml(self.source[source_rels_path])
        for relation in root:
            if relation.attrib.get("TargetMode") == "External":
                continue
            target = resolve_target(source_part, relation.attrib["Target"])
            cloned_target = self.clone(target)
            relation.set("Target", relative_target(destination_part, cloned_target))
        destination_rels_path = rels_path(destination_part)
        self.destination[destination_rels_path] = encoded(root)
        self.occupied.add(destination_rels_path)
        return destination_part


def content_type_maps(entries: dict[str, bytes]) -> tuple[ET.Element, dict[str, str], dict[str, str]]:
    root = xml(entries["[Content_Types].xml"])
    overrides = {item.attrib["PartName"].lstrip("/"): item.attrib["ContentType"] for item in root.findall(f"{{{CT}}}Override")}
    defaults = {item.attrib["Extension"]: item.attrib["ContentType"] for item in root.findall(f"{{{CT}}}Default")}
    return root, overrides, defaults


def merge_content_types(destination: dict[str, bytes], generated: dict[str, bytes], mapping: dict[str, str]) -> None:
    destination_root, destination_overrides, destination_defaults = content_type_maps(destination)
    _, generated_overrides, generated_defaults = content_type_maps(generated)
    for source, target in mapping.items():
        content_type = generated_overrides.get(source)
        if content_type and target not in destination_overrides:
            ET.SubElement(destination_root, f"{{{CT}}}Override", {"PartName": f"/{target}", "ContentType": content_type})
            destination_overrides[target] = content_type
        extension = PurePosixPath(source).suffix.lstrip(".")
        if extension and extension not in destination_defaults and extension in generated_defaults:
            ET.SubElement(destination_root, f"{{{CT}}}Default", {"Extension": extension, "ContentType": generated_defaults[extension]})
            destination_defaults[extension] = generated_defaults[extension]
    destination["[Content_Types].xml"] = encoded(destination_root)


def unique_rid(root: ET.Element) -> str:
    used = {item.attrib.get("Id", "") for item in root}
    number = 1
    while f"rId{number}" in used:
        number += 1
    return f"rId{number}"


def preserve_nonvisual_relationships(old_entries: dict[str, bytes], old_part: str, new_entries: dict[str, bytes]) -> None:
    old_root = relationships(old_entries, old_part)
    new_path = rels_path(old_part)
    new_root = xml(new_entries[new_path]) if new_path in new_entries else ET.Element(f"{{{PKG_REL}}}Relationships")
    keep_suffixes = ("/notesSlide", "/comments", "/tags")
    existing_types = {item.attrib.get("Type") for item in new_root}
    for relation in old_root:
        if not relation.attrib.get("Type", "").endswith(keep_suffixes) or relation.attrib.get("Type") in existing_types:
            continue
        copied = ET.fromstring(ET.tostring(relation))
        copied.set("Id", unique_rid(new_root))
        new_root.append(copied)
    if len(new_root):
        new_entries[new_path] = encoded(new_root)


def validate_plan(plan: object, source_count: int, generated_count: int) -> list[dict[str, int | str]]:
    if not isinstance(plan, dict) or not isinstance(plan.get("operations"), list) or not plan["operations"]:
        fail("EDIT_PLAN.json must contain a non-empty operations array")
    if plan.get("mode") not in ("strict", "consistency"):
        fail("EDIT_PLAN.json mode must be strict or consistency")
    operations = []
    replaced = set()
    generated_used = set()
    for position, value in enumerate(plan["operations"], 1):
        if not isinstance(value, dict) or value.get("type") not in ("replace", "insert_after"):
            fail(f"operation {position} has an invalid type")
        source_index = value.get("source_slide_index")
        generated_index = value.get("generated_slide_index")
        if not isinstance(source_index, int) or not 1 <= source_index <= source_count:
            fail(f"operation {position} has an invalid source_slide_index")
        if not isinstance(generated_index, int) or not 1 <= generated_index <= generated_count:
            fail(f"operation {position} has an invalid generated_slide_index")
        if value["type"] == "replace" and source_index in replaced:
            fail(f"source slide {source_index} is replaced more than once")
        if generated_index in generated_used:
            fail(f"generated slide {generated_index} is used more than once")
        if value["type"] == "replace":
            replaced.add(source_index)
        generated_used.add(generated_index)
        operations.append({"type": value["type"], "source_slide_index": source_index, "generated_slide_index": generated_index})
    if generated_used != set(range(1, generated_count + 1)):
        fail("every generated slide must be used exactly once")
    return operations


def patch(source_path: Path, generated_path: Path, plan_path: Path, output_path: Path) -> dict[str, object]:
    if output_path.resolve() in (source_path.resolve(), generated_path.resolve()):
        fail("output must not overwrite an input PPTX")
    source, source_infos = read_package(source_path)
    generated, _ = read_package(generated_path)
    unsupported = [name for name in source if name == "EncryptedPackage" or name == "ppt/vbaProject.bin" or name.startswith("_xmlsignatures/")]
    if unsupported:
        fail(f"signed, encrypted, or macro-enabled packages are not supported: {unsupported[0]}")
    original = dict(source)
    presentation, presentation_rels, source_slides = presentation_slides(source)
    _, _, generated_slides = presentation_slides(generated)
    operations = validate_plan(json.loads(plan_path.read_text(encoding="utf-8")), len(source_slides), len(generated_slides))
    source_slide_list = presentation.find(f"{{{PML}}}sldIdLst")
    assert source_slide_list is not None
    source_by_index = {item["index"]: item for item in source_slides}
    generated_by_index = {item["index"]: item for item in generated_slides}
    protected_parts = {item["part"] for item in source_slides}
    protected_parts.update(rels_path(item["part"]) for item in source_slides if rels_path(item["part"]) in source)
    replaced_parts: set[str] = set()
    cloner = PartCloner(generated, source)
    insert_offsets: dict[int, int] = {}
    max_slide_id = max(item["slide_id"] for item in source_slides)

    for operation in operations:
        anchor = source_by_index[operation["source_slide_index"]]
        generated_slide = generated_by_index[operation["generated_slide_index"]]
        if operation["type"] == "replace":
            target_part = anchor["part"]
            old_entries = dict(source)
            source.pop(rels_path(target_part), None)
            cloner.clone(generated_slide["part"], target_part)
            preserve_nonvisual_relationships(old_entries, target_part, source)
            replaced_parts.add(target_part)
            replaced_parts.add(rels_path(target_part))
            continue

        target_part = cloner.clone(generated_slide["part"])
        rid = unique_rid(presentation_rels)
        ET.SubElement(presentation_rels, f"{{{PKG_REL}}}Relationship", {
            "Id": rid,
            "Type": SLIDE_REL,
            "Target": relative_target("ppt/presentation.xml", target_part),
        })
        max_slide_id += 1
        element = ET.Element(f"{{{PML}}}sldId", {"id": str(max_slide_id), f"{{{REL}}}id": rid})
        anchor_position = list(source_slide_list).index(anchor["element"])
        offset = insert_offsets.get(operation["source_slide_index"], 0) + 1
        source_slide_list.insert(anchor_position + offset, element)
        insert_offsets[operation["source_slide_index"]] = offset

    merge_content_types(source, generated, cloner.mapping)
    source["ppt/presentation.xml"] = encoded(presentation)
    source[rels_path("ppt/presentation.xml")] = encoded(presentation_rels)

    allowed_changes = {
        "[Content_Types].xml",
        "ppt/presentation.xml",
        rels_path("ppt/presentation.xml"),
        *replaced_parts,
    }
    for part, data in original.items():
        if part not in allowed_changes and source.get(part) != data:
            fail(f"unrelated original part changed: {part}")

    output_path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=output_path.parent, suffix=".pptx", delete=False) as handle:
        temporary = Path(handle.name)
    try:
        with zipfile.ZipFile(temporary, "w") as archive:
            for name, data in source.items():
                info = source_infos.get(name)
                compression = info.compress_type if info else zipfile.ZIP_DEFLATED
                archive.writestr(info or name, data, compress_type=compression)
        shutil.move(temporary, output_path)
    finally:
        temporary.unlink(missing_ok=True)

    _, _, final_slides = presentation_slides(source)
    report = {
        "output": str(output_path),
        "source_slides": len(source_slides),
        "result_slides": len(final_slides),
        "operations": operations,
        "preserved_slide_parts": sorted(protected_parts - replaced_parts),
        "preserved_hashes": {part: digest(source[part]) for part in sorted(protected_parts - replaced_parts)},
        "verified_unchanged_original_parts": sum(1 for part in original if part not in allowed_changes),
        "changed_entries": sorted(name for name, data in source.items() if name in original and original[name] != data),
        "added_entries": sorted(name for name in source if name not in original),
    }
    report_path = output_path.with_suffix(".patch-report.json")
    report_path.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    return report


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source", required=True, type=Path)
    parser.add_argument("--generated", required=True, type=Path, help="PPTX containing Canvas-rebuilt pages in generated_slide_index order")
    parser.add_argument("--plan", required=True, type=Path)
    parser.add_argument("--output", required=True, type=Path)
    args = parser.parse_args()
    for path in (args.source, args.generated, args.plan):
        if not path.is_file():
            fail(f"input does not exist: {path}")
    result = patch(args.source, args.generated, args.plan, args.output)
    print(json.dumps(result, ensure_ascii=False))


if __name__ == "__main__":
    main()
