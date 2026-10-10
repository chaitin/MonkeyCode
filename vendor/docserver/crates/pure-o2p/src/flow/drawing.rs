//! 浮动/内联绘图对象（图片、文本框、SmartArt、OLE）。

use super::*;

/// 文本框（`w:txbxContent`/`v:textbox`）内的文本：逐段提取并按列表编号前缀
/// （文本框内的 `numPr` 同样需要编号，计数独立于正文）。
pub(crate) fn textbox_text(
    container: &Node<'_, '_>,
    numbering: Option<&DocxNumbering>,
    styles: Option<&Document<'_>>,
) -> String {
    let mut counters = DocxListCounters::default();
    container
        .descendants()
        .filter(|child| local(child) == "p")
        .map(|paragraph| {
            let style_id = paragraph
                .descendants()
                .find(|n| local(n) == "pStyle")
                .and_then(|n| attr(&n, "val"));
            let fallback = styles.and_then(|styles| style_numbering(styles, style_id));
            let mut fp = FlowParagraph::default();
            apply_docx_numbering_with(&paragraph, numbering, &mut counters, &mut fp, fallback);
            let mut value: String = paragraph
                .descendants()
                .filter(|child| local(child) == "t")
                .filter_map(|child| child.text())
                .collect();
            if let Some(label) = fp.list_label {
                let suffix = if fp.list_suffix == "\t" {
                    " "
                } else {
                    fp.list_suffix.as_str()
                };
                value = format!("{label}{suffix}{value}");
            }
            // 段落内 OLE 对象：以占位符表示，稍后绘制通用文件图标。
            if paragraph
                .descendants()
                .any(|child| local(&child) == "object")
            {
                value.push('\u{FFFC}');
            }
            value
        })
        .filter(|value| !value.is_empty())
        .collect::<Vec<_>>()
        .join("\n")
}

/// 解析文本框内容样式：内边距、垂直锚定、对齐、字体。
pub(crate) fn parse_textbox_style(container: &Node<'_, '_>) -> Option<TextBoxStyle> {
    let mut style = TextBoxStyle::default();
    let mut any = false;
    if let Some(body) = container
        .descendants()
        .find(|child| local(child) == "bodyPr")
    {
        any = true;
        style.anchor = attr(&body, "anchor").map(str::to_owned);
        let l = attr(&body, "lIns")
            .and_then(|v| v.parse::<f64>().ok())
            .map(emu_to_pt);
        let t = attr(&body, "tIns")
            .and_then(|v| v.parse::<f64>().ok())
            .map(emu_to_pt);
        let r = attr(&body, "rIns")
            .and_then(|v| v.parse::<f64>().ok())
            .map(emu_to_pt);
        let b = attr(&body, "bIns")
            .and_then(|v| v.parse::<f64>().ok())
            .map(emu_to_pt);
        if let (Some(l), Some(t), Some(r), Some(b)) = (l, t, r, b) {
            style.insets = Some((l, t, r, b));
        }
    }
    if style.insets.is_none() {
        if let Some(tb) = container
            .descendants()
            .find(|child| local(child) == "textbox")
        {
            if let Some(inset) = attr(&tb, "inset") {
                let parts: Vec<f64> = inset
                    .split(',')
                    .filter_map(|value| value.trim().parse::<f64>().ok())
                    .collect();
                if parts.len() == 4 {
                    style.insets = Some((parts[0], parts[1], parts[2], parts[3]));
                    any = true;
                }
            }
        }
    }
    if let Some(jc) = container.descendants().find(|child| local(child) == "jc") {
        style.align = attr(&jc, "val").map(str::to_owned);
        any = true;
    }
    if let Some(rpr) = container.descendants().find(|child| local(child) == "rPr") {
        let mut run = FlowRun::default();
        apply_run_properties(rpr, &mut run);
        style.size = run.font_size;
        style.color = run.color;
        style.bold = run.bold == Some(true);
        style.font_family = run.font_family;
        style.east_asia_font = run.east_asia_font;
        any = true;
    }
    any.then_some(style)
}

