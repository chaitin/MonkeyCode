//! DOCX 段落与 run 属性解析。

use super::*;

pub(crate) fn parse_docx_paragraph(
    node: &Node<'_, '_>,
    inherited_size: f64,
    style_id: Option<&str>,
    styles: Option<&Document<'_>>,
    fields: &mut Vec<String>,
    warnings: &mut Vec<Warning>,
    inline: Option<(&Package, &HashMap<String, String>)>,
) -> FlowParagraph {
    let style_id = style_id.or_else(|| {
        node.children()
            .find(|child| local(child) == "pPr")
            .and_then(|properties| properties.children().find(|child| local(child) == "pStyle"))
            .and_then(|child| attr(&child, "val"))
    });
    let mut base = FlowRun {
        font_size: Some(inherited_size),
        ..FlowRun::default()
    };
    if let Some(styles) = styles {
        if let Some(props) = styles
            .descendants()
            .find(|n| local(n) == "rPrDefault")
            .and_then(|n| n.children().find(|n| local(n) == "rPr"))
        {
            apply_run_properties(props, &mut base);
        }
        apply_run_style(
            styles,
            style_id.unwrap_or_else(|| default_paragraph_style(styles)),
            &mut base,
        );
    }
    let mut runs = Vec::new();
    let mut field_code = String::new();
    let mut in_field_result = false;
    let mut emitted_page = false;
    for run in node.descendants().filter(|n| {
        // 数学 run（m:r）与正文 run（w:r）需按命名空间区分。
        if n.tag_name().namespace() == Some(MATH_NS) {
            return local(n) == "oMath"
                && n.ancestors().find(|parent| local(parent) == "p") == Some(*node);
        }
        local(n) == "r" && n.ancestors().find(|parent| local(parent) == "p") == Some(*node)
    }) {
        // OMML 公式：转成近似 inline 文本，保留在段落 runs 中。
        if run.tag_name().namespace() == Some(MATH_NS) {
            let formula = omml_to_text(&run);
            if !formula.is_empty() {
                let mut styled = base.clone();
                styled.text = formula;
                runs.push(styled);
            }
            continue;
        }
        if run.ancestors().any(|ancestor| local(&ancestor) == "del") {
            if !warnings
                .iter()
                .any(|warning| warning.message.contains("deleted revision"))
            {
                warnings.push(warning(
                    "deleted revision is hidden by default",
                    "word/document.xml",
                ));
            }
            continue;
        }
        for child in run.children() {
            match local(&child) {
                "fldChar" if attr(&child, "fldCharType") == Some("begin") => {
                    field_code.clear();
                    in_field_result = false;
                    emitted_page = false;
                }
                "instrText" => field_code.push_str(child.text().unwrap_or_default()),
                "fldChar" if attr(&child, "fldCharType") == Some("separate") => {
                    in_field_result = true
                }
                "fldChar" if attr(&child, "fldCharType") == Some("end") => {
                    in_field_result = false;
                    field_code.clear();
                }
                _ => {}
            }
        }
        let simple_code = run
            .ancestors()
            .find(|n| local(n) == "fldSimple")
            .and_then(|n| attr(&n, "instr"))
            .map(|code| code.trim().to_ascii_uppercase());
        let simple_page = simple_code.as_deref().is_some_and(is_page_field);
        let complex_page = in_field_result && is_page_field(&field_code);
        let text = collect_docx_run_text(&run);
        // 内联图片（`wp:inline`）作为文本流对象附加到该 run。
        let mut inline_images: Vec<FlowDrawing> = Vec::new();
        if let Some((package, relationships)) = inline {
            for drawing in run.children().filter(|child| local(child) == "drawing") {
                if !drawing.descendants().any(|child| local(&child) == "inline") {
                    continue;
                }
                if let Some(value) =
                    parse_docx_drawing(&drawing, package, relationships, warnings, None, styles)
                {
                    inline_images.push(value);
                }
            }
        }
        if (text.is_empty() && inline_images.is_empty()) || (complex_page && emitted_page) {
            continue;
        }
        let props = run.children().find(|n| local(n) == "rPr");
        let mut styled = base.clone();
        if let Some(props) = props {
            if let Some(id) = props
                .children()
                .find(|n| local(n) == "rStyle")
                .and_then(|n| attr(&n, "val"))
            {
                if let Some(styles) = styles {
                    apply_run_style(styles, id, &mut styled);
                }
            }
            apply_run_properties(props, &mut styled);
        }
        styled.text = text;
        styled.page_field = simple_page || complex_page;
        styled.field_code = simple_code.or_else(|| {
            (in_field_result && !field_code.trim().is_empty())
                .then(|| field_code.trim().to_ascii_uppercase())
        });
        styled.hyperlink = run
            .ancestors()
            .find(|ancestor| local(ancestor) == "hyperlink")
            .and_then(|hyperlink| attr(&hyperlink, "id").or_else(|| attr(&hyperlink, "anchor")))
            .map(str::to_owned);
        emitted_page |= complex_page;
        if !styled.text.is_empty() {
            runs.push(styled.clone());
        }
        for image in inline_images {
            let mut image_run = styled.clone();
            image_run.text = String::new();
            image_run.inline_image = Some(Box::new(image));
            runs.push(image_run);
        }
    }
    let paragraph_fields = parse_docx_fields(node);
    let bookmark_text = parse_docx_bookmarks(node);
    let mut paragraph_fields = paragraph_fields;
    for field in &mut paragraph_fields {
        if field.code.starts_with("REF ") {
            let name = field.code.split_whitespace().nth(1).unwrap_or_default();
            if let Some(value) = bookmark_text.get(name) {
                field.cached = value.clone();
            }
        }
    }
    fields.extend(paragraph_fields.iter().map(|field| field.code.clone()));
    let mut paragraph = FlowParagraph {
        text: runs.iter().map(|run| run.text.as_str()).collect(),
        runs,
        fields: paragraph_fields,
        style_id: style_id.map(str::to_owned),
        breaks: node
            .descendants()
            .filter(|child| local(child) == "br")
            .filter_map(
                |child| match attr(&child, "type").unwrap_or("textWrapping") {
                    "page" => Some(FlowBreak {
                        kind: FlowBreakType::Page,
                    }),
                    "column" => Some(FlowBreak {
                        kind: FlowBreakType::Column,
                    }),
                    _ => None,
                },
            )
            .collect(),
        ..FlowParagraph::default()
    };
    if let Some(styles) = styles {
        if let Some(ppr) = styles
            .descendants()
            .find(|n| local(n) == "pPrDefault")
            .and_then(|n| n.children().find(|n| local(n) == "pPr"))
        {
            apply_paragraph_properties(&ppr, &mut paragraph);
        }
        let mut chain = Vec::new();
        let mut current = style_id.or(Some(default_paragraph_style(styles)));
        for _ in 0..32 {
            let Some(id) = current else { break };
            let Some(style) = find_style(styles, id) else {
                break;
            };
            chain.push(style);
            current = style
                .children()
                .find(|child| local(child) == "basedOn")
                .and_then(|child| attr(&child, "val"));
        }
        for style in chain.into_iter().rev() {
            if let Some(ppr) = style.children().find(|child| local(child) == "pPr") {
                apply_paragraph_properties(&ppr, &mut paragraph);
            }
        }
    }
    if let Some(ppr) = node.children().find(|child| local(child) == "pPr") {
        apply_paragraph_properties(&ppr, &mut paragraph);
    }
    paragraph
}

