//! ODT 解析。

use super::*;

pub fn odt_to_flow<R: Read + Seek>(reader: R) -> Result<FlowOutput, ConvertError> {
    let package = Package::open(reader)?;
    let content = package.read("content.xml")?;
    let styles = package.read("styles.xml").ok().and_then(|bytes| {
        std::str::from_utf8(bytes)
            .ok()
            .and_then(|text| Document::parse(text).ok())
    });
    let content_text = std::str::from_utf8(content)
        .map_err(|error| ConvertError::InvalidInput(format!("invalid ODT content.xml: {error}")))?;
    if content_text.len() > crate::package::MAX_XML_BYTES {
        return Err(ConvertError::InvalidInput(
            "ODT content.xml exceeds the size limit".into(),
        ));
    }
    let xml = Document::parse(content_text)
        .map_err(|error| ConvertError::InvalidInput(format!("invalid ODT content.xml: {error}")))?;
    parse_odt(&package, &xml, styles.as_ref())
}

pub fn odt_to_pdf(bytes: &[u8]) -> Result<Output, ConvertError> {
    odt_to_pdf_with_options(bytes, &crate::Options::default())
}

pub fn odt_to_pdf_with_options(
    bytes: &[u8],
    options: &crate::Options,
) -> Result<Output, ConvertError> {
    render_inner(
        odt_to_flow(Cursor::new(bytes))?,
        None,
        options.font_path.as_deref(),
        &options.font_dirs,
        options.substitution.as_deref(),
        options.progress.as_ref(),
    )
}