pub(crate) fn parse_docx_drawing(
    node: &Node<'_, '_>,
    package: &Package,
    relationships: &HashMap<String, String>,
    warnings: &mut Vec<Warning>,
    numbering: Option<&DocxNumbering>,
    styles: Option<&Document<'_>>,
) -> Option<FlowDrawing> {
    // SmartArt：drawing 内出现 dgm:relIds 时，读取关系指向的 diagram data。
    if node.descendants().any(|child| local(&child) == "relIds") {
        return parse_docx_smartart(node, package, relationships, warnings);
    }
    let Some(container) = node
        .descendants()
        .find(|child| local(child) == "inline" || local(child) == "anchor")
    else {
        warnings.push(warning("unsupported image object", "word/document.xml"));
        return None;
    };
    let is_anchor = local(&container) == "anchor";
    let extent = container
        .descendants()
        .find(|child| local(child) == "extent");
    let width = extent
        .and_then(|node| attr(&node, "cx"))
        .and_then(|value| value.parse::<f64>().ok())
        .map(emu_to_pt)
        .unwrap_or(0.0);
    let height = extent
        .and_then(|node| attr(&node, "cy"))
        .and_then(|value| value.parse::<f64>().ok())
        .map(emu_to_pt)
        .unwrap_or(0.0);
    let x = if is_anchor {
        parse_anchor_position(&container, "positionH")
    } else {
        None
    };
    let y = if is_anchor {
        parse_anchor_position(&container, "positionV")
    } else {
        None
    };
    let horizontal = if is_anchor {
        parse_anchor(&container, "positionH")
    } else {
        None
    };
    let vertical = if is_anchor {
        parse_anchor(&container, "positionV")
    } else {
        None
    };
    let behind_doc =
        attr(&container, "behindDoc") == Some("1") || attr(&container, "behindDoc") == Some("true");
    let wrap_square = container
        .descendants()
        .any(|child| local(&child) == "wrapSquare");
    let wrap_top_bottom = container
        .descendants()
        .any(|child| local(&child) == "wrapTopAndBottom");
    let text = textbox_text(&container, numbering, styles);
    let blip = container.descendants().find(|child| local(child) == "blip");
    let image = blip.and_then(|blip| {
        let relation_id = attr(&blip, "embed")?;
        let part = relationships.get(relation_id)?;
        let data = package.read(part).ok()?.to_vec();
        let content_type = match part
            .rsplit_once('.')
            .map(|(_, ext)| ext.to_ascii_lowercase())
        {
            Some(ext) if ext == "jpg" || ext == "jpeg" => "image/jpeg",
            Some(ext) if ext == "png" => "image/png",
            Some(ext) if ext == "gif" => "image/gif",
            Some(ext) if ext == "bmp" => "image/bmp",
            Some(ext) if ext == "tif" || ext == "tiff" => "image/tiff",
            Some(ext) if ext == "webp" => "image/webp",
            _ => "application/octet-stream",
        };
        Some(crate::model::geometry::Image::new(part, data, content_type))
    });
    if image.is_none() && text.is_empty() {
        if container
            .descendants()
            .any(|child| matches!(local(&child), "grpSp" | "custGeom" | "prstGeom"))
        {
            warnings.push(warning(
                "complex shape is not supported",
                "word/document.xml",
            ));
        } else {
            warnings.push(warning(
                "drawing has no supported image",
                "word/document.xml",
            ));
        }
        return None;
    }
    if let Some(image) = &image {
        // The PDF backend decodes JPEG/PNG/GIF itself; only flag genuinely
        // unsupported types here.
        if !matches!(
            image.content_type.as_str(),
            "image/jpeg" | "image/png" | "image/gif" | "image/bmp" | "image/tiff" | "image/webp"
        ) {
            warnings.push(warning("unsupported image format", "word/media"));
        }
    }
    // DrawingML 形状（文本框）的填充与描边：`wps:spPr/a:solidFill`、`a:ln`。
    let (shape_fill, stroke_color, stroke_width, stroke_style) = container
        .descendants()
        .find(|child| local(child) == "spPr")
        .map(|sp| {
            let fill = sp
                .children()
                .find(|child| local(child) == "solidFill")
                .and_then(|fill| drawingml_solid_fill(&fill));
            let (stroke, width, style) = sp
                .children()
                .find(|child| local(child) == "ln")
                .map(|ln| {
                    let width = attr(&ln, "w")
                        .and_then(|value| value.parse::<f64>().ok())
                        .map(emu_to_pt)
                        .unwrap_or(1.0);
                    let style = ln
                        .children()
                        .find(|child| local(child) == "prstDash")
                        .and_then(|dash| attr(&dash, "val"))
                        .map(drawingml_dash_style)
                        .unwrap_or(BorderLineStyle::Single);
                    if ln.children().any(|child| local(&child) == "noFill") {
                        (None, width, style)
                    } else {
                        (
                            ln.children()
                                .find(|child| local(child) == "solidFill")
                                .and_then(|fill| drawingml_solid_fill(&fill)),
                            width,
                            style,
                        )
                    }
                })
                .unwrap_or((None, 0.0, BorderLineStyle::Single));
            (fill, stroke, width, style)
        })
        .unwrap_or((None, None, 0.0, BorderLineStyle::Single));
    Some(FlowDrawing {
        image,
        text: (!text.is_empty()).then_some(text),
        width,
        height,
        x,
        y,
        behind_doc,
        wrap_square,
        horizontal,
        vertical,
        wrap_top_bottom,
        z_index: None,
        diagram_nodes: Vec::new(),
        fill_color: shape_fill,
        stroke_color,
        stroke_width,
        stroke_style,
        ole_icon: false,
        text_box: parse_textbox_style(&container),
    })
}

/// Fallback 中的 VML 在 Choice 已提供 DrawingML 时不应重复渲染。
pub(crate) fn vml_fallback_shadowed(pict: &Node<'_, '_>) -> bool {
    let Some(fallback) = pict
        .ancestors()
        .find(|ancestor| local(&ancestor) == "Fallback")
    else {
        return false;
    };
    fallback.parent().is_some_and(|parent| {
        parent.children().any(|child| {
            local(&child) == "Choice" && child.descendants().any(|inner| local(&inner) == "drawing")
        })
    })
}

