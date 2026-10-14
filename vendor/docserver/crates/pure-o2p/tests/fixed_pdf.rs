use pure_o2p::fixed::{odp_to_fixed, pptx_to_fixed};
use pure_o2p::model::display_list::DisplayList;
use pure_o2p::model::geometry::{Image, Path, PathCommand, Point, Rect, Transform};
use pure_o2p::model::text::{Glyph, GlyphRun};
use pure_o2p::model::units::Pt;
use pure_o2p::output::pdf::{render_display_list, render_document};
use std::fs;
use std::io::{Cursor, Write};
use std::path::Path as FsPath;
use zip::write::FileOptions;

fn test_font() -> Option<Vec<u8>> {
    [
        "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
        "/usr/share/fonts/truetype/liberation2/LiberationSans-Regular.ttf",
        "/usr/share/fonts/opentype/noto/NotoSans-Regular.ttf",
    ]
    .iter()
    .map(FsPath::new)
    .find(|path| path.is_file())
    .and_then(|path| fs::read(path).ok())
}

/// 一份单文件 CFF/OpenType 字体（无 glyf 表），用于验证 CFF 嵌入路径。
fn test_cff_font() -> Option<Vec<u8>> {
    [
        "/usr/share/fonts/opentype/urw-base35/NimbusSans-Regular.otf",
        "/usr/share/fonts/opentype/urw-base35/NimbusRoman-Regular.otf",
        "/usr/share/fonts/opentype/urw-base35/C059-Roman.otf",
    ]
    .iter()
    .map(FsPath::new)
    .find(|path| path.is_file())
    .and_then(|path| fs::read(path).ok())
}

#[test]
fn renders_display_list_commands_to_single_page_pdf() {
    let mut list = DisplayList::new(Rect::new(0.0, 0.0, 200.0, 100.0));
    list.path(Path::rectangle(Rect::new(10.0, 10.0, 40.0, 20.0)));
    list.image(
        Image::new("photo", vec![0xff, 0xd8, 0xff, 0xd9], "image/jpeg"),
        Rect::new(60.0, 10.0, 40.0, 20.0),
    );
    list.glyph_run(
        GlyphRun::new("Helvetica", Pt(12.0), vec![Glyph::new(65, 0, 8.0)]),
        Point::new(10.0, 70.0),
    );
    list.link(Rect::new(10.0, 10.0, 40.0, 20.0), "https://example.test");

    let pdf = render_display_list(&list).unwrap();
    assert!(pdf.starts_with(b"%PDF-1.7"));
    assert!(pdf
        .windows(b"/Type /Page".len())
        .any(|window| window == b"/Type /Page"));
    assert!(pdf.windows(2).any(|window| window == b"BT"));
    assert!(pdf
        .windows(b"/Annots".len())
        .any(|window| window == b"/Annots"));
    assert!(pdf.ends_with(b"%%EOF\n"));
}

#[test]
fn renders_rectangles_with_re_and_keeps_general_paths_unchanged() {
    let mut rectangle_list = DisplayList::new(Rect::new(0.0, 0.0, 100.0, 100.0));
    rectangle_list.path(Path::rectangle(Rect::new(40.0, 40.0, 1.0, 16.0)));

    let rectangle_pdf = render_display_list(&rectangle_list).unwrap();
    assert!(rectangle_pdf
        .windows(b"40 40 1 16 re h S\n".len())
        .any(|window| window == b"40 40 1 16 re h S\n"));

    let mut path_list = DisplayList::new(Rect::new(0.0, 0.0, 100.0, 100.0));
    path_list.path(Path {
        commands: vec![
            PathCommand::MoveTo(Point::new(10.0, 10.0)),
            PathCommand::LineTo(Point::new(20.0, 10.0)),
            PathCommand::LineTo(Point::new(20.0, 20.0)),
            PathCommand::Close,
        ],
    });

    let path_pdf = render_display_list(&path_list).unwrap();
    assert!(path_pdf
        .windows(b"10 10 m\n20 10 l\n20 20 l\nh S\n".len())
        .any(|window| window == b"10 10 m\n20 10 l\n20 20 l\nh S\n"));
}