pub(crate) fn parse_odt(
    package: &Package,
    xml: &Document<'_>,
    styles: Option<&Document<'_>>,
) -> Result<FlowOutput, ConvertError> {
    let mut model = FlowDocument::new();
    let mut paragraphs = Vec::new();
    let mut fields = Vec::new();
    let mut table_details = Vec::new();
    let mut drawings = Vec::new();
    let mut footnotes = Vec::new();
    let mut endnotes = Vec::new();
    let mut body_blocks = Vec::new();
    let mut list_number = 0usize;
    for node in xml
        .descendants()
        .filter(|node| matches!(local(node), "p" | "h"))
    {
        if node
            .ancestors()
            .any(|parent| matches!(local(&parent), "note-body" | "table-cell"))
        {
            continue;
        }
        let text = collect_odt_text(&node);
        if text.is_empty() {
            continue;
        }
        let style_name = attr(&node, "style-name");
        let mut paragraph = FlowParagraph::default();
        paragraph.text = text;
        for style in odt_style_chain(xml, styles, style_name, "paragraph") {
            apply_odt_paragraph_style(&mut paragraph, Some(&style));
        }
        apply_odt_paragraph_style(&mut paragraph, Some(&node));
        paragraph.runs = parse_odt_runs(&node, styles, style_name);
        paragraph.fields = parse_odt_fields(&node);
        fields.extend(paragraph.fields.iter().map(|field| field.code.clone()));
        if node.ancestors().any(|parent| local(&parent) == "list") {
            list_number += 1;
            paragraph.list_level = node
                .ancestors()
                .filter(|parent| local(parent) == "list")
                .count()
                .saturating_sub(1);
            let list = node.ancestors().find(|parent| local(parent) == "list");
            let style_name = list.and_then(|list| attr(&list, "style-name"));
            paragraph.list_label = Some(odt_list_label(
                styles,
                style_name,
                paragraph.list_level,
                list_number,
            ));
        }
        model.paragraphs.push(Paragraph::with_list(
            &paragraph.text,
            paragraph.list_label.clone(),
            paragraph.list_level,
        ));
        paragraphs.push(paragraph);
        body_blocks.push(FlowBodyBlock::Paragraph(paragraphs.len() - 1));
    }
    for table in xml.descendants().filter(|node| local(node) == "table") {
        if table
            .ancestors()
            .skip(1)
            .any(|parent| local(&parent) == "table")
        {
            continue;
        }
        let parsed = parse_odt_table(&table);
        table_details.push(parsed.clone());
        model.blocks.push(FlowBlock::Table(parsed));
        body_blocks.push(FlowBodyBlock::Table(table_details.len() - 1));
    }
    for frame in xml.descendants().filter(|node| local(node) == "frame") {
        if frame
            .ancestors()
            .any(|parent| local(&parent) == "table-cell")
        {
            continue;
        }
        let Some(image_node) = frame.descendants().find(|node| local(node) == "image") else {
            continue;
        };
        let Some(path) = attr(&image_node, "href") else {
            continue;
        };
        let Some(data) = package.read(path.trim_start_matches('/')).ok() else {
            continue;
        };
        let content_type = match path
            .rsplit_once('.')
            .map(|(_, ext)| ext.to_ascii_lowercase())
            .as_deref()
        {
            Some("png") => "image/png",
            Some("jpg" | "jpeg") => "image/jpeg",
            Some("gif") => "image/gif",
            _ => "application/octet-stream",
        };
        drawings.push(FlowDrawing {
            image: Some(crate::model::geometry::Image::new(
                path,
                data.to_vec(),
                content_type,
            )),
            text: None,
            width: odt_length(attr(&frame, "width")).unwrap_or(0.0),
            height: odt_length(attr(&frame, "height")).unwrap_or(0.0),
            x: None,
            y: None,
            behind_doc: false,
            wrap_square: false,
            horizontal: None,
            vertical: None,
            wrap_top_bottom: false,
            z_index: None,
            diagram_nodes: Vec::new(),
            fill_color: None,
            stroke_color: None,
            stroke_width: 0.0,
            stroke_style: BorderLineStyle::Single,
            ole_icon: false,
            text_box: None,
        });
        body_blocks.push(FlowBodyBlock::Drawing(drawings.len() - 1));
    }
    for note in xml.descendants().filter(|node| local(node) == "note") {
        let value = FlowNote {
            citation: note
                .children()
                .find(|child| local(child) == "note-citation")
                .map(|node| collect_odt_text(&node))
                .unwrap_or_default(),
            text: note
                .descendants()
                .find(|node| local(node) == "note-body")
                .map(|node| collect_odt_text(&node))
                .unwrap_or_default(),
            paragraphs: note
                .descendants()
                .find(|node| local(node) == "note-body")
                .map(|body| {
                    body.descendants()
                        .filter(|node| matches!(local(node), "p" | "h"))
                        .map(|node| collect_odt_text(&node))
                        .filter(|value| !value.is_empty())
                        .collect::<Vec<_>>()
                })
                .unwrap_or_default(),
        };
        if attr(&note, "note-class") == Some("endnote") {
            endnotes.push(value);
        } else {
            footnotes.push(value);
        }
    }
    body_blocks.clear();
    let mut paragraph_index = 0usize;
    let mut table_index = 0usize;
    let mut drawing_index = 0usize;
    for node in xml.descendants().filter(|node| node.is_element()) {
        match local(&node) {
            "p" | "h"
                if !node.ancestors().any(|parent| {
                    matches!(local(&parent), "note-body" | "table-cell" | "table")
                }) =>
            {
                if paragraph_index < paragraphs.len() {
                    body_blocks.push(FlowBodyBlock::Paragraph(paragraph_index));
                    paragraph_index += 1;
                }
            }
            "table" if !node.ancestors().any(|parent| local(&parent) == "table") => {
                if table_index < table_details.len() {
                    body_blocks.push(FlowBodyBlock::Table(table_index));
                    table_index += 1;
                }
            }
            "frame" if node.descendants().any(|child| local(&child) == "image") => {
                if drawing_index < drawings.len() {
                    body_blocks.push(FlowBodyBlock::Drawing(drawing_index));
                    drawing_index += 1;
                }
            }
            _ => {}
        }
    }
    let layout = parse_odt_layout(styles);
    let (header, footer) = parse_odt_header_footer(styles, &layout.1);
    Ok(FlowOutput {
        document: model,
        paragraphs,
        page_size: layout.0.page_size,
        tables: table_details.len(),
        table_rows: table_details.iter().map(|table| table.rows.len()).collect(),
        table_has_text: table_details
            .iter()
            .map(|table| {
                table
                    .rows
                    .iter()
                    .any(|row| row.cells.iter().any(|cell| !cell.text.is_empty()))
            })
            .collect(),
        table_details,
        images: drawings.len(),
        drawings,
        fields,
        warnings: Vec::new(),
        header: header.clone(),
        footer: footer.clone(),
        margins: (layout.0.margins.0, layout.0.margins.2),
        header_distance: 0.0,
        footer_distance: 0.0,
        sections: vec![FlowSection {
            layout: layout.0,
            break_type: SectionBreak::NextPage,
            paragraph_start: 0,
            header,
            footer,
        }],
        footnotes,
        endnotes,
        body: body_blocks,
        comments: Vec::new(),
        even_and_odd_headers: false,
        gutter_at_top: false,
        settings: DocSettings::default(),
        embedded_fonts: Vec::new(),
    })
}

