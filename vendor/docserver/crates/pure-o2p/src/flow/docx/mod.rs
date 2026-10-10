//! DOCX 解析。

use super::*;

mod paragraph;
mod run;
mod theme;
pub(crate) use paragraph::*;
pub(crate) use run::*;
pub(crate) use theme::*;

/// 按节边界把 `docGrid@charSpace` 分配给每个段落。
pub(crate) fn assign_grid_char_space(parsed: &mut FlowOutput) {
    let sections = parsed.sections.clone();
    for (index, paragraph) in parsed.paragraphs.iter_mut().enumerate() {
        let section = sections
            .iter()
            .rev()
            .find(|section| section.paragraph_start <= index);
        paragraph.grid_char_space = section
            .and_then(|section| section.layout.doc_grid.as_ref())
            .and_then(|grid| grid.char_space)
            .filter(|value| value.is_finite() && *value > 0.0)
            .unwrap_or(0.0);
    }
}

pub(crate) fn parse_docx(
    xml: &Document<'_>,
    styles: Option<&Document<'_>>,
    numbering: Option<&DocxNumbering>,
    header: Option<HeaderFooter>,
    footer: Option<HeaderFooter>,
    package: &Package,
    relationships: &HashMap<String, String>,
) -> Result<FlowOutput, ConvertError> {
    let body = xml
        .descendants()
        .find(|node| local(node) == "body")
        .ok_or_else(|| ConvertError::InvalidInput("DOCX body is missing".into()))?;
    let default_size = styles
        .and_then(|doc| find_style_size(doc, "Normal"))
        .unwrap_or(11.0);
    let mut paragraphs = Vec::new();
    let mut model = FlowDocument::new();
    let mut tables = 0;
    let mut table_rows = Vec::new();
    let mut table_has_text = Vec::new();
    let mut table_details = Vec::new();
    let mut images = 0;
    let mut drawings = Vec::new();
    let mut body_blocks = Vec::new();
    let mut fields = Vec::new();
    let mut warnings = Vec::new();
    let mut header_distance = 0.0;
    let mut footer_distance = 0.0;
    let mut list_counters = DocxListCounters::default();
    let mut sections = Vec::new();
    let mut has_paragraph_section = false;
    // 段落级 `sectPr` 记录 `(该段索引, 布局, 分节符)`：它描述的是**在此段结束**的节，
    // 不是从此段开始的节（OOXML 语义）。
    let mut paragraph_sections: Vec<(usize, SectionLayout, SectionBreak)> = Vec::new();
    let default_section = default_section_layout();

    for node in block_level_nodes(&body) {
        match local(&node) {
            "p" => {
                if has_ancestor(&node, "tbl") || has_ancestor(&node, "txbxContent") {
                    continue;
                }
                if let Some(section_node) = node
                    .children()
                    .find(|child| local(child) == "pPr")
                    .and_then(|properties| {
                        properties.children().find(|child| local(child) == "sectPr")
                    })
                {
                    has_paragraph_section = true;
                    paragraph_sections.push((
                        paragraphs.len(),
                        parse_section_layout(&section_node, &default_section),
                        parse_section_break(&section_node),
                    ));
                }
                let style_id = node
                    .descendants()
                    .find(|n| local(n) == "pStyle")
                    .and_then(|n| attr(&n, "val"));
                let inherited_size = style_id
                    .and_then(|id| styles.and_then(|doc| find_style_size_inherited(doc, id)))
                    .unwrap_or(default_size);
                // 仅当同一段内有多个内联图片时才保留在文本流；单图继续作为独立块，
                // 避免图片高度重复参与段落分页。
                let inline_images = node.descendants().filter(|child| {
                    local(child) == "drawing"
                        && child.descendants().any(|inner| local(&inner) == "inline")
                });
                let inline_count = inline_images.count();
                let inline_drawings = (inline_count >= 2).then_some((package, relationships));
                let paragraph = parse_docx_paragraph(
                    &node,
                    inherited_size,
                    style_id,
                    styles,
                    &mut fields,
                    &mut warnings,
                    inline_drawings,
                );
                let mut paragraph = paragraph;
                let style_fallback = styles.and_then(|styles| style_numbering(styles, style_id));
                apply_docx_numbering_with(
                    &node,
                    numbering,
                    &mut list_counters,
                    &mut paragraph,
                    style_fallback,
                );
                model.paragraphs.push(Paragraph::with_list(
                    &paragraph.text,
                    paragraph.list_label.clone(),
                    paragraph.list_level,
                ));
                paragraphs.push(paragraph);
                model.blocks.push(FlowBlock::Paragraph(Paragraph::with_list(
                    paragraphs
                        .last()
                        .map(|value| value.text.as_str())
                        .unwrap_or_default(),
                    paragraphs.last().and_then(|value| value.list_label.clone()),
                    paragraphs
                        .last()
                        .map(|value| value.list_level)
                        .unwrap_or_default(),
                )));
                body_blocks.push(FlowBodyBlock::Paragraph(paragraphs.len() - 1));
                for drawing_node in node.descendants().filter(|child| local(child) == "drawing") {
                    if drawing_node
                        .ancestors()
                        .any(|ancestor| matches!(local(&ancestor), "tbl" | "txbxContent"))
                    {
                        continue;
                    }
                    images += 1;
                    // 同段多个内联图片已附加到段落 run，不再作为独立块。
                    if inline_count >= 2
                        && drawing_node
                            .descendants()
                            .any(|child| local(&child) == "inline")
                    {
                        continue;
                    }
                    if let Some(drawing) = parse_docx_drawing(
                        &drawing_node,
                        package,
                        relationships,
                        &mut warnings,
                        numbering,
                        styles,
                    ) {
                        drawings.push(drawing);
                        body_blocks.push(FlowBodyBlock::Drawing(drawings.len() - 1));
                    }
                }
                // VML：w:pict / v:shape（含 mc:AlternateContent 的 Fallback）。
                for pict_node in node.descendants().filter(|child| local(child) == "pict") {
                    if pict_node
                        .ancestors()
                        .any(|ancestor| matches!(local(&ancestor), "tbl" | "txbxContent"))
                    {
                        continue;
                    }
                    if vml_fallback_shadowed(&pict_node) {
                        continue;
                    }
                    images += 1;
                    for drawing in parse_docx_vml(
                        &pict_node,
                        package,
                        relationships,
                        &mut warnings,
                        numbering,
                        styles,
                    ) {
                        drawings.push(drawing);
                        body_blocks.push(FlowBodyBlock::Drawing(drawings.len() - 1));
                    }
                }
                // OLE 对象（w:object）：画其图标（可用位图直接用，否则通用文件图标）。
                for object_node in node.descendants().filter(|child| local(child) == "object") {
                    if object_node
                        .ancestors()
                        .any(|ancestor| matches!(local(&ancestor), "tbl" | "txbxContent"))
                    {
                        continue;
                    }
                    if object_node
                        .ancestors()
                        .filter(|a| local(a) == "object")
                        .count()
                        > 1
                    {
                        continue;
                    }
                    if let Some(drawing) = parse_ole_object(&object_node, package, relationships) {
                        drawings.push(drawing);
                        body_blocks.push(FlowBodyBlock::Drawing(drawings.len() - 1));
                    }
                }
            }
            "tbl" => {
                if has_ancestor(&node, "tbl") {
                    continue;
                }
                tables += 1;
                let table = parse_docx_table(
                    &node,
                    package,
                    relationships,
                    numbering,
                    styles,
                    &mut warnings,
                );
                table_rows.push(table.rows.len());
                table_has_text.push(
                    table
                        .rows
                        .iter()
                        .any(|row| row.cells.iter().any(|cell| !cell.text.is_empty())),
                );
                table_details.push(table.clone());
                model.blocks.push(FlowBlock::Table(table));
                body_blocks.push(FlowBodyBlock::Table(table_details.len() - 1));
            }
            "drawing" => {
                images += 1;
                if let Some(drawing) = parse_docx_drawing(
                    &node,
                    package,
                    relationships,
                    &mut warnings,
                    numbering,
                    styles,
                ) {
                    drawings.push(drawing);
                    body_blocks.push(FlowBodyBlock::Drawing(drawings.len() - 1));
                }
            }
            "sectPr" => {
                // Section properties are consumed after the body traversal so a paragraph-level
                // sectPr is not mistaken for the final body section.
            }
            _ => {}
        }
    }
    // 按 OOXML 语义构建节：段落级 `sectPr`@i 描述结束于第 i 段的节（覆盖 [start, i]）；
    // 最后一个节由 body 的 `sectPr` 描述（覆盖 [last_i+1, end]）。
    let body_section = body.children().find(|node| local(node) == "sectPr");
    let mut section_start = 0usize;
    for (index, layout, break_type) in paragraph_sections {
        sections.push(FlowSection {
            layout,
            break_type,
            paragraph_start: section_start,
            header: None,
            footer: None,
        });
        section_start = index + 1;
    }
    if let Some(body_section) = body_section {
        sections.push(FlowSection {
            layout: parse_section_layout(&body_section, &default_section),
            break_type: parse_section_break(&body_section),
            paragraph_start: section_start,
            header: None,
            footer: None,
        });
    } else if sections.is_empty() {
        sections.push(FlowSection {
            layout: default_section.clone(),
            break_type: SectionBreak::NextPage,
            paragraph_start: 0,
            header: None,
            footer: None,
        });
    }
    let _ = has_paragraph_section;
    // 统一报告仍未支持的结构（dedup_warnings 会去重）。
    for unsupported in ["altChunk", "oleObject", "object"] {
        if body
            .descendants()
            .any(|node| local(&node) == unsupported.trim_start_matches("w:"))
        {
            warnings.push(warning(
                &format!("unsupported DOCX structure is omitted: {unsupported}"),
                "word/document.xml",
            ));
        }
    }
    let page_size = sections[0].layout.page_size;
    let margins = (sections[0].layout.margins.0, sections[0].layout.margins.2);
    let first_mar = body
        .children()
        .find(|node| local(node) == "sectPr")
        .and_then(|section| section.children().find(|node| local(node) == "pgMar"));
    if let Some(mar) = first_mar {
        header_distance = twips_attr(&mar, "header").unwrap_or(header_distance);
        footer_distance = twips_attr(&mar, "footer").unwrap_or(footer_distance);
    }
    Ok(FlowOutput {
        document: model,
        paragraphs,
        page_size,
        tables,
        table_rows,
        table_has_text,
        table_details,
        images,
        drawings,
        fields,
        warnings,
        header,
        footer,
        margins,
        header_distance,
        footer_distance,
        sections,
        footnotes: Vec::new(),
        endnotes: Vec::new(),
        body: body_blocks,
        comments: Vec::new(),
        even_and_odd_headers: false,
        gutter_at_top: false,
        settings: DocSettings::default(),
        embedded_fonts: Vec::new(),
    })
}

