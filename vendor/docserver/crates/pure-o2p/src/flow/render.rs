//! PDF 渲染主循环与入口 API。

use super::*;

pub fn docx_to_flow<R: Read + Seek>(reader: R) -> Result<FlowOutput, ConvertError> {
    let package = Package::open(reader)?;
    let opc = OpcPackage::open(&package).ok();
    let document_part = opc
        .as_ref()
        .and_then(|opc| opc.relationships("/").ok())
        .and_then(|relations| {
            relations.iter().find(|relation| {
                matches!(&relation.kind, RelationshipType::OfficeDocument) && !relation.external
            })
        })
        .and_then(|relation| PackageUri::resolve("/", &relation.target).ok())
        .map(|uri| uri.as_str().to_owned())
        .unwrap_or_else(|| "word/document.xml".into());
    let document = package.read(&document_part)?;
    let styles = package.read("word/styles.xml").ok().and_then(|bytes| {
        std::str::from_utf8(bytes)
            .ok()
            .and_then(|text| Document::parse(text).ok())
    });
    let theme = package
        .read("word/theme/theme1.xml")
        .ok()
        .and_then(|bytes| {
            std::str::from_utf8(bytes)
                .ok()
                .and_then(|text| Document::parse(text).ok())
        });
    let theme_fonts = theme.as_ref().map(parse_theme_fonts).unwrap_or_default();
    let theme_colors = theme.as_ref().map(parse_theme_colors).unwrap_or_default();
    let numbering = package
        .read("word/numbering.xml")
        .ok()
        .and_then(|bytes| std::str::from_utf8(bytes).ok().map(parse_numbering));
    let document_text = std::str::from_utf8(document).map_err(|error| {
        ConvertError::InvalidInput(format!("invalid DOCX document.xml: {error}"))
    })?;
    if document_text.len() > crate::package::MAX_XML_BYTES {
        return Err(ConvertError::InvalidInput(
            "DOCX document.xml exceeds the size limit".into(),
        ));
    }
    let xml = Document::parse(document_text).map_err(|error| {
        ConvertError::InvalidInput(format!("invalid DOCX document.xml: {error}"))
    })?;
    let (header, footer, section_chrome) =
        parse_docx_header_footer(&package, &xml, styles.as_ref());
    let relationships = parse_document_relationships(&package, opc.as_ref(), &document_part)?;
    let mut parsed = parse_docx(
        &xml,
        styles.as_ref(),
        numbering.as_ref(),
        header,
        footer,
        &package,
        &relationships,
    )?;
    parsed.embedded_fonts = parse_embedded_fonts(&package, opc.as_ref());
    if !section_chrome.is_empty() {
        if parsed.sections.len() == section_chrome.len() {
            for (section, (section_header, section_footer)) in
                parsed.sections.iter_mut().zip(section_chrome)
            {
                // A section with no reference of its own keeps the document-level
                // story, so a page number/footer defined once still shows on the
                // pages of sections that omit the reference.
                section.header = section_header.or_else(|| parsed.header.clone());
                section.footer = section_footer.or_else(|| parsed.footer.clone());
            }
        } else if let Some((section_header, section_footer)) = section_chrome.last().cloned() {
            for section in &mut parsed.sections {
                section.header = section_header.clone().or_else(|| parsed.header.clone());
                section.footer = section_footer.clone().or_else(|| parsed.footer.clone());
            }
        }
    }
    parse_docx_notes(&package, &relationships, &mut parsed);
    parse_docx_comments(&package, &relationships, &mut parsed);
    let default_east_asia = default_east_asia_font(styles.as_ref());
    resolve_theme_in_paragraphs(
        &mut parsed.paragraphs,
        &theme_fonts,
        default_east_asia.as_deref(),
        &theme_colors,
    );
    for chrome in [&mut parsed.header, &mut parsed.footer]
        .into_iter()
        .flatten()
    {
        resolve_theme_in_chrome(
            chrome,
            &theme_fonts,
            default_east_asia.as_deref(),
            &theme_colors,
        );
    }
    resolve_theme_in_cells(
        &mut parsed.table_details,
        &theme_fonts,
        default_east_asia.as_deref(),
        &theme_colors,
    );
    for section in &mut parsed.sections {
        if let Some(chrome) = section.header.as_mut() {
            resolve_theme_in_chrome(
                chrome,
                &theme_fonts,
                default_east_asia.as_deref(),
                &theme_colors,
            );
        }
        if let Some(chrome) = section.footer.as_mut() {
            resolve_theme_in_chrome(
                chrome,
                &theme_fonts,
                default_east_asia.as_deref(),
                &theme_colors,
            );
        }
    }
    for field in parsed
        .paragraphs
        .iter()
        .flat_map(|paragraph| paragraph.fields.iter())
    {
        if !matches!(
            field.code.split_whitespace().next().unwrap_or(""),
            "PAGE"
                | "NUMPAGES"
                | "SECTIONPAGES"
                | "SECTION"
                | "SEQ"
                | "REF"
                | "PAGEREF"
                | "DATE"
                | "TIME"
                | "IF"
                | "TOC"
                | "STYLEREF"
                | "DOCPROPERTY"
                | "HYPERLINK"
        ) {
            parsed.warnings.push(warning(
                &format!(
                    "unsupported field is rendered from cached result: {}",
                    field.code
                ),
                "word/document.xml",
            ));
        }
    }
    for paragraph in &mut parsed.paragraphs {
        for run in &mut paragraph.runs {
            if let Some(target) = run.hyperlink.as_mut() {
                if let Some(resolved) = relationships.get(target) {
                    *target = resolved.clone();
                } else if !target.starts_with('#') && !target.contains("://") {
                    *target = format!("#{target}");
                }
            }
        }
    }
    let interval = package
        .read("word/settings.xml")
        .ok()
        .and_then(|bytes| std::str::from_utf8(bytes).ok())
        .and_then(|text| Document::parse(text).ok())
        .and_then(|doc| {
            doc.descendants()
                .find(|n| local(n) == "defaultTabStop")
                .and_then(|n| twips_attr(&n, "val"))
        })
        .filter(|v| v.is_finite() && *v > 0.0)
        .unwrap_or(36.0);
    let (even_and_odd_headers, gutter_at_top) = package
        .read("word/settings.xml")
        .ok()
        .and_then(|bytes| std::str::from_utf8(bytes).ok())
        .and_then(|text| Document::parse(text).ok())
        .map(|doc| {
            (
                doc.descendants()
                    .any(|node| local(&node) == "evenAndOddHeaders"),
                doc.descendants().any(|node| local(&node) == "gutterAtTop"),
            )
        })
        .unwrap_or((false, false));
    parsed.even_and_odd_headers = even_and_odd_headers;
    parsed.gutter_at_top = gutter_at_top;
    if let Ok(bytes) = package.read("word/settings.xml") {
        if let Ok(text) = std::str::from_utf8(bytes) {
            if let Ok(doc) = Document::parse(text) {
                if doc
                    .descendants()
                    .any(|node| local(&node) == "mirrorMargins")
                {
                    for section in &mut parsed.sections {
                        section.layout.mirror_margins = true;
                    }
                }
                parsed.settings = parse_doc_settings(&doc);
                if gutter_at_top {
                    for section in &mut parsed.sections {
                        section.layout.margins.0 += section.layout.gutter;
                        section.layout.gutter = 0.0;
                    }
                }
            }
        }
    }
    for paragraph in &mut parsed.paragraphs {
        paragraph.default_tab_stop = interval;
    }
    // 文档网格的字符宽度按节归属到每个段落（用于东亚格对齐）。
    assign_grid_char_space(&mut parsed);
    fn set_chrome_interval(chrome: &mut HeaderFooter, interval: f64) {
        for paragraph in &mut chrome.paragraphs {
            paragraph.default_tab_stop = interval;
        }
        if let Some(even) = &mut chrome.even {
            set_chrome_interval(even, interval);
        }
        if let Some(first) = &mut chrome.first {
            set_chrome_interval(first, interval);
        }
    }
    for chrome in [&mut parsed.header, &mut parsed.footer]
        .into_iter()
        .flatten()
    {
        set_chrome_interval(chrome, interval);
    }
    Ok(parsed)
}