#[test]
fn compensates_for_top_left_ctm_only_for_glyph_runs() {
    let mut list = DisplayList::new(Rect::new(0.0, 0.0, 100.0, 100.0));
    list.path(Path::rectangle(Rect::new(10.0, 10.0, 20.0, 10.0)));
    list.glyph_run(
        GlyphRun::new("Legacy", Pt(12.0), vec![Glyph::new(0x41, 0, 8.0)]),
        Point::new(10.0, 70.0),
    );

    let pdf = render_display_list(&list).unwrap();
    let content = String::from_utf8_lossy(&pdf);
    assert!(content.contains("1 0 0 -1 0 100 cm\n"));
    assert!(content.contains("10 10 20 10 re h S\n"));
    assert!(content.contains("BT /F1 12 Tf 1 0 0 -1 10 70 Tm <41> Tj ET\n"));
}

#[test]
fn embeds_true_type_font_and_preserves_unicode_mapping_for_glyph_runs() {
    let Some(font_bytes) = test_font() else {
        eprintln!("skipping PDF font test: no test font installed");
        return;
    };
    let mut list = DisplayList::new(Rect::new(0.0, 0.0, 200.0, 100.0));
    list.glyph_run(
        GlyphRun::with_font_data(
            "TestFont",
            Pt(12.0),
            vec![Glyph::new(0x1234, 0, 8.0)],
            font_bytes,
            "A",
        ),
        Point::new(10.0, 70.0),
    );

    let pdf = render_display_list(&list).unwrap();
    assert!(pdf
        .windows(b"/Subtype /Type0".len())
        .any(|window| window == b"/Subtype /Type0"));
    assert!(pdf
        .windows(b"/Subtype /CIDFontType2".len())
        .any(|window| window == b"/Subtype /CIDFontType2"));
    assert!(pdf
        .windows(b"/FontFile2".len())
        .any(|window| window == b"/FontFile2"));
    assert!(pdf
        .windows(b"/ToUnicode".len())
        .any(|window| window == b"/ToUnicode"));
    assert!(!pdf
        .windows(b"/BaseFont /Helvetica".len())
        .any(|window| window == b"/BaseFont /Helvetica"));
    assert!(pdf
        .windows(b"<1234> Tj".len())
        .any(|window| window == b"<1234> Tj"));
    assert!(pdf
        .windows(b"<0041>".len())
        .any(|window| window == b"<0041>"));
}

#[test]
fn embeds_cff_font_as_fontfile3_cidfonttype0() {
    let Some(font_bytes) = test_cff_font() else {
        eprintln!("skipping CFF PDF test: no CFF font installed");
        return;
    };
    let face = ttf_parser::Face::parse(&font_bytes, 0).expect("parse CFF fixture");
    assert!(
        face.tables().glyf.is_none() && face.tables().cff.is_some(),
        "fixture must be a CFF font"
    );
    let glyph_id = face.glyph_index('A').expect("glyph for 'A'").0 as u32;
    let advance = f64::from(
        face.glyph_hor_advance(ttf_parser::GlyphId(glyph_id as u16))
            .unwrap_or(0),
    );

    let mut list = DisplayList::new(Rect::new(0.0, 0.0, 200.0, 100.0));
    list.glyph_run(
        GlyphRun::with_font_data(
            "TestCff",
            Pt(12.0),
            vec![Glyph::new(glyph_id, 0, advance)],
            font_bytes,
            "A",
        ),
        Point::new(10.0, 70.0),
    );

    let pdf = render_display_list(&list).unwrap();
    assert!(
        pdf.windows(b"/Subtype /CIDFontType0".len())
            .any(|window| window == b"/Subtype /CIDFontType0"),
        "CFF must embed as CIDFontType0"
    );
    assert!(
        pdf.windows(b"/FontFile3".len())
            .any(|window| window == b"/FontFile3"),
        "CFF must embed as FontFile3"
    );
    assert!(
        pdf.windows(b"/Subtype /OpenType".len())
            .any(|window| window == b"/Subtype /OpenType"),
        "FontFile3 stream must be typed OpenType"
    );
    assert!(
        !pdf.windows(b"/FontFile2".len())
            .any(|window| window == b"/FontFile2"),
        "CFF must not use FontFile2"
    );
    assert!(
        pdf.windows(b"/ToUnicode".len())
            .any(|window| window == b"/ToUnicode")
    );
}