/// 解析 `word/fontTable.xml` 中声明的内嵌字体（`w:embedRegular` 等），读取并
/// 反混淆 `.odttf`，返回 `(文档字体名, 字体字节)`。没有内嵌字体时返回空。
pub(crate) fn parse_embedded_fonts(
    package: &Package,
    opc: Option<&OpcPackage>,
) -> Vec<(String, Vec<u8>)> {
    let Some(font_table) = package
        .read("word/fontTable.xml")
        .ok()
        .and_then(|bytes| std::str::from_utf8(bytes).ok())
        .and_then(|text| Document::parse(text).ok())
    else {
        return Vec::new();
    };
    let mut result = Vec::new();
    for font in font_table
        .descendants()
        .filter(|node| local(node) == "font")
    {
        let Some(family) = attr(&font, "name") else {
            continue;
        };
        for embed in font.children().filter(|child| {
            matches!(
                local(child),
                "embedRegular" | "embedBold" | "embedItalic" | "embedBoldItalic"
            )
        }) {
            let Some(rid) = attr(&embed, "id") else {
                continue;
            };
            let part = opc
                .and_then(|opc| opc.resolve_relationship("word/fontTable.xml", rid).ok())
                .or_else(|| {
                    // 回退：直接读 fontTable 的关系部件。
                    let rels = package.read("word/_rels/fontTable.xml.rels").ok()?;
                    let text = std::str::from_utf8(rels).ok()?;
                    let xml = Document::parse(text).ok()?;
                    let target = xml
                        .descendants()
                        .find(|node| local(node) == "Relationship" && attr(node, "Id") == Some(rid))
                        .and_then(|node| attr(&node, "Target"))?;
                    PackageUri::resolve("word/fontTable.xml", target)
                        .ok()
                        .map(|uri| uri.as_str().to_owned())
                });
            let Some(part) = part else { continue };
            let Ok(mut bytes) = package.read(&part).map(|data| data.to_vec()) else {
                continue;
            };
            if let Some(key) = attr(&embed, "fontKey") {
                deobfuscate_font(&mut bytes, key);
            }
            if looks_like_font(&bytes) {
                result.push((family.to_owned(), bytes));
            }
        }
    }
    result
}

