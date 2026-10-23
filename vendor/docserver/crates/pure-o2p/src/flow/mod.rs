//! Minimal independent flow readers and pagination for DOCX and ODT.

use crate::diagnostics::{Severity, Warning, WarningLocation};
use crate::model::color::Color;
use crate::model::display_list::DisplayList;
use crate::model::fixed::{FixedDocument, FixedPage};
use crate::model::flow::{
    border_line_style, Border, BorderLineStyle, CellAlign, CellBorders, CellContentOrder,
    CellMargins, CellRun, CellTabAlign, CellTabLeader, CellTabStop, FlowAnchor, FlowBlock,
    FlowDocument, FlowDrawing, FlowTable, FlowTableCell, FlowTableRow, Paragraph, TextBoxStyle,
};
use crate::model::geometry::{Path, Point, Rect};
use crate::model::text::{Glyph, GlyphRun};
use crate::model::units::Pt;
use crate::output::pdf::render_document_with_warnings;
use crate::package::{OpcPackage, Package, PackageUri, RelationshipType};
use crate::text::{analyze_text, FontId, FontRegistry, TextDirection};
use crate::{ConvertError, Output};
use roxmltree::{Document, Node};
use std::collections::HashMap;
use std::io::{Cursor, Read, Seek};
use std::path::Path as FsPath;
use unicode_segmentation::UnicodeSegmentation;

mod docx;
mod drawing;
mod numbering;
mod odt;
mod page;
mod render;
mod table;
mod text;
mod types;
mod util;

pub(crate) use docx::*;
pub(crate) use drawing::*;
pub(crate) use numbering::*;
pub use odt::*;
pub(crate) use page::*;
pub use render::*;
pub(crate) use table::*;
pub(crate) use text::*;
pub use types::*;
pub(crate) use util::*;

#[cfg(test)]
mod layout_tests {
    use super::*;
    use crate::model::display_list::DisplayOp;

    #[test]
    fn substituted_font_and_requested_weight_stay_first_for_every_grapheme() {
        use crate::text::{font_tests, FontStyle};
        let regular = FontStyle::default();
        let bold = FontStyle { bold: true, italic: false };
        let (registry, ids) = font_tests::registry(&[
            ("Apple Symbols", regular), ("Heiti SC", regular), ("Songti SC", regular), ("Heiti SC", bold),
        ]);
        for (family, is_bold, expected) in [("仿宋_GB2312", false, ids[2]), ("黑体", true, ids[3])] {
            let style = FlowRun { font_family: Some(family.into()), east_asia_font: Some(family.into()), bold: Some(is_bold), ..FlowRun::default() };
            for grapheme in ["文", "，", "1", "A"] {
                let preferred = compute_style_fonts(&style, grapheme == "文", &registry, &ids);
                assert_eq!(preferred[0], expected);
                assert_eq!(select_font(grapheme, &registry, &preferred), Some(expected));
            }
        }
    }

    #[test]
    fn character_indent_uses_east_asian_font_size_not_line_metrics() {
        let paragraph = FlowParagraph {
            runs: vec![
                FlowRun { text: "A".into(), font_size: Some(10.0), ..FlowRun::default() },
                FlowRun { text: "正文".into(), east_asia_font: Some("Missing Font".into()), font_size: Some(16.0), ..FlowRun::default() },
            ],
            ..FlowParagraph::default()
        };
        assert_eq!(east_asian_em(&paragraph), 16.0);
        assert_eq!(east_asian_em(&FlowParagraph::default()), 11.0);
    }

    #[test]
    fn deobfuscates_odttf_with_mixed_endian_guid() {
        // 用一个真实字体做样本，按混合端序密钥混淆后再解回。
        let path =
            std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../fonts_cache/simfang.ttf");
        let Ok(original) = std::fs::read(&path) else {
            return;
        };
        assert!(looks_like_font(&original));

        let font_key = "{01234567-89AB-CDEF-0123-456789ABCDEF}";
        let hex: String = font_key.chars().filter(|c| c.is_ascii_hexdigit()).collect();
        let mut raw = [0u8; 16];
        for (i, b) in raw.iter_mut().enumerate() {
            *b = u8::from_str_radix(&hex[i * 2..i * 2 + 2], 16).unwrap();
        }
        // 生成文件：前 32 字节用「顺序」密钥混淆（解混淆会尝试两种端序）。
        let mut obfuscated = original.clone();
        for i in 0..32 {
            obfuscated[i] ^= raw[i % 16];
        }
        // 混淆后不再像字体。
        assert!(!looks_like_font(&obfuscated));

        deobfuscate_font(&mut obfuscated, font_key);
        assert!(looks_like_font(&obfuscated));
        assert_eq!(&obfuscated[..64], &original[..64]);
    }