#[test]
fn positions_glyphs_using_shaped_advances_and_offsets() {
    let mut list = DisplayList::new(Rect::new(0.0, 0.0, 200.0, 100.0));
    let mut mark = Glyph::new(66, 1, 0.0);
    mark.offset = Point::new(-2.0, 3.0);
    list.glyph_run(
        GlyphRun::new(
            "Legacy",
            Pt(12.0),
            vec![Glyph::new(65, 0, 17.0), mark, Glyph::new(67, 2, 9.0)],
        ),
        Point::new(10.0, 70.0),
    );
    let pdf = render_display_list(&list).unwrap();
    let content = String::from_utf8_lossy(&pdf);
    assert!(content.contains("10 70 Tm <41> Tj"));
    assert!(content.contains("25 67 Tm <42> Tj"));
    assert!(content.contains("27 70 Tm <43> Tj"));
}

#[test]
fn reuses_one_font_resource_across_runs_with_different_sizes_and_unicode_mappings() {
    let Some(font_bytes) = test_font() else {
        eprintln!("skipping PDF font cache test: no test font installed");
        return;
    };
    let mut list = DisplayList::new(Rect::new(0.0, 0.0, 200.0, 100.0));
    list.glyph_run(
        GlyphRun::with_font_data(
            "TestFont",
            Pt(12.0),
            vec![Glyph::new(65, 0, 8.0)],
            font_bytes.clone(),
            "A",
        ),
        Point::new(10.0, 30.0),
    );
    list.glyph_run(
        GlyphRun::with_font_data(
            "TestFont",
            Pt(24.0),
            vec![Glyph::new(66, 0, 8.0)],
            font_bytes,
            "B",
        ),
        Point::new(10.0, 60.0),
    );

    let pdf = render_display_list(&list).unwrap();
    assert_eq!(count_pdf_dictionary_text(&pdf, b"/FontFile2"), 1);
    assert_eq!(count_pdf_dictionary_text(&pdf, b"/Subtype /Type0"), 1);
    assert!(pdf
        .windows(b"<0041>".len())
        .any(|window| window == b"<0041>"));
    assert!(pdf
        .windows(b"<0042>".len())
        .any(|window| window == b"<0042>"));
    assert!(String::from_utf8_lossy(&pdf).contains("/F1 12 Tf"));
    assert!(String::from_utf8_lossy(&pdf).contains("/F1 24 Tf"));
}

#[test]
fn reuses_embedded_font_resource_across_pages() {
    let Some(font_bytes) = test_font() else {
        eprintln!("skipping multi-page PDF font cache test: no test font installed");
        return;
    };
    let mut document = pure_o2p::model::fixed::FixedDocument::new();
    for (glyph_id, source_text, y) in [(65, "A", 30.0), (66, "B", 60.0)] {
        let bounds = Rect::new(0.0, 0.0, 200.0, 100.0);
        let mut list = DisplayList::new(bounds);
        list.glyph_run(
            GlyphRun::with_font_data(
                "TestFont",
                Pt(12.0),
                vec![Glyph::new(glyph_id, 0, 8.0)],
                font_bytes.clone(),
                source_text,
            ),
            Point::new(10.0, y),
        );
        let mut page = pure_o2p::model::fixed::FixedPage::new(bounds);
        page.display_list = Some(list);
        document.pages.push(page);
    }

    let pdf = render_document(&document).unwrap();
    assert_eq!(count_pdf_dictionary_text(&pdf, b"/FontFile2"), 1);
    assert_eq!(count_pdf_dictionary_text(&pdf, b"/Subtype /Type0"), 1);
    assert!(pdf
        .windows(b"<0041>".len())
        .any(|window| window == b"<0041>"));
    assert!(pdf
        .windows(b"<0042>".len())
        .any(|window| window == b"<0042>"));
}