/// 解析 `w:pict` 中的 VML 形状：`v:imagedata` 为图片，`v:textbox` 为文本框，
/// 位置从 `style` 串的 margin-left/margin-top/width/height 与 relative 估算。
pub(crate) fn parse_docx_vml(
    node: &Node<'_, '_>,
    package: &Package,
    relationships: &HashMap<String, String>,
    warnings: &mut Vec<Warning>,
    numbering: Option<&DocxNumbering>,
    styles: Option<&Document<'_>>,
) -> Vec<FlowDrawing> {
    // 选定所有 VML 形状元素（`descendants()` 含自身，不能直接 find 谓词，
    // 否则会命中 `w:pict` 顶层节点）。一个 pict 内可能有多个文本框/图片。
    let is_vml_shape = |child: &Node<'_, '_>| {
        matches!(
            local(child),
            "shape" | "rect" | "roundrect" | "oval" | "polyline" | "group"
        )
    };
    let mut drawings = Vec::new();
    for shape in node.descendants().filter(|child| is_vml_shape(child)) {
        // 分组本身不绘制，只绘制其中带内容的具体形状。
        if local(&shape) == "group" {
            continue;
        }
        let has_content = shape
            .descendants()
            .any(|inner| local(&inner) == "imagedata")
            || shape.descendants().any(|inner| local(&inner) == "textbox")
            || attr(&shape, "fillcolor").is_some();
        if !has_content {
            continue;
        }
        if let Some(drawing) =
            parse_vml_shape(&shape, package, relationships, warnings, numbering, styles)
        {
            drawings.push(drawing);
        }
    }
    drawings
}

/// 解析 OLE 对象（`w:object`）：取其图标（可用位图直接用，否则画通用文件图标）。
pub(crate) fn parse_ole_object(
    node: &Node<'_, '_>,
    package: &Package,
    relationships: &HashMap<String, String>,
) -> Option<FlowDrawing> {
    let shape = node.descendants().find(|child| local(child) == "shape")?;
    let style = parse_style_string(attr(&shape, "style").unwrap_or(""));
    let width = style
        .get("width")
        .and_then(|value| parse_css_length(value))
        .unwrap_or(48.0);
    let height = style
        .get("height")
        .and_then(|value| parse_css_length(value))
        .unwrap_or(48.0);
    let image = shape
        .descendants()
        .find(|child| local(child) == "imagedata")
        .and_then(|image_node| {
            let relation_id = attr(&image_node, "id")?;
            let part = relationships.get(relation_id)?;
            let data = package.read(part).ok()?.to_vec();
            let content_type = image_content_type(part);
            Some(crate::model::geometry::Image::new(part, data, content_type))
        });
    let decodable = image.as_ref().is_some_and(|image| {
        matches!(
            image.content_type.as_str(),
            "image/jpeg" | "image/png" | "image/gif" | "image/bmp" | "image/tiff" | "image/webp"
        )
    });
    let (image, ole_icon) = if decodable {
        (image, false)
    } else {
        (None, true)
    };
    Some(FlowDrawing {
        image,
        text: None,
        width,
        height,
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
        ole_icon,
        text_box: None,
    })
}