    #[test]
    fn line_rules_use_font_metrics_and_snap_after_auto_multiplier() {
        let (registry, ids) = flow_font_registry(&mut vec![]);
        let mut p = FlowParagraph {
            runs: vec![FlowRun {
                text: "中文A".into(),
                font_size: Some(12.0),
                ..FlowRun::default()
            }],
            line_spacing: Some(1.0),
            ..FlowParagraph::default()
        };
        let natural = paragraph_line_height(&p, None, &registry, &ids, false);
        for pitch in [15.6, 20.0] {
            p.line_spacing = Some(1.15);
            // Word treats the grid row(s) needed to fit the font's natural line
            // box as an independent floor, and takes the larger of that floor
            // and `pitch * multiplier`. It does not stack the multiplier on top
            // of an already-expanded (multi-row) natural line.
            assert!(
                (paragraph_line_height(
                    &p,
                    Some(&DocGrid {
                        line_pitch: Some(pitch),
                        char_space: None
                    }),
                    &registry,
                    &ids,
                    false
                ) - ((natural / pitch).ceil() * pitch).max(pitch * 1.15))
                .abs()
                    < 0.001
            );
        }
        p.line_rule = LineRule::Exact;
        p.line_spacing = Some(8.0);
        assert_eq!(
            paragraph_line_height(
                &p,
                Some(&DocGrid {
                    line_pitch: Some(15.6),
                    char_space: None
                }),
                &registry,
                &ids,
                false
            ),
            8.0
        );
        p.line_rule = LineRule::AtLeast;
        assert_eq!(
            paragraph_line_height(&p, None, &registry, &ids, false),
            natural
        );
    }

    #[test]
    fn justification_positions_and_wrapped_decorations_share_advances() {
        let (registry, ids) = flow_font_registry(&mut vec![]);
        let style = FlowRun {
            highlight: highlight_color("yellow"),
            underline: Some(true),
            ..FlowRun::default()
        };
        for text in [vec!["中", "文", "测", "试"], vec!["A", " ", "B", " ", "C"]] {
            let mut line: Vec<_> = text
                .iter()
                .map(|g| (*g, &style, shaped_grapheme_width(g, 12.0, &registry, &ids)))
                .collect();
            let natural: f64 = line.iter().map(|v| v.2).sum();
            justify_line(&mut line, natural + 24.0);
            let mut list = DisplayList::new(Rect::new(0.0, 0.0, 400.0, 400.0));
            append_styled_line(
                &mut list,
                &line,
                12.0,
                40.0,
                30.0,
                &registry,
                &ids,
                &mut vec![],
                &FlowParagraph::default(),
                40.0,
            );
            let runs: Vec<_> = list
                .operations()
                .iter()
                .filter_map(|op| match op {
                    DisplayOp::GlyphRun { run, origin } => Some((run, origin)),
                    _ => None,
                })
                .collect();
            let (last, origin) = runs.last().unwrap();
            assert!(
                (origin.x + last.glyphs.iter().map(|g| g.advance).sum::<f64>()
                    - 40.0
                    - natural
                    - 24.0)
                    .abs()
                    < 0.001
            );
            assert!(
                list.operations()
                    .iter()
                    .filter(|op| matches!(op, DisplayOp::Fill { .. }))
                    .count()
                    >= 4
            );
        }
    }

    #[test]
    fn default_tabs_advance_from_margin_and_skip_glyph_emission() {
        let p = FlowParagraph {
            text: "A\t\tB\tC".into(),
            default_tab_stop: 24.0,
            ..FlowParagraph::default()
        };
        let registry = FontRegistry::new();
        let styled = styled_graphemes(&p, &p.text);
        let advances = inline_advances(&p, &styled, 12.0, 12.0, &registry, &[]);
        assert_eq!(advances, vec![12.0, 24.0, 24.0, 12.0, 12.0, 12.0]);
        let line: Vec<_> = styled
            .iter()
            .zip(advances)
            .map(|((g, s), a)| (g.as_str(), s, a))
            .collect();
        let mut list = DisplayList::new(Rect::new(0.0, 0.0, 400.0, 400.0));
        append_styled_line(
            &mut list,
            &line,
            12.0,
            82.0,
            30.0,
            &registry,
            &[],
            &mut vec![],
            &FlowParagraph::default(),
            82.0,
        );
        let runs: Vec<_> = list
            .operations()
            .iter()
            .filter_map(|op| match op {
                DisplayOp::GlyphRun { run, origin } => {
                    Some((run.source_text.as_deref().unwrap(), origin.x))
                }
                _ => None,
            })
            .collect();
        assert_eq!(runs, vec![("A", 82.0), ("B", 142.0), ("C", 166.0)]);
    }