#[test]
fn warns_when_legacy_glyph_run_has_no_embedded_font() {
    let mut list = DisplayList::new(Rect::new(0.0, 0.0, 200.0, 100.0));
    list.glyph_run(
        GlyphRun::new("Legacy", Pt(12.0), vec![Glyph::new(65, 0, 8.0)]),
        Point::new(10.0, 70.0),
    );

    let output = pure_o2p::output::pdf::render_display_list_with_warnings(&list).unwrap();
    assert!(output
        .warnings
        .iter()
        .any(|warning| warning.message.contains("font data")));
}

#[test]
fn renders_all_fixed_pages_and_preserves_page_size() {
    let mut document = pure_o2p::model::fixed::FixedDocument::new();
    let mut page = pure_o2p::model::fixed::FixedPage::new(Rect::new(0.0, 0.0, 612.0, 792.0));
    page.display_list = Some(DisplayList::new(page.bounds));
    document.pages.push(page);

    let pdf = render_document(&document).unwrap();
    assert!(pdf
        .windows(b"/MediaBox [0 0 612 792]".len())
        .any(|window| window == b"/MediaBox [0 0 612 792]"));
}

#[test]
fn applies_transform_and_reports_unsupported_image_format() {
    let mut list = DisplayList::new(Rect::new(0.0, 0.0, 100.0, 100.0));
    list.save();
    list.transform(Transform::translation(12.0, 8.0));
    list.image(
        Image::new("icon", b"not-png".to_vec(), "image/png"),
        Rect::new(1.0, 2.0, 10.0, 20.0),
    );
    list.restore();

    let result = pure_o2p::output::pdf::render_display_list_with_warnings(&list).unwrap();
    assert_eq!(result.warnings.len(), 1);
    assert!(result.warnings[0].message.contains("image/png"));
    assert!(result.bytes.windows(2).any(|window| window == b"q\n"));
    assert!(result.bytes.windows(2).any(|window| window == b"Q\n"));
}

#[test]
fn embeds_png_dimensions_alpha_and_jpeg_dimensions() {
    let mut png = Vec::new();
    let image = image::RgbaImage::from_raw(2, 1, vec![255, 0, 0, 128, 0, 255, 0, 255]).unwrap();
    image::DynamicImage::ImageRgba8(image)
        .write_to(&mut Cursor::new(&mut png), image::ImageFormat::Png)
        .unwrap();
    let mut list = DisplayList::new(Rect::new(0.0, 0.0, 100.0, 100.0));
    list.image(
        Image::new("alpha", png, "image/png"),
        Rect::new(0.0, 0.0, 20.0, 10.0),
    );
    let jpeg = vec![
        0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x00, 0x01, 0x00, 0x02, 0x03, 0x01, 0x11, 0x00,
        0x02, 0x11, 0x00, 0x03, 0x11, 0x00, 0xff, 0xd9,
    ];
    list.image(
        Image::new("photo", jpeg, "image/jpeg"),
        Rect::new(20.0, 0.0, 20.0, 10.0),
    );
    let pdf = render_display_list(&list).unwrap();
    let text = String::from_utf8_lossy(&pdf);
    assert!(text.contains("/Width 2 /Height 1 /ColorSpace /DeviceRGB"));
    assert!(text.contains("/SMask"));
    assert!(text.contains("/Filter /DCTDecode"));
}