/// 解析单个 VML 形状（`v:shape`/`v:rect`/...）为绘制项。
pub(crate) fn parse_vml_shape(
    shape: &Node<'_, '_>,
    package: &Package,
    relationships: &HashMap<String, String>,
    warnings: &mut Vec<Warning>,
    numbering: Option<&DocxNumbering>,
    styles: Option<&Document<'_>>,
) -> Option<FlowDrawing> {
    let style = parse_style_string(attr(shape, "style").unwrap_or(""));
    // `visibility:hidden` 的 VML 形状（常见于承载隐藏文本的文本框）不绘制。
    if style
        .get("visibility")
        .is_some_and(|value| value.eq_ignore_ascii_case("hidden"))
    {
        return None;
    }
    let width = style
        .get("width")
        .and_then(|value| parse_css_length(value))
        .unwrap_or(0.0);
    let height = style
        .get("height")
        .and_then(|value| parse_css_length(value))
        .unwrap_or(0.0);
    let z_index = style
        .get("z-index")
        .and_then(|value| value.parse::<i32>().ok());
    let horizontal_relative = vml_relative_from(
        style
            .get("mso-position-horizontal-relative")
            .map(String::as_str),
    );
    let vertical_relative = vml_relative_from(
        style
            .get("mso-position-vertical-relative")
            .map(String::as_str),
    );
    let horizontal = style
        .get("margin-left")
        .and_then(|value| parse_css_length(value))
        .map(|offset| FlowAnchor {
            relative_from: horizontal_relative.clone(),
            align: style.get("mso-position-horizontal").cloned(),
            offset,
        });
    let vertical = style
        .get("margin-top")
        .and_then(|value| parse_css_length(value))
        .map(|offset| FlowAnchor {
            relative_from: vertical_relative.clone(),
            align: style.get("mso-position-vertical").cloned(),
            offset,
        });
    let image = shape
        .descendants()
        .find(|child| local(child) == "imagedata")
        .and_then(|image_node| {
            let relation_id = attr(&image_node, "id")?;
            let part = relationships.get(relation_id)?;
            let data = package.read(part).ok()?.to_vec();
            let content_type = image_content_type(part);
            Some(crate::model::geometry::Image::new(part, data, content_type))
        });
    let text = textbox_text(shape, numbering, styles);
    // 纯色填充形状（如封面装饰色块）：`fillcolor="#RRGGBB"` 且无描边图像。
    let fill_color = attr(shape, "fillcolor")
        .and_then(|value| {
            if value.eq_ignore_ascii_case("none") {
                return None;
            }
            Color::parse(&format!("#{}", value.trim_start_matches('#'))).ok()
        })
        .filter(|_| image.is_none() && text.trim().is_empty());
    // VML 描边：`v:stroke@color/weight/dashstyle`。
    let stroke_node = shape.children().find(|child| local(child) == "stroke");
    let stroke_color = stroke_node
        .and_then(|stroke| attr(&stroke, "color"))
        .and_then(|value| Color::parse(&format!("#{}", value.trim_start_matches('#'))).ok());
    let stroke_width = stroke_node
        .and_then(|stroke| attr(&stroke, "weight"))
        .and_then(|value| parse_css_length(value))
        .unwrap_or(0.75);
    let stroke_style = stroke_node
        .and_then(|stroke| attr(&stroke, "dashstyle"))
        .map(vml_dash_style)
        .unwrap_or(BorderLineStyle::Single);
    if image.is_none() && text.trim().is_empty() && fill_color.is_none() && stroke_color.is_none() {
        warnings.push(warning(
            "unsupported VML shape is omitted",
            "word/document.xml",
        ));
        return None;
    }
    if let Some(image) = &image {
        if !matches!(
            image.content_type.as_str(),
            "image/jpeg" | "image/png" | "image/gif" | "image/bmp" | "image/tiff" | "image/webp"
        ) {
            warnings.push(warning("unsupported VML image format", "word/media"));
        }
    }
    Some(FlowDrawing {
        image,
        text: (!text.trim().is_empty()).then_some(text),
        width,
        height,
        x: None,
        y: None,
        behind_doc: z_index.is_some_and(|value| value < 0) || fill_color.is_some(),
        wrap_square: true,
        horizontal,
        vertical,
        wrap_top_bottom: false,
        z_index,
        diagram_nodes: Vec::new(),
        fill_color,
        stroke_color,
        stroke_width,
        stroke_style,
        ole_icon: false,
        text_box: parse_textbox_style(&shape),
    })
}

/// 解析 `key:value;...` 形式的 CSS/VML style 串。
pub(crate) fn parse_style_string(style: &str) -> HashMap<String, String> {
    let mut result = HashMap::new();
    for part in style.split(';') {
        let Some((key, value)) = part.split_once(':') else {
            continue;
        };
        result.insert(key.trim().to_ascii_lowercase(), value.trim().to_owned());
    }
    result
}

/// 解析带单位（pt/in/cm/mm/px/pc）或无单位的长度。
pub(crate) fn parse_css_length(value: &str) -> Option<f64> {
    let value = value.trim();
    for (unit, scale) in [
        ("pt", 1.0),
        ("in", 72.0),
        ("cm", 72.0 / 2.54),
        ("mm", 72.0 / 25.4),
        ("px", 0.75),
        ("pc", 12.0),
    ] {
        if let Some(number) = value.strip_suffix(unit) {
            return number
                .trim()
                .parse::<f64>()
                .ok()
                .filter(|number| number.is_finite())
                .map(|number| number * scale);
        }
    }
    value
        .parse::<f64>()
        .ok()
        .filter(|number| number.is_finite())
}

/// VML `mso-position-*-relative` 到节内基准的映射。
pub(crate) fn vml_relative_from(value: Option<&str>) -> String {
    match value.unwrap_or("text") {
        "page" => "page",
        "margin" => "margin",
        "char" => "character",
        _ => "column",
    }
    .to_owned()
}

pub(crate) fn image_content_type(part: &str) -> &'static str {
    match part
        .rsplit_once('.')
        .map(|(_, ext)| ext.to_ascii_lowercase())
        .as_deref()
    {
        Some("png") => "image/png",
        Some("jpg" | "jpeg") => "image/jpeg",
        Some("gif") => "image/gif",
        Some("bmp") => "image/bmp",
        Some("tif" | "tiff") => "image/tiff",
        Some("webp") => "image/webp",
        _ => "application/octet-stream",
    }
}

