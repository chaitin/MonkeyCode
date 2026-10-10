#!/usr/bin/env python3
"""Extract PPTX theme and layout evidence without rendering dependencies."""

from __future__ import annotations

import argparse
import datetime as dt
import json
import posixpath
import re
import zipfile
from collections import Counter
from pathlib import Path, PurePosixPath
from typing import Any
from xml.etree import ElementTree as ET

A = "http://schemas.openxmlformats.org/drawingml/2006/main"
P = "http://schemas.openxmlformats.org/presentationml/2006/main"
R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
PKG_REL = "http://schemas.openxmlformats.org/package/2006/relationships"
C = "http://schemas.openxmlformats.org/drawingml/2006/chart"


def _xml(archive: zipfile.ZipFile, name: str) -> ET.Element | None:
    try:
        return ET.fromstring(archive.read(name))
    except KeyError:
        return None


def _rels_path(part: str) -> str:
    path = PurePosixPath(part)
    return str(path.parent / "_rels" / f"{path.name}.rels")


def _resolve(part: str, target: str) -> str:
    return target.lstrip("/") if target.startswith("/") else posixpath.normpath(posixpath.join(posixpath.dirname(part), target))


def _relationships(archive: zipfile.ZipFile, part: str) -> list[dict[str, str]]:
    root = _xml(archive, _rels_path(part))
    return [] if root is None else [dict(item.attrib) for item in root]


def _color(node: ET.Element) -> str | None:
    for tag in ("srgbClr", "sysClr"):
        item = node.find(f".//{{{A}}}{tag}")
        if item is not None:
            value = item.attrib.get("val") if tag == "srgbClr" else item.attrib.get("lastClr")
            if value and re.fullmatch(r"[0-9A-Fa-f]{6}", value):
                return f"#{value.upper()}"
    return None


def _theme(archive: zipfile.ZipFile) -> dict[str, Any]:
    names = sorted(name for name in archive.namelist() if re.fullmatch(r"ppt/theme/theme\d+\.xml", name))
    if not names:
        return {"files": [], "colors": {}, "fonts": {}}
    root = _xml(archive, names[0])
    if root is None:
        return {"files": names, "colors": {}, "fonts": {}}
    scheme = root.find(f".//{{{A}}}clrScheme")
    colors = {}
    if scheme is not None:
        for item in list(scheme):
            value = _color(item)
            if value:
                colors[item.tag.split("}")[-1]] = value
    fonts = {}
    for role, path in (("major", "majorFont"), ("minor", "minorFont")):
        group = root.find(f".//{{{A}}}{path}")
        if group is None:
            continue
        fonts[role] = {
            "latin": (group.find(f"{{{A}}}latin").attrib.get("typeface", "") if group.find(f"{{{A}}}latin") is not None else ""),
            "east_asian": (group.find(f"{{{A}}}ea").attrib.get("typeface", "") if group.find(f"{{{A}}}ea") is not None else ""),
            "complex_script": (group.find(f"{{{A}}}cs").attrib.get("typeface", "") if group.find(f"{{{A}}}cs") is not None else ""),
        }
    return {"files": names, "colors": colors, "fonts": fonts}


def _slide_order(archive: zipfile.ZipFile) -> list[str]:
    presentation = _xml(archive, "ppt/presentation.xml")
    if presentation is None:
        return []
    rels = {item["Id"]: item for item in _relationships(archive, "ppt/presentation.xml")}
    result = []
    for item in presentation.findall(f".//{{{P}}}sldId"):
        relation = rels.get(item.attrib.get(f"{{{R}}}id", ""))
        if relation and relation.get("Type", "").endswith("/slide"):
            result.append(_resolve("ppt/presentation.xml", relation["Target"]))
    return result


def _shape_box(shape: ET.Element) -> dict[str, int] | None:
    transform = shape.find(f".//{{{A}}}xfrm")
    if transform is None:
        return None
    offset, extent = transform.find(f"{{{A}}}off"), transform.find(f"{{{A}}}ext")
    if offset is None or extent is None:
        return None
    try:
        return {"x": int(offset.attrib["x"]), "y": int(offset.attrib["y"]), "width": int(extent.attrib["cx"]), "height": int(extent.attrib["cy"])}
    except (KeyError, ValueError):
        return None