/// 从段落样式链（`basedOn`）中取最近的 `numPr`（`numId`,`ilvl`）。heading 多级编号常在此定义。
pub(crate) fn style_numbering(
    styles: &Document<'_>,
    style_id: Option<&str>,
) -> Option<(i64, usize)> {
    let mut current = style_id.map(str::to_owned);
    for _ in 0..32 {
        let style = current.as_deref().and_then(|id| find_style(styles, id))?;
        if let Some(num_properties) = style
            .children()
            .find(|child| local(child) == "pPr")
            .and_then(|props| props.children().find(|child| local(child) == "numPr"))
        {
            if let Some(num_id) = num_properties
                .children()
                .find(|child| local(child) == "numId")
                .and_then(|child| attr(&child, "val"))
                .and_then(|value| value.parse().ok())
            {
                let level = num_properties
                    .children()
                    .find(|child| local(child) == "ilvl")
                    .and_then(|child| attr(&child, "val"))
                    .and_then(|value| value.parse().ok())
                    .unwrap_or(0);
                return Some((num_id, level));
            }
        }
        current = style
            .children()
            .find(|child| local(child) == "basedOn")
            .and_then(|child| attr(&child, "val"))
            .map(str::to_owned);
    }
    None
}

pub(crate) fn default_paragraph_style<'a>(styles: &'a Document<'_>) -> &'a str {
    styles
        .descendants()
        .find(|n| {
            local(n) == "style"
                && attr(n, "type") == Some("paragraph")
                && attr(n, "default") == Some("1")
        })
        .and_then(|n| attr(&n, "styleId"))
        .unwrap_or("Normal")
}