pub(crate) fn looks_like_font(bytes: &[u8]) -> bool {
    if bytes.len() < 4 {
        return false;
    }
    matches!(
        &bytes[..4],
        b"\x00\x01\x00\x00" | b"OTTO" | b"true" | b"ttcf" | b"wOFF"
    )
}

/// 反混淆 Word 内嵌字体：`.odttf` 的前 32 字节用 `fontKey` GUID 的 16 字节
/// 密钥重复 XOR 两次。GUID 采用混合端序（前三个字段按小端）。若混合端序结果
/// 不是合法字体签名，则回退按顺序字节解析。
pub(crate) fn deobfuscate_font(data: &mut [u8], font_key: &str) {
    if data.len() < 32 {
        return;
    }
    let hex: String = font_key
        .chars()
        .filter(|c| c.is_ascii_hexdigit())
        .collect::<String>()
        .to_ascii_lowercase();
    if hex.len() != 32 {
        return;
    }
    let mut raw = [0u8; 16];
    for (index, byte) in raw.iter_mut().enumerate() {
        *byte = u8::from_str_radix(&hex[index * 2..index * 2 + 2], 16).unwrap_or(0);
    }
    // 混合端序：前三个 GUID 字段按小端读取。
    let mixed = [
        raw[3], raw[2], raw[1], raw[0], raw[5], raw[4], raw[7], raw[6], raw[8], raw[9], raw[10],
        raw[11], raw[12], raw[13], raw[14], raw[15],
    ];
    for key in [mixed, raw] {
        let mut trial = data.to_vec();
        for index in 0..32 {
            trial[index] ^= key[index % 16];
        }
        if looks_like_font(&trial) {
            data.copy_from_slice(&trial);
            return;
        }
    }
    // 都不能识别为字体：按混合端序尽力解一次（不校验）。
    for index in 0..32 {
        data[index] ^= mixed[index % 16];
    }
}