    #[test]
    fn page_field_keeps_inline_order_style_and_right_alignment() {
        for field in [
            r#"<w:fldSimple w:instr=" PAGE \* MERGEFORMAT "><w:r><w:t>99</w:t></w:r></w:fldSimple>"#,
            r#"<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText> PAGE </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>99</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r>"#,
        ] {
            let xml = format!(
                r#"<w:p xmlns:w="urn:w"><w:pPr><w:jc w:val="right"/><w:ind w:right="200"/></w:pPr><w:r><w:t>— </w:t></w:r>{field}<w:r><w:t> —</w:t></w:r></w:p>"#
            );
            let doc = Document::parse(&xml).unwrap();
            let p = parse_docx_paragraph(
                &doc.root_element(),
                14.0,
                None,
                None,
                &mut vec![],
                &mut vec![],
                None,
            );
            let footer = HeaderFooter {
                text: p.text.clone(),
                page_field: true,
                paragraphs: vec![p],
                drawings: Vec::new(),
                even: None,
                first: None,
            };
            let mut warnings = Vec::new();
            let (registry, ids) = flow_font_registry(&mut warnings);
            let bounds = Rect::new(0.0, 0.0, 600.0, 800.0);
            let mut list = DisplayList::new(bounds);
            append_page_chrome(
                &mut list,
                12,
                "decimal",
                1,
                bounds,
                70.0,
                90.0,
                None,
                Some(&footer),
                0.0,
                40.0,
                false,
                &registry,
                &ids,
                &mut warnings,
            );
            let runs: Vec<_> = list
                .operations()
                .iter()
                .filter_map(|op| {
                    if let DisplayOp::GlyphRun { run, origin } = op {
                        Some((run, origin))
                    } else {
                        None
                    }
                })
                .collect();
            assert_eq!(
                runs.iter()
                    .map(|(r, _)| r.source_text.as_deref().unwrap())
                    .collect::<String>(),
                "— 12 —"
            );
            assert!(runs
                .iter()
                .all(|(r, p)| r.font_size.0 == 14.0 && (p.y - 756.92).abs() < 0.001));
            for pair in runs.windows(2) {
                let end = pair[0].1.x + pair[0].0.glyphs.iter().map(|g| g.advance).sum::<f64>();
                assert!((end - pair[1].1.x).abs() < 0.001);
            }
            let (last, origin) = runs.last().unwrap();
            assert!(
                (origin.x + last.glyphs.iter().map(|g| g.advance).sum::<f64>() - 500.0).abs()
                    < 0.001
            );
        }
    }

    #[test]
    fn bidi_reorders_rtl_segments_into_visual_order() {
        // 逻辑顺序：[LTR "ab"][RTL "אב"][LTR "cd"]。
        // 视觉顺序应为 "ab" + 反转的 RTL + "cd"，即 [a,b,ב,א,c,d]。
        let style = FlowRun::default();
        let graphemes = ["a", "b", "א", "ב", "c", "d"];
        let line: Vec<(&str, &FlowRun, f64)> =
            graphemes.iter().map(|g| (*g, &style, 10.0)).collect();
        let text: String = graphemes.iter().copied().collect();
        assert!(line_needs_bidi(&text));
        let order = bidi_visual_order(&line, &text);
        let visual: Vec<&str> = order.iter().map(|&i| line[i].0).collect();
        assert_eq!(visual, vec!["a", "b", "ב", "א", "c", "d"]);
    }

    #[test]
    fn plain_latin_line_is_not_reordered() {
        let text = "hello world";
        assert!(!line_needs_bidi(text));
    }

    #[test]
    fn prelayout_counts_soft_line_breaks() {
        let (registry, ids) = flow_font_registry(&mut vec![]);
        let p = FlowParagraph {
            runs: vec![FlowRun {
                text: "a\nb\nc".into(),
                font_size: Some(11.0),
                ..FlowRun::default()
            }],
            ..FlowParagraph::default()
        };
        let layout = prelayout_paragraph(&p, 500.0, None, &registry, &ids, false);
        assert_eq!(layout.line_count, 3, "`<w:br/>` 软换行必须计入预布局行数");
    }

