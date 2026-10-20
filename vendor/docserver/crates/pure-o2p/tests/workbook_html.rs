use pure_o2p::{convert, Format, Options, Request};
use std::io::{Cursor, Write};
use zip::write::SimpleFileOptions;
use zip::ZipWriter;

fn zip_with(entries: &[(&str, &[u8])]) -> Vec<u8> {
    let mut output = Cursor::new(Vec::new());
    let mut writer = ZipWriter::new(&mut output);
    for &(name, bytes) in entries {
        writer
            .start_file(name, SimpleFileOptions::default())
            .unwrap();
        writer.write_all(bytes).unwrap();
    }
    writer.finish().unwrap();
    output.into_inner()
}

fn request(format: Format, bytes: Vec<u8>) -> Request {
    Request {
        input: Box::new(Cursor::new(bytes)),
        format,
        options: Options::default(),
    }
}

#[test]
fn xlsx_preview_normalizes_existing_borders_to_black_hairlines() {
    let lines = [
        "thin", "hair", "medium", "thick", "double", "dotted", "dashed", "dashDot",
        "dashDotDot", "mediumDashed", "mediumDashDot", "mediumDashDotDot", "slantDashDot",
        "none",
    ];
    let mut borders = String::from("<border/>");
    let mut styles = String::from("<xf/>");
    let mut cells = String::new();
    for (index, line) in lines.iter().enumerate() {
        borders.push_str(&format!("<border><left style=\"{line}\"><color rgb=\"FFFF0000\"/></left></border>"));
        styles.push_str(&format!("<xf borderId=\"{}\"/>", index + 1));
        cells.push_str(&format!("<c r=\"{}1\" s=\"{}\"><v>1</v></c>", (b'A' + index as u8) as char, index + 1));
    }
    let styles = format!("<styleSheet><borders>{borders}</borders><cellXfs>{styles}</cellXfs></styleSheet>");
    let sheet = format!("<worksheet><sheetData><row r=\"1\">{cells}</row></sheetData></worksheet>");
    let bytes = zip_with(&[
        ("xl/workbook.xml", br#"<workbook xmlns:r="x"><sheets><sheet name="Lines" r:id="r1"/></sheets></workbook>"#),
        ("xl/_rels/workbook.xml.rels", br#"<Relationships><Relationship Id="r1" Target="worksheets/sheet1.xml"/></Relationships>"#),
        ("xl/styles.xml", styles.as_bytes()),
        ("xl/worksheets/sheet1.xml", sheet.as_bytes()),
    ]);
    let html = String::from_utf8(convert(request(Format::Xlsx, bytes)).unwrap().bytes).unwrap();
    assert_eq!(html.matches("border-left:1px solid #000000;").count(), lines.len() - 1);
    assert!(!html.contains("border-left:2px"));
    assert!(!html.contains("border-left:3px"));
    assert!(!html.contains("border-left:1px solid #ff0000"));
    assert!(html.contains("border:1px solid #dedede"));
}

#[test]
fn xlsx_inline_text_and_formulas_decode_entities_once() {
    let mut entries: [(&str, &[u8]); 3] = [
        ("xl/workbook.xml", br#"<workbook xmlns:r="x"><sheets><sheet name="One" r:id="r1"/></sheets></workbook>"#),
        ("xl/_rels/workbook.xml.rels", br#"<Relationships><Relationship Id="r1" Target="worksheets/sheet1.xml"/></Relationships>"#),
        ("xl/worksheets/sheet1.xml", br#"<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>A &amp; B &#65; &amp;lt;</t></is></c><c r="B1"><f>IF(A1&lt;&#50;,&quot;A &amp; B&quot;,&quot;&amp;lt;&quot;)</f><v>1</v></c></row></sheetData></worksheet>"#),
    ];
    let output = convert(request(Format::Xlsx, zip_with(&entries))).unwrap();
    let html = String::from_utf8(output.bytes).unwrap();
    assert!(html.contains("A & B A &lt;"));
    entries[2].1 = br#"<worksheet><sheetData><row r="1"><c r="A1"><f>&unknown;</f><v>1</v></c></row></sheetData></worksheet>"#;
    assert!(convert(request(Format::Xlsx, zip_with(&entries))).is_err());
}

#[test]
fn xlsx_html_is_self_contained_and_preserves_sheet_features() {
    let bytes = zip_with(&[
        (
            "[Content_Types].xml",
            br#"<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="x"/><Override PartName="/xl/worksheets/sheet2.xml" ContentType="x"/></Types>"#,
        ),
        (
            "_rels/.rels",
            br#"<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>"#,
        ),
        (
            "xl/_rels/workbook.xml.rels",
            br#"<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="/xl/worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/></Relationships>"#,
        ),
        (
            "xl/workbook.xml",
            br#"<workbook xmlns="x"><sheets><sheet name="Visible &amp; <Tab>" sheetId="1" r:id="rId1"/><sheet name="Hidden" sheetId="2" state="hidden" r:id="rId2"/></sheets></workbook>"#,
        ),
        (
            "xl/sharedStrings.xml",
            br#"<sst xmlns="x"><si><t>Unsafe &amp; &lt;text&gt;</t></si></sst>"#,
        ),
        (
            "xl/styles.xml",
            br#"<styleSheet xmlns="x"><cellXfs><xf numFmtId="0"/><xf numFmtId="0" applyAlignment="1"><alignment horizontal="center"/></xf></cellXfs></styleSheet>"#,
        ),
        (
            "xl/worksheets/sheet1.xml",
            br#"<worksheet xmlns="x"><dimension ref="A1:C2"/><cols><col min="1" max="1" width="20" customWidth="1"/><col min="2" max="2" width="8" hidden="1"/></cols><sheetData><row r="1" ht="30" customHeight="1"><c r="A1" t="s" s="1"><v>0</v></c><c r="C1"><f>A1+1</f><v>42</v></c></row><row r="2"><c r="A2" t="inlineStr"><is><t>&lt;tag&gt;</t></is></c></row></sheetData><mergeCells count="1"><mergeCell ref="A1:B1"/></mergeCells></worksheet>"#,
        ),
        (
            "xl/worksheets/sheet2.xml",
            br#"<worksheet xmlns="x"><sheetData><row r="1"><c r="A1"><v>hidden value</v></c></row></sheetData></worksheet>"#,
        ),
    ]);

    let output = convert(request(Format::Xlsx, bytes)).unwrap();
    let html = String::from_utf8(output.bytes).unwrap();
    assert_eq!(output.content_type, "text/html; charset=utf-8");
    assert!(html.contains("const workbook={\"sheets\":["));
    assert!(html.contains("Visible & <Tab>"));
    assert!(html.contains("Unsafe & <text>"));
    assert!(html.contains("\"rows\":2"));
    assert!(html.contains("\"cols\":3"));
    assert!(html.contains("\"1\":\"20\""));
    assert!(html.contains("\"1\":\"30\""));
    assert!(html.contains("text-align:center"));
    assert!(html.contains("const initial=0"));
    assert!(html.contains("createElement('table')"));
    assert!(html.contains("function selectCell"));
    assert!(html.contains("navigator.clipboard.writeText"));
    assert!(html.contains("ArrowUp"));
    assert!(html.contains("ArrowDown"));
    assert!(html.contains("ArrowLeft"));
    assert!(html.contains("ArrowRight"));
    assert!(html.contains("id=\"address\""));
    assert!(html.contains("id=\"value\" rows=\"1\" readonly"));
    assert!(html.contains("dragHeaderSelection"));
    assert!(html.contains("@media (prefers-color-scheme: dark)"));
    assert!(html
        .contains(".formula,.viewer{background:#fff;filter:invert(1) hue-rotate(180deg)}"));
    assert!(!html.contains(".app{filter:invert"));
    assert!(html.contains("--sheet-green:#217346"));
    assert!(html.contains("--sheet-green:#75ce9b"));
    assert!(html.contains("overflow-x:auto;overflow-y:hidden"));
    assert!(html.contains("white-space:nowrap;cursor:pointer"));
    assert!(html.contains(".tabs button:focus-visible"));
    assert!(html.contains("color:var(--sheet-green)"));
    assert!(!html.contains(".tabs button.active{background:#635bff;color:white}"));
    assert!(html.contains("background:#f3f3f3;color:#666"));
    assert!(html.contains("border:1px solid #dedede"));
    assert!(html.contains("height:40px;padding:5px 12px"));
    assert!(html.contains("font:13px/18px system-ui"));
    assert!(html.contains("aria-label=\"当前单元格\""));
    assert!(html.contains("aria-label=\"单元格内容\""));
    assert!(html.contains("class=\"formula-symbol\" aria-hidden=\"true\""));
    assert!(html.contains(".grid thead th{position:sticky;top:0;z-index:2;height:26px"));
    assert!(html.contains(".grid .row-number{position:sticky;top:auto;left:0"));
    assert!(html.contains("corner.style.width='40px'"));
    assert!(!html.contains("cornerHead.textContent='#'"));
    assert!(html.contains("--selection-shade:rgba(0,0,0,.22)"));
    assert!(html.contains(".grid td.selection-anchor{--selection-shade:transparent}"));
    assert!(html.contains(".grid th.selected{background:#a0d4b7;color:#185c37;font-weight:500}"));
    assert!(html.contains("--selection-green:#055e2b"));
    assert!(html.contains("function paintSelectionEdges(kind,axisRange=null)"));
    assert!(html.contains("while(!axis&&chosen.length&&expanded)"));
    assert!(html.contains("paintSelectionEdges(kind,{lo,hi})"));
    assert!(html.contains(".grid.is-axis-selection td.selected{box-shadow:none}"));
    assert!(html.contains("function drawSelectionOverlay(view,bounds,axis)"));
    assert!(html.contains("overlay.setAttribute('aria-hidden','true')"));
    assert!(html.contains("new ResizeObserver"));
    assert!(html.contains(".selection-outline::after{position:absolute;inset:-.5px;box-shadow:inset 0 0 0 1px var(--selection-green)"));
    assert!(!html.contains("--edge-left:2px"));
    assert!(html.contains("address.value=kind==='col'?label(lo)+':'+label(hi):lo+':'+hi"));
    assert!(html.contains("document.querySelectorAll('.selection-outline').forEach(el=>el.remove())"));
    assert!(html.contains("th.dataset.c=c"));
    assert!(!html.contains("td.onclick="));
    assert!(!html.contains("let anchor=null,focus=null,dragging=false"));
    assert!(!html.contains("background:#dfe5ff"));
    assert!(!html.contains(".grid td.selected,.grid th.selected{background:transparent!important"));
    assert!(!html.contains("Spreadsheet preview"));
    assert!(!html.contains("xl/worksheets/"));
}

#[test]
fn xlsx_preserves_reference_boundaries_in_shared_and_inline_text() {
    let bytes = zip_with(&[
        ("xl/workbook.xml", br#"<workbook xmlns:r="x"><sheets><sheet name="References" r:id="r1"/></sheets></workbook>"#),
        ("xl/_rels/workbook.xml.rels", br#"<Relationships><Relationship Id="r1" Target="worksheets/sheet1.xml"/></Relationships>"#),
        ("xl/sharedStrings.xml", br#"<sst><si><t>A &amp; B &lt; C &#65; &#x4E2D; &amp;lt;</t></si></sst>"#),
        ("xl/worksheets/sheet1.xml", br#"<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="inlineStr"><is><t>A &amp; B &lt; C &#65; &#x4E2D; &amp;lt;</t></is></c></row></sheetData></worksheet>"#),
    ]);
    let html = String::from_utf8(convert(request(Format::Xlsx, bytes)).unwrap().bytes).unwrap();
    assert_eq!(html.matches("A & B < C A 中 &lt;").count(), 2);
}

#[test]
fn xlsx_sheet_selector_exports_only_requested_sheet() {
    let bytes = zip_with(&[
        ("xl/workbook.xml", br#"<workbook xmlns:r="x"><sheets><sheet name="One" r:id="r1"/><sheet name="Two" r:id="r2"/></sheets></workbook>"#),
        ("xl/_rels/workbook.xml.rels", br#"<Relationships><Relationship Id="r1" Target="worksheets/sheet1.xml"/><Relationship Id="r2" Target="worksheets/sheet2.xml"/></Relationships>"#),
        ("xl/worksheets/sheet1.xml", br#"<worksheet><sheetData><row r="1"><c r="A1"><v>one</v></c></row></sheetData></worksheet>"#),
        ("xl/worksheets/sheet2.xml", br#"<worksheet><sheetData><row r="1"><c r="A1"><v>two</v></c></row></sheetData></worksheet>"#),
    ]);
    let mut selected = request(Format::Xlsx, bytes.clone());
    selected.options.sheet = Some("Two".into());
    let html = String::from_utf8(convert(selected).unwrap().bytes).unwrap();
    assert!(html.contains("Two"));
    assert!(!html.contains("\"name\":\"One\""));

    let mut missing = request(Format::Xlsx, bytes);
    missing.options.sheet = Some("Missing".into());
    assert!(convert(missing)
        .unwrap_err()
        .to_string()
        .contains("worksheet not found"));
}

#[test]
fn xlsx_argb_font_colors_render_as_opaque_css_colors() {
    let bytes = zip_with(&[
        ("xl/workbook.xml", br#"<workbook xmlns:r="x"><sheets><sheet name="Colors" r:id="r1"/></sheets></workbook>"#),
        ("xl/_rels/workbook.xml.rels", br#"<Relationships><Relationship Id="r1" Target="worksheets/sheet1.xml"/></Relationships>"#),
        ("xl/styles.xml", br#"<styleSheet><fonts><font><sz val="11"/><color rgb="FF000000"/><name val="Arial"/></font></fonts><fills><fill><patternFill patternType="none"/></fill></fills><borders><border/></borders><cellXfs><xf fontId="0" fillId="0" borderId="0"/></cellXfs></styleSheet>"#),
        ("xl/worksheets/sheet1.xml", br#"<worksheet><sheetData><row r="1"><c r="A1" s="0"><v>black</v></c></row></sheetData></worksheet>"#),
    ]);
    let html = String::from_utf8(convert(request(Format::Xlsx, bytes)).unwrap().bytes).unwrap();
    assert!(html.contains("color:#000000;"));
    assert!(!html.contains("#FF000000"));
}

#[test]
fn xlsx_preserves_unicode_font_family_names() {
    let bytes = zip_with(&[
        ("xl/workbook.xml", br#"<workbook xmlns:r="x"><sheets><sheet name="Fonts" r:id="r1"/></sheets></workbook>"#),
        ("xl/_rels/workbook.xml.rels", br#"<Relationships><Relationship Id="r1" Target="worksheets/sheet1.xml"/></Relationships>"#),
        ("xl/styles.xml", "<styleSheet><fonts><font><sz val=\"11\"/><color rgb=\"FF000000\"/><name val=\"微软雅黑\"/></font></fonts><fills><fill><patternFill patternType=\"none\"/></fill></fills><borders><border/></borders><cellXfs><xf fontId=\"0\" fillId=\"0\" borderId=\"0\"/></cellXfs></styleSheet>".as_bytes()),
        ("xl/worksheets/sheet1.xml", br#"<worksheet><sheetData><row r="1"><c r="A1" s="0"><v>font</v></c></row></sheetData></worksheet>"#),
    ]);
    let html = String::from_utf8(convert(request(Format::Xlsx, bytes)).unwrap().bytes).unwrap();
    assert!(html.contains("font-family:\\\"微软雅黑\\\";"));
}

#[test]
fn xlsx_only_wraps_cells_with_wrap_text() {
    let bytes = zip_with(&[
        ("xl/workbook.xml", br#"<workbook xmlns:r="x"><sheets><sheet name="Wrap" r:id="r1"/></sheets></workbook>"#),
        ("xl/_rels/workbook.xml.rels", br#"<Relationships><Relationship Id="r1" Target="worksheets/sheet1.xml"/></Relationships>"#),
        ("xl/styles.xml", br#"<styleSheet><fonts><font><sz val="11"/></font></fonts><fills><fill><patternFill patternType="none"/></fill></fills><borders><border/></borders><cellXfs><xf fontId="0" fillId="0" borderId="0"/><xf fontId="0" fillId="0" borderId="0" applyAlignment="1"><alignment wrapText="1"/></xf></cellXfs></styleSheet>"#),
        ("xl/worksheets/sheet1.xml", br#"<worksheet><sheetData><row r="1"><c r="A1"><v>plain</v></c><c r="B1" s="1"><v>wrapped</v></c></row></sheetData></worksheet>"#),
    ]);
    let html = String::from_utf8(convert(request(Format::Xlsx, bytes)).unwrap().bytes).unwrap();
    assert!(html.contains("white-space:nowrap"));
    assert!(html.contains("white-space:pre-wrap"));
    assert!(html.contains("wrapped"));
}

#[test]
fn xlsx_clips_overflow_only_when_neighbor_is_occupied() {
    let bytes = zip_with(&[
        ("xl/workbook.xml", br#"<workbook xmlns:r="x"><sheets><sheet name="Clip" r:id="r1"/></sheets></workbook>"#),
        ("xl/_rels/workbook.xml.rels", br#"<Relationships><Relationship Id="r1" Target="worksheets/sheet1.xml"/></Relationships>"#),
        ("xl/styles.xml", br#"<styleSheet><fonts><font><sz val="11"/></font></fonts><fills><fill><patternFill patternType="none"/></fill></fills><borders><border/></borders><cellXfs><xf fontId="0" fillId="0" borderId="0"/><xf fontId="0" fillId="0" borderId="0" applyAlignment="1"><alignment wrapText="1"/></xf></cellXfs></styleSheet>"#),
        (
            "xl/worksheets/sheet1.xml",
            br#"<worksheet><sheetData><row r="1"><c r="A1"><v>overflowing-into-neighbor</v></c><c r="B1"><v>x</v></c></row><row r="2"><c r="A2"><v>solo-with-empty-neighbor</v></c></row><row r="3"><c r="A3" s="1"><v>wrapped-with-neighbor</v></c><c r="B3"><v>y</v></c></row></sheetData></worksheet>"#,
        ),
    ]);
    let html = String::from_utf8(convert(request(Format::Xlsx, bytes)).unwrap().bytes).unwrap();
    // 仅 A1 右侧被占用且未换行：裁断一次；A2 右邻为空允许溢出；A3 换行不裁断。
    let cells = html.split("\"cells\":[").nth(1).expect("cells json");
    assert_eq!(cells.matches("overflow:hidden").count(), 1, "{html}");
    assert!(html.contains("white-space:pre-wrap"));
}

#[test]
fn xlsx_applies_theme_fill_from_column_style() {
    let bytes = zip_with(&[
        ("xl/workbook.xml", br#"<workbook xmlns:r="x"><sheets><sheet name="Fill" r:id="r1"/></sheets></workbook>"#),
        ("xl/_rels/workbook.xml.rels", br#"<Relationships><Relationship Id="r1" Target="worksheets/sheet1.xml"/></Relationships>"#),
        ("xl/styles.xml", br#"<styleSheet><fonts><font><sz val="11"/><color rgb="FF000000"/></font></fonts><fills><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="solid"><fgColor theme="4" tint="0.4"/></patternFill></fill></fills><borders><border/></borders><cellXfs><xf fontId="0" fillId="0" borderId="0"/><xf fontId="0" fillId="1" borderId="0"/></cellXfs></styleSheet>"#),
        ("xl/worksheets/sheet1.xml", br#"<worksheet><cols><col min="1" max="1" style="1"/></cols><sheetData><row r="1"><c r="A1"><v>filled</v></c></row></sheetData></worksheet>"#),
    ]);
    let html = String::from_utf8(convert(request(Format::Xlsx, bytes)).unwrap().bytes).unwrap();
    assert!(html.contains("background-color:#9DC3E6;"));
}

#[test]
fn ods_html_reads_content_xml_and_escapes_cells() {
    let bytes = zip_with(&[
        (
            "mimetype",
            b"application/vnd.oasis.opendocument.spreadsheet",
        ),
        (
            "content.xml",
            br#"<office:document-content xmlns:office="x" xmlns:table="x" xmlns:text="x"><office:body><office:spreadsheet><table:table table:name="ODS"><table:table-column table:style-name="co1"/><table:table-row><table:table-cell office:value-type="string"><text:p>A &amp; &lt;B&gt;</text:p></table:table-cell></table:table-row></table:table></office:spreadsheet></office:body></office:document-content>"#,
        ),
    ]);

    let output = convert(request(Format::Ods, bytes)).unwrap();
    let html = String::from_utf8(output.bytes).unwrap();
    assert!(html.contains("ODS"));
    assert!(html.contains("A &amp; &lt;B&gt;"));
    assert_eq!(output.content_type, "text/html; charset=utf-8");
}