pub(crate) fn parse_document_relationships(
    package: &Package,
    opc: Option<&OpcPackage>,
    source: &str,
) -> Result<HashMap<String, String>, ConvertError> {
    if let Some(opc) = opc {
        if let Ok(relations) = opc.relationships(source) {
            let mut result = HashMap::new();
            for relation in relations {
                if relation.external {
                    result.insert(relation.id.clone(), relation.target.clone());
                } else if let Ok(part) = opc.resolve_relationship(source, &relation.id) {
                    result.insert(relation.id.clone(), part);
                }
            }
            return Ok(result);
        }
    }
    let bytes = match package.read("word/_rels/document.xml.rels") {
        Ok(bytes) => bytes,
        Err(_) => return Ok(HashMap::new()),
    };
    let text = std::str::from_utf8(bytes).map_err(|error| {
        ConvertError::InvalidInput(format!("invalid document relationships: {error}"))
    })?;
    let xml = Document::parse(text).map_err(|error| {
        ConvertError::InvalidInput(format!("invalid document relationships XML: {error}"))
    })?;
    let mut result = HashMap::new();
    for relation in xml
        .descendants()
        .filter(|node| local(node) == "Relationship")
    {
        let Some(id) = attr(&relation, "Id") else {
            continue;
        };
        let Some(target) = attr(&relation, "Target") else {
            continue;
        };
        if let Ok(part) = PackageUri::resolve("word/document.xml", target) {
            result.insert(id.to_owned(), part.as_str().to_owned());
        } else if attr(&relation, "TargetMode") == Some("External") {
            result.insert(id.to_owned(), target.to_owned());
        }
    }
    Ok(result)
}

/// 解析任意部件的 `.rels`（如页眉/页脚），返回 `Id -> 部件路径/外部链接`。
pub(crate) fn part_relationships(package: &Package, part: &str) -> HashMap<String, String> {
    let (dir, file) = part.rsplit_once('/').unwrap_or(("", part));
    let rels_part = if dir.is_empty() {
        format!("_rels/{file}.rels")
    } else {
        format!("{dir}/_rels/{file}.rels")
    };
    let Ok(bytes) = package.read(&rels_part) else {
        return HashMap::new();
    };
    let Ok(text) = std::str::from_utf8(bytes) else {
        return HashMap::new();
    };
    let Ok(xml) = Document::parse(text) else {
        return HashMap::new();
    };
    let mut result = HashMap::new();
    for relation in xml
        .descendants()
        .filter(|node| local(node) == "Relationship")
    {
        let Some(id) = attr(&relation, "Id") else {
            continue;
        };
        let Some(target) = attr(&relation, "Target") else {
            continue;
        };
        if attr(&relation, "TargetMode") == Some("External") {
            result.insert(id.to_owned(), target.to_owned());
        } else if let Ok(uri) = PackageUri::resolve(part, target) {
            result.insert(id.to_owned(), uri.as_str().to_owned());
        }
    }
    result
}

