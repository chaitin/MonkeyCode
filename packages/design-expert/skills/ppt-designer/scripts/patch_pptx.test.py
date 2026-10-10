#!/usr/bin/env python3

import json
import tempfile
import unittest
import zipfile
from pathlib import Path
from xml.etree import ElementTree as ET

from patch_pptx import PML, REL, patch, presentation_slides

PKG_REL = "http://schemas.openxmlformats.org/package/2006/relationships"
CT = "http://schemas.openxmlformats.org/package/2006/content-types"


def deck(path: Path, texts: list[str], with_note_on_second: bool = False) -> None:
    overrides = [
        '<Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>',
        *[f'<Override PartName="/ppt/slides/slide{i}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>' for i in range(1, len(texts) + 1)],
        '<Override PartName="/ppt/slideLayouts/slideLayout1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml"/>',
    ]
    content_types = f'<Types xmlns="{CT}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>\n{"".join(overrides)}</Types>'
    slide_ids = ''.join(f'<p:sldId id="{255 + i}" r:id="rId{i}"/>' for i in range(1, len(texts) + 1))
    presentation = f'<p:presentation xmlns:p="{PML}" xmlns:r="{REL}"><p:sldIdLst>{slide_ids}</p:sldIdLst></p:presentation>'
    presentation_rels = ''.join(f'<Relationship Id="rId{i}" Type="{REL}/slide" Target="slides/slide{i}.xml"/>' for i in range(1, len(texts) + 1))
    with zipfile.ZipFile(path, "w") as archive:
        archive.writestr("[Content_Types].xml", content_types)
        archive.writestr("ppt/presentation.xml", presentation)
        archive.writestr("ppt/_rels/presentation.xml.rels", f'<Relationships xmlns="{PKG_REL}">{presentation_rels}</Relationships>')
        archive.writestr("ppt/slideLayouts/slideLayout1.xml", f'<p:sldLayout xmlns:p="{PML}"/>')
        for index, text in enumerate(texts, 1):
            archive.writestr(f"ppt/slides/slide{index}.xml", f'<p:sld xmlns:p="{PML}"><p:cSld><p:spTree><p:sp><p:txBody>{text}</p:txBody></p:sp></p:spTree></p:cSld></p:sld>')
            note = f'<Relationship Id="rId2" Type="{REL}/notesSlide" Target="../notesSlides/notesSlide1.xml"/>' if with_note_on_second and index == 2 else ""
            archive.writestr(f"ppt/slides/_rels/slide{index}.xml.rels", f'<Relationships xmlns="{PKG_REL}"><Relationship Id="rId1" Type="{REL}/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>{note}</Relationships>')
        if with_note_on_second:
            archive.writestr("ppt/notesSlides/notesSlide1.xml", f'<p:notes xmlns:p="{PML}"/>')


class PatchPptxTest(unittest.TestCase):
    def test_replaces_one_slide_and_preserves_unrelated_parts(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            source, generated, output, plan = root / "source.pptx", root / "generated.pptx", root / "output.pptx", root / "EDIT_PLAN.json"
            deck(source, ["one", "two", "three"], with_note_on_second=True)
            deck(generated, ["replacement"])
            plan.write_text(json.dumps({"mode": "strict", "operations": [{"type": "replace", "source_slide_index": 2, "generated_slide_index": 1}]}))
            with zipfile.ZipFile(source) as archive:
                before_one, before_three = archive.read("ppt/slides/slide1.xml"), archive.read("ppt/slides/slide3.xml")
            report = patch(source, generated, plan, output)
            with zipfile.ZipFile(output) as archive:
                self.assertEqual(archive.read("ppt/slides/slide1.xml"), before_one)
                self.assertEqual(archive.read("ppt/slides/slide3.xml"), before_three)
                self.assertIn(b"replacement", archive.read("ppt/slides/slide2.xml"))
                self.assertIn(b"notesSlide", archive.read("ppt/slides/_rels/slide2.xml.rels"))
            self.assertEqual(report["source_slides"], 3)
            self.assertEqual(report["result_slides"], 3)

    def test_inserts_slide_without_renaming_existing_slides(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            source, generated, output, plan = root / "source.pptx", root / "generated.pptx", root / "output.pptx", root / "EDIT_PLAN.json"
            deck(source, ["one", "two", "three"])
            deck(generated, ["inserted"])
            plan.write_text(json.dumps({"mode": "strict", "operations": [{"type": "insert_after", "source_slide_index": 1, "generated_slide_index": 1}]}))
            with zipfile.ZipFile(source) as archive:
                originals = {name: archive.read(name) for name in ("ppt/slides/slide1.xml", "ppt/slides/slide2.xml", "ppt/slides/slide3.xml")}
            report = patch(source, generated, plan, output)
            with zipfile.ZipFile(output) as archive:
                entries = {name: archive.read(name) for name in archive.namelist()}
            for name, data in originals.items():
                self.assertEqual(entries[name], data)
            _, _, slides = presentation_slides(entries)
            self.assertEqual(len(slides), 4)
            self.assertIn(b"inserted", entries[slides[1]["part"]])
            self.assertEqual(report["result_slides"], 4)


if __name__ == "__main__":
    unittest.main()