pub fn docx_to_pdf(bytes: &[u8]) -> Result<Output, ConvertError> {
    docx_to_pdf_with_options(bytes, &crate::Options::default())
}

pub fn docx_to_pdf_with_options(
    bytes: &[u8],
    options: &crate::Options,
) -> Result<Output, ConvertError> {
    render_inner(
        docx_to_flow(Cursor::new(bytes))?,
        None,
        options.font_path.as_deref(),
        &options.font_dirs,
        options.substitution.as_deref(),
        options.progress.as_ref(),
    )
}

pub(crate) fn render_inner(
    parsed: FlowOutput,
    total_pages: Option<usize>,
    font_path: Option<&FsPath>,
    font_dirs: &[std::path::PathBuf],
    substitution: Option<&font_substitution::FontSubstitutionProvider>,
    progress: Option<&crate::Progress>,
) -> Result<Output, ConvertError> {
    let roots = crate::text::discovery::font_roots(font_path, font_dirs);
    // Resolve YAML file names against the directories this conversion can access
    // (the caller's font paths plus the bundled cache).
    let mut local = substitution.cloned();
    if let Some(provider) = local.as_mut() {
        if let Some(dir) = font_path {
            provider.add_search_dir(dir.to_path_buf());
        }
        for dir in font_dirs {
            provider.add_search_dir(dir.clone());
        }
        provider.add_search_dir(crate::text::discovery::default_cache_dir());
    }
    render_inner_rounds(parsed, total_pages, &roots, local.as_ref(), 0, progress)
}