pub(crate) fn parse_docx_notes(
    package: &Package,
    relationships: &HashMap<String, String>,
    output: &mut FlowOutput,
) {
    for (kind, target) in [
        ("footnotes", &mut output.footnotes),
        ("endnotes", &mut output.endnotes),
    ] {
        let Some(part) = relationships
            .values()
            .find(|part| part.ends_with(&format!("{kind}.xml")))
        else {
            continue;
        };
        let Ok(bytes) = package.read(part) else {
            continue;
        };
        let Ok(text) = std::str::from_utf8(bytes) else {
            continue;
        };
        let Ok(xml) = Document::parse(text) else {
            continue;
        };
        for note in xml
            .descendants()
            .filter(|node| local(node) == kind.trim_end_matches('s'))
        {
            let id = attr(&note, "id").unwrap_or_default();
            if id.starts_with('-') {
                continue;
            }
            let value = note
                .descendants()
                .filter(|child| local(child) == "t")
                .filter_map(|child| child.text())
                .collect::<String>();
            let paragraphs = note
                .children()
                .filter(|child| local(child) == "p")
                .map(|paragraph| {
                    paragraph
                        .descendants()
                        .filter(|child| local(child) == "t")
                        .filter_map(|child| child.text())
                        .collect::<String>()
                })
                .filter(|value| !value.is_empty())
                .collect::<Vec<_>>();
            if !value.is_empty() {
                target.push(FlowNote {
                    citation: id.to_owned(),
                    text: value,
                    paragraphs,
                });
            }
        }
    }
}

pub(crate) fn parse_docx_comments(
    package: &Package,
    relationships: &HashMap<String, String>,
    output: &mut FlowOutput,
) {
    let Some(part) = relationships
        .values()
        .find(|part| part.ends_with("comments.xml"))
    else {
        return;
    };
    let Ok(bytes) = package.read(part) else {
        return;
    };
    let Ok(text) = std::str::from_utf8(bytes) else {
        return;
    };
    let Ok(xml) = Document::parse(text) else {
        return;
    };
    for comment in xml.descendants().filter(|node| local(node) == "comment") {
        let id = attr(&comment, "id").unwrap_or_default();
        let text = comment
            .descendants()
            .filter(|child| local(child) == "t")
            .filter_map(|child| child.text())
            .collect::<String>();
        let paragraphs = comment
            .descendants()
            .filter(|child| local(child) == "p")
            .map(|paragraph| {
                paragraph
                    .descendants()
                    .filter(|child| local(child) == "t")
                    .filter_map(|child| child.text())
                    .collect::<String>()
            })
            .filter(|value| !value.is_empty())
            .collect::<Vec<_>>();
        if !text.is_empty() {
            output.comments.push(FlowNote {
                citation: format!("comment {id}"),
                text,
                paragraphs,
            });
        }
    }
    if !output.comments.is_empty() {
        output.warnings.push(warning(
            "comments are rendered in the document notes area",
            "word/comments.xml",
        ));
    }
}

pub(crate) fn default_section_layout() -> SectionLayout {
    SectionLayout {
        page_size: (595.0, 842.0),
        margins: (40.0, 40.0, 40.0, 40.0),
        gutter: 0.0,
        mirror_margins: false,
        title_page: false,
        page_num_start: None,
        page_num_fmt: "decimal".into(),
        columns: vec![SectionColumn {
            width: None,
            space: 0.0,
        }],
        doc_grid: None,
        vertical_align: "top".into(),
        text_direction: TextDirection::LeftToRight,
        column_separator: false,
        page_borders: PageBorders::default(),
        line_numbers: None,
    }
}