pub(crate) fn odt_style<'a, 'input>(
    doc: &'a Document<'input>,
    name: &str,
    family: &str,
) -> Option<Node<'a, 'input>> {
    doc.descendants().find(|node| {
        local(node) == "style"
            && attr(node, "name") == Some(name)
            && attr(node, "family").is_none_or(|value| value == family)
    })
}

// Automatic styles override named styles; apply ancestors before their children.
pub(crate) fn odt_style_chain<'a, 'input>(
    content: &'a Document<'input>,
    styles: Option<&'a Document<'input>>,
    name: Option<&str>,
    family: &str,
) -> Vec<Node<'a, 'input>> {
    let mut chain = Vec::new();
    let mut current = name;
    while let Some(name) = current {
        let Some(style) = odt_style(content, name, family)
            .or_else(|| styles.and_then(|doc| odt_style(doc, name, family)))
        else {
            break;
        };
        if chain.contains(&style) || chain.len() >= 32 {
            break;
        }
        chain.push(style);
        current = attr(&style, "parent-style-name");
    }
    if let Some(default) = styles
        .unwrap_or(content)
        .descendants()
        .find(|node| local(node) == "default-style" && attr(node, "family") == Some(family))
    {
        chain.push(default);
    }
    chain.reverse();
    chain
}

pub(crate) fn odt_length(value: Option<&str>) -> Option<f64> {
    let value = value?.trim();
    for (unit, scale) in [
        ("pt", 1.0),
        ("cm", 72.0 / 2.54),
        ("mm", 72.0 / 25.4),
        ("in", 72.0),
        ("pc", 12.0),
        ("px", 0.75),
    ] {
        if let Some(number) = value.strip_suffix(unit) {
            return number
                .trim()
                .parse::<f64>()
                .ok()
                .filter(|n| n.is_finite())
                .map(|n| n * scale);
        }
    }
    (value == "0").then_some(0.0)
}