#[test]
fn writes_curve_commands_alpha_and_pdf_link_coordinates() {
    let mut list = DisplayList::new(Rect::new(0.0, 0.0, 200.0, 100.0));
    list.fill(
        Path {
            commands: vec![
                PathCommand::MoveTo(Point::new(0.0, 0.0)),
                PathCommand::QuadTo {
                    control: Point::new(10.0, 20.0),
                    to: Point::new(20.0, 0.0),
                },
                PathCommand::CubicTo {
                    control1: Point::new(30.0, 0.0),
                    control2: Point::new(40.0, 20.0),
                    to: Point::new(50.0, 0.0),
                },
            ],
        },
        pure_o2p::model::color::Color::rgba(10, 20, 30, 128),
    );
    list.link(
        Rect::new(10.0, 20.0, 30.0, 15.0),
        "https://example.test/a(b)\\c",
    );
    let pdf = render_display_list(&list).unwrap();
    let text = String::from_utf8_lossy(&pdf);
    assert!(text.contains(" c\n"));
    assert!(text.contains("/ExtGState"));
    assert!(text.contains("/Rect [10 65 40 80]"));
    assert!(text.contains("a\\(b\\)\\\\c"));
}

#[test]
fn odp_fixed_text_preserves_entity_spacing_and_single_decoding() {
    let bytes = odp_package(br#"<office:document-content xmlns:office="urn:o" xmlns:draw="urn:d" xmlns:text="urn:t"><office:body><office:presentation><draw:page><draw:frame svg:width="20cm" svg:height="5cm"><draw:text-box><text:p>A &amp; B &#67; &amp;lt;</text:p></draw:text-box></draw:frame></draw:page></office:presentation></office:body></office:document-content>"#);
    let output = odp_to_fixed(Cursor::new(bytes)).unwrap();
    let list = output.document.pages[0].display_list.as_ref().unwrap();
    let text: String = list
        .operations()
        .iter()
        .filter_map(|operation| {
            if let pure_o2p::model::display_list::DisplayOp::GlyphRun { run, .. } = operation {
                run.source_text.as_deref()
            } else {
                None
            }
        })
        .collect();
    assert_eq!(text, "A & B C &lt;");
}

#[test]
fn pptx_fixed_text_preserves_entities_and_rejects_invalid_references() {
    for (content, expected) in [
        ("A &amp; B &#67; &amp;lt;", Some("A & B C &lt;")),
        ("A &unknown; B", None),
        ("A &#0; B", None),
        ("A &#x110000; B", None),
    ] {
        let slide = format!("<sld><spTree><sp><spPr><xfrm><off x=\"0\" y=\"0\"/><ext cx=\"9144000\" cy=\"914400\"/></xfrm></spPr><txBody><p><r><t>{content}</t></r></p></txBody></sp></spTree></sld>");
        let result = pptx_to_fixed(Cursor::new(pptx_package(slide.as_bytes())));
        if let Some(expected) = expected {
            let output = result.unwrap();
            let list = output.document.pages[0].display_list.as_ref().unwrap();
            let text: String = list
                .operations()
                .iter()
                .filter_map(|operation| {
                    if let pure_o2p::model::display_list::DisplayOp::GlyphRun { run, .. } =
                        operation
                    {
                        run.source_text.as_deref()
                    } else {
                        None
                    }
                })
                .collect();
            assert_eq!(text.trim_end_matches('\n'), expected);
        } else {
            assert!(
                result
                    .unwrap_err()
                    .to_string()
                    .contains("invalid PPTX text"),
                "{content}"
            );
        }
    }
}

#[test]
fn odp_fixed_rejects_unknown_and_invalid_text_references() {
    for reference in ["&unknown;", "&#0;", "&#x110000;"] {
        let content = format!("<office:document-content xmlns:office=\"urn:o\" xmlns:draw=\"urn:d\" xmlns:text=\"urn:t\"><office:body><office:presentation><draw:page><draw:frame svg:width=\"20cm\" svg:height=\"5cm\"><draw:text-box><text:p>A {reference} B</text:p></draw:text-box></draw:frame></draw:page></office:presentation></office:body></office:document-content>");
        assert!(
            odp_to_fixed(Cursor::new(odp_package(content.as_bytes()))).is_err(),
            "{reference}"
        );
    }
}

#[test]
fn parses_minimal_odp_into_fixed_document_with_structured_warnings() {
    let bytes = odp_package(
        br#"<?xml version="1.0"?><office:document-content xmlns:office="urn:o" xmlns:draw="urn:d" xmlns:text="urn:t"><office:body><office:presentation><draw:page><draw:frame svg:x="1cm" svg:y="2cm" svg:width="3cm" svg:height="1cm"><draw:text-box><text:p>Hello</text:p></draw:text-box></draw:frame></draw:page></office:presentation></office:body></office:document-content>"#,
    );

    let output = odp_to_fixed(Cursor::new(bytes)).unwrap();
    assert_eq!(output.document.pages.len(), 1);
    assert!(output.document.pages[0].bounds.width > 0.0);
    assert!(output.document.pages[0].display_list.is_some());
    assert!(output
        .warnings
        .iter()
        .any(|warning| warning.location.is_some()));
}

#[test]
fn rejects_pptx_without_presentation_part() {
    let bytes = zip_package(&[
        ("[Content_Types].xml", br#"<Types/>"#),
        ("_rels/.rels", br#"<Relationships/>"#),
    ]);
    let error = pptx_to_fixed(Cursor::new(bytes)).unwrap_err();
    assert!(error.to_string().contains("presentation"));
}

fn pptx_package(slide: &[u8]) -> Vec<u8> {
    zip_package(&[
        ("[Content_Types].xml", b"<Types/>"),
        ("_rels/.rels", br#"<Relationships><Relationship Id="r1" Type="test/officeDocument" Target="ppt/presentation.xml"/></Relationships>"#),
        ("ppt/presentation.xml", br#"<presentation xmlns:r="urn:r"><sldSz cx="9144000" cy="6858000"/><sldIdLst><sldId id="1" r:id="r1"/></sldIdLst></presentation>"#),
        ("ppt/_rels/presentation.xml.rels", br#"<Relationships><Relationship Id="r1" Type="slide" Target="slides/slide1.xml"/></Relationships>"#),
        ("ppt/slides/slide1.xml", slide),
    ])
}

fn odp_package(content: &[u8]) -> Vec<u8> {
    zip_package(&[
        ("mimetype", b"application/vnd.oasis.opendocument.presentation"),
        (
            "META-INF/manifest.xml",
            br#"<manifest:manifest xmlns:manifest="urn:m"><manifest:file-entry manifest:full-path="/" manifest:media-type="application/vnd.oasis.opendocument.presentation"/><manifest:file-entry manifest:full-path="content.xml" manifest:media-type="text/xml"/></manifest:manifest>"#,
        ),
        ("content.xml", content),
    ])
}

fn zip_package(parts: &[(&str, &[u8])]) -> Vec<u8> {
    let mut output = Cursor::new(Vec::new());
    let mut zip = zip::ZipWriter::new(&mut output);
    for (name, data) in parts {
        zip.start_file(*name, FileOptions::<()>::default()).unwrap();
        zip.write_all(data).unwrap();
    }
    zip.finish().unwrap();
    output.into_inner()
}

fn count_pdf_dictionary_text(pdf: &[u8], needle: &[u8]) -> usize {
    let mut remaining = pdf;
    let mut count = 0;
    while let Some(stream_start) = remaining
        .windows(b"\nstream\n".len())
        .position(|window| window == b"\nstream\n")
    {
        count += remaining[..stream_start]
            .windows(needle.len())
            .filter(|window| *window == needle)
            .count();
        let stream = &remaining[stream_start + b"\nstream\n".len()..];
        let Some(stream_end) = stream
            .windows(b"\nendstream".len())
            .position(|window| window == b"\nendstream")
        else {
            break;
        };
        remaining = &stream[stream_end + b"\nendstream".len()..];
    }
    count
        + remaining
            .windows(needle.len())
            .filter(|window| *window == needle)
            .count()
}