    #[test]
    fn table_row_height_is_one_line_box_without_extra_padding() {
        let table = r#"<w:tbl xmlns:w="urn:w"><w:tblGrid><w:gridCol w:w="2000"/></w:tblGrid>
          <w:tr><w:tc><w:p><w:r><w:rPr><w:sz w:val="22"/></w:rPr><w:t>cell</w:t></w:r></w:p></w:tc></w:tr>
        </w:tbl>"#;
        let doc = Document::parse(table).unwrap();
        let parsed = parse_docx_table(
            &doc.root_element(),
            &Package::open(std::io::Cursor::new(empty_zip())).unwrap(),
            &std::collections::HashMap::new(),
            None,
            None,
            &mut vec![],
        );
        let (registry, ids) = flow_font_registry(&mut vec![]);
        let layout = row_layout(&parsed.rows[0], &parsed.columns, 0.0, &registry, &ids);
        // Word 单行单元格行高就是一行行盒（11pt ≈ 14.19），不应再叠加常量内边距。
        assert!(
            (layout.content_height() - 11.0 * 1.29).abs() < 0.001,
            "row height {}",
            layout.content_height()
        );
    }

    #[test]
    fn vertical_merge_continue_inherits_fill_and_side_borders() {
        let table = r#"<w:tbl xmlns:w="urn:w"><w:tblGrid><w:gridCol w:w="2000"/></w:tblGrid>
          <w:tr><w:tc><w:tcPr><w:vMerge w:val="restart"/><w:shd w:fill="ABCDEF"/><w:tcBorders><w:left w:val="single" w:sz="8" w:color="FF0000"/><w:right w:val="single" w:sz="8" w:color="00FF00"/></w:tcBorders></w:tcPr><w:p><w:r><w:t>a</w:t></w:r></w:p></w:tc></w:tr>
          <w:tr><w:tc><w:tcPr><w:vMerge/></w:tcPr><w:p><w:r><w:t>b</w:t></w:r></w:p></w:tc></w:tr>
        </w:tbl>"#;
        let doc = Document::parse(table).unwrap();
        let parsed = parse_docx_table(
            &doc.root_element(),
            &Package::open(std::io::Cursor::new(empty_zip())).unwrap(),
            &std::collections::HashMap::new(),
            None,
            None,
            &mut vec![],
        );
        let cont = &parsed.rows[1].cells[0];
        assert_eq!(cont.vertical_merge.as_deref(), Some("continue"));
        assert_eq!(cont.shading.as_deref(), Some("ABCDEF"));
        assert!(cont.borders.left.is_some());
        assert!(cont.borders.right.is_some());
    }

    fn empty_zip() -> Vec<u8> {
        use std::io::Write;
        let mut output = std::io::Cursor::new(Vec::new());
        let mut zip = zip::ZipWriter::new(&mut output);
        zip.start_file("mimetype", zip::write::SimpleFileOptions::default())
            .unwrap();
        zip.write_all(b"x").unwrap();
        zip.finish().unwrap();
        output.into_inner()
    }

    #[test]
    fn word_theme_role_suffix_is_stripped_from_font_names() {
        // Word 在 `w:cs` 等处写入带角色注解的字体名；解析后必须清洗为基本字体名。
        for (input, expected) in [
            ("Times New Roman (标题 CS)", "Times New Roman"),
            ("Times New Roman (Headings CS)", "Times New Roman"),
            ("宋体 (中文标题)", "宋体"),
            ("Arial", "Arial"),
            ("  Arial  ", "Arial"),
        ] {
            assert_eq!(
                super::util::clean_font_name(input),
                expected,
                "input={input:?}"
            );
        }
    }

    #[test]
    fn complex_script_role_font_resolves_to_base_family() {
        // 仅给出带角色注解的 `w:cs` 时，run 字体应解析为干净的家族名。
        let xml = r#"<w:p xmlns:w="urn:w"><w:r><w:rPr><w:rFonts w:cs="Times New Roman (标题 CS)"/></w:rPr><w:t>x</w:t></w:r></w:p>"#;
        let doc = Document::parse(xml).unwrap();
        let p = parse_docx_paragraph(
            &doc.root_element(),
            11.0,
            None,
            None,
            &mut vec![],
            &mut vec![],
            None,
        );
        assert_eq!(p.runs[0].font_family.as_deref(), Some("Times New Roman"));
    }