pub(crate) fn apply_odt_paragraph_style(
    paragraph: &mut FlowParagraph,
    style: Option<&Node<'_, '_>>,
) {
    let Some(style) = style else {
        return;
    };
    let properties = style
        .children()
        .find(|node| local(node) == "paragraph-properties")
        .unwrap_or(*style);
    if let Some(align) = attr(&properties, "text-align") {
        paragraph.alignment = match align {
            "center" => ParagraphAlignment::Center,
            "right" => ParagraphAlignment::Right,
            "justify" => ParagraphAlignment::Both,
            "start" => ParagraphAlignment::Start,
            "end" => ParagraphAlignment::End,
            _ => ParagraphAlignment::Left,
        };
    }
    for (name, target) in [
        ("margin-left", &mut paragraph.left_indent),
        ("margin-right", &mut paragraph.right_indent),
        ("margin-top", &mut paragraph.spacing_before),
        ("margin-bottom", &mut paragraph.spacing_after),
    ] {
        if let Some(value) = odt_length(attr(&properties, name)) {
            *target = value;
        }
    }
    if let Some(indent) = odt_length(attr(&properties, "text-indent")) {
        paragraph.first_line_indent = indent.max(0.0);
        paragraph.hanging_indent = (-indent).max(0.0);
    }
    if let Some(height) = attr(&properties, "line-height") {
        paragraph.line_spacing = height
            .strip_suffix('%')
            .and_then(|value| value.parse::<f64>().ok())
            .map(|value| value / 100.0)
            .or_else(|| odt_length(Some(height)).map(|value| value / 11.0));
    }
    if let Some(value) = attr(&properties, "background-color") {
        paragraph.shading =
            (value != "transparent").then(|| value.trim_start_matches('#').to_owned());
    }
    if let Some(value) = attr(&properties, "keep-with-next") {
        paragraph.keep_next = value == "always";
    }
    if let Some(value) = attr(&properties, "keep-together") {
        paragraph.keep_lines = value == "always";
    }
    if let Some(value) = attr(&properties, "break-before") {
        paragraph.page_break_before = value == "page";
    }
}

pub(crate) fn apply_odt_run_style(run: &mut FlowRun, style: Node<'_, '_>) {
    let Some(properties) = style
        .children()
        .find(|node| local(node) == "text-properties")
    else {
        return;
    };
    if let Some(value) = attr(&properties, "font-weight") {
        run.bold = Some(value == "bold" || value.parse::<u16>().is_ok_and(|n| n >= 600));
    }
    if let Some(value) = attr(&properties, "font-style") {
        run.italic = Some(matches!(value, "italic" | "oblique"));
    }
    if let Some(value) = attr(&properties, "text-underline-style") {
        run.underline = Some(value != "none");
    }
    if let Some(value) = attr(&properties, "text-line-through-style") {
        run.strike = Some(value != "none");
    }
    if let Some(value) = attr(&properties, "color").and_then(|value| Color::parse(value).ok()) {
        run.color = Some(value);
    }
    if let Some(value) = attr(&properties, "font-size") {
        if let Some(size) = odt_length(Some(value)) {
            run.font_size = Some(size);
        } else if let Some(percent) = value
            .strip_suffix('%')
            .and_then(|value| value.parse::<f64>().ok())
        {
            run.font_size = Some(run.font_size.unwrap_or(11.0) * percent / 100.0);
        }
    }
}

pub(crate) fn odt_inline_text(node: &Node<'_, '_>) -> Option<String> {
    if node.is_text() {
        return Some(node.text().unwrap_or_default().to_owned());
    }
    match local(node) {
        "s" => Some(
            " ".repeat(
                attr(node, "c")
                    .and_then(|value| value.parse::<usize>().ok())
                    .unwrap_or(1)
                    .min(100_000),
            ),
        ),
        "tab" => Some("\t".into()),
        "line-break" => Some("\n".into()),
        "note" => Some(format!(
            "[{}]",
            node.children()
                .find(|child| local(child) == "note-citation")
                .map(|child| collect_odt_text(&child))
                .unwrap_or_default()
        )),
        "frame" => Some(String::new()),
        _ => None,
    }
}

pub(crate) fn parse_odt_runs(
    node: &Node<'_, '_>,
    styles: Option<&Document<'_>>,
    style_name: Option<&str>,
) -> Vec<FlowRun> {
    fn visit(
        node: Node<'_, '_>,
        styles: Option<&Document<'_>>,
        inherited: &FlowRun,
        runs: &mut Vec<FlowRun>,
    ) {
        if let Some(text) = odt_inline_text(&node) {
            if !text.is_empty() {
                let mut run = inherited.clone();
                run.text = text;
                runs.push(run);
            }
            return;
        }
        let mut run = inherited.clone();
        for style in odt_style_chain(node.document(), styles, attr(&node, "style-name"), "text") {
            apply_odt_run_style(&mut run, style);
        }
        for child in node.children() {
            visit(child, styles, &run, runs);
        }
    }
    let mut base = FlowRun {
        text: String::new(),
        bold: None,
        italic: None,
        font_size: Some(11.0),
        underline: None,
        strike: None,
        color: None,
        ..FlowRun::default()
    };
    for style in odt_style_chain(node.document(), styles, style_name, "paragraph") {
        apply_odt_run_style(&mut base, style);
    }
    let mut runs = Vec::new();
    for child in node.children() {
        visit(child, styles, &base, &mut runs);
    }
    runs
}

