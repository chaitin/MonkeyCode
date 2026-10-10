#!/usr/bin/env python3

import json
import tempfile
import unittest
import zipfile
from pathlib import Path
from unittest.mock import patch

from pptx2image import main as render_main
from pptx_style_extract import extract

A = "http://schemas.openxmlformats.org/drawingml/2006/main"
P = "http://schemas.openxmlformats.org/presentationml/2006/main"
R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
PKG_REL = "http://schemas.openxmlformats.org/package/2006/relationships"


class StyleExtractTest(unittest.TestCase):
    def test_extracts_theme_geometry_and_slide_evidence_without_rendering(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            source = root / "template.pptx"
            with zipfile.ZipFile(source, "w") as archive:
                archive.writestr("ppt/presentation.xml", f'<p:presentation xmlns:p="{P}" xmlns:r="{R}"><p:sldSz cx="12192000" cy="6858000"/><p:sldIdLst><p:sldId id="256" r:id="rId1"/></p:sldIdLst></p:presentation>')
                archive.writestr("ppt/_rels/presentation.xml.rels", f'<Relationships xmlns="{PKG_REL}"><Relationship Id="rId1" Type="{R}/slide" Target="slides/slide1.xml"/></Relationships>')
                archive.writestr("ppt/theme/theme1.xml", f'<a:theme xmlns:a="{A}"><a:themeElements><a:clrScheme name="x"><a:dk1><a:srgbClr val="112233"/></a:dk1><a:accent1><a:srgbClr val="3366FF"/></a:accent1></a:clrScheme><a:fontScheme name="x"><a:majorFont><a:latin typeface="Aptos Display"/></a:majorFont><a:minorFont><a:latin typeface="Aptos"/></a:minorFont></a:fontScheme></a:themeElements></a:theme>')
                archive.writestr("ppt/slides/slide1.xml", f'<p:sld xmlns:p="{P}" xmlns:a="{A}"><p:cSld><p:spTree><p:sp><p:spPr><a:xfrm><a:off x="100" y="200"/><a:ext cx="300" cy="400"/></a:xfrm></p:spPr><p:txBody><a:p><a:r><a:rPr sz="3200"><a:latin typeface="Aptos Display"/><a:solidFill><a:srgbClr val="112233"/></a:solidFill></a:rPr><a:t>标题</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>')
                archive.writestr("ppt/slideMasters/slideMaster1.xml", f'<p:sldMaster xmlns:p="{P}"/>')
                archive.writestr("ppt/slideLayouts/slideLayout1.xml", f'<p:sldLayout xmlns:p="{P}"/>')
            _, manifest = extract(source, root / "output", "test fallback")
            structure = json.loads((manifest.parent / "STYLE_STRUCTURE.json").read_text())
            self.assertEqual(structure["mode"], "structural-fallback")
            self.assertEqual(structure["canvas_emu"], {"width": 12192000, "height": 6858000})
            self.assertEqual(structure["theme"]["colors"]["accent1"], "#3366FF")
            self.assertEqual(structure["theme"]["fonts"]["major"]["latin"], "Aptos Display")
            self.assertEqual(structure["slides"][0]["font_sizes_pt"], {"32.0": 1})
            self.assertIn("structural-fallback", manifest.read_text())

            fallback_root = root / "automatic-fallback"
            with patch("pptx2image._find_executable", return_value=None):
                self.assertEqual(render_main([str(source), "--outdir", str(fallback_root)]), 0)
            fallback_manifests = list(fallback_root.glob("*/STYLE_PREVIEW.md"))
            self.assertEqual(len(fallback_manifests), 1)
            self.assertIn("structural-fallback", fallback_manifests[0].read_text())


if __name__ == "__main__":
    unittest.main()