pub(crate) fn render_inner_rounds(
    mut parsed: FlowOutput,
    total_pages: Option<usize>,
    font_roots: &[std::path::PathBuf],
    substitution: Option<&font_substitution::FontSubstitutionProvider>,
    round: usize,
    progress: Option<&crate::Progress>,
) -> Result<Output, ConvertError> {
    if let Some(progress) = progress {
        progress.report("fonts", 0.1);
    }
    clear_grapheme_width_cache();
    let (mut font_registry, mut font_ids) =
        crate::text::discovery::registry(font_roots, substitution, &mut parsed.warnings);
    // 文档内嵌字体优先：以文档声明的字体名注册，覆盖发现阶段找到的同名字体。
    for (family, bytes) in &parsed.embedded_fonts {
        match font_registry.register_font(family.clone(), bytes.clone()) {
            Ok(id) => font_ids.insert(0, id),
            Err(error) => {
                let message = format!("embedded font {family:?} could not be registered: {error}");
                if !parsed
                    .warnings
                    .iter()
                    .any(|existing| existing.message == message)
                {
                    parsed.warnings.push(warning(&message, "word/fonts"));
                }
            }
        }
    }
    if !parsed.even_and_odd_headers {
        if let Some(header) = parsed.header.as_mut() {
            header.even = None;
        }
        if let Some(footer) = parsed.footer.as_mut() {
            footer.even = None;
        }
    }
    // center/bottom 对齐已按正文区整体下移实现；`both`（行间均分）暂按顶端近似。
    let approximate_valign: Vec<String> = parsed
        .sections
        .iter()
        .map(|section| section.layout.vertical_align.clone())
        .filter(|value| value == "both")
        .collect();
    for value in approximate_valign {
        let message = format!("section vertical alignment {value:?} is approximated as top");
        if !parsed
            .warnings
            .iter()
            .any(|existing| existing.message == message)
        {
            parsed.warnings.push(warning(&message, "word/document.xml"));
        }
    }
    // 竖向节文本方向暂不支持旋转排版。
    let vertical_sections = parsed
        .sections
        .iter()
        .any(|section| section.layout.text_direction == TextDirection::RightToLeft);
    if vertical_sections {
        let message = "section textDirection (vertical text) is rendered horizontally";
        if !parsed
            .warnings
            .iter()
            .any(|existing| existing.message == message)
        {
            parsed.warnings.push(warning(message, "word/document.xml"));
        }
    }
    let mut families = Vec::new();
    for run in parsed
        .paragraphs
        .iter()
        .chain(parsed.header.iter().flat_map(|h| &h.paragraphs))
        .chain(parsed.footer.iter().flat_map(|h| &h.paragraphs))
        .flat_map(|p| p.runs.iter().chain(std::iter::once(&p.list_run)))
    {
        for family in [&run.font_family, &run.east_asia_font]
            .into_iter()
            .flatten()
        {
            if !families.contains(family) {
                families.push(family.clone());
            }
        }
    }
    for family in families {
        if !font_ids
            .iter()
            .any(|id| font_registry.matches_family(*id, &family))
        {
            let message = format!(
                "requested font family {family:?} unavailable; using registered fallback fonts"
            );
            if !parsed.warnings.iter().any(|w| w.message == message) {
                parsed.warnings.push(warning(&message, "flow/fonts"));
            }
        }
    }
    for paragraph in &mut parsed.paragraphs {
        if paragraph
            .list_run
            .font_family
            .as_deref()
            .is_some_and(|f| f.eq_ignore_ascii_case("Wingdings"))
            && paragraph
                .list_label
                .as_deref()
                .is_some_and(|s| s.contains('\u{f0d8}'))
            && !font_ids.iter().any(|id| {
                font_registry
                    .font(*id)
                    .is_some_and(|f| f.family.eq_ignore_ascii_case("Wingdings"))
            })
        {
            paragraph.list_label = paragraph
                .list_label
                .as_ref()
                .map(|s| s.replace('\u{f0d8}', "➢"));
            paragraph.list_run.font_family = None;
            paragraph.list_run.east_asia_font = None;
            if !parsed
                .warnings
                .iter()
                .any(|w| w.message.contains("Wingdings U+F0D8"))
            {
                parsed.warnings.push(warning(
                    "Wingdings U+F0D8 unavailable; mapped to Unicode U+27A2 (➢)",
                    "word/numbering.xml",
                ));
            }
        }
        let em = east_asian_em(paragraph, &font_registry, &font_ids);
        // 字符单位缩进仅在其值非零时生效；Word 会写出 `*Chars="0"` 表示“改用
        // 对应的 twips 值”（如 `w:leftChars="0" w:left="880"` → 44pt），零值
        // 不能把 twips 缩进覆盖成 0。
        if let Some(v) = paragraph.first_line_chars.filter(|v| *v != 0.0) {
            paragraph.first_line_indent = v * em;
        }
        if let Some(v) = paragraph.hanging_chars.filter(|v| *v != 0.0) {
            paragraph.hanging_indent = v * em;
        }
        if let Some(v) = paragraph.left_chars.filter(|v| *v != 0.0) {
            paragraph.left_indent = v * em;
        }
        if let Some(v) = paragraph.right_chars.filter(|v| *v != 0.0) {
            paragraph.right_indent = v * em;
        }
    }
    let mut pages: Vec<(DisplayList, Rect)> = Vec::new();
    let mut page_index = 0usize;
    let mut page_number = parsed.sections[0].layout.page_num_start.unwrap_or(1);
    let mut section_index = 0usize;
    let mut bounds = section_bounds(&parsed.sections[0].layout);
    let mut margins = effective_margins(&parsed.sections[0].layout, page_number);
    let mut top = margins.0.max(parsed.header_distance + 18.0);
    let mut bottom = margins.2.max(parsed.footer_distance + 18.0);
    // 单节文档的垂直对齐：正文区整体下移（多节情况几何不同，暂不处理）。
    let vertical_align = if parsed.sections.len() == 1 {
        parsed.sections[0].layout.vertical_align.clone()
    } else {
        "top".to_string()
    };
    let align_top = top;
    let align_bottom = bounds.height - bottom;
    let mut columns = section_columns(
        &parsed.sections[0].layout,
        bounds.width - margins.1 - margins.3,
        margins.3,
    );
    let mut column_index = 0usize;
    let mut left = columns[0].0;
    let mut available_width = columns[0].1;
    let mut column_lines = column_separator_lines(&columns);
    let mut bottom_y = bounds.height - bottom;
    let mut list = DisplayList::new(bounds);
    let mut y = top;
    // 浮动对象环绕状态：左右扣减与浮动底边（页内有效，换页/换栏时清零）。
    let mut float_left_inset = 0.0f64;
    let mut float_right_inset = 0.0f64;
    let mut float_bottom = 0.0f64;

    append_page_chrome(
        &mut list,
        page_number,
        &parsed.sections[section_index].layout.page_num_fmt,
        total_pages.unwrap_or(1),
        bounds,
        margins.3,
        margins.1,
        parsed.sections[section_index].header.as_ref(),
        parsed.sections[section_index].footer.as_ref(),
        parsed.header_distance,
        parsed.footer_distance,
        parsed.even_and_odd_headers,
        &font_registry,
        &font_ids,
        &mut parsed.warnings,
    );
    append_page_frame(
        &mut list,
        bounds,
        &parsed.sections[section_index].layout,
        &column_lines,
        page_number,
    );

    let paragraph_layouts = parsed
        .paragraphs
        .iter()
        .map(|paragraph| {
            let mut adjusted = paragraph.clone();
            let (inset_left, inset_right) = paragraph_border_insets(paragraph);
            adjusted.left_indent += inset_left;
            adjusted.right_indent += inset_right;
            prelayout_paragraph(
                &adjusted,
                available_width,
                parsed.sections[0].layout.doc_grid.as_ref(),
                &font_registry,
                &font_ids,
                parsed.settings.no_leading,
            )
        })
        .collect::<Vec<_>>();
    if let Some(progress) = progress {
        progress.report("layout", 0.2);
    }
    let mut body_cursor = 0usize;
    let mut page_note_height = 0.0f64;
    for block in &parsed.body {
        if let FlowBodyBlock::Drawing(index) = block {
            if parsed.drawings[*index].behind_doc {
                let page_ctx = DrawingPage {
                    bounds,
                    margins,
                    content_top: top,
                    content_bottom: bottom_y,
                    column_left: left,
                    column_width: available_width,
                    page_number,
                };
                render_drawing_block(
                    &parsed.drawings[*index],
                    &mut list,
                    &page_ctx,
                    left,
                    &mut y,
                    top,
                    &mut float_left_inset,
                    &mut float_right_inset,
                    &mut float_bottom,
                    &font_registry,
                    &font_ids,
                    &mut parsed.warnings,
                );
            }
        }
    }
    // 当前行放不下时换栏/换页；正文行折行与软换行（`<w:br/>`）共用。
    macro_rules! break_to_next_column_or_page {
        () => {{
            if column_index + 1 < columns.len() {
                column_index += 1;
                left = columns[column_index].0;
                available_width = columns[column_index].1;
                y = top;
            } else {
                pages.push((
                    std::mem::replace(&mut list, DisplayList::new(bounds)),
                    bounds,
                ));
                page_index += 1;
                page_number += 1;
                column_index = 0;
                left = columns[0].0;
                available_width = columns[0].1;
                y = top;
                append_page_chrome(
                    &mut list,
                    page_number,
                    &parsed.sections[section_index].layout.page_num_fmt,
                    total_pages.unwrap_or(1),
                    bounds,
                    margins.3,
                    margins.1,
                    parsed.sections[section_index].header.as_ref(),
                    parsed.sections[section_index].footer.as_ref(),
                    parsed.header_distance,
                    parsed.footer_distance,
                    parsed.even_and_odd_headers,
                    &font_registry,
                    &font_ids,
                    &mut parsed.warnings,
                );
                append_page_frame(
                    &mut list,
                    bounds,
                    &parsed.sections[section_index].layout,
                    &column_lines,
                    page_number,
                );
            }
            float_left_inset = 0.0;
            float_right_inset = 0.0;
            float_bottom = 0.0;
        }};
    }
    let mut ln_state: (usize, usize, usize) = (usize::MAX, usize::MAX, 1);
    macro_rules! draw_line_number {
        ($baseline:expr, $left:expr) => {{
            if let Some(ln) = parsed.sections[section_index].layout.line_numbers.as_ref() {
                let mark = page_index.saturating_mul(1000).saturating_add(column_index);
                let reset =
                    ln_state.0 != section_index || (ln_state.1 != mark && ln.restart == "newPage");
                if reset {
                    ln_state.2 = ln.start;
                }
                ln_state.0 = section_index;
                ln_state.1 = mark;
                append_line_number(
                    &mut list,
                    ln_state.2,
                    9.0,
                    $left - ln.distance.max(0.0),
                    $baseline,
                    &font_registry,
                    &font_ids,
                    &mut parsed.warnings,
                );
                ln_state.2 = ln_state.2.saturating_add(ln.count_by.max(1));
            }
        }};
    }
    // 同款段落之间的间距被 contextualSpacing 折叠为 0 后，下一段的 before 也要抑制。
    let mut suppress_spacing_before = false;
    // 段落相对锚定的浮动对象基准：其锚点所在段落的顶部 y。绘制块紧跟其段落之后
    // 渲染，此时 `y` 已是段落底部，故需单独记录段落顶部。
    let mut paragraph_top_y = top;
    // 分节（下一页/偶数页/奇数页）切换：换页并切换到目标节布局、页眉页脚。
    macro_rules! section_switch {
        ($target:expr) => {{
            let target_section: usize = $target;
            if target_section != section_index {
                let previous = &parsed.sections[section_index];
                let target = &parsed.sections[target_section];
                let previous_columns = columns.len();
                let force_page = previous.break_type != SectionBreak::Continuous
                    || previous.layout.page_size != target.layout.page_size;
                if force_page {
                    pages.push((
                        std::mem::replace(
                            &mut list,
                            DisplayList::new(section_bounds(&target.layout)),
                        ),
                        bounds,
                    ));
                    page_index += 1;
                    let target_page = page_index + 1;
                    let parity_mismatch = match previous.break_type {
                        SectionBreak::EvenPage => target_page % 2 != 0,
                        SectionBreak::OddPage => target_page % 2 == 0,
                        _ => false,
                    };
                    if parity_mismatch {
                        pages.push((DisplayList::new(bounds), bounds));
                        page_index += 1;
                    }
                    page_number = target
                        .layout
                        .page_num_start
                        .unwrap_or(page_number + if parity_mismatch { 2 } else { 1 });
                    bounds = section_bounds(&target.layout);
                    margins = effective_margins(&target.layout, page_index + 1);
                    top = margins.0.max(parsed.header_distance + 18.0);
                    bottom = margins.2.max(parsed.footer_distance + 18.0);
                    list = DisplayList::new(bounds);
                    y = top;
                    column_index = 0;
                    columns = section_columns(
                        &target.layout,
                        bounds.width - margins.1 - margins.3,
                        margins.3,
                    );
                    left = columns[0].0;
                    available_width = columns[0].1;
                    column_lines = column_separator_lines(&columns);
                    bottom_y = bounds.height - bottom;
                    float_left_inset = 0.0;
                    float_right_inset = 0.0;
                    float_bottom = 0.0;
                    append_page_chrome(
                        &mut list,
                        page_number,
                        &target.layout.page_num_fmt,
                        total_pages.unwrap_or(1),
                        bounds,
                        margins.3,
                        margins.1,
                        target.header.as_ref(),
                        target.footer.as_ref(),
                        parsed.header_distance,
                        parsed.footer_distance,
                        parsed.even_and_odd_headers,
                        &font_registry,
                        &font_ids,
                        &mut parsed.warnings,
                    );
                    append_page_frame(
                        &mut list,
                        bounds,
                        &target.layout,
                        &column_lines,
                        page_number,
                    );
                } else {
                    // 连续分节（`break_type=continuous`）：同一页内切换栏布局。
                    margins = effective_margins(&target.layout, page_index + 1);
                    top = margins.0.max(parsed.header_distance + 18.0);
                    bottom = margins.2.max(parsed.footer_distance + 18.0);
                    columns = section_columns(
                        &target.layout,
                        bounds.width - margins.1 - margins.3,
                        margins.3,
                    );
                    column_lines = column_separator_lines(&columns);
                    bottom_y = bounds.height - bottom;
                    // 栏数变化时从新布局的起始栏开始。
                    if columns.len() != previous_columns {
                        column_index = 0;
                    }
                    column_index = column_index.min(columns.len().saturating_sub(1));
                    left = columns[column_index].0;
                    available_width = columns[column_index].1;
                    float_left_inset = 0.0;
                    float_right_inset = 0.0;
                    float_bottom = 0.0;
                }
                section_index = target_section;
            }
        }};
    }

    for (paragraph_index, paragraph) in parsed.paragraphs.iter().enumerate() {
        // 分页排版是主要耗时；按段落粒度回报（每 16 段一次，避免回调过密）
        if let Some(progress) = progress {
            if paragraph_index % 16 == 0 {
                let total = parsed.paragraphs.len().max(1);
                progress.report(
                    "layout",
                    0.2 + 0.55 * (paragraph_index as f32 / total as f32),
                );
            }
        }
        let suppress_before_here = std::mem::take(&mut suppress_spacing_before);
        // 本节结束于上一段（下一节从本段开始）时，先记录待切换的目标节；
        // 流式内容（表格/内联、段落锚定的绘图）属于新节，需切页后再渲染；
        // 页面锚定的浮动对象属于其锚点段落所在页（如封面装饰），留在原页。
        let mut pending_section: Option<usize> = parsed
            .sections
            .iter()
            .enumerate()
            .rev()
            .find(|(_, section)| section.paragraph_start <= paragraph_index)
            .map(|(index, _)| index)
            .filter(|&target| target != section_index);
        while body_cursor < parsed.body.len() {
            match parsed.body[body_cursor].clone() {
                FlowBodyBlock::Paragraph(index) if index == paragraph_index => {
                    body_cursor += 1;
                    break;
                }
                FlowBodyBlock::Table(index) => {
                    if let Some(target) = pending_section.take() {
                        section_switch!(target);
                    }
                    render_table_block(
                        &parsed.table_details[index],
                        &mut y,
                        &mut list,
                        &mut pages,
                        &mut page_number,
                        bounds,
                        top,
                        bottom_y,
                        left,
                        available_width,
                        parsed.sections[section_index].header.as_ref(),
                        parsed.sections[section_index].footer.as_ref(),
                        margins.3,
                        margins.1,
                        parsed.header_distance,
                        parsed.footer_distance,
                        parsed.even_and_odd_headers,
                        &parsed.sections[section_index].layout.page_num_fmt,
                        total_pages.unwrap_or(1),
                        &parsed.sections[section_index].layout,
                        &column_lines,
                        &font_registry,
                        &font_ids,
                        &mut parsed.warnings,
                    );
                }
                FlowBodyBlock::Drawing(index) => {
                    if !parsed.drawings[index].behind_doc {
                        let drawing = &parsed.drawings[index];
                        // 页面锚定的浮动对象（horizontal/vertical 均相对 page）
                        // 跟随其锚点段落所在页，不随分节切页。
                        let page_anchored = drawing
                            .horizontal
                            .as_ref()
                            .is_none_or(|a| a.relative_from == "page")
                            && drawing
                                .vertical
                                .as_ref()
                                .is_none_or(|a| a.relative_from == "page");
                        if !page_anchored {
                            if let Some(target) = pending_section.take() {
                                section_switch!(target);
                            }
                        }
                        let inline = drawing.horizontal.is_none() && drawing.vertical.is_none();
                        let fits_fresh = drawing.height.max(11.0) <= bottom_y - top;
                        if inline
                            && fits_fresh
                            && y + drawing.height.max(11.0) > bottom_y
                            && y > top
                        {
                            break_to_next_column_or_page!();
                        }
                        let page_ctx = DrawingPage {
                            bounds,
                            margins,
                            content_top: top,
                            content_bottom: bottom_y,
                            column_left: left,
                            column_width: available_width,
                            page_number,
                        };
                        render_drawing_block(
                            &parsed.drawings[index],
                            &mut list,
                            &page_ctx,
                            left,
                            &mut y,
                            paragraph_top_y,
                            &mut float_left_inset,
                            &mut float_right_inset,
                            &mut float_bottom,
                            &font_registry,
                            &font_ids,
                            &mut parsed.warnings,
                        );
                    }
                }
                FlowBodyBlock::Paragraph(_) => {}
            }
            body_cursor += 1;
        }
        if let Some(target) = pending_section.take() {
            section_switch!(target);
        }
        // 段落左右边框扣减文本可用宽度（高度在 decoration 中覆盖整段）。
        let paragraph = {
            let (inset_left, inset_right) = paragraph_border_insets(paragraph);
            let mut adjusted = paragraph.clone();
            adjusted.left_indent += inset_left;
            adjusted.right_indent += inset_right;
            adjusted
        };
        // 显式分页符（\u{000c}）由下方逐字处理，不在此预移页，否则会插入空白页。
        let contains_page_break = paragraph.page_break_before;
        let size = paragraph
            .runs
            .first()
            .and_then(|run| run.font_size)
            .unwrap_or(11.0);
        let line_height = paragraph_line_height(
            &paragraph,
            parsed.sections[section_index].layout.doc_grid.as_ref(),
            &font_registry,
            &font_ids,
            parsed.settings.no_leading,
        );
        // An empty paragraph carries no text, so Word only advances its line box;
        // its before/after spacing must not consume (and overflow) the column.
        let is_empty =
            paragraph.list_label.is_none() && paragraph.runs.iter().all(|run| run.text.is_empty());
        // Word applies an empty paragraph's before/after spacing too; only the
        // page-break guards below are suppressed for empty paragraphs.
        // `*Lines`（`w:beforeLines`/`w:afterLines`，单位百分之一行）优先于 twips
        // 的 `before/after`。这里的“一行”是与字号/网格无关的固定行单位（240twip
        // =12pt）：Word 不随段落自身行高或文档网格缩放，否则大字号标题会算出偏大
        // 的段间距。
        let paragraph_before = if paragraph.before_lines > 0.0 {
            paragraph.before_lines * SPACING_LINE_UNIT
        } else {
            paragraph.spacing_before
        };
        let effective_after = if paragraph.after_lines > 0.0 {
            paragraph.after_lines * SPACING_LINE_UNIT
        } else {
            paragraph.spacing_after
        };
        // Word 对相邻同款段落折叠段间距：`contextualSpacing` 生效时忽略
        // 该段前后的间距（同一样式，含都使用默认样式的情况），或同一多级列表
        // 的连续项。折叠后间距为 0，而不是取两者较大值。
        let collapse_with_next = parsed
            .paragraphs
            .get(paragraph_index + 1)
            .is_some_and(|next| {
                let same_style = paragraphs_share_style(&paragraph, next);
                let contextual =
                    paragraph.contextual_spacing && next.contextual_spacing && same_style;
                let list_pair = paragraph.list_label.is_some()
                    && next.list_label.is_some()
                    && paragraph.list_level == next.list_level
                    && same_style;
                contextual || list_pair
            });
        let effective_after = if collapse_with_next {
            0.0
        } else {
            effective_after
        };
        suppress_spacing_before = collapse_with_next;
        // 页脚上方已占用的脚注区，正文分页时回退避让。
        let body_bottom = bottom_y - page_note_height;
        // keepNext 连续组：按预布局行盒累计整组高度。
        let mut keep_group_height =
            paragraph_layouts[paragraph_index].line_count as f64 * line_height;
        let mut keep_group_end = paragraph_index;
        while parsed
            .paragraphs
            .get(keep_group_end)
            .is_some_and(|current| current.keep_next)
        {
            keep_group_end += 1;
            if let Some(layout) = paragraph_layouts.get(keep_group_end) {
                keep_group_height += layout.line_count as f64 * layout.line_height;
            }
        }
        let keep_group = paragraph.keep_next || paragraph.keep_lines;
        // widow/orphan 默认 2/2：按预布局行盒判断，避免页底孤行与下页寡行。
        let line_count = paragraph_layouts[paragraph_index].line_count;
        let lines_that_fit = (((body_bottom - y - paragraph_before).max(0.0))
            / line_height.max(1.0))
        .floor() as usize;
        let widow_or_orphan = !is_empty
            && paragraph.widow_control
            && line_count >= 2
            && lines_that_fit >= 1
            && lines_that_fit < line_count
            && (lines_that_fit == 1 || line_count - lines_that_fit == 1);
        if !is_empty
            && y > top
            && (contains_page_break
                || (keep_group && y + paragraph_before + keep_group_height > body_bottom)
                || widow_or_orphan)
        {
            y = body_bottom + 1.0;
        }
        if !is_empty && y + paragraph_before + line_height > body_bottom && y > top {
            if column_index + 1 < columns.len() {
                column_index += 1;
                left = columns[column_index].0;
                available_width = columns[column_index].1;
                y = top;
            } else {
                pages.push((
                    std::mem::replace(&mut list, DisplayList::new(bounds)),
                    bounds,
                ));
                page_index += 1;
                page_number += 1;
                column_index = 0;
                left = columns[0].0;
                available_width = columns[0].1;
                y = top;
                append_page_chrome(
                    &mut list,
                    page_number,
                    &parsed.sections[section_index].layout.page_num_fmt,
                    total_pages.unwrap_or(1),
                    bounds,
                    margins.3,
                    margins.1,
                    parsed.sections[section_index].header.as_ref(),
                    parsed.sections[section_index].footer.as_ref(),
                    parsed.header_distance,
                    parsed.footer_distance,
                    parsed.even_and_odd_headers,
                    &font_registry,
                    &font_ids,
                    &mut parsed.warnings,
                );
                append_page_frame(
                    &mut list,
                    bounds,
                    &parsed.sections[section_index].layout,
                    &column_lines,
                    page_number,
                );
            }
            // 换栏/换页后清零浮动环绕状态。
            float_left_inset = 0.0;
            float_right_inset = 0.0;
            float_bottom = 0.0;
            page_note_height = 0.0;
        }
        // 浮动四周型环绕：越过浮动底边即清除，否则扣减本段可用宽度。
        if float_bottom > 0.0 && y >= float_bottom {
            float_left_inset = 0.0;
            float_right_inset = 0.0;
            float_bottom = 0.0;
        }
        let mut para_left = left + float_left_inset;
        let mut para_base_width = (available_width - float_left_inset - float_right_inset).max(1.0);
        // Word 在换页/换栏后的首段抑制段前距（`suppressSpBfAfterPgBrk`，默认开）；文档首页首段仍保留段前距。
        let after_break = y <= top + 0.001 && page_index > 0;
        let spacing_before = if is_empty
            || suppress_before_here
            || (after_break && parsed.settings.suppress_sp_bf_after_pg_brk)
        {
            0.0
        } else {
            paragraph_before
        };
        y += spacing_before;
        // 记录本段顶部，供紧随其后的浮动对象做段落相对锚定。
        paragraph_top_y = y;
        // 底纹与边框逐行盒绘制，跨页时不会在页底溢出（见 `append_line_decoration`）。
        let mut decoration_first = true;
        macro_rules! decorate_line {
            ($is_last:expr) => {{
                append_line_decoration(
                    &mut list,
                    &paragraph,
                    para_left,
                    y,
                    para_base_width,
                    line_height,
                    decoration_first,
                    $is_last,
                );
                decoration_first = false;
            }};
        }
        let mut line = Vec::new();
        let mut line_width = 0.0;
        let mut first_line = true;
        // 段落以分页/分栏符结尾时，其后没有可见内容，新页应从正文顶部开始，
        // 不能再占一行（Word 不会因为一个只承载 `<w:br w:type="page"/>` 的空段落
        // 把下一页内容下推）。
        let mut ends_on_break = false;
        let mut field_paragraph = paragraph.clone();
        let total_pages = total_pages.unwrap_or(1);
        for run in &mut field_paragraph.runs {
            if let Some(code) = &run.field_code {
                run.text = resolve_field_value(code, page_number, total_pages, &run.text);
            }
        }
        field_paragraph.text = field_paragraph
            .runs
            .iter()
            .map(|run| run.text.as_str())
            .collect();
        // 保留 `<w:br/>` 产生的软换行（`\n`），由下方逐字处理为段内换行。
        let display_text = field_paragraph.text.clone();
        let display_text = paragraph
            .list_label
            .as_deref()
            .map(|label| format!("{label}{}{display_text}", paragraph.list_suffix))
            .unwrap_or(display_text);
        let styled = styled_graphemes(&field_paragraph, &display_text);
        // 首字下沉：放大首字并让正文首行缩进其宽度。
        let drop_skip = if let Some(lines) = paragraph.drop_cap_lines {
            if let Some((first, _)) = styled.first() {
                if first != "\n" {
                    let big = (lines as f64) * line_height * 0.95;
                    append_text_line(
                        &mut list,
                        &[first.as_str()],
                        big,
                        para_left,
                        y + big,
                        &font_registry,
                        &font_ids,
                        &mut parsed.warnings,
                    );
                    let w = shaped_grapheme_width(first, big, &font_registry, &font_ids);
                    para_left += w + 2.0;
                    para_base_width = (para_base_width - w - 2.0).max(1.0);
                    true
                } else {
                    false
                }
            } else {
                false
            }
        } else {
            false
        };
        for (index, (grapheme, style)) in styled.iter().enumerate() {
            if drop_skip && index == 0 {
                continue;
            }
            // `<w:br/>`（textWrapping）产生的段内软换行：仅换行，不分页/换栏。
            if *grapheme == "\n" {
                if !line.is_empty() {
                    if y + line_height > body_bottom && y > top {
                        break_to_next_column_or_page!();
                        page_note_height = 0.0;
                        para_left = left;
                        para_base_width = available_width;
                    }
                    let x = aligned_line_x(
                        &paragraph,
                        first_line,
                        line_width,
                        para_base_width,
                        para_left,
                    );
                    if paragraph.alignment == ParagraphAlignment::Both {
                        justify_line(
                            &mut line,
                            (para_base_width
                                - paragraph.left_indent
                                - paragraph.right_indent
                                - paragraph_line_indent(&paragraph, first_line))
                            .max(1.0),
                        );
                    }
                    draw_line_number!(y + line_baseline_for(&line, size, line_height), para_left);
                    decorate_line!(index + 1 >= styled.len());
                    append_styled_line(
                        &mut list,
                        &line,
                        size,
                        x,
                        y + line_baseline_for(&line, size, line_height),
                        &font_registry,
                        &font_ids,
                        &mut parsed.warnings,
                        &paragraph,
                        para_left,
                    );
                    line.clear();
                    line_width = 0.0;
                }
                // 段末的单个软换行不产生可见空行（Word 忽略结尾的 `<w:br/>`）。
                if index + 1 < styled.len() {
                    y += line_height;
                }
                ends_on_break = false;
                first_line = false;
                continue;
            }
            if *grapheme == "\u{000c}" || *grapheme == "\u{000b}" {
                // 分页/分栏符之后（本段尾部）没有可见内容时，新页从顶部开始。
                // 先置位以免「已在页顶」的提前 continue 漏掉它。
                ends_on_break = true;
                if !line.is_empty() {
                    let x = aligned_line_x(
                        &paragraph,
                        first_line,
                        line_width,
                        para_base_width,
                        para_left,
                    );
                    if paragraph.alignment == ParagraphAlignment::Both {
                        justify_line(
                            &mut line,
                            (para_base_width
                                - paragraph.left_indent
                                - paragraph.right_indent
                                - paragraph_line_indent(&paragraph, first_line))
                            .max(1.0),
                        );
                    }
                    draw_line_number!(y + line_baseline_for(&line, size, line_height), para_left);
                    decorate_line!(false);
                    append_styled_line(
                        &mut list,
                        &line,
                        size,
                        x,
                        y + line_baseline_for(&line, size, line_height),
                        &font_registry,
                        &font_ids,
                        &mut parsed.warnings,
                        &paragraph,
                        para_left,
                    );
                    y += line_height;
                    line.clear();
                    line_width = 0.0;
                    first_line = false;
                }
                if *grapheme == "\u{000c}" || column_index + 1 >= columns.len() {
                    // 已在页顶时不再分页，避免生成空白页。
                    if y <= top + 0.001 {
                        continue;
                    }
                    pages.push((
                        std::mem::replace(&mut list, DisplayList::new(bounds)),
                        bounds,
                    ));
                    page_index += 1;
                    page_number += 1;
                    column_index = 0;
                    left = columns[0].0;
                    available_width = columns[0].1;
                    y = top;
                    append_page_chrome(
                        &mut list,
                        page_number,
                        &parsed.sections[section_index].layout.page_num_fmt,
                        total_pages,
                        bounds,
                        margins.3,
                        margins.1,
                        parsed.sections[section_index].header.as_ref(),
                        parsed.sections[section_index].footer.as_ref(),
                        parsed.header_distance,
                        parsed.footer_distance,
                        parsed.even_and_odd_headers,
                        &font_registry,
                        &font_ids,
                        &mut parsed.warnings,
                    );
                    append_page_frame(
                        &mut list,
                        bounds,
                        &parsed.sections[section_index].layout,
                        &column_lines,
                        page_number,
                    );
                } else {
                    column_index += 1;
                    left = columns[column_index].0;
                    available_width = columns[column_index].1;
                    y = top;
                }
                float_left_inset = 0.0;
                float_right_inset = 0.0;
                float_bottom = 0.0;
                page_note_height = 0.0;
                para_left = left;
                para_base_width = available_width;
                first_line = true;
                continue;
            }
            let line_indent = paragraph_line_indent(&paragraph, first_line);
            let line_available_width =
                (para_base_width - paragraph.left_indent - paragraph.right_indent - line_indent)
                    .max(1.0)
                    .max(paragraph.max_tab_extent());
            let mut grapheme_width = inline_advance(
                &paragraph,
                &styled,
                index,
                size,
                paragraph.left_indent + line_indent + line_width,
                &font_registry,
                &font_ids,
            );
            // 避头标点（。，、；：！？）】》」』 等）不得出现在行首：放不下时溢出行尾
            // 悬挂，而不是换行到下一行开头。
            let hanging = is_closing_grapheme(grapheme);
            if !line.is_empty() && line_width + grapheme_width > line_available_width && !hanging {
                // Prefer a legal break (word gap / CJK boundary) over splitting
                // in the middle of a Latin word.
                // Only re-break earlier when we would otherwise split in the
                // middle of a Latin word; other overflows keep the whole line.
                let mid_word = is_ascii_word_char(grapheme)
                    && line
                        .last()
                        .is_some_and(|(previous, _, _)| is_ascii_word_char(previous));
                let break_at = if mid_word {
                    line_break_position(&line)
                } else {
                    0
                };
                let mut keep = if break_at == 0 { line.len() } else { break_at };
                // 避尾：行尾若是前引号/左括号（不允许出现在行尾），把它一起移到下一行。
                if keep > 1 && is_opening_grapheme(line[keep - 1].0) {
                    keep -= 1;
                }
                let carry: Vec<(&str, &FlowRun, f64)> = line.drain(keep..).collect();
                let carried_width: f64 = carry.iter().map(|item| item.2).sum();
                line_width = line.iter().map(|item| item.2).sum();
                if y + line_height > body_bottom && y > top {
                    if column_index + 1 < columns.len() {
                        column_index += 1;
                        left = columns[column_index].0;
                        available_width = columns[column_index].1;
                        y = top;
                    } else {
                        pages.push((
                            std::mem::replace(&mut list, DisplayList::new(bounds)),
                            bounds,
                        ));
                        page_index += 1;
                        page_number += 1;
                        column_index = 0;
                        left = columns[0].0;
                        available_width = columns[0].1;
                        y = top;
                        append_page_chrome(
                            &mut list,
                            page_number,
                            &parsed.sections[section_index].layout.page_num_fmt,
                            total_pages,
                            bounds,
                            margins.3,
                            margins.1,
                            parsed.sections[section_index].header.as_ref(),
                            parsed.sections[section_index].footer.as_ref(),
                            parsed.header_distance,
                            parsed.footer_distance,
                            parsed.even_and_odd_headers,
                            &font_registry,
                            &font_ids,
                            &mut parsed.warnings,
                        );
                        append_page_frame(
                            &mut list,
                            bounds,
                            &parsed.sections[section_index].layout,
                            &column_lines,
                            page_number,
                        );
                    }
                    float_left_inset = 0.0;
                    float_right_inset = 0.0;
                    float_bottom = 0.0;
                    page_note_height = 0.0;
                    para_left = left;
                    para_base_width = available_width;
                }
                let x = aligned_line_x(
                    &paragraph,
                    first_line,
                    line_width,
                    para_base_width,
                    para_left,
                );
                if paragraph.alignment == ParagraphAlignment::Both {
                    justify_line(&mut line, line_available_width);
                }
                draw_line_number!(y + line_baseline_for(&line, size, line_height), para_left);
                decorate_line!(false);
                append_styled_line(
                    &mut list,
                    &line,
                    size,
                    x,
                    y + line_baseline_for(&line, size, line_height),
                    &font_registry,
                    &font_ids,
                    &mut parsed.warnings,
                    &paragraph,
                    para_left,
                );
                y += line_height;
                line = carry;
                line_width = carried_width;
                first_line = false;
                grapheme_width = inline_advance(
                    &paragraph,
                    &styled,
                    index,
                    size,
                    paragraph.left_indent + paragraph_line_indent(&paragraph, false),
                    &font_registry,
                    &font_ids,
                );
            }
            line.push((grapheme.as_str(), style, grapheme_width));
            line_width += grapheme_width;
            ends_on_break = false;
        }
        if !line.is_empty() {
            if y + line_height > body_bottom && y > top {
                if column_index + 1 < columns.len() {
                    column_index += 1;
                    left = columns[column_index].0;
                    available_width = columns[column_index].1;
                    y = top;
                } else {
                    pages.push((
                        std::mem::replace(&mut list, DisplayList::new(bounds)),
                        bounds,
                    ));
                    page_index += 1;
                    page_number += 1;
                    column_index = 0;
                    left = columns[0].0;
                    available_width = columns[0].1;
                    y = top;
                    append_page_chrome(
                        &mut list,
                        page_number,
                        &parsed.sections[section_index].layout.page_num_fmt,
                        total_pages,
                        bounds,
                        margins.3,
                        margins.1,
                        parsed.sections[section_index].header.as_ref(),
                        parsed.sections[section_index].footer.as_ref(),
                        parsed.header_distance,
                        parsed.footer_distance,
                        parsed.even_and_odd_headers,
                        &font_registry,
                        &font_ids,
                        &mut parsed.warnings,
                    );
                    append_page_frame(
                        &mut list,
                        bounds,
                        &parsed.sections[section_index].layout,
                        &column_lines,
                        page_number,
                    );
                }
                float_left_inset = 0.0;
                float_right_inset = 0.0;
                float_bottom = 0.0;
                page_note_height = 0.0;
                para_left = left;
                para_base_width = available_width;
            }
            let x = aligned_line_x(
                &paragraph,
                first_line,
                line_width,
                para_base_width,
                para_left,
            );
            draw_line_number!(y + line_baseline_for(&line, size, line_height), para_left);
            append_line_decoration(
                &mut list,
                &paragraph,
                para_left,
                y,
                para_base_width,
                line_height,
                decoration_first,
                true,
            );
            append_styled_line(
                &mut list,
                &line,
                size,
                x,
                y + line_baseline_for(&line, size, line_height),
                &font_registry,
                &font_ids,
                &mut parsed.warnings,
                &paragraph,
                para_left,
            );
            y += line_height;
        } else if ends_on_break {
            // 分页/分栏符之后的尾部没有可见内容：新页从顶部开始，尾部不占行，
            // 段后距也不生效（下一段按「分页后首段」处理）。
        } else {
            append_line_decoration(
                &mut list,
                &paragraph,
                para_left,
                y,
                para_base_width,
                line_height,
                decoration_first,
                true,
            );
            y += line_height;
        }
        y += if is_empty || ends_on_break {
            0.0
        } else {
            effective_after
        };

        for note in &parsed.footnotes {
            if paragraph.text.contains(&format!("[{}]", note.citation)) {
                // 多段脚注逐段绘制，并累计占用高度以便正文回退。
                let bodies: Vec<String> = if note.paragraphs.is_empty() {
                    vec![note.text.clone()]
                } else {
                    note.paragraphs.clone()
                };
                let mut note_y = bottom_y - 12.0 - page_note_height - 10.0;
                // 本页首个脚注上方绘制分隔线。
                if page_note_height <= 0.0 {
                    let rule_y = note_y - 4.0;
                    list.fill(
                        Path::rectangle(Rect::new(
                            left,
                            rule_y,
                            (available_width * 0.25).min(160.0).max(60.0),
                            0.5,
                        )),
                        Color::BLACK,
                    );
                }
                for (index, body) in bodies.iter().enumerate() {
                    let text = if index == 0 {
                        format!("[{}] {}", note.citation, body)
                    } else {
                        format!("    {body}")
                    };
                    let analysis = analyze_text(&text);
                    let graphemes = analysis
                        .graphemes
                        .iter()
                        .map(String::as_str)
                        .collect::<Vec<_>>();
                    append_text_line(
                        &mut list,
                        &graphemes,
                        8.0,
                        left,
                        note_y,
                        &font_registry,
                        &font_ids,
                        &mut parsed.warnings,
                    );
                    note_y += 10.0;
                    page_note_height += 10.0;
                }
            }
        }
        if let Some(border) = &paragraph.borders.bottom {
            y += border.space + border.width;
        }
    }

    while body_cursor < parsed.body.len() {
        match parsed.body[body_cursor].clone() {
            FlowBodyBlock::Table(index) => render_table_block(
                &parsed.table_details[index],
                &mut y,
                &mut list,
                &mut pages,
                &mut page_number,
                bounds,
                top,
                bottom_y,
                left,
                available_width,
                parsed.sections[section_index].header.as_ref(),
                parsed.sections[section_index].footer.as_ref(),
                margins.3,
                margins.1,
                parsed.header_distance,
                parsed.footer_distance,
                parsed.even_and_odd_headers,
                &parsed.sections[section_index].layout.page_num_fmt,
                total_pages.unwrap_or(1),
                &parsed.sections[section_index].layout,
                &column_lines,
                &font_registry,
                &font_ids,
                &mut parsed.warnings,
            ),
            FlowBodyBlock::Drawing(index) => {
                if !parsed.drawings[index].behind_doc {
                    let drawing = &parsed.drawings[index];
                    let inline = drawing.horizontal.is_none() && drawing.vertical.is_none();
                    let fits_fresh = drawing.height.max(11.0) <= bottom_y - top;
                    if inline && fits_fresh && y + drawing.height.max(11.0) > bottom_y && y > top {
                        break_to_next_column_or_page!();
                    }
                    let page_ctx = DrawingPage {
                        bounds,
                        margins,
                        content_top: top,
                        content_bottom: bottom_y,
                        column_left: left,
                        column_width: available_width,
                        page_number,
                    };
                    render_drawing_block(
                        &parsed.drawings[index],
                        &mut list,
                        &page_ctx,
                        left,
                        &mut y,
                        paragraph_top_y,
                        &mut float_left_inset,
                        &mut float_right_inset,
                        &mut float_bottom,
                        &font_registry,
                        &font_ids,
                        &mut parsed.warnings,
                    )
                }
            }
            FlowBodyBlock::Paragraph(_) => {}
        }
        body_cursor += 1;
    }

    // 尾注排在文档末尾。
    let note_text = parsed
        .endnotes
        .iter()
        .flat_map(|note| {
            let bodies: Vec<String> = if note.paragraphs.is_empty() {
                vec![note.text.clone()]
            } else {
                note.paragraphs.clone()
            };
            bodies.into_iter().enumerate().map(move |(index, body)| {
                if index == 0 {
                    format!("[{}] {}", note.citation, body)
                } else {
                    format!("    {body}")
                }
            })
        })
        .collect::<Vec<_>>();
    if !note_text.is_empty() {
        if y + 18.0 > bottom_y && y > top {
            pages.push((
                std::mem::replace(&mut list, DisplayList::new(bounds)),
                bounds,
            ));
            page_index += 1;
            page_number += 1;
            y = top;
            append_page_chrome(
                &mut list,
                page_number,
                &parsed.sections[section_index].layout.page_num_fmt,
                total_pages.unwrap_or(1),
                bounds,
                margins.3,
                margins.1,
                parsed.sections[section_index].header.as_ref(),
                parsed.sections[section_index].footer.as_ref(),
                parsed.header_distance,
                parsed.footer_distance,
                parsed.even_and_odd_headers,
                &font_registry,
                &font_ids,
                &mut parsed.warnings,
            );
            append_page_frame(
                &mut list,
                bounds,
                &parsed.sections[section_index].layout,
                &column_lines,
                page_number,
            );
        }
        for text in note_text {
            let analysis = analyze_text(&text);
            let graphemes = analysis
                .graphemes
                .iter()
                .map(String::as_str)
                .collect::<Vec<_>>();
            append_text_line(
                &mut list,
                &graphemes,
                9.0,
                left,
                y + 9.0,
                &font_registry,
                &font_ids,
                &mut parsed.warnings,
            );
            y += 13.0;
        }
    }

    let has_inline_images = parsed
        .paragraphs
        .iter()
        .any(|paragraph| paragraph.runs.iter().any(|run| run.inline_image.is_some()));
    if parsed.images > 0 && parsed.drawings.is_empty() && !has_inline_images {
        list.path(Path::rectangle(Rect::new(left, y, 48.0, 48.0)));
    }

    pages.push((list, bounds));
    let mut fixed = FixedDocument::new();
    fixed.pages = pages
        .into_iter()
        .map(|(mut display_list, page_bounds)| {
            if matches!(vertical_align.as_str(), "center" | "bottom") {
                if let Some(content_bottom) =
                    body_content_bottom(&display_list, align_top, align_bottom)
                {
                    let slack = (align_bottom - content_bottom).max(0.0);
                    let delta = if vertical_align == "center" {
                        slack / 2.0
                    } else {
                        slack
                    };
                    display_list.translate_body(delta, align_top, align_bottom);
                }
            }
            let mut page = FixedPage::new(page_bounds);
            page.display_list = Some(display_list);
            page
        })
        .collect();
    let has_total_page_field = |chrome: Option<&HeaderFooter>| {
        chrome
            .into_iter()
            .flat_map(|value| value.paragraphs.iter())
            .flat_map(|paragraph| paragraph.runs.iter())
            .any(|run| {
                run.field_code.as_deref().is_some_and(|code| {
                    matches!(
                        code.split_whitespace().next().unwrap_or(""),
                        "NUMPAGES" | "SECTIONPAGES"
                    )
                })
            })
    };
    let needs_total_pages = parsed
        .paragraphs
        .iter()
        .flat_map(|paragraph| paragraph.fields.iter())
        .any(|field| {
            matches!(
                field.code.split_whitespace().next().unwrap_or(""),
                "NUMPAGES" | "SECTIONPAGES"
            )
        })
        || has_total_page_field(parsed.header.as_ref())
        || has_total_page_field(parsed.footer.as_ref())
        || parsed.sections.iter().any(|section| {
            has_total_page_field(section.header.as_ref())
                || has_total_page_field(section.footer.as_ref())
        });
    if needs_total_pages && round < 3 {
        let resolved = Some(fixed.pages.len());
        if total_pages != resolved {
            return render_inner_rounds(parsed, resolved, font_roots, substitution, round + 1, progress);
        }
    }
    if let Some(progress) = progress {
        progress.report("render", 0.8);
    }
    let mut output = render_document_with_warnings(&fixed)?;
    if let Some(progress) = progress {
        progress.report("render", 0.98);
    }
    output.warnings.splice(0..0, parsed.warnings);
    output.warnings = dedup_warnings(output.warnings);
    Ok(Output {
        bytes: output.bytes,
        content_type: "application/pdf".into(),
        warnings: output.warnings,
    })
}

