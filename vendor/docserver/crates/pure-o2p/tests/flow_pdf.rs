use pure_o2p::flow::{
    docx_to_flow, docx_to_pdf, docx_to_pdf_with_options, odt_to_flow, ParagraphAlignment,
    TabAlignment,
};
use pure_o2p::model::flow::CellContentOrder;
use pure_o2p::text::{FontRegistry, TextDirection};
use pure_o2p::{convert, Format, Options, Request};
use std::collections::HashMap;
use std::fs;
use std::io::{Cursor, Write};
use std::path::Path;
use std::process::Command;
use zip::write::FileOptions;

/// 精简的 vendored/打包源码树不带字体缓存与文档 fixture；依赖它们的回归
/// 测试在 fixture 缺失时跳过。
fn built_in_font(name: &str) -> Option<std::path::PathBuf> {
    let path = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../fonts_cache")
        .join(name);
    path.is_file().then_some(path)
}

fn repo_document(name: &str) -> Option<std::path::PathBuf> {
    let path = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../tests/documents")
        .join(name);
    path.is_file().then_some(path)
}

#[test]
fn campus_fixture_preserves_every_body_character_and_visible_glyphs() {
    let Some(path) = repo_document("校园网注意事项.docx") else {
        return;
    };
    let bytes = fs::read(path).unwrap();
    let flow = docx_to_flow(Cursor::new(&bytes)).unwrap();
    let runs: Vec<_> = flow.paragraphs.iter().flat_map(|p| &p.runs).collect();
    assert_eq!(runs.iter().filter(|r| r.highlight.is_some()).count(), 41);
    assert!(runs.iter().filter(|r| r.underline == Some(true)).count() >= 3);
    assert!(flow
        .paragraphs
        .iter()
        .any(|p| p.first_line_chars == Some(0.0)));
    let arrows: Vec<_> = flow
        .paragraphs
        .iter()
        .filter(|p| p.list_label.as_deref() == Some("\u{f0d8}"))
        .collect();
    assert!(!arrows.is_empty());
    assert!(arrows
        .iter()
        .all(|p| p.list_run.font_family.as_deref() == Some("Wingdings")));
    let output = docx_to_pdf(&bytes).unwrap();
    assert_eq!(pdf_page_count(&output.bytes), 2);
    assert!(
        !String::from_utf8_lossy(&output.bytes).contains("/Subtype /Type3"),
        "正文必须使用真实嵌入字体"
    );
    for (_, _, glyphs) in pdf_text_origins(&output.bytes) {
        assert!(
            glyphs.as_bytes().chunks_exact(4).all(|id| id != b"0000"),
            "不允许不可见的 glyph0"
        );
    }
    let cache = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../fonts_cache");
    let mut allowed = Vec::new();
    if !cache.join("simsun.ttc").exists() {
        allowed.push("requested font family \"宋体\" unavailable; using registered fallback fonts");
    }
    if !cache.join("wingding.ttf").exists() {
        allowed.push(
            "requested font family \"Wingdings\" unavailable; using registered fallback fonts",
        );
        allowed.push("Wingdings U+F0D8 unavailable; mapped to Unicode U+27A2 (➢)");
    }
    assert!(
        output
            .warnings
            .iter()
            .all(|w| allowed.contains(&w.message.as_str())),
        "{:?}",
        output.warnings
    );
    let temp = std::env::temp_dir().join(format!("pure-o2p-campus-{}.pdf", std::process::id()));
    fs::write(&temp, &output.bytes).unwrap();
    let extracted = Command::new("pdftotext")
        .arg(&temp)
        .arg("-")
        .output()
        .expect("校园网回归需要 pdftotext");
    fs::remove_file(temp).unwrap();
    assert!(extracted.status.success());
    let compact = |s: &str| s.chars().filter(|c| !c.is_whitespace()).collect::<String>();
    let text = compact(&String::from_utf8(extracted.stdout).unwrap());
    for paragraph in &flow.paragraphs {
        assert!(
            text.contains(&compact(&paragraph.text)),
            "正文丢失：{}",
            paragraph.text
        );
    }
}

#[test]
fn missing_grapheme_does_not_blank_adjacent_text() {
    if built_in_font("simfang.ttf").is_none() {
        return;
    }
    let body = "<w:p><w:r><w:t>Visible左\u{10ffff}右Visible</w:t></w:r></w:p>";
    let output = docx_to_pdf(&layout_docx(body, 6000, 5000)).unwrap();
    assert!(output
        .warnings
        .iter()
        .any(|w| w.message.contains("missing-glyph boxes")));
    let origins = pdf_text_origins(&output.bytes);
    let visible = origins
        .iter()
        .flat_map(|(_, _, g)| g.as_bytes().chunks_exact(4))
        .filter(|id| *id != b"0000")
        .count();
    assert_eq!(
        visible,
        "Visible左右Visible".chars().count(),
        "缺字两侧的西文和中文都必须保留可见字形"
    );
    for character in "Visible左右".chars() {
        assert_unicode_mapping(&output.bytes, &format!("{:04X}", character as u32));
    }
}

#[test]
fn highlight_underline_and_character_indent_inherit_and_reset() {
    let styles = br#"<w:styles xmlns:w="urn:w"><w:style w:styleId="a"><w:pPr><w:jc w:val="both"/></w:pPr></w:style><w:style w:styleId="a3"><w:basedOn w:val="a"/><w:pPr><w:ind w:firstLineChars="200" w:firstLine="420"/></w:pPr></w:style><w:style w:styleId="a4"><w:rPr><w:u w:val="single"/><w:highlight w:val="yellow"/></w:rPr></w:style></w:styles>"#;
    let doc = br#"<w:document xmlns:w="urn:w"><w:body><w:p><w:pPr><w:pStyle w:val="a3"/><w:ind w:firstLineChars="0"/></w:pPr><w:hyperlink><w:r><w:rPr><w:rStyle w:val="a4"/></w:rPr><w:t>Link</w:t></w:r></w:hyperlink><w:r><w:rPr><w:rStyle w:val="a4"/><w:u w:val="none"/><w:highlight w:val="none"/></w:rPr><w:t>Plain</w:t></w:r></w:p></w:body></w:document>"#;
    let bytes = docx_with_styles(doc, styles);
    let flow = docx_to_flow(Cursor::new(&bytes)).unwrap();
    let p = &flow.paragraphs[0];
    assert_eq!(p.first_line_chars, Some(0.0));
    assert_eq!(p.runs[0].underline, Some(true));
    assert!(p.runs[0].highlight.is_some());
    assert_eq!(p.runs[1].underline, Some(false));
    assert!(p.runs[1].highlight.is_none());
    let pdf = docx_to_pdf(&bytes).unwrap();
    // 段落的 `firstLineChars="0"` 不覆盖样式继承的 `firstLine="420"`（21pt）；
    // 左侧默认边距 40pt，故首段原点在 40 + 21 = 61pt。
    assert_eq!(pdf_text_origins(&pdf.bytes)[0].0, 61.0);
    assert_eq!(
        String::from_utf8_lossy(&pdf.bytes).matches("h f\n").count(),
        2
    );
}

#[test]
fn floating_textbox_text_does_not_inherit_host_size_or_enter_body_twice() {
    let document = br#"<w:document xmlns:w="urn:w" xmlns:mc="urn:mc" xmlns:wp="urn:wp"><w:body><w:p><w:r><w:rPr><w:sz w:val="280"/></w:rPr><mc:AlternateContent><mc:Choice Requires="wps"><w:drawing><wp:anchor><wp:extent cx="1270000" cy="1270000"/><w:txbxContent><w:p><w:r><w:t>Textbox</w:t></w:r></w:p></w:txbxContent></wp:anchor></w:drawing></mc:Choice><mc:Fallback><w:pict><w:txbxContent><w:p><w:r><w:t>Textbox</w:t></w:r></w:p></w:txbxContent></w:pict></mc:Fallback></mc:AlternateContent></w:r><w:hyperlink><w:r><w:t>Body</w:t></w:r></w:hyperlink></w:p></w:body></w:document>"#;
    let bytes = zip_package(&[("word/document.xml", document)]);
    let parsed = docx_to_flow(Cursor::new(&bytes)).unwrap();
    assert_eq!(parsed.paragraphs.len(), 1);
    assert_eq!(parsed.paragraphs[0].text, "Body");
    assert_eq!(parsed.paragraphs[0].runs.len(), 1);
    assert_eq!(parsed.paragraphs[0].runs[0].font_size, Some(11.0));
    assert_eq!(parsed.drawings.len(), 1);
    assert_eq!(parsed.drawings[0].text.as_deref(), Some("Textbox"));
    let output = docx_to_pdf(&bytes).unwrap();
    assert_eq!(pdf_page_count(&output.bytes), 1);
    assert_eq!(pdf_text_origins(&output.bytes).len(), 2);
}

#[test]
fn table_cell_content_order_keeps_text_and_inline_image_sequence() {
    let document = br#"<w:document xmlns:w="urn:w" xmlns:wp="urn:wp" xmlns:a="urn:a" xmlns:pic="urn:pic" xmlns:r="urn:r"><w:body><w:tbl><w:tblGrid><w:gridCol w:w="4000"/></w:tblGrid><w:tr><w:tc><w:p><w:r><w:t>before</w:t></w:r></w:p><w:p><w:r><w:drawing><wp:inline><wp:extent cx="914400" cy="457200"/><a:graphic><a:graphicData><pic:pic><pic:blipFill><a:blip r:embed="rId1"/></pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p><w:p><w:r><w:t>after</w:t></w:r></w:p></w:tc></w:tr></w:tbl><w:sectPr><w:pgSz w:w="4000" w:h="5000"/></w:sectPr></w:body></w:document>"#;
    let rels = br#"<Relationships xmlns="urn:rel"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/image1.png"/></Relationships>"#;
    let bytes = zip_package(&[
        ("word/document.xml", document),
        ("word/_rels/document.xml.rels", rels),
        ("word/media/image1.png", PNG_FIXTURE),
    ]);
    let flow = docx_to_flow(Cursor::new(bytes)).unwrap();
    assert_eq!(
        flow.table_details[0].rows[0].cells[0].content_order,
        vec![
            CellContentOrder::Paragraph(0),
            CellContentOrder::Paragraph(1),
            CellContentOrder::Drawing(0),
            CellContentOrder::Paragraph(2)
        ]
    );
}

#[test]
fn pageref_is_rendered_as_a_right_aligned_page_field() {
    let document = r#"<w:document xmlns:w="urn:w"><w:body><w:p><w:pPr><w:tabs><w:tab w:val="right" w:pos="6000" w:leader="dot"/></w:tabs></w:pPr><w:r><w:t>目录项</w:t><w:tab/></w:r><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> PAGEREF _Toc1 \h </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>12</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p><w:bookmarkStart w:id="1" w:name="_Toc1"/><w:p><w:r><w:t>目标</w:t></w:r></w:p><w:bookmarkEnd w:id="1"/><w:sectPr><w:pgSz w:w="6000" w:h="8000"/></w:sectPr></w:body></w:document>"#;
    let flow = docx_to_flow(Cursor::new(zip_package(&[(
        "word/document.xml",
        document.as_bytes(),
    )])))
    .unwrap();
    let paragraph = &flow.paragraphs[0];
    let field = paragraph
        .runs
        .iter()
        .find(|run| run.field_code.is_some())
        .unwrap();
    assert!(field.page_field);
    assert_eq!(field.field_code.as_deref(), Some("PAGEREF _TOC1 \\H"));
    assert_eq!(field.text, "12");
    assert_eq!(paragraph.tab_stops[0].alignment, TabAlignment::Right);
    assert_eq!(
        paragraph.tab_stops[0].leader,
        pure_o2p::flow::TabLeader::Dot
    );
}

#[test]
fn contextual_spacing_collapses_between_default_style_paragraphs() {
    let styles = br#"<w:styles xmlns:w="urn:w"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="DejaVu Sans"/><w:sz w:val="22"/></w:rPr></w:rPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:pPr><w:contextualSpacing/><w:spacing w:before="200" w:after="200"/></w:pPr></w:style></w:styles>"#;
    let document = br#"<w:document xmlns:w="urn:w"><w:body><w:p><w:r><w:t>A</w:t></w:r></w:p><w:p><w:r><w:t>B</w:t></w:r></w:p></w:body></w:document>"#;
    let pdf = docx_to_pdf(&docx_with_styles(document, styles)).unwrap();
    let origins = pdf_text_origins(&pdf.bytes);
    let delta = (origins[1].1 - origins[0].1).abs();
    // 都未显式指定样式时都落到默认样式；contextualSpacing 折叠段间距，
    // 相邻两段只差一个行盒（约 14pt），而不是再加 before+after（约 34pt）。
    assert!(delta < 20.0, "paragraph pitch {delta} 未折叠段间距");
}