def _slide(archive: zipfile.ZipFile, part: str, index: int) -> dict[str, Any]:
    root = _xml(archive, part)
    if root is None:
        return {"slide_index": index, "part": part, "error": "slide XML missing"}
    texts = [item.text.strip() for item in root.findall(f".//{{{A}}}t") if item.text and item.text.strip()]
    font_sizes = Counter()
    fonts = Counter()
    colors = Counter()
    for properties in root.findall(f".//{{{A}}}rPr") + root.findall(f".//{{{A}}}defRPr") + root.findall(f".//{{{A}}}endParaRPr"):
        size = properties.attrib.get("sz")
        if size and size.isdigit():
            font_sizes[round(int(size) / 100, 2)] += 1
        for latin in properties.findall(f"{{{A}}}latin"):
            if latin.attrib.get("typeface"):
                fonts[latin.attrib["typeface"]] += 1
        value = _color(properties)
        if value:
            colors[value] += 1
    boxes = []
    for shape in root.findall(f".//{{{P}}}sp") + root.findall(f".//{{{P}}}pic") + root.findall(f".//{{{P}}}graphicFrame"):
        box = _shape_box(shape)
        if box:
            boxes.append(box)
    rel_types = Counter(item.get("Type", "").rsplit("/", 1)[-1] for item in _relationships(archive, part))
    return {
        "slide_index": index,
        "part": part,
        "text_preview": texts[:12],
        "text_runs": len(texts),
        "font_sizes_pt": dict(font_sizes.most_common()),
        "explicit_fonts": dict(fonts.most_common()),
        "explicit_colors": dict(colors.most_common()),
        "shape_count": len(root.findall(f".//{{{P}}}sp")),
        "picture_count": len(root.findall(f".//{{{P}}}pic")),
        "graphic_frame_count": len(root.findall(f".//{{{P}}}graphicFrame")),
        "chart_count": len(root.findall(f".//{{{C}}}chart")),
        "table_count": len(root.findall(f".//{{{A}}}tbl")),
        "relationship_types": dict(rel_types),
        "element_boxes_emu": boxes,
    }


def extract(pptx: Path, out_root: Path, reason: str = "rendering dependencies unavailable") -> tuple[Path, Path]:
    pptx = pptx.expanduser().resolve()
    if not pptx.is_file() or pptx.suffix.lower() != ".pptx":
        raise ValueError(f"expected an existing .pptx file: {pptx}")
    run_id = dt.datetime.now().strftime("%Y%m%d_%H%M%S_%f")
    safe_stem = re.sub(r"[^A-Za-z0-9._-]+", "_", pptx.stem).strip("_") or "pptx"
    run_dir = out_root.expanduser().resolve() / f"{safe_stem}_style_structure_{run_id}"
    run_dir.mkdir(parents=True, exist_ok=False)
    with zipfile.ZipFile(pptx) as archive:
        presentation = _xml(archive, "ppt/presentation.xml")
        size = presentation.find(f".//{{{P}}}sldSz") if presentation is not None else None
        order = _slide_order(archive)
        structure = {
            "mode": "structural-fallback",
            "source_pptx": str(pptx),
            "fallback_reason": reason,
            "slide_count": len(order),
            "canvas_emu": ({"width": int(size.attrib["cx"]), "height": int(size.attrib["cy"])} if size is not None else None),
            "theme": _theme(archive),
            "slide_master_count": len([name for name in archive.namelist() if re.fullmatch(r"ppt/slideMasters/slideMaster\d+\.xml", name)]),
            "slide_layout_count": len([name for name in archive.namelist() if re.fullmatch(r"ppt/slideLayouts/slideLayout\d+\.xml", name)]),
            "media_files": sorted(name for name in archive.namelist() if name.startswith("ppt/media/") and not name.endswith("/")),
            "slides": [_slide(archive, part, index) for index, part in enumerate(order, 1)],
        }
    structure_path = run_dir / "STYLE_STRUCTURE.json"
    structure_path.write_text(json.dumps(structure, ensure_ascii=False, indent=2), encoding="utf-8")
    colors = structure["theme"]["colors"]
    fonts = structure["theme"]["fonts"]
    manifest = run_dir / "STYLE_PREVIEW.md"
    manifest.write_text(
        "# PPTX Style Evidence\n\n"
        "- Mode: `structural-fallback`\n"
        f"- Source PPTX: `{pptx}`\n"
        f"- Reason: {reason}\n"
        f"- Slides: `{structure['slide_count']}`\n"
        f"- Structure: `{structure_path.name}`\n\n"
        "## Exact OOXML evidence\n\n"
        f"- Theme colors: `{json.dumps(colors, ensure_ascii=False)}`\n"
        f"- Theme fonts: `{json.dumps(fonts, ensure_ascii=False)}`\n"
        f"- Masters/layouts: `{structure['slide_master_count']}` / `{structure['slide_layout_count']}`\n"
        f"- Embedded media: `{len(structure['media_files'])}`\n\n"
        "## Required interpretation\n\n"
        "Read STYLE_STRUCTURE.json and infer hierarchy, repeated geometry, page-type patterns, chart/table usage, image density, and whitespace from the recorded OOXML evidence. "
        "Do not claim that contact sheets or rendered slide PNGs were inspected. Record missing rendered evidence, theme-font substitution risk, effects, gradients, cropping, and final visual fidelity in DESIGN.md under 不确定项. "
        "Continue without asking the user to choose a renderer, install software, or select an extraction method.\n",
        encoding="utf-8",
    )
    return run_dir, manifest


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("pptx", type=Path)
    parser.add_argument("--outdir", type=Path, default=Path("style_preview"))
    parser.add_argument("--reason", default="rendering dependencies unavailable")
    args = parser.parse_args()
    run_dir, manifest = extract(args.pptx, args.outdir, args.reason)
    print("[pptx-style-structure] DONE")
    print(f"[pptx-style-structure] run_dir: {run_dir}")
    print(f"[pptx-style-structure] manifest: {manifest}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