/// 从关系读取 SmartArt diagram data（data1.xml）里的 `<dgm:t>` 文本，
/// 按简单网格排布为方框。
pub(crate) fn parse_docx_smartart(
    node: &Node<'_, '_>,
    package: &Package,
    relationships: &HashMap<String, String>,
    warnings: &mut Vec<Warning>,
) -> Option<FlowDrawing> {
    let rel_ids = node.descendants().find(|child| local(child) == "relIds")?;
    let mut nodes = Vec::new();
    // r:dm 指向 data1.xml，r:lo 指向 layout1.xml；data 中才有节点文本。
    for attribute in ["dm", "lo"] {
        let Some(relation_id) = attr(&rel_ids, attribute) else {
            continue;
        };
        let Some(part) = relationships.get(relation_id) else {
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
        let values = xml
            .descendants()
            .filter(|child| local(child) == "t")
            .filter_map(|child| child.text())
            .map(|value| value.trim().to_owned())
            .filter(|value| !value.is_empty())
            .collect::<Vec<_>>();
        if !values.is_empty() {
            nodes = values;
            break;
        }
    }
    if nodes.is_empty() {
        warnings.push(warning(
            "SmartArt diagram has no readable text",
            "word/diagrams/data1.xml",
        ));
    }
    let count = nodes.len().max(1);
    let columns = (count as f64).sqrt().ceil().max(1.0) as usize;
    let rows = count.div_ceil(columns);
    let width = 260.0;
    let height = (rows as f64 * 26.0).max(26.0);
    Some(FlowDrawing {
        image: None,
        text: Some(nodes.join("\n")),
        width,
        height,
        x: None,
        y: None,
        behind_doc: false,
        wrap_square: false,
        horizontal: None,
        vertical: None,
        wrap_top_bottom: false,
        z_index: None,
        diagram_nodes: nodes,
        fill_color: None,
        stroke_color: None,
        stroke_width: 0.0,
        stroke_style: BorderLineStyle::Single,
        ole_icon: false,
        text_box: None,
    })
}

/// 解析 DrawingML 的 positionH/positionV 为锚定信息。
pub(crate) fn parse_anchor(container: &Node<'_, '_>, axis: &str) -> Option<FlowAnchor> {
    let position = container.children().find(|child| local(child) == axis)?;
    let relative_from = attr(&position, "relativeFrom").unwrap_or("page").to_owned();
    let align = position
        .children()
        .find(|child| local(child) == "align")
        .and_then(|child| child.text())
        .map(|value| value.trim().to_owned())
        .filter(|value| !value.is_empty());
    let offset = position
        .children()
        .find(|child| local(child) == "posOffset")
        .and_then(|child| child.text())
        .and_then(|value| value.trim().parse::<f64>().ok())
        .map(emu_to_pt)
        .unwrap_or(0.0);
    Some(FlowAnchor {
        relative_from,
        align,
        offset,
    })
}

pub(crate) fn parse_anchor_position(container: &Node<'_, '_>, axis: &str) -> Option<f64> {
    let position = container.children().find(|child| local(child) == axis)?;
    let relative = attr(&position, "relativeFrom").unwrap_or("page");
    let offset = position
        .children()
        .find(|child| local(child) == "posOffset")
        .and_then(|child| child.text())
        .and_then(|value| value.trim().parse::<f64>().ok())
        .map(emu_to_pt)?;
    // 正文中段落相对锚定的浮动对象：Word/LO 的实际落点比纯 `posOffset` 低约一个
    // 行框（锚点段落自身的行高/行距），用常量近似。页眉/页脚路径不使用该补偿
    // （见 `append_page_chrome`）。
    Some(if relative == "page" {
        offset
    } else {
        offset + PARAGRAPH_ANCHOR_LEADING
    })
}

/// 正文段落相对锚定的行框补偿量（pt）。仅正文流使用。
pub(crate) const PARAGRAPH_ANCHOR_LEADING: f64 = 40.0;

pub(crate) fn emu_to_pt(value: f64) -> f64 {
    value / 12700.0
}

/// DrawingML `a:prstDash@val` → 线型。
pub(crate) fn drawingml_dash_style(value: &str) -> BorderLineStyle {
    match value {
        "dot" | "sysDot" => BorderLineStyle::Dotted,
        "dash" | "sysDash" => BorderLineStyle::Dashed,
        "lgDash" => BorderLineStyle::DashLong,
        "dashDot" | "sysDashDot" => BorderLineStyle::DotDash,
        "lgDashDot" | "lgDashDotDot" | "sysDashDotDot" => BorderLineStyle::DotDotDash,
        _ => BorderLineStyle::Single,
    }
}

/// VML `v:stroke@dashstyle` → 线型。
pub(crate) fn vml_dash_style(value: &str) -> BorderLineStyle {
    match value {
        "dot" | "shortdot" => BorderLineStyle::Dotted,
        "dash" | "shortdash" | "dashdot" | "shortdashdot" => BorderLineStyle::Dashed,
        "longdash" => BorderLineStyle::DashLong,
        "shortdashdotdot" | "longdashdot" | "longdashdotdot" => BorderLineStyle::DotDotDash,
        _ => BorderLineStyle::Single,
    }
}

/// 解析 DrawingML 的 `a:solidFill`（srgbClr/schemeClr/prstClr/sysClr + lumMod/lumOff/tint/shade）。
pub(crate) fn drawingml_solid_fill(fill: &Node<'_, '_>) -> Option<Color> {
    let color_node = fill
        .children()
        .find(|child| matches!(local(child), "srgbClr" | "schemeClr" | "prstClr" | "sysClr"))?;
    let base = match local(&color_node) {
        "srgbClr" => {
            attr(&color_node, "val").and_then(|value| Color::parse(&format!("#{value}")).ok())?
        }
        "schemeClr" => default_theme_palette(attr(&color_node, "val")?)?,
        "sysClr" => attr(&color_node, "lastClr")
            .and_then(|value| Color::parse(&format!("#{value}")).ok())?,
        "prstClr" => {
            let value = attr(&color_node, "val")?.to_ascii_lowercase();
            PRESET_COLORS
                .iter()
                .find(|(name, _)| *name == value)
                .and_then(|(_, hex)| Color::parse(&format!("#{hex}")).ok())?
        }
        _ => return None,
    };
    let mut color = base;
    let percent = |node: &Node<'_, '_>| {
        attr(node, "val")
            .and_then(|value| value.parse::<f64>().ok())
            .unwrap_or(100_000.0)
            / 100_000.0
    };
    for transform in color_node.children() {
        match local(&transform) {
            "lumMod" => {
                let (h, s, l) = rgb_to_hsl(color);
                color = hsl_to_rgb(h, s, (l * percent(&transform)).clamp(0.0, 1.0));
            }
            "lumOff" => {
                let (h, s, l) = rgb_to_hsl(color);
                color = hsl_to_rgb(h, s, (l + percent(&transform)).clamp(0.0, 1.0));
            }
            "tint" => {
                let factor = percent(&transform);
                let mix = |c: u8| (c as f64 + (255.0 - c as f64) * factor).round() as u8;
                color = Color::rgb(mix(color.r), mix(color.g), mix(color.b));
            }
            "shade" => {
                let factor = percent(&transform);
                let mix = |c: u8| (c as f64 * factor).round() as u8;
                color = Color::rgb(mix(color.r), mix(color.g), mix(color.b));
            }
            _ => {}
        }
    }
    Some(color)
}

/// 浮动对象定位所需的页/栏基准矩形。
#[derive(Clone, Copy)]
pub(crate) struct DrawingPage {
    pub(crate) bounds: Rect,
    pub(crate) margins: (f64, f64, f64, f64),
    pub(crate) content_top: f64,
    pub(crate) content_bottom: f64,
    pub(crate) column_left: f64,
    pub(crate) column_width: f64,
    pub(crate) page_number: usize,
}

/// 将锚定信息解析为页面坐标（pt）。
///
/// `anchor_y` 是段落相对锚定（`relativeFrom="paragraph"`）的基准：锚点所在段落的
/// 顶部 y（绘制块紧跟其段落之后渲染，`current_y` 已是段落底部，不能用）。
pub(crate) fn resolve_drawing_position(
    drawing: &FlowDrawing,
    page: &DrawingPage,
    current_left: f64,
    current_y: f64,
    anchor_y: f64,
) -> (f64, f64) {
    let x = match &drawing.horizontal {
        Some(anchor) => resolve_axis(anchor, true, drawing.width, page, current_left, current_y),
        None => drawing.x.unwrap_or(current_left),
    };
    let y = match &drawing.vertical {
        // 段落/行/字符相对锚定以锚点段落顶部为基准，叠加原始 `posOffset`。
        Some(anchor) => match anchor.relative_from.as_str() {
            "page" | "margin" | "column" => {
                resolve_axis(anchor, false, drawing.height, page, current_left, current_y)
            }
            _ => anchor_y + anchor.offset,
        },
        None => drawing.y.unwrap_or(current_y),
    };
    (x, y)
}

pub(crate) fn resolve_axis(
    anchor: &FlowAnchor,
    horizontal: bool,
    size: f64,
    page: &DrawingPage,
    current_left: f64,
    current_y: f64,
) -> f64 {
    let (origin, region) = match (anchor.relative_from.as_str(), horizontal) {
        ("page", true) => (0.0, page.bounds.width),
        ("page", false) => (0.0, page.bounds.height),
        ("margin", true) => (
            page.margins.3,
            (page.bounds.width - page.margins.3 - page.margins.1).max(1.0),
        ),
        ("margin", false) => (
            page.margins.0,
            (page.bounds.height - page.margins.0 - page.margins.2).max(1.0),
        ),
        ("column", true) => (page.column_left, page.column_width),
        ("column", false) => (
            page.content_top,
            (page.content_bottom - page.content_top).max(1.0),
        ),
        ("paragraph", true) => (page.column_left, page.column_width),
        ("paragraph", false) => (current_y, 0.0),
        ("character", true) => (current_left, page.column_width),
        ("character", false) => (current_y, 0.0),
        ("line", true) => (page.column_left, page.column_width),
        ("line", false) => (current_y, 0.0),
        _ => (
            if horizontal { 0.0 } else { 0.0 },
            if horizontal {
                page.bounds.width
            } else {
                page.bounds.height
            },
        ),
    };
    match anchor.align.as_deref() {
        Some("center") => origin + ((region - size) / 2.0).max(0.0),
        Some("right") | Some("bottom") => origin + (region - size).max(0.0),
        // inside/outside 按物理页奇偶翻转：奇数页内侧在左，偶数页内侧在右。
        Some("inside") => {
            if page.page_number % 2 == 1 {
                origin
            } else {
                origin + (region - size).max(0.0)
            }
        }
        Some("outside") => {
            if page.page_number % 2 == 1 {
                origin + (region - size).max(0.0)
            } else {
                origin
            }
        }
        Some("left") | Some("top") => origin,
        _ => origin + anchor.offset,
    }
}

pub(crate) fn render_drawing_block(
    drawing: &FlowDrawing,
    list: &mut DisplayList,
    page: &DrawingPage,
    current_left: f64,
    y: &mut f64,
    anchor_y: f64,
    float_left: &mut f64,
    float_right: &mut f64,
    float_bottom: &mut f64,
    registry: &FontRegistry,
    font_ids: &[FontId],
    warnings: &mut Vec<Warning>,
) {
    let (drawing_x, drawing_y) =
        resolve_drawing_position(drawing, page, current_left, *y, anchor_y);
    if drawing.behind_doc {
        list.save();
    }
    // 内联图片宽于栏宽时等比缩放到栏宽（与 Word 一致）。
    let inline = drawing.horizontal.is_none() && drawing.vertical.is_none();
    let scale = if inline
        && drawing.image.is_some()
        && drawing.width > 0.0
        && drawing.width > page.column_width
    {
        (page.column_width / drawing.width).max(0.05)
    } else {
        1.0
    };
    draw_drawing_content(
        drawing, list, drawing_x, drawing_y, scale, registry, font_ids, warnings,
    );
    if drawing.behind_doc {
        list.restore();
    }
    let bottom = drawing_y + drawing.height.max(11.0) * scale;
    if drawing.behind_doc {
        return;
    }
    if inline {
        *y = bottom;
    } else if drawing.wrap_top_bottom {
        // 上下型环绕：后续文本让位到对象下方。
        if *y < bottom {
            *y = bottom + 2.0;
        }
    } else if drawing.wrap_square {
        // 四周型环绕：按左右半区扣减当前栏可用宽度。
        let center = current_left + page.column_width / 2.0;
        if drawing_x >= center {
            *float_right =
                (*float_right).max((current_left + page.column_width - drawing_x).max(0.0));
        } else if drawing_x + drawing.width <= center {
            *float_left = (*float_left).max((drawing_x + drawing.width - current_left).max(0.0));
        }
        *float_bottom = (*float_bottom).max(bottom);
    }
    // 其余锚定对象（wrapNone 等）不占据正文流空间，仅绘制。
}

/// 绘制图片、文本框或 SmartArt 网格。
/// 通用“文件”图标（Word OLE 对象无可用位图时的近似）：页面轮廓 + 折角 + 文本线。
pub(crate) fn draw_ole_icon(list: &mut DisplayList, x: f64, y: f64, width: f64, height: f64) {
    let w = width.max(10.0);
    let h = height.max(10.0);
    let page = Rect::new(x, y, w, h);
    let fill = Color::rgb(0xF3, 0xF3, 0xF3);
    let line = Color::rgb(0x9A, 0x9A, 0x9A);
    list.fill(Path::rectangle(page), fill);
    list.stroke(Path::rectangle(page), line, 0.6);
    // 右上折角。
    let fold = (w * 0.3).min(h * 0.3);
    let corner = Path {
        commands: vec![
            crate::model::geometry::PathCommand::MoveTo(Point::new(x + w - fold, y)),
            crate::model::geometry::PathCommand::LineTo(Point::new(x + w, y + fold)),
            crate::model::geometry::PathCommand::LineTo(Point::new(x + w - fold, y + fold)),
            crate::model::geometry::PathCommand::Close,
        ],
    };
    list.stroke(corner, line, 0.6);
    // 文本线。
    let lx = x + w * 0.18;
    let lw = w * 0.64;
    let thickness = (h * 0.05).max(0.5);
    for index in 0..4 {
        let yy = y + h * 0.36 + index as f64 * h * 0.13;
        list.fill(Path::rectangle(Rect::new(lx, yy, lw, thickness)), line);
    }
}

pub(crate) fn draw_drawing_content(
    drawing: &FlowDrawing,
    list: &mut DisplayList,
    x: f64,
    y: f64,
    scale: f64,
    registry: &FontRegistry,
    font_ids: &[FontId],
    warnings: &mut Vec<Warning>,
) {
    if !drawing.diagram_nodes.is_empty() {
        draw_diagram(drawing, list, x, y, registry, font_ids, warnings);
        return;
    }
    if drawing.ole_icon {
        draw_ole_icon(
            list,
            x,
            y,
            (drawing.width.max(1.0) * scale).max(1.0),
            (drawing.height.max(1.0) * scale).max(1.0),
        );
    }
    if let Some(image) = &drawing.image {
        list.image(
            image.clone(),
            Rect::new(
                x,
                y,
                (drawing.width.max(1.0) * scale).max(1.0),
                (drawing.height.max(1.0) * scale).max(1.0),
            ),
        );
    }
    if let Some(color) = drawing.fill_color {
        list.fill(
            Path::rectangle(Rect::new(
                x,
                y,
                (drawing.width.max(1.0) * scale).max(1.0),
                (drawing.height.max(1.0) * scale).max(1.0),
            )),
            color,
        );
    }
    if let Some(color) = drawing.stroke_color {
        let w = (drawing.width.max(1.0) * scale).max(1.0);
        let h = (drawing.height.max(1.0) * scale).max(1.0);
        let lw = drawing.stroke_width.max(0.5);
        let style = drawing.stroke_style;
        // 四边分别绘制以支持虚线/双线等线型。
        paint_rule(list, style, color, lw, Rect::new(x, y, w, lw));
        paint_rule(list, style, color, lw, Rect::new(x, y + h - lw, w, lw));
        paint_rule(list, style, color, lw, Rect::new(x, y, lw, h));
        paint_rule(list, style, color, lw, Rect::new(x + w - lw, y, lw, h));
    }
    if let Some(text) = &drawing.text {
        let tb = drawing.text_box.clone().unwrap_or_default();
        let size = tb.size.unwrap_or(11.0).max(1.0);
        let line_h = size * 1.2;
        let (l, t, r, b) = tb.insets.unwrap_or((7.2, 3.6, 7.2, 3.6));
        let box_w = drawing.width.max(1.0);
        let box_h = drawing.height.max(1.0);
        let avail_w = (box_w - l - r).max(1.0);
        let mut style = FlowRun::default();
        style.color = tb.color;
        style.bold = tb.bold.then_some(true);
        style.font_family = tb.font_family.clone();
        style.east_asia_font = tb.east_asia_font.clone();
        style.font_size = tb.size;
        let sample: String = text.chars().collect();
        let ids = style_fonts(&style, &sample, registry, font_ids);
        let mut content: Vec<(Vec<String>, bool)> = Vec::new();
        for paragraph in text.split('\n') {
            if paragraph.contains('\u{FFFC}') {
                content.push((vec![String::from("\u{FFFC}")], true));
                continue;
            }
            let wrapped = wrapped_table_lines(paragraph, avail_w, size, registry, &ids);
            if wrapped.is_empty() {
                content.push((Vec::new(), false));
            } else {
                for line in wrapped {
                    content.push((line, false));
                }
            }
        }
        let total_h = content.len() as f64 * line_h;
        let start = match tb.anchor.as_deref() {
            Some("ctr") => y + ((box_h - total_h) / 2.0).max(t),
            Some("b") => y + (box_h - total_h - b).max(t),
            _ => y + t,
        };
        let align = tb.align.as_deref().unwrap_or("left");
        let mut line_y = start + size;
        for (line, is_ole) in content {
            if is_ole {
                let icon = size * 1.36;
                draw_ole_icon(list, x + l, line_y - size, icon, icon * 1.2);
                line_y += line_h;
                continue;
            }
            if !line.is_empty() {
                let total_w: f64 = line
                    .iter()
                    .map(|g| shaped_grapheme_width(g, size, registry, &ids))
                    .sum();
                let tx = match align {
                    "center" => x + l + (avail_w - total_w).max(0.0) / 2.0,
                    "right" | "end" => x + l + (avail_w - total_w).max(0.0),
                    _ => x + l,
                };
                let graphemes = line.iter().map(String::as_str).collect::<Vec<_>>();
                append_styled_text(
                    list, &graphemes, size, tx, line_y, registry, &ids, warnings, &style,
                );
            }
            line_y += line_h;
        }
    }
}

/// SmartArt：按简单网格绘制方框与文本。
pub(crate) fn draw_diagram(
    drawing: &FlowDrawing,
    list: &mut DisplayList,
    x: f64,
    y: f64,
    registry: &FontRegistry,
    font_ids: &[FontId],
    warnings: &mut Vec<Warning>,
) {
    let nodes = &drawing.diagram_nodes;
    let count = nodes.len().max(1);
    let columns = (count as f64).sqrt().ceil().max(1.0) as usize;
    let rows = count.div_ceil(columns);
    let cell_width = drawing.width.max(1.0) / columns as f64;
    let cell_height = (drawing.height.max(1.0) / rows as f64).max(16.0);
    for (index, node) in nodes.iter().enumerate() {
        let row = index / columns;
        let column = index % columns;
        let rect = Rect::new(
            x + column as f64 * cell_width,
            y + row as f64 * cell_height,
            (cell_width - 2.0).max(1.0),
            (cell_height - 2.0).max(1.0),
        );
        list.stroke(Path::rectangle(rect), Color::BLACK, 0.75);
        let analysis = analyze_text(node);
        let graphemes = analysis
            .graphemes
            .iter()
            .map(String::as_str)
            .collect::<Vec<_>>();
        append_text_line(
            list,
            &graphemes,
            10.0,
            rect.x + 3.0,
            rect.y + 12.0,
            registry,
            font_ids,
            warnings,
        );
    }
}