pub(crate) fn parse_section_layout(node: &Node<'_, '_>, default: &SectionLayout) -> SectionLayout {
    let mut layout = default.clone();
    if let Some(size) = node.children().find(|child| local(child) == "pgSz") {
        let width = twips_attr(&size, "w").unwrap_or(default.page_size.0);
        let height = twips_attr(&size, "h").unwrap_or(default.page_size.1);
        layout.page_size = if attr(&size, "orient") == Some("landscape") {
            (width.max(height), width.min(height))
        } else {
            (width, height)
        };
    }
    if let Some(margins) = node.children().find(|child| local(child) == "pgMar") {
        layout.margins = (
            twips_attr(&margins, "top").unwrap_or(default.margins.0),
            twips_attr(&margins, "right").unwrap_or(default.margins.1),
            twips_attr(&margins, "bottom").unwrap_or(default.margins.2),
            twips_attr(&margins, "left").unwrap_or(default.margins.3),
        );
        layout.gutter = twips_attr(&margins, "gutter").unwrap_or(default.gutter);
    }
    layout.mirror_margins = node
        .children()
        .any(|child| local(&child) == "mirrorMargins");
    layout.title_page = node.children().any(|child| local(&child) == "titlePg");
    if let Some(page_num) = node.children().find(|child| local(child) == "pgNumType") {
        layout.page_num_start = attr(&page_num, "start").and_then(|value| value.parse().ok());
        layout.page_num_fmt = attr(&page_num, "fmt").unwrap_or("decimal").into();
    }
    if let Some(columns) = node.children().find(|child| local(child) == "cols") {
        let count = attr(&columns, "num")
            .and_then(|value| value.parse::<usize>().ok())
            .unwrap_or(1)
            .max(1);
        let default_space = twips_attr(&columns, "space").unwrap_or(0.0);
        layout.column_separator = matches!(attr(&columns, "sep"), Some("1" | "true" | "on"));
        let equal_width = attr(&columns, "equalWidth").unwrap_or("1") != "0";
        let explicit = columns
            .children()
            .filter(|child| local(child) == "col")
            .map(|column| SectionColumn {
                width: twips_attr(&column, "w"),
                space: twips_attr(&column, "space").unwrap_or(default_space),
            })
            .collect::<Vec<_>>();
        layout.columns = if explicit.is_empty() {
            (0..count)
                .map(|_| SectionColumn {
                    width: None,
                    space: default_space,
                })
                .collect()
        } else if equal_width {
            explicit
                .into_iter()
                .take(count)
                .chain(std::iter::repeat(SectionColumn {
                    width: None,
                    space: default_space,
                }))
                .take(count)
                .collect()
        } else {
            explicit
        };
    }
    layout.doc_grid = node
        .children()
        .find(|child| local(child) == "docGrid")
        .map(|grid| DocGrid {
            line_pitch: if matches!(attr(&grid, "type"), Some("lines" | "linesAndChars")) {
                twips_attr(&grid, "linePitch")
            } else {
                None
            },
            char_space: decode_doc_grid_char_space(&grid),
        });
    // 节垂直对齐与文本方向。
    if let Some(align) = node.children().find(|child| local(child) == "vAlign") {
        layout.vertical_align = attr(&align, "val").unwrap_or("top").to_owned();
    }
    if let Some(direction) = node
        .children()
        .find(|child| local(child) == "textDirection")
    {
        layout.text_direction = match attr(&direction, "val").unwrap_or_default() {
            "rl" => TextDirection::RightToLeft,
            _ => TextDirection::LeftToRight,
        };
    }
    // 行号。
    if let Some(ln) = node.children().find(|child| local(child) == "lnNumType") {
        layout.line_numbers = Some(LineNumbers {
            count_by: attr(&ln, "countBy")
                .and_then(|v| v.parse().ok())
                .unwrap_or(1)
                .max(1),
            start: attr(&ln, "start").and_then(|v| v.parse().ok()).unwrap_or(1),
            restart: attr(&ln, "restart").unwrap_or("newPage").to_owned(),
            distance: twips_attr(&ln, "distance").unwrap_or(18.0),
        });
    }
    // 页边框。
    if let Some(borders) = node.children().find(|child| local(child) == "pgBorders") {
        for side in ["top", "bottom", "left", "right"] {
            let value = borders
                .children()
                .find(|child| local(child) == side)
                .and_then(parse_border);
            match side {
                "top" => layout.page_borders.top = value,
                "bottom" => layout.page_borders.bottom = value,
                "left" => layout.page_borders.left = value,
                _ => layout.page_borders.right = value,
            }
        }
        layout.page_borders.offset_from = attr(&borders, "offsetFrom").unwrap_or("page").to_owned();
        layout.page_borders.applies_to =
            attr(&borders, "appliesTo").unwrap_or("allPages").to_owned();
    }
    layout
}