pub(crate) fn dedup_warnings(warnings: Vec<Warning>) -> Vec<Warning> {
    let mut seen = std::collections::HashSet::new();
    warnings
        .into_iter()
        .filter(|warning| seen.insert(warning.message.clone()))
        .collect()
}

/// 正文区内最靠下的绘制 y（用于垂直对齐计算剩余空白），排除页眉/页脚。
pub(crate) fn body_content_bottom(list: &DisplayList, top: f64, bottom: f64) -> Option<f64> {
    let mut max_y: Option<f64> = None;
    let mut consider = |y: f64| {
        if y >= top - 1.0 && y <= bottom + 1.0 {
            max_y = Some(max_y.map_or(y, |current: f64| current.max(y)));
        }
    };
    for operation in list.operations() {
        match operation {
            crate::model::display_list::DisplayOp::GlyphRun { origin, run } => {
                // 行基线 + 字体高度近似作为该行的底边。
                consider(origin.y + run.font_size.0 * 0.25);
            }
            crate::model::display_list::DisplayOp::Fill { path, .. }
            | crate::model::display_list::DisplayOp::Stroke { path, .. }
            | crate::model::display_list::DisplayOp::Path(path) => {
                for command in &path.commands {
                    match command {
                        crate::model::geometry::PathCommand::MoveTo(point)
                        | crate::model::geometry::PathCommand::LineTo(point) => consider(point.y),
                        crate::model::geometry::PathCommand::QuadTo { control, to } => {
                            consider(control.y);
                            consider(to.y);
                        }
                        crate::model::geometry::PathCommand::CubicTo {
                            control1,
                            control2,
                            to,
                        } => {
                            consider(control1.y);
                            consider(control2.y);
                            consider(to.y);
                        }
                        crate::model::geometry::PathCommand::Close => {}
                    }
                }
            }
            crate::model::display_list::DisplayOp::Image { bounds, .. }
            | crate::model::display_list::DisplayOp::Link { bounds, .. } => {
                consider(bounds.y + bounds.height);
            }
            _ => {}
        }
    }
    max_y
}