pub(crate) fn parse_odt_fields(node: &Node<'_, '_>) -> Vec<FlowField> {
    node.descendants()
        .filter(|child| !child.ancestors().any(|parent| local(&parent) == "note"))
        .filter_map(|child| {
            let code = match local(&child) {
                "page-number" => "PAGE",
                "page-count" => "NUMPAGES",
                "date" => "DATE",
                "time" => "TIME",
                _ => return None,
            };
            Some(FlowField {
                code: code.into(),
                cached: collect_odt_text(&child),
                target: None,
            })
        })
        .collect()
}

pub(crate) fn odt_list_label(
    styles: Option<&Document<'_>>,
    style_name: Option<&str>,
    level: usize,
    number: usize,
) -> String {
    let Some(styles) = styles else {
        return format!("{number}.");
    };
    let style = style_name.and_then(|name| {
        styles
            .descendants()
            .find(|node| local(node) == "list-style" && attr(node, "name") == Some(name))
    });
    let level = style.and_then(|style| {
        style
            .children()
            .filter(|node| {
                local(node) == "list-level-style-number" || local(node) == "list-level-style-bullet"
            })
            .nth(level)
    });
    let Some(level) = level else {
        return format!("{number}.");
    };
    if local(&level) == "list-level-style-bullet" {
        return attr(&level, "bullet-char").unwrap_or("•").to_owned();
    }
    let prefix = attr(&level, "prefix").unwrap_or("");
    let suffix = attr(&level, "suffix").unwrap_or(".");
    format!("{prefix}{number}{suffix}")
}

pub(crate) fn parse_odt_table(node: &Node<'_, '_>) -> FlowTable {
    let mut rows = Vec::new();
    for row in node.descendants().filter(|child| {
        local(child) == "table-row"
            && child.ancestors().find(|parent| local(parent) == "table") == Some(*node)
    }) {
        let mut cells = Vec::new();
        for cell in row.children().filter(|child| local(child) == "table-cell") {
            let parsed = FlowTableCell {
                text: cell
                    .descendants()
                    .filter(|child| matches!(local(child), "p" | "h"))
                    .map(|child| collect_odt_text(&child))
                    .collect::<Vec<_>>()
                    .join("\n"),
                paragraphs: cell
                    .children()
                    .filter(|child| matches!(local(child), "p" | "h"))
                    .map(|child| collect_odt_text(&child))
                    .collect(),
                styled_paragraphs: Vec::new(),
                grid_span: attr(&cell, "number-columns-spanned")
                    .and_then(|value| value.parse().ok())
                    .unwrap_or(1),
                vertical_merge: None,
                width: None,
                margins: CellMargins::default(),
                borders: CellBorders::default(),
                shading: None,
                vertical_alignment: "top".into(),
                drawings: Vec::new(),
                paragraph_spacing: Vec::new(),
                paragraph_indent: Vec::new(),
                paragraph_tabs: Vec::new(),
                paragraph_align: Vec::new(),
                paragraph_line: Vec::new(),
                content_order: Vec::new(),
            };
            let count = attr(&cell, "number-columns-repeated")
                .and_then(|value| value.parse::<usize>().ok())
                .unwrap_or(1)
                .min(10_000);
            cells.extend(std::iter::repeat_n(parsed, count));
        }
        let parsed = FlowTableRow {
            cells,
            header: row
                .ancestors()
                .any(|parent| local(&parent) == "table-header-rows"),
            ..FlowTableRow::default()
        };
        let count = attr(&row, "number-rows-repeated")
            .and_then(|value| value.parse::<usize>().ok())
            .unwrap_or(1)
            .min(10_000);
        rows.extend(std::iter::repeat_n(parsed, count));
    }
    FlowTable {
        columns: Vec::new(),
        rows,
        ..FlowTable::default()
    }
}