/// `w:docGrid@charSpace` 解码为字符网格宽度（pt）。
/// 取值：高 20 位为整数部分，低 12 位为小数部分（LO `PropertyMap.cxx:2002`）。
pub(crate) fn decode_doc_grid_char_space(grid: &Node<'_, '_>) -> Option<f64> {
    let raw = attr(grid, "charSpace")?.parse::<i64>().ok()?;
    let main = (raw & 0xFFFFF000) >> 12;
    let fraction = (raw & 0x00000FFF) as f64 / 0xFFF as f64;
    let value = main as f64 + fraction;
    (value > 0.0).then_some(value)
}

pub(crate) fn parse_section_break(node: &Node<'_, '_>) -> SectionBreak {
    match node
        .children()
        .find(|child| local(child) == "type")
        .and_then(|child| attr(&child, "val"))
    {
        Some("continuous") => SectionBreak::Continuous,
        Some("evenPage") => SectionBreak::EvenPage,
        Some("oddPage") => SectionBreak::OddPage,
        _ => SectionBreak::NextPage,
    }
}

/// Block-level body children in document order, descending through wrappers
/// such as structured document tags (`w:sdt/w:sdtContent`) and custom XML so
/// their paragraphs and tables are not dropped.
pub(crate) fn block_level_nodes<'a, 'input>(body: &Node<'a, 'input>) -> Vec<Node<'a, 'input>> {
    let mut result = Vec::new();
    collect_block_level(body, &mut result);
    result
}

pub(crate) fn collect_block_level<'a, 'input>(
    parent: &Node<'a, 'input>,
    result: &mut Vec<Node<'a, 'input>>,
) {
    for child in parent.children().filter(|node| node.is_element()) {
        match local(&child) {
            "sdt" | "customXml" | "smartTag" | "sdtContent" => collect_block_level(&child, result),
            _ => result.push(child),
        }
    }
}

pub(crate) fn has_ancestor(node: &Node<'_, '_>, name: &str) -> bool {
    node.parent().is_some_and(|parent| {
        local(&parent) == name || parent.ancestors().any(|ancestor| local(&ancestor) == name)
    })
}

pub(crate) fn find_style<'a>(doc: &'a Document<'_>, id: &str) -> Option<Node<'a, 'a>> {
    doc.descendants()
        .find(|node| local(node) == "style" && attr(node, "styleId") == Some(id))
}