/// 两个段落是否解析到同一样式；都未显式指定时都落到文档默认段落样式，视为同款。
pub(crate) fn paragraphs_share_style(a: &FlowParagraph, b: &FlowParagraph) -> bool {
    match (&a.style_id, &b.style_id) {
        (Some(left), Some(right)) => left == right,
        (None, None) => true,
        _ => false,
    }
}

pub(crate) fn is_page_field(code: &str) -> bool {
    code.split_whitespace()
        .next()
        .is_some_and(|s| s.eq_ignore_ascii_case("PAGE") || s.eq_ignore_ascii_case("PAGEREF"))
}

pub(crate) fn apply_run_style(styles: &Document<'_>, id: &str, run: &mut FlowRun) {
    let mut chain = Vec::new();
    let mut current = Some(id);
    for _ in 0..32 {
        let Some(style) = current.and_then(|id| find_style(styles, id)) else {
            break;
        };
        chain.push(style);
        current = style
            .children()
            .find(|n| local(n) == "basedOn")
            .and_then(|n| attr(&n, "val"));
    }
    for style in chain.into_iter().rev() {
        if let Some(props) = style.children().find(|n| local(n) == "rPr") {
            apply_run_properties(props, run);
        }
    }
}

pub(crate) fn apply_run_properties(props: Node<'_, '_>, run: &mut FlowRun) {
    for p in props.children() {
        let enabled = !matches!(attr(&p, "val"), Some("0" | "false" | "off"));
        match local(&p) {
            "b" => run.bold = Some(enabled),
            "i" => run.italic = Some(enabled),
            "u" => {
                let value = attr(&p, "val").unwrap_or("single");
                let enabled = !matches!(value, "none" | "0" | "false");
                run.underline = Some(enabled);
                run.underline_style = enabled.then(|| value.to_owned());
            }
            "w" => {
                run.character_scale = attr(&p, "val").and_then(|value| value.parse::<f64>().ok())
            }
            "strike" => run.strike = Some(enabled),
            "dstrike" => run.double_strike = Some(enabled),
            "vanish" => run.hidden = Some(enabled),
            "caps" => run.all_caps = Some(enabled),
            "smallCaps" => run.small_caps = Some(enabled),
            "rtl" => run.rtl = Some(enabled),
            "vertAlign" => {
                run.superscript = Some(attr(&p, "val") == Some("superscript"));
                run.subscript = Some(attr(&p, "val") == Some("subscript"));
            }
            "spacing" => run.character_spacing = twips_attr(&p, "val"),
            "kern" => {
                run.kern = attr(&p, "val")
                    .and_then(|value| value.parse::<f64>().ok())
                    .map(|value| value / 2.0)
            }
            "position" => {
                run.position = attr(&p, "val")
                    .and_then(|value| value.parse::<f64>().ok())
                    .map(|value| value / 2.0)
            }
            "lang" => {
                run.language = attr(&p, "val")
                    .or_else(|| attr(&p, "eastAsia"))
                    .map(str::to_owned)
            }
            "highlight" => run.highlight = attr(&p, "val").and_then(highlight_color),
            "sz" => {
                run.font_size = attr(&p, "val")
                    .and_then(|v| v.parse::<f64>().ok())
                    .map(|v| v / 2.0)
                    .or(run.font_size)
            }
            "color" => {
                run.color = attr(&p, "val").and_then(|v| {
                    if v == "auto" {
                        Some(Color::BLACK)
                    } else {
                        Color::parse(&format!("#{v}")).ok()
                    }
                })
            }
            "themeColor" => run.theme_color = attr(&p, "val").map(str::to_owned),
            "themeTint" => {
                run.theme_tint =
                    attr(&p, "val").and_then(|value| u8::from_str_radix(value, 16).ok())
            }
            "themeShade" => {
                run.theme_shade =
                    attr(&p, "val").and_then(|value| u8::from_str_radix(value, 16).ok())
            }
            "rFonts" => {
                if let Some(font) = attr(&p, "ascii").or_else(|| attr(&p, "hAnsi")) {
                    run.font_family = Some(clean_font_name(font));
                }
                if let Some(font) = attr(&p, "asciiTheme").or_else(|| attr(&p, "hAnsiTheme")) {
                    run.font_family = Some(format!("theme:{font}"));
                }
                if let Some(font) = attr(&p, "eastAsia") {
                    run.east_asia_font = Some(clean_font_name(font));
                }
                if let Some(font) = attr(&p, "eastAsiaTheme") {
                    run.east_asia_font = Some(format!("theme:{font}"));
                }
                if attr(&p, "hint") == Some("eastAsia") {
                    run.hint_east_asia = true;
                }
                // 复杂脚本字体：仅在未指定主字体时作为回退。
                if run.font_family.is_none() {
                    if let Some(font) = attr(&p, "cs") {
                        run.font_family = Some(clean_font_name(font));
                    } else if let Some(font) = attr(&p, "cstheme") {
                        run.font_family = Some(format!("theme:{font}"));
                    }
                }
            }
            _ => {}
        }
    }
}