pub(crate) fn parse_odt_layout(styles: Option<&Document<'_>>) -> (SectionLayout, String) {
    let mut layout = default_section_layout();
    layout.page_size = (612.0, 792.0);
    let Some(styles) = styles else {
        return (layout, String::new());
    };
    let master = styles
        .descendants()
        .find(|node| local(node) == "master-page");
    let name = master
        .and_then(|node| attr(&node, "name"))
        .unwrap_or_default()
        .to_owned();
    let layout_name = master.and_then(|node| attr(&node, "page-layout-name"));
    let properties = styles
        .descendants()
        .find(|node| {
            local(node) == "page-layout"
                && layout_name.is_none_or(|name| attr(node, "name") == Some(name))
        })
        .and_then(|node| {
            node.children()
                .find(|child| local(child) == "page-layout-properties")
        });
    if let Some(properties) = properties {
        if let Some(value) = odt_length(attr(&properties, "page-width")) {
            layout.page_size.0 = value;
        }
        if let Some(value) = odt_length(attr(&properties, "page-height")) {
            layout.page_size.1 = value;
        }
        if let Some(value) = odt_length(attr(&properties, "margin")) {
            layout.margins = (value, value, value, value);
        }
        for (name, target) in [
            ("margin-top", &mut layout.margins.0),
            ("margin-right", &mut layout.margins.1),
            ("margin-bottom", &mut layout.margins.2),
            ("margin-left", &mut layout.margins.3),
        ] {
            if let Some(value) = odt_length(attr(&properties, name)) {
                *target = value;
            }
        }
        let columns = properties
            .children()
            .find(|node| local(node) == "columns")
            .unwrap_or(properties);
        let count = attr(&columns, "column-count")
            .and_then(|value| value.parse::<usize>().ok())
            .unwrap_or(1)
            .clamp(1, 100);
        let gap = odt_length(attr(&columns, "column-gap")).unwrap_or(0.0);
        layout.columns = vec![
            SectionColumn {
                width: None,
                space: gap
            };
            count
        ];
    }
    (layout, name)
}

pub(crate) fn parse_odt_header_footer(
    styles: Option<&Document<'_>>,
    master_name: &str,
) -> (Option<HeaderFooter>, Option<HeaderFooter>) {
    let master = styles.and_then(|doc| {
        doc.descendants()
            .find(|node| local(node) == "master-page" && attr(node, "name") == Some(master_name))
    });
    let load = |kind: &str| {
        let node = master?.children().find(|node| local(node) == kind)?;
        let text = node
            .descendants()
            .filter(|node| matches!(local(node), "p" | "h"))
            .map(|node| {
                node.descendants()
                    .filter(|child| {
                        child.is_text()
                            && !child
                                .ancestors()
                                .any(|parent| local(&parent) == "page-number")
                    })
                    .filter_map(|child| child.text())
                    .collect::<String>()
            })
            .collect::<Vec<_>>()
            .join("\n");
        Some(HeaderFooter {
            text,
            page_field: node.descendants().any(|node| local(&node) == "page-number"),
            paragraphs: Vec::new(),
            drawings: Vec::new(),
            even: None,
            first: None,
        })
    };
    (load("header"), load("footer"))
}

pub(crate) fn collect_odt_text(node: &Node<'_, '_>) -> String {
    if let Some(text) = odt_inline_text(node) {
        return text;
    }
    let mut text = String::new();
    for child in node.children() {
        if child.is_text() {
            text.push_str(child.text().unwrap_or_default());
        } else if child.is_element() {
            text.push_str(&collect_odt_text(&child));
        }
    }
    text
}