    #[test]
    fn numbering_sets_list_kind_from_num_fmt() {
        let numbering_xml = r#"<w:numbering xmlns:w="urn:w">
      <w:abstractNum w:abstractNumId="1">
        <w:lvl w:ilvl="0"><w:numFmt w:val="bullet"/><w:lvlText w:val="•"/></w:lvl>
        <w:lvl w:ilvl="1"><w:numFmt w:val="decimal"/><w:lvlText w:val="%2."/></w:lvl>
      </w:abstractNum>
      <w:num w:numId="5"><w:abstractNumId w:val="1"/></w:num>
    </w:numbering>"#;
        let numbering = parse_numbering(numbering_xml);
        let mut counters = DocxListCounters::default();

        let mut bullet = FlowParagraph::default();
        let bullet_xml = r#"<w:p xmlns:w="urn:w"><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="5"/></w:numPr></w:pPr><w:r><w:t>a</w:t></w:r></w:p>"#;
        let doc = Document::parse(bullet_xml).unwrap();
        apply_docx_numbering(
            &doc.root_element(),
            Some(&numbering),
            &mut counters,
            &mut bullet,
        );
        assert_eq!(bullet.list_kind, ListKind::Bullet);

        let mut ordered = FlowParagraph::default();
        let ordered_xml = r#"<w:p xmlns:w="urn:w"><w:pPr><w:numPr><w:ilvl w:val="1"/><w:numId w:val="5"/></w:numPr></w:pPr><w:r><w:t>b</w:t></w:r></w:p>"#;
        let doc = Document::parse(ordered_xml).unwrap();
        apply_docx_numbering(
            &doc.root_element(),
            Some(&numbering),
            &mut counters,
            &mut ordered,
        );
        assert_eq!(ordered.list_kind, ListKind::Ordered);
    }

    #[test]
    fn numbering_none_and_zero_numid_yield_listkind_none() {
        let numbering_xml = r#"<w:numbering xmlns:w="urn:w">
      <w:abstractNum w:abstractNumId="1">
        <w:lvl w:ilvl="0"><w:numFmt w:val="none"/><w:lvlText w:val=""/></w:lvl>
      </w:abstractNum>
      <w:num w:numId="5"><w:abstractNumId w:val="1"/></w:num>
    </w:numbering>"#;
        let numbering = parse_numbering(numbering_xml);
        let mut counters = DocxListCounters::default();

        let mut none_format = FlowParagraph::default();
        let none_xml = r#"<w:p xmlns:w="urn:w"><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="5"/></w:numPr></w:pPr><w:r><w:t>a</w:t></w:r></w:p>"#;
        let doc = Document::parse(none_xml).unwrap();
        apply_docx_numbering(
            &doc.root_element(),
            Some(&numbering),
            &mut counters,
            &mut none_format,
        );
        assert_eq!(none_format.list_kind, ListKind::None);

        let mut zero_num_id = FlowParagraph::default();
        let zero_xml = r#"<w:p xmlns:w="urn:w"><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="0"/></w:numPr></w:pPr><w:r><w:t>b</w:t></w:r></w:p>"#;
        let doc = Document::parse(zero_xml).unwrap();
        apply_docx_numbering(
            &doc.root_element(),
            Some(&numbering),
            &mut counters,
            &mut zero_num_id,
        );
        assert_eq!(zero_num_id.list_kind, ListKind::None);
    }

    #[test]
    fn heading_outline_level_is_backfilled_from_style_chain() {
        let styles_xml = r#"<w:styles xmlns:w="urn:w">
      <w:style w:type="paragraph" w:styleId="Heading1"><w:basedOn w:val="Normal"/><w:pPr><w:outlineLvl w:val="0"/></w:pPr></w:style>
      <w:style w:type="paragraph" w:styleId="Normal"><w:pPr></w:pPr></w:style>
    </w:styles>"#;
        let styles = Document::parse(styles_xml).unwrap();
        let para_xml = r#"<w:p xmlns:w="urn:w"><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>标题</w:t></w:r></w:p>"#;
        let doc = Document::parse(para_xml).unwrap();
        let styles_owned = Some(styles);
        let p = parse_docx_paragraph(
            &doc.root_element(),
            11.0,
            None,
            styles_owned.as_ref(),
            &mut vec![],
            &mut vec![],
            None,
        );
        assert_eq!(p.outline_level, Some(0));
    }
}