pub(crate) fn highlight_color(value: &str) -> Option<Color> {
    let hex = match value {
        "black" => "000000",
        "blue" => "0000FF",
        "cyan" => "00FFFF",
        "green" => "00FF00",
        "magenta" => "FF00FF",
        "red" => "FF0000",
        "yellow" => "FFFF00",
        "white" => "FFFFFF",
        "darkBlue" => "000080",
        "darkCyan" => "008080",
        "darkGreen" => "008000",
        "darkMagenta" => "800080",
        "darkRed" => "800000",
        "darkYellow" => "808000",
        "darkGray" => "808080",
        "lightGray" => "C0C0C0",
        _ => return None,
    };
    Color::parse(&format!("#{hex}")).ok()
}

pub(crate) fn apply_paragraph_properties(node: &Node<'_, '_>, paragraph: &mut FlowParagraph) {
    if let Some(tabs) = node.children().find(|n| local(n) == "tabs") {
        for tab in tabs.children().filter(|n| local(n) == "tab") {
            let Some(position) = twips_attr(&tab, "pos").filter(|p| p.is_finite()) else {
                continue;
            };
            let alignment = match attr(&tab, "val") {
                Some("left" | "start" | "num" | "bar") => Some(TabAlignment::Left),
                Some("right" | "end" | "decimal") => Some(TabAlignment::Right),
                Some("center") => Some(TabAlignment::Center),
                Some("clear") => None,
                _ => continue,
            };
            let leader = match attr(&tab, "leader") {
                Some("dot") => TabLeader::Dot,
                Some("hyphen") => TabLeader::Hyphen,
                Some("underscore") => TabLeader::Underscore,
                Some("heavy") => TabLeader::Heavy,
                Some("middleDot") => TabLeader::MiddleDot,
                _ => TabLeader::None,
            };
            paragraph
                .tab_stops
                .retain(|stop| (stop.position - position).abs() > 0.001);
            if let Some(alignment) = alignment {
                paragraph.tab_stops.push(TabStop {
                    position,
                    alignment,
                    leader,
                });
            }
        }
        paragraph
            .tab_stops
            .sort_by(|a, b| a.position.total_cmp(&b.position));
    }
    for (name, target) in [
        ("keepNext", &mut paragraph.keep_next),
        ("keepLines", &mut paragraph.keep_lines),
        ("pageBreakBefore", &mut paragraph.page_break_before),
    ] {
        if let Some(child) = node.children().find(|n| local(n) == name) {
            *target = !matches!(attr(&child, "val"), Some("0" | "false" | "off"));
        }
    }
    if let Some(control) = node.children().find(|child| local(child) == "widowControl") {
        paragraph.widow_control =
            attr(&control, "val") != Some("0") && attr(&control, "val") != Some("false");
    }
    if let Some(jc) = node.children().find(|child| local(child) == "jc") {
        paragraph.alignment = match attr(&jc, "val").unwrap_or("left") {
            "center" => ParagraphAlignment::Center,
            "right" => ParagraphAlignment::Right,
            "both" | "distribute" | "mediumKashida" | "highKashida" | "lowKashida"
            | "thaiDistribute" => ParagraphAlignment::Both,
            "start" => ParagraphAlignment::Start,
            "end" => ParagraphAlignment::End,
            _ => ParagraphAlignment::Left,
        };
    }
    if let Some(ind) = node.children().find(|child| local(child) == "ind") {
        paragraph.left_indent = twips_attr(&ind, "left")
            .or_else(|| twips_attr(&ind, "start"))
            .unwrap_or(paragraph.left_indent);
        paragraph.right_indent = twips_attr(&ind, "right")
            .or_else(|| twips_attr(&ind, "end"))
            .unwrap_or(paragraph.right_indent);
        paragraph.first_line_indent =
            twips_attr(&ind, "firstLine").unwrap_or(paragraph.first_line_indent);
        paragraph.hanging_indent = twips_attr(&ind, "hanging").unwrap_or(paragraph.hanging_indent);
        for (name, value) in [
            ("firstLineChars", &mut paragraph.first_line_chars),
            ("hangingChars", &mut paragraph.hanging_chars),
            ("leftChars", &mut paragraph.left_chars),
            ("rightChars", &mut paragraph.right_chars),
        ] {
            if let Some(parsed) = attr(&ind, name).and_then(|v| v.parse::<f64>().ok()) {
                *value = Some(parsed / 100.0);
            }
        }
    }
    if let Some(snap) = node.children().find(|n| local(n) == "snapToGrid") {
        paragraph.snap_to_grid = !matches!(attr(&snap, "val"), Some("0" | "false" | "off"));
    }
    for (name, target) in [
        ("autoSpaceDE", &mut paragraph.auto_space_de),
        ("autoSpaceDN", &mut paragraph.auto_space_dn),
    ] {
        if let Some(child) = node.children().find(|n| local(n) == name) {
            *target = !matches!(attr(&child, "val"), Some("0" | "false" | "off"));
        }
    }
    if let Some(spacing) = node.children().find(|child| local(child) == "spacing") {
        paragraph.spacing_before =
            twips_attr(&spacing, "before").unwrap_or(paragraph.spacing_before);
        paragraph.spacing_after = twips_attr(&spacing, "after").unwrap_or(paragraph.spacing_after);
        if let Some(rule) = attr(&spacing, "lineRule") {
            let rule = match rule {
                "exact" => LineRule::Exact,
                "atLeast" => LineRule::AtLeast,
                _ => LineRule::Auto,
            };
            if let Some(value) = paragraph.line_spacing {
                let raw = value
                    * if paragraph.line_rule == LineRule::Auto {
                        240.0
                    } else {
                        20.0
                    };
                paragraph.line_spacing =
                    Some(raw / if rule == LineRule::Auto { 240.0 } else { 20.0 });
            }
            paragraph.line_rule = rule;
        }
        // `beforeLines`/`afterLines` 是「1/100 行」，需换算为行数；写成 50 的
        // 原值若直接乘行高会放大 100 倍，把每个段落顶到新页。
        paragraph.before_lines = attr(&spacing, "beforeLines")
            .and_then(|value| value.parse::<f64>().ok())
            .map(|value| value / 100.0)
            .unwrap_or(paragraph.before_lines);
        paragraph.after_lines = attr(&spacing, "afterLines")
            .and_then(|value| value.parse::<f64>().ok())
            .map(|value| value / 100.0)
            .unwrap_or(paragraph.after_lines);
        // Auto is a line multiplier; exact/atLeast are points.
        if let Some(value) = attr(&spacing, "line").and_then(|v| v.parse::<f64>().ok()) {
            paragraph.line_spacing = Some(
                value
                    / if paragraph.line_rule == LineRule::Auto {
                        240.0
                    } else {
                        20.0
                    },
            );
        }
    }
    // contextualSpacing 是 pPr 的子元素；缺失时保留样式链继承的值。
    if let Some(contextual) = node
        .children()
        .find(|child| local(child) == "contextualSpacing")
    {
        paragraph.contextual_spacing =
            !matches!(attr(&contextual, "val"), Some("0" | "false" | "off"));
    }
    if let Some(direction) = node
        .children()
        .find(|child| local(child) == "textDirection")
    {
        paragraph.text_direction = match attr(&direction, "val").unwrap_or_default() {
            "rl" => TextDirection::RightToLeft,
            _ => TextDirection::LeftToRight,
        };
    }
    // 首字下沉（`w:framePr@dropCap`）。
    if let Some(frame) = node.children().find(|child| local(child) == "framePr") {
        if matches!(attr(&frame, "dropCap"), Some("drop" | "margin")) {
            paragraph.drop_cap_lines = Some(
                attr(&frame, "lines")
                    .and_then(|v| v.parse().ok())
                    .unwrap_or(1)
                    .max(1),
            );
        }
    }
    // 段落 bidi：影响 shaping 方向与默认对齐。
    if let Some(bidi) = node.children().find(|child| local(child) == "bidi") {
        if !matches!(attr(&bidi, "val"), Some("0" | "false" | "off")) {
            paragraph.text_direction = TextDirection::RightToLeft;
        }
    }
    if let Some(level) = node
        .children()
        .find(|child| local(child) == "outlineLvl")
        .and_then(|child| attr(&child, "val"))
        .and_then(|value| value.parse().ok())
    {
        paragraph.outline_level = Some(level);
    }
    if let Some(borders) = node.children().find(|child| local(child) == "pBdr") {
        for side in ["top", "bottom", "left", "right", "between", "bar"] {
            let value = borders
                .children()
                .find(|child| local(child) == side)
                .and_then(parse_border);
            match side {
                "top" => paragraph.borders.top = value,
                "bottom" => paragraph.borders.bottom = value,
                "left" => paragraph.borders.left = value,
                "right" => paragraph.borders.right = value,
                "between" => paragraph.borders.between = value,
                _ => paragraph.borders.bar = value,
            }
        }
    }
    if let Some(shd) = node.children().find(|child| local(child) == "shd") {
        paragraph.shading = attr(&shd, "fill")
            .map(str::to_owned)
            .filter(|fill| fill != "auto");
    }
    // 段落标记字号（`w:pPr/w:rPr/w:sz`）：空段落行高按其计算。
    if let Some(sz) = node
        .children()
        .find(|child| local(child) == "rPr")
        .and_then(|rpr| rpr.children().find(|child| local(child) == "sz"))
        .and_then(|sz| attr(&sz, "val"))
        .and_then(|value| value.parse::<f64>().ok())
    {
        paragraph.mark_size = Some(sz / 2.0);
    }
}

pub(crate) fn parse_border(node: Node<'_, '_>) -> Option<BorderSpec> {
    let style = attr(&node, "val")?;
    if matches!(style, "none" | "nil") {
        return None;
    }
    let width = attr(&node, "sz")
        .and_then(|value| value.parse::<f64>().ok())
        .unwrap_or(4.0)
        / 8.0;
    let color = attr(&node, "color")
        .and_then(|value| Color::parse(&format!("#{value}")).ok())
        .unwrap_or(Color::BLACK);
    Some(BorderSpec {
        width,
        color,
        space: attr(&node, "space")
            .and_then(|v| v.parse().ok())
            .unwrap_or(0.0),
        style: border_line_style(style),
    })
}

pub(crate) fn twips_attr(node: &Node<'_, '_>, name: &str) -> Option<f64> {
    attr(node, name)
        .and_then(|value| value.parse::<i64>().ok())
        .map(twips)
}