#[test]
fn shaded_paragraph_keeps_shading_on_every_page_it_spans() {
    // 80 行软换行、带底纹的代码段，必然跨页。底纹必须按行盒绘制：
    // 页底不能溢出空白底纹，且下一页继续有底纹。
    let lines = 80usize;
    let mut runs = String::new();
    for index in 0..lines {
        if index > 0 {
            runs.push_str("<w:br/>");
        }
        runs.push_str(&format!("<w:t>row{index:03}</w:t>"));
    }
    let document = format!(
        r#"<w:document xmlns:w="urn:w"><w:body>
          <w:p><w:pPr><w:shd w:fill="123456"/></w:pPr><w:r>{runs}</w:r></w:p>
          <w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720"/></w:sectPr>
        </w:body></w:document>"#
    );
    let bytes = zip_package(&[("word/document.xml", document.as_bytes())]);
    let output = docx_to_pdf(&bytes).unwrap();
    assert!(pdf_page_count(&output.bytes) >= 2, "示例文档应跨页");
    let token = fill_color_token("123456");
    let fills = String::from_utf8_lossy(&output.bytes)
        .matches(&token)
        .count();
    assert_eq!(fills, lines, "底纹应按行盒逐行绘制，跨页时在下一页继续");
}

#[test]
fn zero_character_indent_falls_back_to_twips_indent() {
    // Word 写出 `w:leftChars="0" w:left="880"` 表示没有字符单位缩进、使用 44pt
    // 的 twips 缩进；零值的 `*Chars` 不能把 `w:left` 覆盖成 0。
    let document = r#"<w:document xmlns:w="urn:w"><w:body>
      <w:p><w:pPr><w:ind w:leftChars="0" w:left="880"/></w:pPr><w:r><w:t>IND</w:t></w:r></w:p>
    </w:body></w:document>"#;
    let pdf = docx_to_pdf(&docx_with_styles(document.as_bytes(),
        br#"<w:styles xmlns:w="urn:w"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="DejaVu Sans"/><w:sz w:val="22"/></w:rPr></w:rPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"/></w:styles>"#)).unwrap();
    assert_eq!(
        pdf_text_origins(&pdf.bytes)[0].0,
        84.0,
        "44pt 左缩进必须生效"
    );
}

#[test]
fn character_indents_use_em_width_and_keep_fixed_line_spacing() {
    let body = r#"
      <w:p><w:pPr><w:ind w:firstLineChars="200" w:firstLine="632"/><w:spacing w:line="579" w:lineRule="exact"/></w:pPr><w:r><w:rPr><w:rFonts w:ascii="Arial" w:eastAsia="Missing CJK Font"/><w:sz w:val="32"/></w:rPr><w:t>A</w:t></w:r></w:p>
      <w:p><w:pPr><w:ind w:leftChars="100" w:left="316"/><w:spacing w:line="579" w:lineRule="exact"/></w:pPr><w:r><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="32"/></w:rPr><w:t>A</w:t></w:r></w:p>
      <w:p><w:pPr><w:ind w:leftChars="300" w:hangingChars="100"/><w:spacing w:line="579" w:lineRule="exact"/></w:pPr><w:r><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="32"/></w:rPr><w:t>A</w:t></w:r></w:p>
    "#;
    let pdf = docx_to_pdf(&layout_docx(body, 11906, 16838)).unwrap();
    let origins = pdf_text_origins(&pdf.bytes);
    assert_eq!(origins.len(), 3);
    for (origin, expected) in origins.iter().zip([72.0, 56.0, 72.0]) {
        assert!((origin.0 - expected).abs() < 0.01, "{origins:?}");
    }
    assert!((origins[1].1 - origins[0].1 - 28.95).abs() < 0.01);
    assert!((origins[2].1 - origins[1].1 - 28.95).abs() < 0.01);

    let aligned = |indent: &str| {
        let body = format!(r#"<w:p><w:pPr><w:jc w:val="right"/><w:ind {indent}/></w:pPr><w:r><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="32"/></w:rPr><w:t>A</w:t></w:r></w:p>"#);
        let pdf = docx_to_pdf(&layout_docx(&body, 11906, 16838)).unwrap();
        pdf_text_origins(&pdf.bytes)[0].0
    };
    assert!((aligned(r#"w:right="0""#) - aligned(r#"w:rightChars="400" w:right="1264""#) - 64.0).abs() < 0.01);
}

#[test]
fn table_cell_right_tab_with_dot_leader_aligns_page_number() {
    // 目录项常放在表格单元格里：标题 + 右对齐（点前导）制表位 + 页码。
    // 页码应右对齐到制表位，标题与页码之间绘制点前导。
    let document = r#"<w:document xmlns:w="urn:w"><w:body>
      <w:tbl><w:tblPr><w:tblW w:w="5000" w:type="dxa"/><w:tblLayout w:type="fixed"/></w:tblPr>
        <w:tblGrid><w:gridCol w:w="5000"/></w:tblGrid>
        <w:tr><w:tc><w:tcPr><w:tcW w:w="5000" w:type="dxa"/><w:tcMar><w:left w:w="0"/><w:right w:w="0"/></w:tcMar></w:tcPr>
          <w:p><w:pPr><w:tabs><w:tab w:val="right" w:leader="dot" w:pos="4200"/></w:tabs></w:pPr><w:r><w:t>TITLE</w:t></w:r><w:r><w:tab/></w:r><w:r><w:t>9</w:t></w:r></w:p>
        </w:tc></w:tr>
      </w:tbl>
      <w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr>
    </w:body></w:document>"#;
    let bytes = docx_to_pdf(&zip_package(&[("word/document.xml", document.as_bytes())])).unwrap();
    let origins = pdf_text_origins(&bytes.bytes);
    // 版心左 = 72pt；制表位 4200twip=210pt。标题在左，页码右边缘应落在
    // 72+210=282pt 附近（若制表位被忽略，页码会紧贴标题，最右 x 远小于 282）。
    let max_x = origins.iter().map(|(x, _, _)| *x).fold(0.0f64, f64::max);
    let text: String = origins
        .iter()
        .map(|(_, _, g)| g.clone())
        .collect::<Vec<_>>()
        .join(" ");
    assert!(!origins.is_empty(), "单元格文本缺失");
    assert!(
        max_x > 270.0,
        "页码未右对齐到制表位：max_x={max_x} text={text}"
    );
}

#[test]
fn table_after_next_page_section_break_starts_on_new_page() {
    // 节的结束段（pPr 内 sectPr）之后紧跟一个表格：该表格属于下一节，
    // 必须落在新页上，而不是被渲染到上一节的页面上。
    let document = r#"<w:document xmlns:w="urn:w"><w:body>
      <w:p><w:pPr><w:sectPr><w:type w:val="nextPage"/><w:pgSz w:w="4000" w:h="3000"/><w:pgMar w:top="400" w:right="400" w:bottom="400" w:left="400"/></w:sectPr></w:pPr><w:r><w:t>COVER</w:t></w:r></w:p>
      <w:tbl><w:tblPr><w:tblW w:w="2000" w:type="dxa"/></w:tblPr><w:tblGrid><w:gridCol w:w="2000"/></w:tblGrid>
        <w:tr><w:tc><w:p><w:r><w:t>BODYTABLE</w:t></w:r></w:p></w:tc></w:tr>
      </w:tbl>
      <w:p><w:r><w:t>AFTER</w:t></w:r></w:p>
      <w:sectPr><w:type w:val="nextPage"/><w:pgSz w:w="4000" w:h="3000"/><w:pgMar w:top="400" w:right="400" w:bottom="400" w:left="400"/></w:sectPr>
    </w:body></w:document>"#;
    let bytes = zip_package(&[("word/document.xml", document.as_bytes())]);
    let pdf = docx_to_pdf(&bytes).unwrap();
    assert_eq!(pdf_page_count(&pdf.bytes), 2, "分节符后应另起一页");
    // 表格文字在第一页不应出现（应位于第二页）。
    let temp = std::env::temp_dir().join(format!("pure-o2p-secbreak-{}.pdf", std::process::id()));
    fs::write(&temp, &pdf.bytes).unwrap();
    let p2 = Command::new("pdftotext")
        .args(["-f", "2", "-l", "2"])
        .arg(&temp)
        .arg("-")
        .output()
        .unwrap();
    let p1 = Command::new("pdftotext")
        .args(["-f", "1", "-l", "1"])
        .arg(&temp)
        .arg("-")
        .output()
        .unwrap();
    fs::remove_file(temp).unwrap();
    let p2 = String::from_utf8_lossy(&p2.stdout);
    let p1 = String::from_utf8_lossy(&p1.stdout);
    assert!(p2.contains("BODYTABLE"), "表格应在新节所在页：p2={p2:?}");
    assert!(
        !p1.contains("BODYTABLE"),
        "表格不应留在上一节页面：p1={p1:?}"
    );
}

#[test]
fn line_does_not_start_with_closing_punctuation() {
    // 避头禁则：右引号/句读等收尾标点不得出现在行首。用多种页宽让标点频繁落在
    // 行边界，旧实现会把它换到下一行开头（某些宽度必然触发）。
    let text = "甲，".repeat(40);
    for width in [1200u32, 1400, 1600, 1800, 2000, 2200] {
        let document = format!(
            r#"<w:document xmlns:w="urn:w"><w:body>
              <w:p><w:r><w:rPr><w:sz w:val="22"/></w:rPr><w:t>{text}</w:t></w:r></w:p>
              <w:sectPr><w:pgSz w:w="{width}" w:h="12000"/><w:pgMar w:top="200" w:right="100" w:bottom="200" w:left="100"/></w:sectPr>
            </w:body></w:document>"#
        );
        let bytes =
            docx_to_pdf(&zip_package(&[("word/document.xml", document.as_bytes())])).unwrap();
        let temp = std::env::temp_dir().join(format!(
            "pure-o2p-kinsoku-{width}-{}.pdf",
            std::process::id()
        ));
        fs::write(&temp, &bytes.bytes).unwrap();
        let out = Command::new("pdftotext")
            .arg("-layout")
            .arg(&temp)
            .arg("-")
            .output()
            .unwrap();
        fs::remove_file(temp).unwrap();
        let text = String::from_utf8_lossy(&out.stdout);
        for line in text.lines() {
            let trimmed = line.trim_start();
            if let Some(first) = trimmed.chars().next() {
                assert!(
                    !"，。、；：！？）】》」』".contains(first),
                    "页宽 {width} 行首出现避头标点：{trimmed:?}"
                );
            }
        }
    }
}

#[test]
fn table_cell_paragraph_center_alignment_is_honored() {
    // 单元格段落 `w:jc="center"` 时必须居中，而不是左对齐。
    let document = r#"<w:document xmlns:w="urn:w"><w:body>
      <w:tbl><w:tblPr><w:tblW w:w="3000" w:type="dxa"/><w:tblLayout w:type="fixed"/></w:tblPr>
        <w:tblGrid><w:gridCol w:w="3000"/></w:tblGrid>
        <w:tr><w:tc><w:tcPr><w:tcW w:w="3000" w:type="dxa"/><w:tcMar><w:left w:w="0"/><w:right w:w="0"/></w:tcMar></w:tcPr>
          <w:p><w:pPr><w:jc w:val="center"/></w:pPr><w:r><w:t>中心</w:t></w:r></w:p>
        </w:tc></w:tr>
      </w:tbl>
      <w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr>
    </w:body></w:document>"#;
    let bytes = docx_to_pdf(&zip_package(&[("word/document.xml", document.as_bytes())])).unwrap();
    let origins = pdf_text_origins(&bytes.bytes);
    let x = origins
        .iter()
        .map(|(x, _, _)| *x)
        .fold(f64::INFINITY, f64::min);
    // 表格 3000twip=150pt，左=72pt；两字居中起点约 72 + (150-2*~10.5)/2 ≈ 136pt。
    assert!(x > 120.0, "单元格文字未居中：x={x}（左对齐应为 72 左右）");
}

#[test]
fn row_taller_than_page_splits_instead_of_overflowing() {
    // 一个内容高度超过整页、且没有 `cantSplit`/固定行高的表格行，Word 会跨页拆行，
    // 不能让内容画到正文底边之外（否则一页塞进过多内容，页数偏少）。
    let mut paragraphs = String::new();
    for index in 0..40 {
        paragraphs.push_str(&format!("<w:p><w:r><w:t>LINE{index:02}</w:t></w:r></w:p>"));
    }
    let document = format!(
        r#"<w:document xmlns:w="urn:w"><w:body><w:tbl><w:tblGrid><w:gridCol w:w="4000"/></w:tblGrid>
          <w:tr><w:tc>{paragraphs}</w:tc></w:tr>
        </w:tbl>
        <w:sectPr><w:pgSz w:w="4000" w:h="4000"/><w:pgMar w:top="400" w:right="400" w:bottom="400" w:left="400"/></w:sectPr>
        </w:body></w:document>"#
    );
    let bytes = zip_package(&[("word/document.xml", document.as_bytes())]);
    let pdf = docx_to_pdf(&bytes).unwrap();
    // 版心高约 160pt，单行约 14.2pt，40 行需要多页。
    assert!(pdf_page_count(&pdf.bytes) >= 3, "超页行必须跨页拆分");
    // 正文底边 = 页高 - 下边距 = 200 - 20 = 180pt。
    let max_y = pdf_text_origins(&pdf.bytes)
        .iter()
        .map(|(_, y, _)| *y)
        .fold(0.0, f64::max);
    assert!(max_y < 180.0, "表格内容溢出正文底边：max_y={max_y}");
}

#[test]
fn before_lines_spacing_is_independent_of_paragraph_line_height() {
    // `w:beforeLines` 的“一行”是与字号/行距无关的固定单位（240twip = 12pt）。
    // 把 beforeLines 从 100（1 行）增到 200（2 行），下一段文字起点应右移 12pt，
    // 且这一增量不随该段 `w:line` 的行距倍数变化（旧实现乘段落行高会随 3 倍行距
    // 放大到 3 倍）。
    let render_b = |line_twips: &str, before_lines: &str| {
        let document = format!(
            r#"<w:document xmlns:w="urn:w"><w:body>
              <w:p><w:r><w:t>AAA</w:t></w:r></w:p>
              <w:p><w:pPr><w:spacing w:beforeLines="{before_lines}" w:line="{line_twips}" w:lineRule="auto"/></w:pPr><w:r><w:rPr><w:sz w:val="48"/></w:rPr><w:t>BBB</w:t></w:r></w:p>
              <w:p><w:r><w:t>CCC</w:t></w:r></w:p>
              <w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr>
            </w:body></w:document>"#
        );
        let bytes =
            docx_to_pdf(&zip_package(&[("word/document.xml", document.as_bytes())])).unwrap();
        pdf_text_origins(&bytes.bytes)[1].1
    };
    // 24pt 字号下旧实现（×段落行高）增量约 25pt，固定单位应为 12pt。
    for line in ["240", "720"] {
        let delta = render_b(line, "200") - render_b(line, "100");
        assert!(
            (delta - 12.0).abs() < 1.0,
            "line={line} beforeLines 每行应为 12pt，实际增量 {delta}"
        );
    }
}

#[test]
fn heading_style_with_disabled_numbering_resets_inherited_indent() {
    // 段落的样式链里带 `w:numPr`（`numId=0` 表示取消编号）时，编号级别的
    // `w:ind` 覆盖基础样式的左缩进。`numId=0` 即「无列表」，左缩进应为 0，
    // 不能继承基础样式 Normal 的 1701 twip（85pt）缩进。
    let doc = br#"<w:document xmlns:w="urn:w"><w:body>
      <w:p><w:pPr><w:pStyle w:val="H2"/></w:pPr><w:r><w:t>HEAD</w:t></w:r></w:p>
      <w:p><w:pPr><w:pStyle w:val="Body"/></w:pPr><w:r><w:t>BODY</w:t></w:r></w:p>
      <w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="720"/></w:sectPr>
    </w:body></w:document>"#;
    let styles = br#"<w:styles xmlns:w="urn:w">
      <w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="DejaVu Sans" w:eastAsia="DejaVu Sans"/><w:sz w:val="24"/></w:rPr></w:rPrDefault></w:docDefaults>
      <w:style w:type="paragraph" w:default="1" w:styleId="Body"><w:name w:val="Normal"/><w:pPr><w:ind w:left="1701"/></w:pPr></w:style>
      <w:style w:type="paragraph" w:styleId="H2Base"><w:name w:val="heading 2"/><w:basedOn w:val="Body"/><w:pPr><w:numPr><w:ilvl w:val="1"/><w:numId w:val="3"/></w:numPr></w:pPr></w:style>
      <w:style w:type="paragraph" w:styleId="H2"><w:name w:val="Title2 No Number"/><w:basedOn w:val="H2Base"/><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="0"/></w:numPr></w:pPr></w:style>
    </w:styles>"#;
    let numbering = br#"<w:numbering xmlns:w="urn:w">
      <w:abstractNum w:abstractNumId="12"><w:multiLevelType w:val="multilevel"/>
        <w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1"/><w:ind w:left="0" w:firstLine="0"/></w:lvl>
        <w:lvl w:ilvl="1"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%2"/><w:ind w:left="0" w:firstLine="0"/></w:lvl>
      </w:abstractNum>
      <w:num w:numId="3"><w:abstractNumId w:val="12"/></w:num>
    </w:numbering>"#;
    let bytes = zip_package(&[
        ("word/document.xml", doc),
        ("word/styles.xml", styles),
        ("word/numbering.xml", numbering),
    ]);
    let pdf = docx_to_pdf(&bytes).unwrap();
    let xs: Vec<f64> = pdf_text_origins(&pdf.bytes)
        .iter()
        .map(|(x, _, _)| *x)
        .collect();
    let head_x = xs.iter().cloned().fold(f64::INFINITY, f64::min);
    let body_x = xs.iter().cloned().fold(0.0, f64::max);
    // 左边距 36pt；标题应为 36pt（无缩进），正文应为 36+85=121pt。
    assert!(
        (head_x - 36.0).abs() < 1.0,
        "标题应无缩进：x={head_x}，全部 x={xs:?}"
    );
    assert!(
        (body_x - 121.0).abs() < 2.0,
        "正文应有 85pt 缩进：x={body_x}"
    );
}

#[test]
fn page_break_only_paragraph_does_not_advance_the_new_page() {
    // 单独承载 `<w:br w:type="page"/>` 的空段落不应在下一页起点再占一行，
    // 也不要带上段后距；否则每处硬分页都会把内容整体下推约一行。
    let reference = r#"<w:document xmlns:w="urn:w"><w:body>
      <w:p><w:r><w:t>PAGE1</w:t><w:br w:type="page"/></w:r></w:p>
      <w:p><w:pPr><w:spacing w:before="360" w:after="0"/></w:pPr><w:r><w:t>TARGET</w:t></w:r></w:p>
      <w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr>
    </w:body></w:document>"#;
    let with_break_paragraph = r#"<w:document xmlns:w="urn:w"><w:body>
      <w:p><w:r><w:t>PAGE1</w:t></w:r></w:p>
      <w:p><w:pPr><w:spacing w:before="0" w:after="200" w:line="240" w:lineRule="auto"/></w:pPr><w:r><w:br w:type="page"/></w:r></w:p>
      <w:p><w:pPr><w:spacing w:before="360" w:after="0"/></w:pPr><w:r><w:t>TARGET</w:t></w:r></w:p>
      <w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr>
    </w:body></w:document>"#;
    let render = |body: &str| {
        let bytes = zip_package(&[("word/document.xml", body.as_bytes())]);
        let pdf = docx_to_pdf(&bytes).unwrap();
        let target = pdf_text_origins(&pdf.bytes)
            .into_iter()
            .find(|(_, _, glyphs)| {
                glyphs.as_bytes().chunks_exact(4).count() == "TARGET".chars().count()
            })
            .map(|(_, y, _)| y)
            .expect("TARGET 文本缺失");
        (pdf_page_count(&pdf.bytes), target)
    };
    let (reference_pages, reference_y) = render(reference);
    let (broken_pages, broken_y) = render(with_break_paragraph);
    assert_eq!(reference_pages, 2);
    assert_eq!(broken_pages, 2);
    assert!(
        (reference_y - broken_y).abs() < 0.5,
        "硬分页后新页首行被下推：reference={reference_y} break={broken_y}"
    );
}

#[test]
fn auto_table_uses_grid_width_and_honors_table_indent() {
    // `w:tblW type="auto"` 的表格宽度取网格自然宽（不拉伸到版心），
    // 并按 `w:tblInd` 从左边距右移。
    let document = r#"<w:document xmlns:w="urn:w"><w:body>
      <w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/><w:tblInd w:w="783" w:type="dxa"/><w:tblLayout w:type="fixed"/></w:tblPr>
        <w:tblGrid><w:gridCol w:w="939"/><w:gridCol w:w="670"/><w:gridCol w:w="678"/></w:tblGrid>
        <w:tr><w:tc><w:p><w:r><w:t>AA</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>BB</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>CC</w:t></w:r></w:p></w:tc></w:tr>
      </w:tbl>
      <w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="680" w:bottom="1440" w:left="680"/></w:sectPr>
    </w:body></w:document>"#;
    let bytes = zip_package(&[("word/document.xml", document.as_bytes())]);
    let pdf = docx_to_pdf(&bytes).unwrap();
    let origins = pdf_text_origins(&pdf.bytes);
    let first_x = origins
        .iter()
        .map(|(x, _, _)| *x)
        .fold(f64::INFINITY, f64::min);
    // 左边距 34pt + tblInd 39.15pt + 单元格内边距。
    assert!(
        (first_x - (34.0 + 39.15)).abs() < 6.0,
        "表格起始 x={first_x}"
    );
    // 最右侧列的文字必须落在「左边距+39.15+网格宽(114.35)」附近，而不是撑满版心。
    let expected_right = 34.0 + 39.15 + (939.0 + 670.0 + 678.0) / 20.0;
    let last_x = origins.iter().map(|(x, _, _)| *x).fold(0.0, f64::max);
    assert!(
        last_x < expected_right,
        "表格被拉伸到版心：last_x={last_x} expected<{expected_right}"
    );
}

#[test]
fn table_page_break_resets_cursor_and_renders_each_body_row_once() {
    let row = |text: &str, header: bool| {
        format!(
            r#"<w:tr><w:trPr>{}</w:trPr><w:tc><w:p><w:r><w:t>{text}</w:t></w:r></w:p></w:tc></w:tr>"#,
            if header { "<w:tblHeader/>" } else { "" }
        )
    };
    let rows = (0..12).map(|_| row("Body", false)).collect::<String>();
    let document = format!(
        r#"<w:document xmlns:w="urn:w"><w:body><w:tbl><w:tblGrid><w:gridCol w:w="2400"/></w:tblGrid>{}{rows}</w:tbl><w:sectPr><w:pgSz w:w="4000" w:h="3200"/><w:pgMar w:top="400" w:bottom="400" w:left="400" w:right="400"/></w:sectPr></w:body></w:document>"#,
        row("Header", true)
    );
    let bytes = zip_package(&[("word/document.xml", document.as_bytes())]);
    let output = docx_to_pdf(&bytes).unwrap();
    // 单行 11pt 行盒约 14.2pt；版心高 120pt 放得下 8 行，13 行需要 2 页。
    assert_eq!(pdf_page_count(&output.bytes), 2);
    let origins = pdf_text_origins(&output.bytes);
    assert_eq!(origins.len(), 14, "12 个正文行和每页一个表头");
    assert!(
        origins.iter().all(|(_, y, _)| *y >= 20.0 && *y < 140.0),
        "换页后文字必须留在正文区域"
    );
}

#[test]
fn real_notice_preserves_fonts_color_footer_and_two_page_layout() {
    let Some(path) = repo_document("关于组织全体员工集体用餐的通知.docx") else {
        return;
    };
    let bytes = fs::read(path).unwrap();
    let parsed = docx_to_flow(Cursor::new(&bytes)).unwrap();
    let imprint = parsed
        .paragraphs
        .iter()
        .find(|p| p.text.contains('\t'))
        .unwrap();
    assert_eq!(imprint.tab_stops[0].position, 426.4);
    assert_eq!(imprint.tab_stops[0].alignment, TabAlignment::Right);
    assert_eq!(parsed.paragraphs[2].runs[0].color.unwrap().r, 192);
    assert_eq!(
        parsed.paragraphs[1].runs[0].font_family.as_deref(),
        Some("黑体")
    );
    assert_eq!(
        parsed.paragraphs[2].runs[0].font_family.as_deref(),
        Some("方正小标宋简体")
    );
    let footer = parsed.footer.unwrap();
    assert_eq!(footer.paragraphs[0].alignment, ParagraphAlignment::Right);
    assert!(footer.paragraphs[0].runs[1].page_field);
    assert_eq!(
        footer.even.unwrap().paragraphs[0].alignment,
        ParagraphAlignment::Left
    );
    let output = docx_to_pdf(&bytes).unwrap();
    assert_eq!(pdf_page_count(&output.bytes), 2);
    let pdf = String::from_utf8_lossy(&output.bytes);
    assert!(pdf.contains("0.7529411764705882 0 0 rg"));
    let origins = pdf_text_origins(&output.bytes);
    assert!(
        origins
            .iter()
            .any(|(x, y, _)| (*x - 79.35).abs() < 0.01 && (*y - 458.735).abs() < 0.01),
        "正文称呼应位于首个行框基线上"
    );
}

#[test]
fn docx_tabs_inherit_override_clear_and_keep_inline_controls() {
    let document = br#"<w:document xmlns:w="urn:w"><w:body><w:p><w:pPr><w:pStyle w:val="Child"/><w:tabs><w:tab w:val="clear" w:pos="720"/><w:tab w:val="right" w:pos="2880"/></w:tabs></w:pPr><w:r><w:t>A</w:t><w:tab/><w:t>B</w:t></w:r><w:r><w:rPr><w:b/></w:rPr><w:tab/><w:t>C</w:t></w:r></w:p></w:body></w:document>"#;
    let styles = br#"<w:styles xmlns:w="urn:w"><w:style w:styleId="Base"><w:pPr><w:tabs><w:tab w:val="left" w:pos="720"/><w:tab w:val="center" w:pos="1440"/></w:tabs></w:pPr></w:style><w:style w:styleId="Child"><w:basedOn w:val="Base"/><w:pPr><w:tabs><w:tab w:val="left" w:pos="2880"/></w:tabs></w:pPr></w:style></w:styles>"#;
    for (settings, expected) in [
        ("<w:defaultTabStop w:val=\"960\"/>", 48.0),
        ("", 36.0),
        ("<w:defaultTabStop w:val=\"0\"/>", 36.0),
    ] {
        let settings = format!("<w:settings xmlns:w=\"urn:w\">{settings}</w:settings>");
        let bytes = zip_package(&[
            ("word/document.xml", document),
            ("word/styles.xml", styles),
            ("word/settings.xml", settings.as_bytes()),
        ]);
        let parsed = docx_to_flow(Cursor::new(bytes)).unwrap();
        let p = &parsed.paragraphs[0];
        assert_eq!(p.text, "A\tB\tC");
        assert_eq!(p.runs[0].text, "A\tB");
        assert_eq!(p.runs[1].text, "\tC");
        assert_eq!(p.runs[1].bold, Some(true));
        assert_eq!(p.default_tab_stop, expected);
        assert_eq!(
            p.tab_stops
                .iter()
                .map(|t| (t.position, t.alignment))
                .collect::<Vec<_>>(),
            vec![(72.0, TabAlignment::Center), (144.0, TabAlignment::Right)]
        );
    }
}

#[test]
fn docx_tab_pdf_positions_follow_stops_across_style_boundaries() {
    let font_path = pure_o2p::system_font_dirs()
        .into_iter()
        .flat_map(|dir| {
            [
                dir.join("truetype/dejavu/DejaVuSans.ttf"),
                dir.join("Supplemental/Arial.ttf"),
                dir.join("arial.ttf"),
            ]
        })
        .find(|path| path.is_file())
        .expect("tab layout regression requires DejaVu Sans or Arial");
    let options = Options {
        font_dirs: vec![font_path.clone()],
        ..Options::default()
    };
    for (alignment, factor) in [("left", 0.0), ("center", 0.5), ("right", 1.0)] {
        let document = format!(
            r#"<w:document xmlns:w="urn:w"><w:body><w:p><w:pPr><w:ind w:left="240"/><w:tabs><w:tab w:val="{alignment}" w:pos="3600"/></w:tabs></w:pPr><w:r><w:t>A</w:t><w:tab/><w:t>12</w:t></w:r><w:r><w:rPr><w:b/><w:sz w:val="32"/></w:rPr><w:t>34</w:t></w:r></w:p></w:body></w:document>"#
        );
        let bytes = docx_with_styles(document.as_bytes(), br#"<w:styles xmlns:w="urn:w"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="DejaVu Sans"/><w:sz w:val="24"/></w:rPr></w:rPrDefault></w:docDefaults></w:styles>"#);
        let pdf = docx_to_pdf_with_options(&bytes, &options).unwrap();
        let origins = pdf_text_origins(&pdf.bytes);
        assert_eq!(
            origins.len(),
            3,
            "tab must split the original run without becoming a glyph"
        );
        let font = fs::read(&font_path).unwrap();
        let mut registry = FontRegistry::new();
        let id = registry.register_font("DejaVu Sans", font).unwrap();
        let units = f64::from(registry.metrics(id).unwrap().units_per_em);
        let width = |text: &str, size: f64| {
            registry
                .shape(text, Some(id), TextDirection::LeftToRight)
                .unwrap()
                .glyphs
                .iter()
                .map(|g| f64::from(g.x_advance) * size / units)
                .sum::<f64>()
        };
        let trailing_width = width("12", 12.0) + width("34", 16.0);
        // The tab coordinate is relative to the text margin, not the paragraph indent.
        assert!(
            (origins[1].0 + trailing_width * factor - (origins[0].0 - 12.0 + 180.0)).abs() < 0.01
        );
        assert!((origins[2].0 - origins[1].0 - width("12", 12.0)).abs() < 0.01);
        assert_eq!(origins[0].1, origins[2].1);
    }
}

#[test]
fn default_tab_recomputes_after_wrapping_to_a_new_line() {
    let bytes = zip_package(&[("word/document.xml", br#"<w:document xmlns:w="urn:w"><w:body><w:p><w:r><w:t>A</w:t><w:tab/><w:t>B</w:t><w:tab/><w:t>C</w:t></w:r></w:p><w:sectPr><w:pgSz w:w="2400" w:h="5000"/><w:pgMar w:left="400" w:right="400" w:top="400" w:bottom="400"/></w:sectPr></w:body></w:document>"#), ("word/settings.xml", br#"<w:settings xmlns:w="urn:w"><w:defaultTabStop w:val="960"/></w:settings>"#)]);
    let pdf = docx_to_pdf(&bytes).unwrap();
    let origins = pdf_text_origins(&pdf.bytes);
    assert_eq!(origins.len(), 3);
    assert!((origins[0].0 - 20.0).abs() < 0.01);
    assert!((origins[1].0 - 68.0).abs() < 0.01);
    assert!((origins[2].0 - 68.0).abs() < 0.01);
    assert!(origins[2].1 > origins[1].1);
    assert_eq!(pdf_page_count(&pdf.bytes), 1);
}

#[test]
fn docx_run_inheritance_and_explicit_resets_reach_pdf() {
    let bytes = docx_with_styles(br#"<w:document xmlns:w="urn:w"><w:body><w:p><w:pPr><w:pStyle w:val="Title"/></w:pPr><w:r><w:t>Red</w:t></w:r><w:r><w:rPr><w:b w:val="0"/><w:color w:val="auto"/><w:sz w:val="20"/><w:rFonts w:ascii="DejaVu Sans"/></w:rPr><w:t>Plain</w:t></w:r></w:p></w:body></w:document>"#,
        br#"<w:styles xmlns:w="urn:w"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="DejaVu Sans"/></w:rPr></w:rPrDefault></w:docDefaults><w:style w:styleId="Base"><w:rPr><w:b/><w:color w:val="C00000"/><w:sz w:val="36"/></w:rPr></w:style><w:style w:styleId="Title"><w:basedOn w:val="Base"/></w:style></w:styles>"#);
    let parsed = docx_to_flow(Cursor::new(&bytes)).unwrap();
    let runs = &parsed.paragraphs[0].runs;
    assert_eq!(runs[0].bold, Some(true));
    assert_eq!(runs[0].font_family.as_deref(), Some("DejaVu Sans"));
    assert_eq!(runs[0].color.unwrap().r, 192);
    assert_eq!(runs[1].bold, Some(false));
    assert_eq!(runs[1].font_size, Some(10.0));
    let output = docx_to_pdf(&bytes).unwrap();
    let pdf = String::from_utf8_lossy(&output.bytes);
    assert!(pdf.contains("0.7529411764705882 0 0 rg"));
    assert!(pdf.contains("18 Tf 2 Tr"));
    assert!(pdf.contains("10 Tf 1 0 0 -1"));
    assert!(pdf.contains("0 0 0 rg"));
}

#[test]
fn parses_docx_runs_styles_table_image_fields_and_page_setup() {
    let bytes = docx_package();
    let parsed = docx_to_flow(Cursor::new(bytes.clone())).unwrap();

    assert_eq!(parsed.page_size, (595.0, 842.0));
    assert_eq!(parsed.paragraphs[0].text, "Hello 世界");
    assert_eq!(parsed.paragraphs[0].runs[0].bold, Some(true));
    assert_eq!(parsed.paragraphs[0].runs[0].font_size, Some(18.0));
    assert_eq!(parsed.paragraphs[0].runs[1].font_size, Some(18.0));
    assert_eq!(parsed.tables, 1);
    assert_eq!(parsed.table_rows, vec![1]);
    assert_eq!(parsed.table_details[0].rows[0].cells[0].text, "Cell");
    assert_eq!(parsed.images, 1);
    assert!(parsed.fields.iter().any(|field| field == "PAGE"));
    assert!(parsed
        .warnings
        .iter()
        .any(|warning| warning.message.contains("image")));
}

#[test]
fn table_level_cell_margins_are_preserved_as_default_cell_margins() {
    let document = br#"<w:document xmlns:w="urn:w"><w:body>
      <w:tbl><w:tblPr><w:tblCellMar><w:top w:w="120"/><w:right w:w="240"/><w:bottom w:w="120"/><w:left w:w="360"/></w:tblCellMar></w:tblPr>
        <w:tblGrid><w:gridCol w:w="2400"/></w:tblGrid><w:tr><w:tc><w:p><w:r><w:t>cell</w:t></w:r></w:p></w:tc></w:tr>
      </w:tbl><w:sectPr><w:pgSz w:w="4000" w:h="5000"/></w:sectPr>
    </w:body></w:document>"#;
    let flow = docx_to_flow(Cursor::new(zip_package(&[("word/document.xml", document)]))).unwrap();
    let margins = flow.table_details[0].cell_margins;
    assert_eq!(margins.left, 18.0);
    assert_eq!(margins.right, 12.0);
    assert_eq!(margins.top, 6.0);
    assert_eq!(margins.bottom, 6.0);
}

#[test]
fn renders_drawingml_jpeg_with_inline_extent_and_anchor_position() {
    let bytes = drawingml_image_docx(false);
    let parsed = docx_to_flow(Cursor::new(bytes.clone())).unwrap();
    assert_eq!(parsed.images, 2);
    assert!(!parsed
        .warnings
        .iter()
        .any(|warning| warning.message.contains("unsupported image object")));

    let result = docx_to_pdf(&bytes).unwrap();
    let pdf = String::from_utf8_lossy(&result.bytes);
    assert!(
        pdf.contains("72 0 0 -36"),
        "inline extent was not used: {pdf}"
    );
    assert!(
        pdf.contains("36 0 0 -23.622"),
        "anchor extent was not used: {pdf}"
    );
    assert!(pdf.contains("/Im1 Do") && pdf.contains("/Im2 Do"));
    assert!(result
        .bytes
        .windows(JPEG_FIXTURE.len())
        .any(|window| { window == JPEG_FIXTURE }));
}

#[test]
fn warns_for_undecodable_image_and_complex_drawingml_shapes() {
    // PNG is supported now; this fixture's bytes are not a real PNG, so the
    // backend reports the undecodable image by content type.
    let png = docx_to_pdf(&drawingml_image_docx(true)).unwrap();
    assert!(png
        .warnings
        .iter()
        .any(|warning| warning.message.contains("image/png")));

    let shape = docx_to_flow(Cursor::new(drawingml_shape_docx())).unwrap();
    assert!(shape
        .warnings
        .iter()
        .any(|warning| warning.message.contains("complex shape")));
}

#[test]
fn parses_and_renders_docx_numbering_with_levels_restarts_formats_and_cjk_text() {
    if built_in_font("simfang.ttf").is_none() {
        return;
    }
    let parsed = docx_to_flow(Cursor::new(numbering_fixture_docx())).unwrap();

    assert_eq!(parsed.paragraphs[0].text, "一级正文");
    assert_eq!(parsed.paragraphs[0].list_label.as_deref(), Some("1."));
    assert_eq!(parsed.paragraphs[1].list_label.as_deref(), Some("2."));
    assert_eq!(parsed.paragraphs[2].list_label.as_deref(), Some("a."));
    assert_eq!(parsed.paragraphs[3].list_label.as_deref(), Some("1."));
    assert_eq!(parsed.paragraphs[4].list_label.as_deref(), Some("•"));
    assert_eq!(parsed.paragraphs[5].list_label.as_deref(), Some("i."));
    assert_eq!(parsed.paragraphs[2].list_level, 1);
    assert_eq!(parsed.paragraphs[2].hanging_indent, 18.0);

    let result = docx_to_pdf(&numbering_fixture_docx()).unwrap();
    assert_unicode_mapping(&result.bytes, "0031");
    assert_unicode_mapping(&result.bytes, "0061");
    assert_unicode_mapping(&result.bytes, "2022");
    assert_unicode_mapping(&result.bytes, "0069");
    assert_unicode_mapping(&result.bytes, "4E00");
    assert_unicode_mapping(&result.bytes, "91CD");
}

#[test]
fn keeps_numbered_chinese_text_complete_when_list_wraps_and_pages() {
    if built_in_font("simfang.ttf").is_none() {
        return;
    }
    let body = "正文内容".repeat(180);
    let bytes = numbered_long_docx(&body);
    let parsed = docx_to_flow(Cursor::new(bytes.clone())).unwrap();
    assert_eq!(parsed.paragraphs[0].text, body);
    assert_eq!(parsed.paragraphs[0].list_label.as_deref(), Some("1."));

    let result = docx_to_pdf(&bytes).unwrap();
    assert!(pdf_page_count(&result.bytes) > 1);
    assert_unicode_mapping(&result.bytes, "0031");
    assert_unicode_mapping(&result.bytes, "6B63");
    assert_unicode_mapping(&result.bytes, "6587");
    assert_unicode_mapping(&result.bytes, "5185");
    assert_unicode_mapping(&result.bytes, "5BB9");
}

#[test]
fn parses_odt_style_inheritance_and_cjk_text() {
    let parsed = odt_to_flow(Cursor::new(odt_package())).unwrap();

    assert_eq!(parsed.page_size, (612.0, 792.0));
    assert_eq!(parsed.paragraphs[0].text, "你好，世界");
    assert_eq!(parsed.paragraphs[0].runs[0].font_size, Some(16.0));
    assert!(parsed.warnings.is_empty());
}

#[test]
fn parses_complete_odt_flow_fixture() {
    let parsed = odt_to_flow(Cursor::new(odt_complete_fixture())).unwrap();

    assert!((parsed.page_size.0 - 21.0 * 72.0 / 2.54).abs() < 1e-9);
    assert!((parsed.page_size.1 - 29.7 * 72.0 / 2.54).abs() < 1e-9);
    assert!((parsed.margins.0 - 72.0 / 2.54).abs() < 1e-9);
    assert_eq!(parsed.margins.0, parsed.margins.1);
    assert_eq!(parsed.sections[0].layout.columns.len(), 2);
    assert_eq!(parsed.paragraphs[0].alignment, ParagraphAlignment::Center);
    assert!((parsed.paragraphs[0].left_indent - 0.5 * 72.0 / 2.54).abs() < 1e-9);
    assert!((parsed.paragraphs[0].spacing_after - 0.2 * 72.0 / 2.54).abs() < 1e-9);
    assert_eq!(parsed.paragraphs[0].runs[0].bold, Some(true));
    assert_eq!(parsed.paragraphs[0].runs[0].italic, Some(true));
    assert_eq!(parsed.paragraphs[0].runs[0].underline, Some(true));
    assert_eq!(parsed.paragraphs[1].list_label.as_deref(), Some("1."));
    assert_eq!(parsed.tables, 1);
    assert_eq!(parsed.table_details[0].rows[0].cells[0].text, "单元格");
    assert_eq!(parsed.images, 1);
    assert_eq!(
        parsed.drawings[0].image.as_ref().unwrap().content_type,
        "image/png"
    );
    assert_eq!(parsed.header.as_ref().unwrap().text, "页眉");
    assert_eq!(parsed.footer.as_ref().unwrap().text, "页脚");
    assert_eq!(parsed.fields, vec!["PAGE".to_owned(), "DATE".to_owned()]);
    assert_eq!(parsed.footnotes.len(), 1);
    assert_eq!(parsed.endnotes.len(), 1);
    assert_eq!(parsed.table_rows, vec![1]);
    assert_eq!(parsed.table_has_text, vec![true]);
    assert!(!parsed.paragraphs[0].text.contains("脚注内容"));
    assert_eq!(parsed.footnotes[0].text, "脚注内容");
    assert_eq!(
        parsed.paragraphs[0]
            .runs
            .iter()
            .map(|run| run.text.as_str())
            .collect::<String>(),
        parsed.paragraphs[0].text
    );
}

#[test]
fn parses_odt_cross_part_styles_inline_whitespace_and_repeated_tables() {
    let content = br#"<office:document-content xmlns:office="urn:o" xmlns:text="urn:t" xmlns:style="urn:s" xmlns:fo="urn:fo" xmlns:table="urn:table">
      <office:automatic-styles>
        <style:style style:name="Auto" style:family="paragraph" style:parent-style-name="Base"><style:paragraph-properties fo:margin-left="25.4mm"/></style:style>
        <style:style style:name="Normal" style:family="text"><style:text-properties fo:font-weight="normal"/></style:style>
        <style:style style:name="Cycle" style:family="paragraph" style:parent-style-name="Cycle"/>
      </office:automatic-styles>
      <office:body><office:text>
        <text:h text:style-name="Auto">A<text:s text:c="2"/><text:span text:style-name="Normal">B<text:tab/>C<text:line-break/>D</text:span>E</text:h>
        <text:p text:style-name="Cycle"><text:page-number>3</text:page-number><text:page-count>9</text:page-count></text:p>
        <table:table><table:table-header-rows><table:table-row table:number-rows-repeated="2"><table:table-cell table:number-columns-repeated="2"><text:p>X</text:p><text:p>Y</text:p></table:table-cell></table:table-row></table:table-header-rows></table:table>
      </office:text></office:body></office:document-content>"#;
    let styles = br#"<office:document-styles xmlns:office="urn:o" xmlns:style="urn:s" xmlns:fo="urn:fo" xmlns:text="urn:t">
      <style:style style:name="Base" style:family="paragraph"><style:paragraph-properties fo:text-align="right"/><style:text-properties fo:font-weight="bold" fo:font-size="16pt"/></style:style>
      <style:page-layout style:name="unused"><style:page-layout-properties fo:page-width="1in"/></style:page-layout>
      <style:page-layout style:name="used"><style:page-layout-properties fo:page-width="8.5in" fo:page-height="11in" fo:margin="0.5in"><style:columns fo:column-count="2" fo:column-gap="12pt"/></style:page-layout-properties></style:page-layout>
      <style:master-page style:name="Standard" style:page-layout-name="used"><style:footer><text:p>Page <text:page-number>3</text:page-number></text:p></style:footer></style:master-page>
    </office:document-styles>"#;
    let parsed = odt_to_flow(Cursor::new(zip_package(&[
        ("content.xml", content),
        ("styles.xml", styles),
    ])))
    .unwrap();
    let paragraph = &parsed.paragraphs[0];
    assert_eq!(paragraph.text, "A  B\tC\nDE");
    assert_eq!(paragraph.alignment, ParagraphAlignment::Right);
    assert!((paragraph.left_indent - 72.0).abs() < 1e-9);
    assert!(paragraph.runs.iter().all(|run| run.font_size == Some(16.0)));
    assert_eq!(
        paragraph
            .runs
            .iter()
            .find(|run| run.text == "B")
            .unwrap()
            .bold,
        Some(false)
    );
    assert_eq!(paragraph.runs.last().unwrap().bold, Some(true));
    assert_eq!(parsed.fields, vec!["PAGE", "NUMPAGES"]);
    assert_eq!(parsed.paragraphs[1].fields[0].cached, "3");
    assert_eq!(parsed.page_size, (612.0, 792.0));
    assert_eq!(parsed.margins, (36.0, 36.0));
    assert_eq!(parsed.sections[0].layout.columns.len(), 2);
    assert_eq!(parsed.sections[0].layout.columns[0].space, 12.0);
    assert_eq!(parsed.footer.as_ref().unwrap().text, "Page ");
    assert!(parsed.footer.as_ref().unwrap().page_field);
    assert_eq!(parsed.table_rows, vec![2]);
    assert!(parsed.table_details[0].rows[0].header);
    assert_eq!(parsed.table_details[0].rows[0].cells.len(), 2);
    assert_eq!(parsed.table_details[0].rows[0].cells[0].text, "X\nY");
}

#[test]
fn converts_docx_to_pdf_with_page_geometry_and_structured_warnings() {
    let result = convert(Request {
        input: Box::new(Cursor::new(docx_package())),
        format: Format::Docx,
        options: Options::default(),
    })
    .unwrap();

    assert_eq!(result.content_type, "application/pdf");
    assert!(result.bytes.starts_with(b"%PDF-1.7"));
    assert!(result
        .bytes
        .windows(b"/MediaBox [0 0 595 842]".len())
        .any(|window| window == b"/MediaBox [0 0 595 842]"));
    assert!(result.bytes.windows(4).any(|window| window == b"h S\n"));
    assert!(result.bytes.windows(2).any(|window| window == b"BT"));
    assert!(result
        .warnings
        .iter()
        .any(|warning| warning.location.is_some()));
}

#[test]
fn lays_out_long_paragraph_across_multiple_pages_and_lines() {
    let text = "0123456789 ".repeat(180);
    let result = docx_to_pdf(&small_page_docx(&text, "")).unwrap();

    assert!(pdf_page_count(&result.bytes) > 1);
    assert!(pdf_text_blocks(&result.bytes).len() > 1);
}

#[test]
fn preserves_all_text_when_wrapping_and_paging() {
    let text = "alpha beta gamma delta epsilon ".repeat(90);
    let result = docx_to_pdf(&small_page_docx(&text, "")).unwrap();

    assert!(pdf_page_count(&result.bytes) > 1);
    let rendered = pdf_text_blocks(&result.bytes).join("");
    assert!(!rendered.is_empty());
    assert!(String::from_utf8_lossy(&result.bytes).contains("> <0061>"));
    assert!(result
        .bytes
        .windows(b"/ToUnicode".len())
        .any(|window| window == b"/ToUnicode"));
}

#[test]
fn preserves_table_cell_text_in_pdf_unicode_mapping() {
    let result = docx_to_pdf(&small_page_docx(
        "intro",
        "<w:tbl><w:tr><w:tc><w:p><w:r><w:t>row0</w:t></w:r></w:p></w:tc></w:tr><w:tr><w:tc><w:p><w:r><w:t>row1</w:t></w:r></w:p></w:tc></w:tr></w:tbl>",
    ))
    .unwrap();

    assert_unicode_mapping(&result.bytes, "0072");
    assert_unicode_mapping(&result.bytes, "0030");
    assert_unicode_mapping(&result.bytes, "0031");
}

#[test]
fn parses_table_grid_spans_merges_margins_borders_shading_and_alignment() {
    let parsed = docx_to_flow(Cursor::new(table_fixture_docx())).unwrap();
    let table = &parsed.table_details[0];

    assert_eq!(table.columns, vec![72.0, 108.0]);
    assert_eq!(table.rows.len(), 2);
    assert_eq!(table.rows[0].cells[0].grid_span, 2);
    assert_eq!(
        table.rows[1].cells[0].vertical_merge,
        Some("restart".into())
    );
    assert_eq!(table.rows[1].cells[1].margins.left, 6.0);
    assert_eq!(table.rows[1].cells[1].shading, Some("FFF2CC".into()));
    assert_eq!(table.rows[1].cells[1].vertical_alignment, "center");
    assert!(table.rows[1].cells[1].borders.bottom.is_some());
}

#[test]
fn renders_table_cells_with_text_background_border_and_without_duplicate_paragraph_text() {
    let bytes = table_fixture_docx();
    let result = docx_to_pdf(&bytes).unwrap();
    let pdf = String::from_utf8_lossy(&result.bytes);

    assert!(pdf.matches("rg\n").count() >= 1);
    assert!(pdf.matches("RG\n").count() >= 1);
    assert!(pdf.matches("h f\n").count() >= 1);
    assert!(pdf.matches("<0041>").count() == 1);
    assert!(pdf.matches("<0042>").count() == 1);
}

#[test]
fn preserves_chinese_text_in_flow_pdf_unicode_mapping_and_extraction() {
    if built_in_font("simfang.ttf").is_none() {
        return;
    }
    let original = "你好，世界";
    let result = docx_to_pdf(&small_page_docx(original, "")).unwrap();

    assert!(result
        .bytes
        .windows(b"<4F60>".len())
        .any(|window| window == b"<4F60>"));
    assert!(result
        .bytes
        .windows(b"<597D>".len())
        .any(|window| window == b"<597D>"));
    assert!(result
        .bytes
        .windows(b"<4E16>".len())
        .any(|window| window == b"<4E16>"));
    assert!(result
        .bytes
        .windows(b"<754C>".len())
        .any(|window| window == b"<754C>"));

    let path = std::env::temp_dir().join(format!("pure-o2p-flow-pdf-{}.pdf", std::process::id()));
    std::fs::write(&path, &result.bytes).unwrap();
    let extracted = Command::new("pdftotext")
        .arg(&path)
        .arg("-")
        .output()
        .unwrap();
    let _ = std::fs::remove_file(&path);

    assert!(extracted.status.success());
    let extracted_without_whitespace = String::from_utf8_lossy(&extracted.stdout)
        .chars()
        .filter(|character| !character.is_whitespace())
        .collect::<String>();
    assert!(
        extracted_without_whitespace.contains(original),
        "extracted: {:?}, stderr: {:?}",
        String::from_utf8_lossy(&extracted.stdout),
        String::from_utf8_lossy(&extracted.stderr)
    );
}

#[test]
fn uses_shaped_glyph_ids_for_mixed_latin_and_cjk_flow_text() {
    let built_in_cjk = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../fonts_cache/simfang.ttf");
    let Some(font_path) = [
        built_in_cjk.as_path(),
        Path::new("/usr/share/fonts/opentype/noto/NotoSans-Regular.ttf"),
    ]
    .iter()
    .copied()
    .find(|path| path.is_file()) else {
        eprintln!("skipping shaping test: no test font installed");
        return;
    };
    let bytes = fs::read(font_path).unwrap();
    let mut registry = FontRegistry::new();
    let font_id = registry.register_font("flow-default", bytes).unwrap();
    let text = "A你B好";
    let shaped = registry
        .shape(text, Some(font_id), TextDirection::LeftToRight)
        .unwrap();
    assert!(!shaped.glyphs.is_empty());
    assert!(shaped.glyphs.iter().any(|glyph| {
        glyph.glyph_id != text[glyph.cluster as usize..].chars().next().unwrap() as u32
    }));

    let result = docx_to_pdf(&small_page_docx(text, "")).unwrap();
    let text_blocks = pdf_text_blocks(&result.bytes);
    let expected = shaped
        .glyphs
        .iter()
        .map(|glyph| format!("{:04X}", glyph.glyph_id))
        .collect::<Vec<_>>();
    assert_eq!(text_blocks, expected);
    assert_ne!(text_blocks, vec!["0041", "4F60", "0042", "597D"]);
}

#[test]
fn does_not_add_table_row_height_when_cell_text_is_already_in_flow() {
    let bytes = small_page_docx(
        "intro",
        "<w:tbl><w:tr><w:tc><w:p><w:r><w:t>row0</w:t></w:r></w:p></w:tc></w:tr><w:tr><w:tc><w:p><w:r><w:t>row1</w:t></w:r></w:p></w:tc></w:tr></w:tbl>",
    );
    let parsed = docx_to_flow(Cursor::new(bytes.clone())).unwrap();
    assert_eq!(parsed.table_rows, vec![2]);
    assert_eq!(parsed.table_has_text, vec![true]);
    let result = docx_to_pdf(&bytes).unwrap();

    assert!(!result
        .bytes
        .windows(b"40 40 1 16 re h S".len())
        .any(|window| window == b"40 40 1 16 re h S"));
    assert_unicode_mapping(&result.bytes, "0072");
    assert_unicode_mapping(&result.bytes, "0030");
    assert_unicode_mapping(&result.bytes, "0031");
}

#[test]
fn does_not_add_placeholder_rows_for_empty_tables() {
    let result = docx_to_pdf(&small_page_docx(
        "",
        "<w:tbl><w:tr><w:tc/></w:tr><w:tr><w:tc/></w:tr></w:tbl>",
    ))
    .unwrap();

    assert!(!result
        .bytes
        .windows(b"40 40 1 16 re h S".len())
        .any(|window| window == b"40 40 1 16 re h S"));
}

#[test]
fn preserves_nested_docx_and_odt_text_nodes() {
    let docx = small_page_docx(
        "outer",
        "<w:sdt><w:sdtContent><w:p><w:r><w:t>nested-a</w:t></w:r><w:proofErr><w:r><w:t>nested-b</w:t></w:r></w:proofErr></w:p></w:sdtContent></w:sdt>",
    );
    let parsed = docx_to_flow(Cursor::new(docx)).unwrap();
    let text = parsed
        .paragraphs
        .iter()
        .map(|paragraph| paragraph.text.as_str())
        .collect::<String>();
    assert!(text.contains("nested-anested-b"));

    let parsed = odt_to_flow(Cursor::new(odt_with_nested_text())).unwrap();
    assert_eq!(parsed.paragraphs[0].text, "firstsecond");
}

#[test]
fn lays_out_table_rows_and_image_placeholder_across_pages() {
    let result = docx_to_pdf(&small_page_docx(
        "intro",
        &format!(
            "<w:tbl>{}</w:tbl><w:drawing><w:blip r:embed=\"rId1\"/></w:drawing>",
            (0..18)
                .map(|index| format!(
                    "<w:tr><w:tc><w:p><w:r><w:t>row{index}</w:t></w:r></w:p></w:tc></w:tr>"
                ))
                .collect::<String>()
        ),
    ))
    .unwrap();

    assert!(pdf_page_count(&result.bytes) > 1);
    assert!(result
        .bytes
        .windows(b"re h S".len())
        .any(|window| window == b"re h S"));
    assert!(result
        .bytes
        .windows(b"48 48 re h S".len())
        .any(|window| { window == b"48 48 re h S" }));
}

#[test]
fn parses_and_merges_docx_paragraph_layout_properties() {
    let styles = br#"<w:styles xmlns:w="urn:w"><w:style w:styleId="Normal"><w:pPr><w:jc w:val="left"/><w:ind w:right="240"/><w:spacing w:after="80"/></w:pPr></w:style><w:style w:styleId="Title"><w:basedOn w:val="Normal"/><w:pPr><w:jc w:val="center"/><w:ind w:left="720"/><w:spacing w:before="240" w:line="480"/></w:pPr></w:style></w:styles>"#;
    let document = br#"<w:document xmlns:w="urn:w"><w:body><w:p><w:pPr><w:pStyle w:val="Title"/><w:jc w:val="right"/><w:ind w:firstLine="360"/><w:spacing w:after="120"/></w:pPr><w:r><w:t>Title</w:t></w:r></w:p><w:p><w:pPr><w:jc w:val="start"/></w:pPr><w:r><w:t>start</w:t></w:r></w:p><w:p><w:pPr><w:jc w:val="end"/></w:pPr><w:r><w:t>end</w:t></w:r></w:p><w:p><w:pPr><w:jc w:val="both"/><w:ind w:hanging="200"/></w:pPr><w:r><w:t>both</w:t></w:r></w:p></w:body></w:document>"#;
    let parsed = docx_to_flow(Cursor::new(docx_with_styles(document, styles))).unwrap();

    let title = &parsed.paragraphs[0];
    assert_eq!(title.alignment, ParagraphAlignment::Right);
    assert_eq!(title.left_indent, 36.0);
    assert_eq!(title.right_indent, 12.0);
    assert_eq!(title.first_line_indent, 18.0);
    assert_eq!(title.hanging_indent, 0.0);
    assert_eq!(title.spacing_before, 12.0);
    assert_eq!(title.spacing_after, 6.0);
    assert_eq!(title.line_spacing, Some(2.0));
    assert_eq!(parsed.paragraphs[1].alignment, ParagraphAlignment::Start);
    assert_eq!(parsed.paragraphs[2].alignment, ParagraphAlignment::End);
    assert_eq!(parsed.paragraphs[3].alignment, ParagraphAlignment::Both);
    assert_eq!(parsed.paragraphs[3].hanging_indent, 10.0);
}

#[test]
fn centers_titles_and_leaves_justified_final_line_unstretched() {
    let body = r#"<w:p><w:pPr><w:jc w:val="center"/></w:pPr><w:r><w:t>Title</w:t></w:r></w:p><w:p><w:pPr><w:jc w:val="both"/></w:pPr><w:r><w:t>Body</w:t></w:r></w:p>"#;
    let result = docx_to_pdf(&layout_docx(body, 4800, 3600)).unwrap();
    let origins = pdf_text_origins(&result.bytes);

    assert!(
        origins[0].0 > 80.0 && origins[0].0 < 120.0,
        "title x: {}",
        origins[0].0
    );
    assert_eq!(origins[1].0, 40.0);
    assert!(!result
        .warnings
        .iter()
        .any(|warning| warning.message.contains("both") && warning.message.contains("left")));
}

#[test]
fn applies_first_line_indent_and_keeps_long_chinese_lines_inside_right_boundary() {
    let Some(font_path) = built_in_font("simfang.ttf") else {
        return;
    };
    let text = "通知事项".repeat(30);
    let body = format!(
        r#"<w:p><w:pPr><w:ind w:firstLine="720"/></w:pPr><w:r><w:t>{text}</w:t></w:r></w:p>"#
    );
    let result = docx_to_pdf(&layout_docx(&body, 4800, 7200)).unwrap();
    let origins = pdf_text_origins(&result.bytes);

    assert_eq!(origins[0].0, 76.0);
    assert_eq!(origins[1].0, 40.0);

    let mut registry = FontRegistry::new();
    let font_id = registry
        .register_font("flow-default", fs::read(&font_path).unwrap())
        .unwrap();    let units_per_em = f64::from(registry.metrics(font_id).unwrap().units_per_em);
    let shaped = registry
        .shape(&text, Some(font_id), TextDirection::LeftToRight)
        .unwrap();
    let advances = shaped
        .glyphs
        .iter()
        .map(|glyph| {
            (
                glyph.glyph_id,
                f64::from(glyph.x_advance) * 11.0 / units_per_em,
            )
        })
        .collect::<HashMap<_, _>>();

    for (x, _, glyphs) in origins {
        let width = glyphs
            .as_bytes()
            .chunks_exact(4)
            .map(|chunk| u32::from_str_radix(std::str::from_utf8(chunk).unwrap(), 16).unwrap())
            .map(|glyph_id| advances[&glyph_id])
            .sum::<f64>();
        assert!(
            x + width <= 200.01,
            "line ends at {}, beyond 200",
            x + width
        );
    }
}

#[test]
fn applies_paragraph_and_line_spacing_while_paging_long_paragraphs() {
    let text = "分页测试".repeat(50);
    let body = format!(
        r#"<w:p><w:pPr><w:spacing w:before="240" w:after="240" w:line="720" w:lineRule="exact"/></w:pPr><w:r><w:t>{text}</w:t></w:r></w:p>"#
    );
    let result = docx_to_pdf(&layout_docx(&body, 4800, 4320)).unwrap();
    let origins = pdf_text_origins(&result.bytes);

    assert!(pdf_page_count(&result.bytes) > 1);
    // The baseline lies inside the 36pt line box, after the 12pt before-spacing.
    assert_eq!(origins[0].1, 76.16);
    assert_eq!(origins[1].1 - origins[0].1, 36.0);
}

#[test]
fn renders_default_header_footer_borders_shading_and_page_margins_on_every_page() {
    let bytes = header_footer_and_paragraph_decoration_docx();
    let parsed = docx_to_flow(Cursor::new(bytes.clone())).unwrap();

    assert_eq!(
        parsed.header.as_ref().map(|value| value.text.as_str()),
        Some("机密公文")
    );
    assert_eq!(
        parsed.footer.as_ref().map(|value| value.text.as_str()),
        Some("第页")
    );
    assert!(parsed.footer.as_ref().is_some_and(|value| value.page_field));
    assert_eq!(parsed.margins.0, 72.0);
    assert_eq!(parsed.margins.1, 72.0);
    assert_eq!(parsed.header_distance, 18.0);
    assert_eq!(parsed.footer_distance, 18.0);
    assert_eq!(parsed.paragraphs[0].shading.as_deref(), Some("FFF2CC"));
    assert!(parsed.paragraphs[0].borders.bottom.is_some());

    let result = docx_to_pdf(&bytes).unwrap();
    assert_eq!(pdf_page_count(&result.bytes), 2);
    assert_eq!(
        String::from_utf8_lossy(&result.bytes)
            .matches("36 27.46 Tm")
            .count(),
        2
    );
    assert_eq!(
        String::from_utf8_lossy(&result.bytes)
            .matches("36 195.58 Tm")
            .count(),
        2
    );
    assert!(String::from_utf8_lossy(&result.bytes).contains(" rg\n"));
    assert!(String::from_utf8_lossy(&result.bytes).contains("h f\n"));
    assert!(String::from_utf8_lossy(&result.bytes).contains(" RG\n"));
}

#[test]
fn parses_body_and_paragraph_section_properties() {
    let parsed = docx_to_flow(Cursor::new(section_layout_docx())).unwrap();

    assert_eq!(parsed.sections.len(), 3);
    assert_eq!(parsed.sections[0].layout.page_size, (595.0, 842.0));
    assert_eq!(parsed.sections[0].layout.margins, (72.0, 54.0, 90.0, 36.0));
    assert_eq!(parsed.sections[0].layout.gutter, 18.0);
    assert!(parsed.sections[0].layout.mirror_margins);
    assert!(parsed.sections[0].layout.title_page);
    assert_eq!(parsed.sections[0].layout.page_num_start, Some(5));
    assert_eq!(parsed.sections[0].layout.page_num_fmt, "upperRoman");
    assert_eq!(parsed.sections[0].layout.columns.len(), 2);
    assert_eq!(parsed.sections[0].layout.columns[0].width, Some(180.0));
    assert_eq!(parsed.sections[0].layout.columns[1].space, 24.0);
    assert_eq!(
        parsed.sections[0]
            .layout
            .doc_grid
            .as_ref()
            .unwrap()
            .line_pitch,
        None
    );

    assert_eq!(
        parsed.sections[0].break_type,
        pure_o2p::flow::SectionBreak::NextPage
    );
    assert_eq!(
        parsed.sections[1].break_type,
        pure_o2p::flow::SectionBreak::Continuous
    );
    assert_eq!(
        parsed.sections[2].break_type,
        pure_o2p::flow::SectionBreak::NextPage
    );
}

#[test]
fn lays_out_sections_with_page_geometry_columns_and_real_page_numbers() {
    let bytes = section_layout_docx();
    let parsed = docx_to_flow(Cursor::new(bytes.clone())).unwrap();
    assert_eq!(parsed.sections[1].layout.page_size, (842.0, 595.0));
    assert_eq!(parsed.sections[1].layout.margins, (36.0, 36.0, 36.0, 108.0));
    assert_eq!(parsed.sections[1].layout.columns.len(), 2);

    let result = docx_to_pdf(&bytes).unwrap();
    let pdf = String::from_utf8_lossy(&result.bytes);
    assert!(pdf.matches("/MediaBox [0 0 595 842]").count() >= 1);
    assert!(pdf.matches("/MediaBox [0 0 842 595]").count() >= 1);
    assert!(pdf_page_count(&result.bytes) >= 3);

    let origins = pdf_text_origins(&result.bytes);
    assert!(
        origins.iter().any(|(x, _, _)| *x > 200.0),
        "second column was not used: {origins:?}"
    );
    assert!(
        pdf.contains("> <0056>"),
        "formatted page number was not rendered: {pdf}"
    );
    assert!(
        pdf.contains("> <0031>"),
        "page number restart was not rendered: {pdf}"
    );
}

#[test]
fn parses_even_and_odd_section_breaks() {
    let document = br#"<w:document xmlns:w="urn:w"><w:body><w:p><w:pPr><w:sectPr><w:type w:val="evenPage"/></w:sectPr></w:pPr><w:r><w:t>even</w:t></w:r></w:p><w:p><w:pPr><w:sectPr><w:type w:val="oddPage"/></w:sectPr></w:pPr><w:r><w:t>odd</w:t></w:r></w:p></w:body></w:document>"#;
    let parsed =
        docx_to_flow(Cursor::new(zip_package(&[("word/document.xml", document)]))).unwrap();
    assert_eq!(
        parsed.sections[0].break_type,
        pure_o2p::flow::SectionBreak::EvenPage
    );
    assert_eq!(
        parsed.sections[1].break_type,
        pure_o2p::flow::SectionBreak::OddPage
    );
}

#[test]
fn parses_paragraph_pagination_controls_and_all_docx_field_forms() {
    let document = br#"<w:document xmlns:w="urn:w"><w:body>
      <w:p><w:pPr><w:keepNext/><w:keepLines/><w:pageBreakBefore/><w:widowControl w:val="0"/></w:pPr><w:r><w:t>controls</w:t></w:r></w:p>
      <w:p><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText> PAGE </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>7</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>
      <w:p><w:fldSimple w:instr=" NUMPAGES "><w:r><w:t>9</w:t></w:r></w:fldSimple></w:p>
      <w:p><w:r><w:t>before</w:t><w:br w:type="page"/><w:t>after</w:t><w:br w:type="column"/><w:t>end</w:t></w:r></w:p>
    </w:body></w:document>"#;
    let parsed =
        docx_to_flow(Cursor::new(zip_package(&[("word/document.xml", document)]))).unwrap();

    assert!(parsed.paragraphs[0].keep_next);
    assert!(parsed.paragraphs[0].keep_lines);
    assert!(parsed.paragraphs[0].page_break_before);
    assert!(!parsed.paragraphs[0].widow_control);
    assert_eq!(parsed.paragraphs[1].fields[0].code, "PAGE");
    assert_eq!(parsed.paragraphs[1].fields[0].cached, "7");
    assert_eq!(parsed.paragraphs[2].fields[0].code, "NUMPAGES");
    assert_eq!(parsed.paragraphs[2].fields[0].cached, "9");
    assert_eq!(
        parsed.paragraphs[3]
            .breaks
            .iter()
            .map(|value| value.kind)
            .collect::<Vec<_>>(),
        vec![
            pure_o2p::flow::FlowBreakType::Page,
            pure_o2p::flow::FlowBreakType::Column,
        ]
    );
}

#[test]
fn renders_page_and_total_page_fields_using_final_page_count() {
    let text = "long ".repeat(60);
    let document = format!(
        r#"<w:document xmlns:w="urn:w"><w:body>
        <w:p><w:fldSimple w:instr=" PAGE "><w:r><w:t>1</w:t></w:r></w:fldSimple><w:r><w:t> / </w:t></w:r><w:fldSimple w:instr=" NUMPAGES "><w:r><w:t>1</w:t></w:r></w:fldSimple></w:p>
        <w:p><w:r><w:t>{text}</w:t></w:r></w:p>
        <w:sectPr><w:pgSz w:w="3600" w:h="4320"/></w:sectPr></w:body></w:document>"#
    );
    let result = docx_to_pdf(&zip_package(&[("word/document.xml", document.as_bytes())])).unwrap();
    let pdf = String::from_utf8_lossy(&result.bytes);
    assert!(pdf_page_count(&result.bytes) > 1);
    assert!(
        pdf.contains("> <0031>"),
        "page field was not rendered: {pdf}"
    );
    // 不同平台的保底字体会改变分页，但 NUMPAGES 必须始终匹配最终页数。
    for digit in pdf_page_count(&result.bytes).to_string().chars() {
        assert_unicode_mapping(&result.bytes, &format!("{:04X}", u32::from(digit)));
    }
}

fn docx_package() -> Vec<u8> {
    zip_package(&[
        (
            "[Content_Types].xml",
            br#"<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/></Types>"#,
        ),
        (
            "word/document.xml",
            r#"<w:document xmlns:w="urn:w" xmlns:r="urn:r"><w:body><w:p><w:pPr><w:pStyle w:val="BodyText"/></w:pPr><w:r><w:rPr><w:b/><w:sz w:val="36"/></w:rPr><w:t>Hello </w:t></w:r><w:r><w:t>世界</w:t></w:r></w:p><w:p><w:fldSimple w:instr=" PAGE "><w:r><w:t>1</w:t></w:r></w:fldSimple></w:p><w:tbl><w:tr><w:tc><w:p><w:r><w:t>Cell</w:t></w:r></w:p></w:tc></w:tr></w:tbl><w:drawing><w:blip r:embed="rId1"/></w:drawing><w:sectPr><w:pgSz w:w="11900" w:h="16840"/></w:sectPr></w:body></w:document>"#.as_bytes(),
        ),
        (
            "word/styles.xml",
            br#"<w:styles xmlns:w="urn:w"><w:style w:styleId="Normal"><w:rPr><w:sz w:val="22"/></w:rPr></w:style><w:style w:styleId="BodyText"><w:basedOn w:val="Normal"/><w:rPr><w:sz w:val="36"/></w:rPr></w:style></w:styles>"#,
        ),
    ])
}

const JPEG_FIXTURE: &[u8] = b"\xFF\xD8\xFF\xE0pure-o2p-jpeg\xFF\xD9";
const PNG_FIXTURE: &[u8] = b"\x89PNG\r\n\x1a\npure-o2p-png";

fn drawingml_image_docx(png: bool) -> Vec<u8> {
    let image = if png { PNG_FIXTURE } else { JPEG_FIXTURE };
    let content_type = if png { "image/png" } else { "image/jpeg" };
    let extension = if png { "png" } else { "jpg" };
    let content_types = format!(
        r#"<Types xmlns="urn:ct"><Default Extension="{}" ContentType="{}"/><Override PartName="/word/document.xml" ContentType="application/xml"/></Types>"#,
        extension, content_type
    );
    let relationships = format!(
        r#"<Relationships xmlns="urn:rel"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/image1.{}"/></Relationships>"#,
        extension
    );
    let media_name = format!("word/media/image1.{extension}");
    let document = r#"<w:document xmlns:w="urn:w" xmlns:wp="urn:wp" xmlns:a="urn:a" xmlns:pic="urn:pic" xmlns:r="urn:r"><w:body>
      <w:p><w:r><w:drawing><wp:inline><wp:extent cx="914400" cy="457200"/><wp:docPr id="1" name="inline"/><a:graphic><a:graphicData><pic:pic><pic:blipFill><a:blip r:embed="rId1"/></pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>
      <w:p><w:r><w:drawing><wp:anchor behindDoc="0"><wp:extent cx="457200" cy="300000"/><wp:positionH relativeFrom="page"><wp:posOffset>457200</wp:posOffset></wp:positionH><wp:positionV relativeFrom="page"><wp:posOffset>914400</wp:posOffset></wp:positionV><wp:wrapSquare/><wp:docPr id="2" name="anchor"/><a:graphic><a:graphicData><pic:pic><pic:blipFill><a:blip r:embed="rId1"/></pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:anchor></w:drawing></w:r></w:p>
      <w:sectPr><w:pgSz w:w="11900" w:h="16840"/></w:sectPr></w:body></w:document>"#;
    zip_package(&[
        ("[Content_Types].xml", content_types.as_bytes()),
        ("word/document.xml", document.as_bytes()),
        ("word/_rels/document.xml.rels", relationships.as_bytes()),
        (media_name.as_str(), image),
    ])
}

fn drawingml_shape_docx() -> Vec<u8> {
    let document = br#"<w:document xmlns:w="urn:w" xmlns:wp="urn:wp" xmlns:a="urn:a"><w:body><w:p><w:r><w:drawing><wp:inline><wp:extent cx="914400" cy="457200"/><a:graphic><a:graphicData><a:grpSp/></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p></w:body></w:document>"#;
    zip_package(&[("word/document.xml", document)])
}

fn odt_package() -> Vec<u8> {
    zip_package(&[
        ("mimetype", b"application/vnd.oasis.opendocument.text"),
        (
            "content.xml",
            r#"<office:document-content xmlns:office="urn:o" xmlns:text="urn:t" xmlns:style="urn:s"><office:body><office:text><text:p text:style-name="Body">你好，世界</text:p></office:text></office:body></office:document-content>"#.as_bytes(),
        ),
        (
            "styles.xml",
            br#"<office:document-styles xmlns:office="urn:o" xmlns:style="urn:s" xmlns:fo="urn:fo"><style:style style:name="Base"><style:text-properties fo:font-size="16pt"/></style:style><style:style style:name="Body" style:parent-style-name="Base"><style:paragraph-properties fo:margin-bottom="0cm"/></style:style></office:document-styles>"#,
        ),
        (
            "META-INF/manifest.xml",
            br#"<manifest:manifest xmlns:manifest="urn:m"><manifest:file-entry manifest:full-path="/" manifest:media-type="application/vnd.oasis.opendocument.text"/><manifest:file-entry manifest:full-path="content.xml" manifest:media-type="text/xml"/></manifest:manifest>"#,
        ),
    ])
}

fn odt_with_nested_text() -> Vec<u8> {
    zip_package(&[(
        "content.xml",
        br#"<office:document-content xmlns:office="urn:o" xmlns:text="urn:t"><office:body><office:text><text:p>first<text:span>second</text:span></text:p></office:text></office:body></office:document-content>"#,
    )])
}

fn odt_complete_fixture() -> Vec<u8> {
    let content = r###"<office:document-content xmlns:office="urn:o" xmlns:text="urn:t" xmlns:style="urn:s" xmlns:fo="urn:fo" xmlns:table="urn:table" xmlns:draw="urn:draw" xmlns:xlink="http://www.w3.org/1999/xlink" xmlns:svg="urn:svg">
      <office:automatic-styles>
        <style:style style:name="AutoPara" style:family="paragraph"><style:paragraph-properties fo:text-align="center" fo:margin-left="0.5cm" fo:margin-bottom="0.2cm" fo:line-height="120%"/></style:style>
        <style:style style:name="AutoText" style:family="text"><style:text-properties fo:font-weight="bold" fo:font-style="italic" style:text-underline-style="solid" fo:color="#ff0000"/></style:style>
      </office:automatic-styles>
      <office:body><office:text>
        <text:p text:style-name="AutoPara"><text:span text:style-name="AutoText">标题</text:span><text:page-number/> <text:date>2026-01-01</text:date><text:note text:id="n1" text:note-class="footnote"><text:note-citation>1</text:note-citation><text:note-body><text:p>脚注内容</text:p></text:note-body></text:note></text:p>
        <text:list text:style-name="Numbering"><text:list-item><text:p>列表项</text:p></text:list-item></text:list>
        <table:table table:style-name="Table"><table:table-row><table:table-cell><text:p>单元格</text:p></table:table-cell></table:table-row></table:table>
        <draw:frame svg:width="2cm" svg:height="1cm"><draw:image xlink:href="Pictures/image.png"/></draw:frame>
        <text:p><text:note text:id="e1" text:note-class="endnote"><text:note-citation>1</text:note-citation><text:note-body><text:p>尾注内容</text:p></text:note-body></text:note>正文</text:p>
      </office:text></office:body>
    </office:document-content>"###;
    let styles = r###"<office:document-styles xmlns:office="urn:o" xmlns:style="urn:s" xmlns:fo="urn:fo" xmlns:text="urn:t" xmlns:stylex="urn:stylex">
      <office:styles><style:style style:name="Base" style:family="paragraph"><style:paragraph-properties fo:text-align="start"/></style:style><style:style style:name="Numbering" style:family="list"/></office:styles>
      <office:automatic-styles><style:page-layout style:name="pm1"><style:page-layout-properties fo:page-width="21cm" fo:page-height="29.7cm" fo:margin-top="1cm" fo:margin-bottom="1cm" fo:margin-left="1cm" fo:margin-right="1cm" fo:column-count="2" fo:column-gap="0.5cm"/></style:page-layout><style:style style:name="Table" style:family="table"/></office:automatic-styles>
      <office:master-styles><style:master-page style:name="Standard" style:page-layout-name="pm1"><style:header><text:p>页眉</text:p></style:header><style:footer><text:p>页脚</text:p></style:footer></style:master-page></office:master-styles>
    </office:document-styles>"###;
    zip_package(&[
        ("mimetype", b"application/vnd.oasis.opendocument.text"),
        ("content.xml", content.as_bytes()),
        ("styles.xml", styles.as_bytes()),
        ("Pictures/image.png", PNG_FIXTURE),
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

fn docx_with_styles(document: &[u8], styles: &[u8]) -> Vec<u8> {
    zip_package(&[("word/document.xml", document), ("word/styles.xml", styles)])
}

fn fill_color_token(hex: &str) -> String {
    let channel = |index: usize| {
        u8::from_str_radix(&hex[index * 2..index * 2 + 2], 16).unwrap() as f64 / 255.0
    };
    format!("{} {} {} rg\n", channel(0), channel(1), channel(2))
}

fn layout_docx(body: &str, width_twips: i64, height_twips: i64) -> Vec<u8> {
    let document = format!(
        r#"<w:document xmlns:w="urn:w"><w:body>{body}<w:sectPr><w:pgSz w:w="{width_twips}" w:h="{height_twips}"/></w:sectPr></w:body></w:document>"#
    );
    zip_package(&[("word/document.xml", document.as_bytes())])
}

fn small_page_docx(text: &str, body_suffix: &str) -> Vec<u8> {
    let document = format!(
        r#"<w:document xmlns:w="urn:w" xmlns:r="urn:r"><w:body><w:p><w:r><w:t>{text}</w:t></w:r></w:p>{body_suffix}<w:sectPr><w:pgSz w:w="1440" w:h="2880"/></w:sectPr></w:body></w:document>"#
    );
    zip_package(&[("word/document.xml", document.as_bytes())])
}

fn section_layout_docx() -> Vec<u8> {
    // 内容必须足以填满一栏，不能依赖某台机器的字体恰好把短文本挤入第二栏。
    let first = "long text ".repeat(400);
    let landscape = "landscape text ".repeat(300);
    let document = format!(
        r#"<w:document xmlns:w="urn:w" xmlns:r="urn:r"><w:body>
      <w:p><w:r><w:t>first section content {first}</w:t></w:r><w:pPr><w:sectPr><w:type w:val="nextPage"/><w:pgSz w:w="11900" w:h="16840"/><w:pgMar w:top="1440" w:right="1080" w:bottom="1800" w:left="720" w:gutter="360"/><w:mirrorMargins/><w:titlePg/><w:pgNumType w:start="5" w:fmt="upperRoman"/><w:cols w:num="2" w:space="480" w:equalWidth="0"><w:col w:w="3600" w:space="480"/><w:col w:w="3600" w:space="480"/></w:cols><w:docGrid w:linePitch="360"/></w:sectPr></w:pPr></w:p>
      <w:p><w:r><w:t>landscape section content {landscape}</w:t></w:r><w:pPr><w:sectPr><w:type w:val="continuous"/><w:pgSz w:w="16840" w:h="11900" w:orient="landscape"/><w:pgMar w:top="720" w:right="720" w:bottom="720" w:left="2160"/><w:cols w:num="2" w:space="360"/></w:sectPr></w:pPr></w:p>
      <w:p><w:r><w:t>final section</w:t></w:r></w:p>
      <w:sectPr><w:type w:val="nextPage"/><w:pgSz w:w="11900" w:h="16840"/><w:pgMar w:top="720" w:right="720" w:bottom="720" w:left="720"/><w:pgNumType w:start="1" w:fmt="decimal"/><w:footerReference w:type="default" r:id="rIdFooter"/></w:sectPr>
    </w:body></w:document>"#
    );
    zip_package(&[
        ("word/document.xml", document.as_bytes()),
        ("word/_rels/document.xml.rels", br#"<Relationships xmlns="urn:rel"><Relationship Id="rIdFooter" Target="footer1.xml"/></Relationships>"#),
        ("word/footer1.xml", br#"<w:ftr xmlns:w="urn:w"><w:p><w:fldSimple w:instr=" PAGE "><w:r><w:t>1</w:t></w:r></w:fldSimple></w:p></w:ftr>"#),
    ])
}

fn numbering_fixture_docx() -> Vec<u8> {
    let document = r#"<w:document xmlns:w="urn:w"><w:body>
      <w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:t>一级正文</w:t></w:r></w:p>
      <w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:t>二级正文</w:t></w:r></w:p>
      <w:p><w:pPr><w:numPr><w:ilvl w:val="1"/><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:t>子级正文</w:t></w:r></w:p>
      <w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="2"/></w:numPr></w:pPr><w:r><w:t>重启正文</w:t></w:r></w:p>
      <w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="3"/></w:numPr></w:pPr><w:r><w:t>项目符号</w:t></w:r></w:p>
      <w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="4"/></w:numPr></w:pPr><w:r><w:t>罗马正文</w:t></w:r></w:p>
      <w:sectPr><w:pgSz w:w="3600" w:h="4320"/></w:sectPr>
    </w:body></w:document>"#;
    let numbering = r#"<w:numbering xmlns:w="urn:w">
      <w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/><w:pPr><w:ind w:left="720" w:hanging="360"/></w:pPr></w:lvl><w:lvl w:ilvl="1"><w:start w:val="1"/><w:numFmt w:val="lowerLetter"/><w:lvlText w:val="%2."/><w:pPr><w:ind w:left="1440" w:hanging="360"/></w:pPr></w:lvl></w:abstractNum>
      <w:abstractNum w:abstractNumId="1"><w:lvl w:ilvl="0"><w:numFmt w:val="bullet"/><w:lvlText w:val="•"/></w:lvl></w:abstractNum>
      <w:abstractNum w:abstractNumId="2"><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="lowerRoman"/><w:lvlText w:val="%1."/></w:lvl></w:abstractNum>
      <w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>
      <w:num w:numId="2"><w:abstractNumId w:val="0"/></w:num>
      <w:num w:numId="3"><w:abstractNumId w:val="1"/></w:num>
      <w:num w:numId="4"><w:abstractNumId w:val="2"/></w:num>
    </w:numbering>"#;
    zip_package(&[
        ("word/document.xml", document.as_bytes()),
        ("word/numbering.xml", numbering.as_bytes()),
    ])
}

fn numbered_long_docx(text: &str) -> Vec<u8> {
    let document = format!(
        r#"<w:document xmlns:w="urn:w"><w:body><w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:t>{text}</w:t></w:r></w:p><w:sectPr><w:pgSz w:w="1440" w:h="2880"/></w:sectPr></w:body></w:document>"#
    );
    let numbering = r#"<w:numbering xmlns:w="urn:w"><w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/><w:pPr><w:ind w:left="720" w:hanging="360"/></w:pPr></w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>"#;
    zip_package(&[
        ("word/document.xml", document.as_bytes()),
        ("word/numbering.xml", numbering.as_bytes()),
    ])
}

fn table_fixture_docx() -> Vec<u8> {
    let document = r#"<w:document xmlns:w="urn:w"><w:body>
      <w:tbl><w:tblGrid><w:gridCol w:w="1440"/><w:gridCol w:w="2160"/></w:tblGrid>
        <w:tblPr><w:tblW w:w="3600" w:type="dxa"/></w:tblPr>
        <w:tr><w:trPr><w:tblHeader/></w:trPr><w:tc><w:tcPr><w:gridSpan w:val="2"/></w:tcPr><w:p><w:r><w:t>A</w:t></w:r></w:p></w:tc></w:tr>
        <w:tr><w:tc><w:tcPr><w:vMerge w:val="restart"/></w:tcPr><w:p><w:r><w:t>B</w:t></w:r></w:p></w:tc>
          <w:tc><w:tcPr><w:tcW w:w="2160"/><w:tcMar><w:left w:w="120"/><w:right w:w="80"/></w:tcMar><w:tcBorders><w:bottom w:val="single" w:sz="8" w:color="0000FF"/></w:tcBorders><w:shd w:fill="FFF2CC"/><w:vAlign w:val="center"/></w:tcPr><w:p><w:r><w:t>B</w:t></w:r></w:p></w:tc>
        </w:tr>
      </w:tbl><w:sectPr><w:pgSz w:w="3600" w:h="4320"/></w:sectPr>
    </w:body></w:document>"#;
    zip_package(&[("word/document.xml", document.as_bytes())])
}

fn header_footer_and_paragraph_decoration_docx() -> Vec<u8> {
    let long_text = "正文内容 ".repeat(14);
    zip_package(&[
        (
            "word/document.xml",
            format!(
                r#"<w:document xmlns:w="urn:w" xmlns:r="urn:r"><w:body><w:p><w:pPr><w:pBdr><w:bottom w:val="single" w:sz="8" w:color="0000FF"/></w:pBdr><w:shd w:fill="FFF2CC"/></w:pPr><w:r><w:t>{long_text}</w:t></w:r></w:p><w:sectPr><w:pgSz w:w="3600" w:h="4320"/><w:pgMar w:top="1440" w:right="720" w:bottom="1440" w:left="720" w:header="360" w:footer="360"/><w:headerReference w:type="default" r:id="rIdHeader"/><w:footerReference w:type="default" r:id="rIdFooter"/></w:sectPr></w:body></w:document>"#
            )
            .as_bytes(),
        ),
        (
            "word/_rels/document.xml.rels",
            br#"<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rIdHeader" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="header1.xml"/><Relationship Id="rIdFooter" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer" Target="footer1.xml"/></Relationships>"#,
        ),
        (
            "word/header1.xml",
            r#"<w:hdr xmlns:w="urn:w"><w:p><w:r><w:t>机密公文</w:t></w:r></w:p></w:hdr>"#.as_bytes(),
        ),
        (
            "word/footer1.xml",
            r#"<w:ftr xmlns:w="urn:w"><w:p><w:r><w:t>第</w:t></w:r><w:fldSimple w:instr=" PAGE "><w:r><w:t>1</w:t></w:r></w:fldSimple><w:r><w:t>页</w:t></w:r></w:p></w:ftr>"#.as_bytes(),
        ),
    ])
}

fn pdf_page_count(bytes: &[u8]) -> usize {
    bytes
        .windows(b"/Type /Page /Parent".len())
        .filter(|window| *window == b"/Type /Page /Parent")
        .count()
}

#[test]
fn footer_resolves_page_and_total_page_fields_after_pagination() {
    if built_in_font("simfang.ttf").is_none() {
        return;
    }
    let document = format!(
        r#"<w:document xmlns:w="urn:w" xmlns:r="urn:r"><w:body>
          <w:p><w:r><w:t>第一页内容</w:t></w:r></w:p>
          <w:p><w:r><w:br w:type="page"/><w:t>第二页内容</w:t></w:r></w:p>
          <w:sectPr><w:pgSz w:w="7200" w:h="2880"/><w:pgMar w:top="360" w:right="360" w:bottom="360" w:left="360" w:footer="180"/><w:footerReference w:type="default" r:id="rIdFooter"/></w:sectPr>
        </w:body></w:document>"#
    );
    let footer = r#"<w:ftr xmlns:w="urn:w"><w:p>
      <w:r><w:t>第</w:t></w:r>
      <w:fldSimple w:instr=" PAGE "><w:r><w:t>1</w:t></w:r></w:fldSimple>
      <w:r><w:t>页，共</w:t></w:r>
      <w:fldSimple w:instr=" NUMPAGES "><w:r><w:t>1</w:t></w:r></w:fldSimple>
      <w:r><w:t>页</w:t></w:r>
    </w:p></w:ftr>"#;
    let bytes = zip_package(&[
        ("word/document.xml", document.as_bytes()),
        ("word/_rels/document.xml.rels", br#"<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rIdFooter" Type="http://schemas.openxmlformats.org/package/2006/relationships/footer" Target="footer1.xml"/></Relationships>"#),
        ("word/footer1.xml", footer.as_bytes()),
    ]);
    let parsed = docx_to_flow(Cursor::new(&bytes)).unwrap();
    let footer_codes: Vec<_> = parsed.footer.as_ref().unwrap().paragraphs[0]
        .runs
        .iter()
        .filter_map(|run| run.field_code.as_deref())
        .collect();
    assert!(footer_codes.contains(&"NUMPAGES"));
    let section_codes: Vec<_> = parsed.sections[0].footer.as_ref().unwrap().paragraphs[0]
        .runs
        .iter()
        .filter_map(|run| run.field_code.as_deref())
        .collect();
    assert!(section_codes.contains(&"NUMPAGES"));
    let output = docx_to_pdf(&bytes).unwrap();
    assert_eq!(pdf_page_count(&output.bytes), 2);
    let temp =
        std::env::temp_dir().join(format!("pure-o2p-page-fields-{}.pdf", std::process::id()));
    fs::write(&temp, &output.bytes).unwrap();
    let extracted = Command::new("pdftotext")
        .arg(&temp)
        .arg("-")
        .output()
        .unwrap();
    fs::remove_file(temp).unwrap();
    let text = String::from_utf8(extracted.stdout).unwrap();
    let compact = text
        .chars()
        .filter(|character| !character.is_whitespace())
        .collect::<String>();
    assert!(
        compact.contains("第1页，共2页"),
        "页脚字段未按最终页数解析：{text}"
    );
}

fn pdf_text_blocks(bytes: &[u8]) -> Vec<String> {
    let text = String::from_utf8_lossy(bytes);
    text.split("<")
        .skip(1)
        .filter_map(|part| part.split_once("> Tj"))
        .map(|(hex, _)| hex.to_owned())
        .filter(|hex| !hex.is_empty() && hex.bytes().all(|byte| byte.is_ascii_hexdigit()))
        .collect()
}

fn pdf_text_origins(bytes: &[u8]) -> Vec<(f64, f64, String)> {
    String::from_utf8_lossy(bytes)
        .lines()
        .filter(|line| line.starts_with("BT ") && line.contains(" Tm <"))
        .filter_map(|line| {
            let parts = line.split_whitespace().collect::<Vec<_>>();
            let tm = parts.iter().position(|part| *part == "Tm")?;
            Some((
                parts.get(tm.checked_sub(2)?)?.parse().ok()?,
                parts.get(tm.checked_sub(1)?)?.parse().ok()?,
                parts
                    .iter()
                    .filter(|part| part.starts_with('<'))
                    .map(|part| part.trim_matches(&['<', '>'][..]))
                    .collect::<String>(),
            ))
        })
        .collect()
}

fn assert_unicode_mapping(bytes: &[u8], unicode: &str) {
    assert!(
        String::from_utf8_lossy(bytes).contains(&format!("> <{unicode}>")),
        "missing ToUnicode mapping for {unicode}"
    );
}