pub(crate) fn parse_docx_header_footer(
    package: &Package,
    document: &Document<'_>,
    styles: Option<&Document<'_>>,
) -> (
    Option<HeaderFooter>,
    Option<HeaderFooter>,
    Vec<(Option<HeaderFooter>, Option<HeaderFooter>)>,
) {
    let relationships = package
        .read("word/_rels/document.xml.rels")
        .ok()
        .and_then(|bytes| std::str::from_utf8(bytes).ok())
        .and_then(|text| Document::parse(text).ok());
    let sections: Vec<_> = document
        .descendants()
        .filter(|node| local(node) == "sectPr")
        .collect();
    let Some(relationships) = relationships else {
        return (None, None, Vec::new());
    };
    if sections.is_empty() {
        return (None, None, Vec::new());
    }
    let load = |section: &Node<'_, '_>, kind: &str, variant: &str| -> Option<HeaderFooter> {
        let reference = section.children().find(|node| {
            local(node) == format!("{kind}Reference")
                && attr(node, "type").unwrap_or("default") == variant
        })?;
        let id = attr(&reference, "id")?;
        let target = relationships
            .descendants()
            .find(|node| local(node) == "Relationship" && attr(node, "Id") == Some(id))
            .and_then(|node| attr(&node, "Target"))?;
        let target = target.trim_start_matches('/').replace('\\', "/");
        let part = if target.starts_with("word/") {
            target
        } else {
            format!("word/{target}")
        };
        let bytes = package.read(&part).ok()?;
        let text = std::str::from_utf8(bytes).ok()?;
        let xml = Document::parse(text).ok()?;
        let paragraphs: Vec<_> = xml
            .descendants()
            .filter(|node| local(node) == "p")
            .map(|p| {
                let style = p
                    .descendants()
                    .find(|n| local(n) == "pStyle")
                    .and_then(|n| attr(&n, "val"));
                parse_docx_paragraph(
                    &p,
                    11.0,
                    style,
                    styles,
                    &mut Vec::new(),
                    &mut Vec::new(),
                    None,
                )
            })
            .collect();
        let rels = part_relationships(package, &part);
        let mut drawings = Vec::new();
        for drawing in xml.descendants().filter(|node| local(node) == "drawing") {
            if let Some(value) =
                parse_docx_drawing(&drawing, package, &rels, &mut Vec::new(), None, styles)
            {
                drawings.push(value);
            }
        }
        for pict in xml.descendants().filter(|node| local(node) == "pict") {
            if vml_fallback_shadowed(&pict) {
                continue;
            }
            drawings.extend(parse_docx_vml(
                &pict,
                package,
                &rels,
                &mut Vec::new(),
                None,
                styles,
            ));
        }
        // 页眉/页脚里的纯文本框（无图片）其文字已由上面的 `paragraphs` 承载并按页
        // 解析字段；若再作为浮动对象绘制，会在页眉/页脚区外重复出现一份缓存文本
        // （如「第 2 页 共 4 页」）。这里丢弃没有图片的文本框绘制项，避免重复。
        drawings.retain(|drawing| drawing.image.is_some() || drawing.text.is_none());
        Some(HeaderFooter {
            text: paragraphs
                .iter()
                .map(|p| {
                    p.runs
                        .iter()
                        .filter(|r| !r.page_field)
                        .map(|r| r.text.as_str())
                        .collect::<String>()
                })
                .collect(),
            page_field: paragraphs
                .iter()
                .any(|p| p.runs.iter().any(|r| r.page_field)),
            paragraphs,
            drawings,
            even: None,
            first: None,
        })
    };
    let build = |section: &Node<'_, '_>,
                 previous: Option<&(Option<HeaderFooter>, Option<HeaderFooter>)>|
     -> (Option<HeaderFooter>, Option<HeaderFooter>) {
        let title_page = section.children().any(|node| local(&node) == "titlePg");
        // Absent reference links to the previous section (link-to-previous).
        let mut header = load(section, "header", "default")
            .or_else(|| previous.and_then(|previous| previous.0.clone()));
        let mut footer = load(section, "footer", "default")
            .or_else(|| previous.and_then(|previous| previous.1.clone()));
        if let Some(header) = header.as_mut() {
            if let Some(even) = load(section, "header", "even") {
                header.even = Some(Box::new(even));
            }
            if title_page {
                if let Some(first) = load(section, "header", "first") {
                    header.first = Some(Box::new(first));
                }
            }
        }
        if let Some(footer) = footer.as_mut() {
            if let Some(even) = load(section, "footer", "even") {
                footer.even = Some(Box::new(even));
            }
            if title_page {
                if let Some(first) = load(section, "footer", "first") {
                    footer.first = Some(Box::new(first));
                }
            }
        }
        (header, footer)
    };
    let mut result = Vec::new();
    let mut previous: Option<(Option<HeaderFooter>, Option<HeaderFooter>)> = None;
    for section in &sections {
        let current = build(section, previous.as_ref());
        previous = Some(current.clone());
        result.push(current);
    }
    let (header, footer) = result.last().cloned().unwrap_or((None, None));
    (header, footer, result)
}

pub(crate) fn find_style_size(doc: &Document<'_>, id: &str) -> Option<f64> {
    doc.descendants()
        .find(|node| local(node) == "style" && attr(node, "styleId") == Some(id))
        .and_then(|style| style.descendants().find(|node| local(node) == "sz"))
        .and_then(|node| attr(&node, "val"))
        .and_then(|value| value.parse::<f64>().ok())
        .map(|value| value / 2.0)
}

pub(crate) fn find_style_size_inherited(doc: &Document<'_>, id: &str) -> Option<f64> {
    let mut current = Some(id);
    for _ in 0..32 {
        let style = current.and_then(|name| {
            doc.descendants()
                .find(|node| local(node) == "style" && attr(node, "styleId") == Some(name))
        })?;
        if let Some(size) = style
            .descendants()
            .find(|node| local(node) == "sz")
            .and_then(|node| attr(&node, "val"))
            .and_then(|value| value.parse::<f64>().ok())
        {
            return Some(size / 2.0);
        }
        current = style
            .children()
            .find(|node| local(node) == "basedOn")
            .and_then(|node| attr(&node, "val"));
    }
    None
}
