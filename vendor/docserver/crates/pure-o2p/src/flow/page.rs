//! 页面框架、页眉页脚、页码字段与段落装饰。

use super::*;

/// 绘制节页边框与列分隔线。
pub(crate) fn append_page_frame(
    list: &mut DisplayList,
    bounds: Rect,
    layout: &SectionLayout,
    column_lines: &[f64],
    page_number: usize,
) {
    // `appliesTo`：首/非首页选择性绘制（按文档页码近似）。
    let draw_borders = match layout.page_borders.applies_to.as_str() {
        "firstPage" => page_number <= 1,
        "notFirstPage" => page_number > 1,
        _ => true,
    };
    // `offsetFrom=text`：边框相对版心边（页边距内侧）；否则相对页边。
    let text_from = layout.page_borders.offset_from == "text";
    let (bx0, by0, bx1, by1) = if text_from {
        (
            layout.margins.3,
            layout.margins.0,
            bounds.width - layout.margins.1,
            bounds.height - layout.margins.2,
        )
    } else {
        (0.0, 0.0, bounds.width, bounds.height)
    };
    if draw_borders {
        if let Some(top) = layout.page_borders.top.as_ref() {
            let w = top.width.max(0.5);
            list.fill(
                Path::rectangle(Rect::new(bx0, by0, bx1 - bx0, w)),
                top.color,
            );
        }
        if let Some(bottom) = layout.page_borders.bottom.as_ref() {
            let w = bottom.width.max(0.5);
            list.fill(
                Path::rectangle(Rect::new(bx0, by1 - w, bx1 - bx0, w)),
                bottom.color,
            );
        }
        if let Some(left) = layout.page_borders.left.as_ref() {
            let w = left.width.max(0.5);
            list.fill(
                Path::rectangle(Rect::new(bx0, by0, w, by1 - by0)),
                left.color,
            );
        }
        if let Some(right) = layout.page_borders.right.as_ref() {
            let w = right.width.max(0.5);
            list.fill(
                Path::rectangle(Rect::new(bx1 - w, by0, w, by1 - by0)),
                right.color,
            );
        }
    }
    if layout.column_separator {
        let top = layout.margins.0;
        let bottom = bounds.height - layout.margins.2;
        for &x in column_lines {
            let path = Path {
                commands: vec![
                    crate::model::geometry::PathCommand::MoveTo(Point::new(x, top)),
                    crate::model::geometry::PathCommand::LineTo(Point::new(x, bottom)),
                ],
            };
            list.stroke(path, Color::BLACK, 0.5);
        }
    }
}

/// 相邻列边界的中点，用于绘制列分隔线。
pub(crate) fn column_separator_lines(columns: &[(f64, f64)]) -> Vec<f64> {
    columns
        .windows(2)
        .map(|pair| (pair[0].0 + pair[0].1 + pair[1].0) / 2.0)
        .collect()
}

/// 相邻/相交边框冲突：无让位、单元格边框胜表格边框、宽者胜。
pub(crate) fn resolve_border_pair(a: Option<&Border>, b: Option<&Border>) -> Option<Border> {
    match (a, b) {
        (None, None) => None,
        (Some(border), None) | (None, Some(border)) => Some(*border),
        (Some(a), Some(b)) => Some(if a.width >= b.width { *a } else { *b }),
    }
}

/// 依据线型在细长矩形内绘制一条边（实线/双线/点线/虚线/波浪近似）。
pub(crate) fn paint_rule(
    list: &mut DisplayList,
    style: BorderLineStyle,
    color: Color,
    width: f64,
    rect: Rect,
) {
    let width = width.max(0.4);
    let horizontal = rect.width >= rect.height;
    // 平行多线（double/triple/3D/复合）的通用绘制。
    let parallel_lines = |list: &mut DisplayList, count: usize| {
        // 平行多线（double/triple）：每条线宽约 `width`，线与线间隔约 `width`，
        // 以前后居中于给定矩形。`rect` 在该方向只有 `width` 厚，仅够容纳一条线，
        // 因此这里按倍数向外铺开，而不是塞进 `rect` 的厚度里（否则会叠成一条）。
        let line = width.max(0.4);
        let gap = width.max(0.4);
        let span = line + gap;
        let center = if horizontal {
            rect.y + rect.height / 2.0
        } else {
            rect.x + rect.width / 2.0
        };
        for index in 0..count {
            let offset = (index as f64 - (count as f64 - 1.0) / 2.0) * span;
            if horizontal {
                list.fill(
                    Path::rectangle(Rect::new(
                        rect.x,
                        center + offset - line / 2.0,
                        rect.width,
                        line,
                    )),
                    color,
                );
            } else {
                list.fill(
                    Path::rectangle(Rect::new(
                        center + offset - line / 2.0,
                        rect.y,
                        line,
                        rect.height,
                    )),
                    color,
                );
            }
        }
    };
    match style {
        BorderLineStyle::Single | BorderLineStyle::Thick => {
            // 沿矩形长轴描一条直线；不能描矩形轮廓（会画成两条平行线 → 视觉双线）。
            let path = if horizontal {
                let y = rect.y + rect.height / 2.0;
                Path {
                    commands: vec![
                        crate::model::geometry::PathCommand::MoveTo(Point::new(rect.x, y)),
                        crate::model::geometry::PathCommand::LineTo(Point::new(
                            rect.x + rect.width,
                            y,
                        )),
                    ],
                }
            } else {
                let x = rect.x + rect.width / 2.0;
                Path {
                    commands: vec![
                        crate::model::geometry::PathCommand::MoveTo(Point::new(x, rect.y)),
                        crate::model::geometry::PathCommand::LineTo(Point::new(
                            x,
                            rect.y + rect.height,
                        )),
                    ],
                }
            };
            list.stroke(path, color, width);
        }
        BorderLineStyle::Double => parallel_lines(list, 2),
        BorderLineStyle::Triple => parallel_lines(list, 3),
        BorderLineStyle::Wave | BorderLineStyle::DoubleWave => {
            // 波浪线用沿长轴交替错位的短段近似（真波浪需曲线路径）。
            let rows = if style == BorderLineStyle::DoubleWave {
                2
            } else {
                1
            };
            let length = if horizontal { rect.width } else { rect.height };
            let step = (width * 3.0).max(1.0);
            for row in 0..rows {
                let base = if rows == 1 {
                    rect.y + rect.height / 2.0 - width / 2.0
                } else if row == 0 {
                    rect.y
                } else {
                    rect.y + rect.height - width
                };
                let mut cursor = 0.0;
                let mut up = true;
                while cursor < length {
                    let segment = (step * 0.7).min(length - cursor);
                    let offset = if up { -width * 0.4 } else { width * 0.4 };
                    let seg_rect = if horizontal {
                        Rect::new(rect.x + cursor, base + offset, segment, width)
                    } else {
                        Rect::new(base + offset, rect.y + cursor, width, segment)
                    };
                    list.fill(Path::rectangle(seg_rect), color);
                    cursor += step;
                    up = !up;
                }
            }
        }
        BorderLineStyle::Dotted
        | BorderLineStyle::Dashed
        | BorderLineStyle::DotDash
        | BorderLineStyle::DotDotDash
        | BorderLineStyle::DashLong => {
            let length = if horizontal { rect.width } else { rect.height };
            let (on, off) = match style {
                BorderLineStyle::Dotted => (width.max(0.4), width.max(0.4) * 1.4),
                BorderLineStyle::DotDash => (width.max(0.4), width.max(0.4) * 2.2),
                BorderLineStyle::DotDotDash => (width.max(0.4), width.max(0.4) * 1.6),
                BorderLineStyle::DashLong => (length / 8.0, length / 16.0),
                _ => (width.max(0.4) * 3.0, width.max(0.4) * 2.0),
            };
            let step = (on + off).max(0.5);
            let mut cursor = 0.0;
            while cursor < length {
                let segment = on.min(length - cursor);
                if segment > 0.0 {
                    let segment_rect = if horizontal {
                        Rect::new(rect.x + cursor, rect.y, segment, rect.height)
                    } else {
                        Rect::new(rect.x, rect.y + cursor, rect.width, segment)
                    };
                    list.fill(Path::rectangle(segment_rect), color);
                }
                cursor += step;
            }
        }
    }
}

/// 段落左右边框占用的宽度（含 space）。
pub(crate) fn paragraph_border_insets(paragraph: &FlowParagraph) -> (f64, f64) {
    let left = paragraph
        .borders
        .left
        .as_ref()
        .map(|border| border.width + border.space)
        .unwrap_or(0.0);
    let right = paragraph
        .borders
        .right
        .as_ref()
        .map(|border| border.width + border.space)
        .unwrap_or(0.0);
    (left, right)
}

pub(crate) fn append_page_chrome(
    list: &mut DisplayList,
    page_number: usize,
    page_num_fmt: &str,
    total_pages: usize,
    bounds: Rect,
    content_left: f64,
    content_right: f64,
    header: Option<&HeaderFooter>,
    footer: Option<&HeaderFooter>,
    header_distance: f64,
    footer_distance: f64,
    even_and_odd: bool,
    registry: &FontRegistry,
    font_ids: &[FontId],
    warnings: &mut Vec<Warning>,
) {
    let header = header.and_then(|h| select_chrome_variant(h, page_number, even_and_odd));
    let footer = footer.and_then(|h| select_chrome_variant(h, page_number, even_and_odd));
    for (chrome, is_footer) in [(header, false), (footer, true)] {
        if let Some(chrome) = chrome {
            let mut y = if is_footer {
                bounds.height - footer_distance
            } else {
                header_distance
            };
            for paragraph in &chrome.paragraphs {
                let mut paragraph = paragraph.clone();
                for run in &mut paragraph.runs {
                    if let Some(code) = run.field_code.as_deref() {
                        run.text = if code.split_whitespace().next() == Some("PAGE")
                            && field_switch_format(&code.to_ascii_uppercase()).is_none()
                        {
                            format_page_number(page_number, page_num_fmt)
                        } else {
                            resolve_field_value(code, page_number, total_pages, &run.text)
                        };
                    } else if run.page_field {
                        run.text = format_page_number(page_number, page_num_fmt);
                    }
                }
                paragraph.text = paragraph.runs.iter().map(|r| r.text.as_str()).collect();
                let styled = styled_graphemes(&paragraph, &paragraph.text);
                let advances = inline_advances(
                    &paragraph,
                    &styled,
                    11.0,
                    paragraph.left_indent + paragraph_line_indent(&paragraph, true),
                    registry,
                    font_ids,
                );
                let width = advances.iter().sum();
                let size = paragraph
                    .runs
                    .iter()
                    .filter_map(|r| r.font_size)
                    .fold(11.0, f64::max);
                let x = aligned_line_x(
                    &paragraph,
                    true,
                    width,
                    bounds.width - content_left - content_right,
                    content_left,
                );
                let line: Vec<_> = styled
                    .iter()
                    .zip(advances)
                    .map(|((g, s), a)| (g.as_str(), s, a))
                    .collect();
                // Footer distance locates the bottom of the line, not its baseline.
                let baseline = if is_footer {
                    y - size * 0.22
                } else {
                    y + size * 0.86
                };
                // 页眉/页脚段落边框（常见的下划线）。下边框画在段落行框底部
                // （Word 把 `w:pBdr` 下边框放在整行高度之下，而非紧贴基线）。
                let line_height =
                    paragraph_line_height(&paragraph, None, registry, font_ids, false).max(size);
                if let Some(border) = &paragraph.borders.bottom {
                    let line_y = if is_footer {
                        y + size * 0.2
                    } else {
                        y + line_height
                    };
                    paint_rule(
                        list,
                        border.style,
                        border.color,
                        border.width,
                        Rect::new(
                            content_left,
                            line_y,
                            bounds.width - content_left - content_right,
                            border.width.max(0.5),
                        ),
                    );
                }
                if let Some(border) = &paragraph.borders.top {
                    paint_rule(
                        list,
                        border.style,
                        border.color,
                        border.width,
                        Rect::new(
                            content_left,
                            y - size * 0.9,
                            bounds.width - content_left - content_right,
                            border.width.max(0.5),
                        ),
                    );
                }
                append_styled_line(
                    list,
                    &line,
                    size,
                    x,
                    baseline,
                    registry,
                    font_ids,
                    warnings,
                    &paragraph,
                    content_left,
                );
                y += line_height;
            }
            // 页眉/页脚内的图片与图形。
            let column_width = (bounds.width - content_left - content_right).max(1.0);
            let page = DrawingPage {
                bounds,
                // 水平 `relativeFrom="margin"` 以页边距为基准（页眉 logo 常用），
                // 需填入左右页边距，否则会落到页面左边缘。
                margins: (0.0, content_right, 0.0, content_left),
                content_top: 0.0,
                content_bottom: bounds.height,
                column_left: content_left,
                column_width,
                page_number,
            };
            for drawing in &chrome.drawings {
                let chrome_base = if is_footer {
                    bounds.height - footer_distance - drawing.height
                } else {
                    header_distance
                };
                // 页眉/页脚以页眉/页脚段落顶部为基准，且不用正文流的行框补偿。
                let (mut dx, anchor_y) = resolve_drawing_position(
                    drawing,
                    &page,
                    content_left,
                    chrome_base,
                    chrome_base - PARAGRAPH_ANCHOR_LEADING,
                );
                let inline = drawing.horizontal.is_none() && drawing.vertical.is_none();
                let base_y = if is_footer {
                    bounds.height - footer_distance - drawing.height.max(11.0)
                } else {
                    header_distance
                };
                let dy = if inline { base_y } else { anchor_y };
                if dx + drawing.width > content_left + column_width {
                    dx = (content_left + column_width - drawing.width).max(content_left);
                }
                draw_drawing_content(drawing, list, dx, dy, 1.0, registry, font_ids, warnings);
            }
        }
    }
    let header = header.filter(|h| h.paragraphs.is_empty());
    let footer = footer.filter(|h| h.paragraphs.is_empty());
    if let Some(header) = header {
        if !header.text.is_empty() {
            let analysis = analyze_text(&header.text);
            let graphemes = analysis
                .graphemes
                .iter()
                .map(|value| value.as_str())
                .collect::<Vec<_>>();
            append_text_line(
                list,
                &graphemes,
                9.0,
                40.0,
                header_distance.max(9.0),
                registry,
                font_ids,
                warnings,
            );
        }
    }
    if let Some(footer) = footer {
        if !footer.text.is_empty() {
            let analysis = analyze_text(&footer.text);
            let graphemes = analysis
                .graphemes
                .iter()
                .map(|value| value.as_str())
                .collect::<Vec<_>>();
            append_text_line(
                list,
                &graphemes,
                9.0,
                40.0,
                bounds.height - footer_distance.max(9.0),
                registry,
                font_ids,
                warnings,
            );
        }
        if footer.page_field {
            let number = format_page_number(page_number, page_num_fmt);
            let analysis = analyze_text(&number);
            let graphemes = analysis
                .graphemes
                .iter()
                .map(|value| value.as_str())
                .collect::<Vec<_>>();
            append_text_line(
                list,
                &graphemes,
                9.0,
                bounds.width / 2.0,
                bounds.height - footer_distance.max(9.0),
                registry,
                font_ids,
                warnings,
            );
        }
    }
}

pub(crate) fn select_chrome_variant(
    chrome: &HeaderFooter,
    page_number: usize,
    use_even: bool,
) -> Option<&HeaderFooter> {
    if page_number == 1 {
        chrome.first.as_deref().or(Some(chrome))
    } else if use_even && page_number % 2 == 0 {
        chrome.even.as_deref()
    } else {
        Some(chrome)
    }
}

pub(crate) fn format_page_number(value: usize, format: &str) -> String {
    format_number(value as i64, format)
}

pub(crate) fn resolve_field_value(
    code: &str,
    page_number: usize,
    total_pages: usize,
    cached: &str,
) -> String {
    let upper = code.to_ascii_uppercase();
    let first = upper.split_whitespace().next().unwrap_or("");
    match first {
        "PAGE" => match field_switch_format(&upper) {
            Some(format) => format_number(page_number as i64, format),
            None => page_number.to_string(),
        },
        // PAGEREF points at a bookmark elsewhere in the document. Its cached
        // result is the only reliable target page until bookmark pagination is indexed.
        "PAGEREF" => cached.to_owned(),
        "NUMPAGES" | "SECTIONPAGES" => match field_switch_format(&upper) {
            Some(format) => format_number(total_pages as i64, format),
            None => total_pages.to_string(),
        },
        "SECTION" => "1".into(),
        _ => cached.to_owned(),
    }
}

/// 解析字段的 `\*` 数字格式开关，返回 `w:numFmt` 名。
pub(crate) fn field_switch_format(_code_upper: &str) -> Option<&'static str> {
    let tokens: Vec<&str> = _code_upper.split_whitespace().collect();
    let position = tokens.iter().position(|token| *token == "\\*")?;
    let name = *tokens.get(position + 1)?;
    Some(match name {
        "ARABIC" => "decimal",
        "ROMAN" => "upperRoman",
        "roman" => "lowerRoman",
        "ALPHABETIC" => "upperLetter",
        "alphabetic" => "lowerLetter",
        "ORDINAL" => "ordinal",
        "CARDINALTEXT" => "cardinalText",
        "ORDINALTEXT" => "ordinalText",
        "HEBREW1" => "hebrew1",
        "HEBREW2" => "hebrew2",
        "ARABICALPHA" => "arabicAlpha",
        "ARABICABJAD" => "arabicAbjad",
        "GANADA" => "ganada",
        "CHOSUNG" => "chosung",
        "KOREANCOUNTING" => "koreanCounting",
        "KOREANLEGAL" => "koreanLegal",
        "KOREANDIGITAL" => "koreanDigital",
        "KOREANDIGITAL2" => "koreanDigital2",
        "THAIARABIC" => "thaiNumbers",
        "THAILETTER" => "thaiLetters",
        "THAICARDTEXT" => "thaiCounting",
        "AIUEO" => "aiueo",
        "IROHA" => "iroha",
        "DBNUM1" => "chineseCounting",
        "DBNUM2" => "chineseLegalSimplified",
        "DBNUM3" => "decimalFullWidth",
        "DBNUM4" => "decimalHalfWidth",
        "CHINESENUM1" => "chineseCounting",
        "CHINESENUM2" => "chineseLegalSimplified",
        "CHINESENUM3" => "chineseCountingThousand",
        "ZODIAC1" => "ideographTraditional",
        "ZODIAC2" => "ideographZodiac",
        _ => return None,
    })
}

pub(crate) fn section_bounds(layout: &SectionLayout) -> Rect {
    Rect::new(0.0, 0.0, layout.page_size.0, layout.page_size.1)
}

pub(crate) fn effective_margins(
    layout: &SectionLayout,
    page_number: usize,
) -> (f64, f64, f64, f64) {
    let (top, mut right, bottom, mut left) = layout.margins;
    if layout.mirror_margins && page_number % 2 == 0 {
        std::mem::swap(&mut left, &mut right);
    }
    left += layout.gutter;
    (top, right, bottom, left)
}

pub(crate) fn section_columns(
    layout: &SectionLayout,
    available_width: f64,
    content_left: f64,
) -> Vec<(f64, f64)> {
    let count = layout.columns.len().max(1);
    // 列间距只在列与列之间存在（共 count-1 个），单列时 `w:cols@space` 不应扣减宽度。
    let spaces: f64 = layout
        .columns
        .iter()
        .take(count.saturating_sub(1))
        .map(|column| column.space)
        .sum();
    let specified = layout
        .columns
        .iter()
        .filter_map(|column| column.width)
        .sum::<f64>();
    let equal_width = if specified > 0.0 {
        ((available_width - spaces).max(1.0) - specified).max(0.0) / count as f64
    } else {
        (available_width - spaces).max(1.0) / count as f64
    };
    let mut x = content_left;
    layout
        .columns
        .iter()
        .map(|column| {
            let width = column.width.unwrap_or(equal_width).max(1.0);
            let result = (x, width);
            x += width + column.space;
            result
        })
        .collect()
}

/// 绘制段落中单个行盒的底纹与边框。
///
/// 底纹必须逐行盒绘制：段落跨页时按行盒着色，页底不会溢出空白底纹，
/// 下一页也能继续着色。左右边框同样逐行盒绘制，避免单块矩形跨越页面；
/// 上下边框只在段落的第一个/最后一个行盒绘制。`w:between` 近似画在段顶。
#[allow(clippy::too_many_arguments)]
pub(crate) fn append_line_decoration(
    list: &mut DisplayList,
    paragraph: &FlowParagraph,
    left: f64,
    y: f64,
    width: f64,
    height: f64,
    first_line: bool,
    last_line: bool,
) {
    if let Some(fill) = paragraph
        .shading
        .as_deref()
        .and_then(|value| Color::parse(&format!("#{value}")).ok())
    {
        list.fill(Path::rectangle(Rect::new(left, y, width, height)), fill);
    }
    let draw_border = |list: &mut DisplayList, side: &Option<BorderSpec>, rect: Rect| {
        if let Some(border) = side {
            paint_rule(list, border.style, border.color, border.width, rect);
        }
    };
    if first_line {
        if let Some(border) = &paragraph.borders.top {
            draw_border(
                list,
                &Some(border.clone()),
                Rect::new(left, y, width, border.width),
            );
        }
        // `w:between`：近似画在段顶（相邻同边框段落之间出现一条分隔线）。
        if let Some(border) = &paragraph.borders.between {
            draw_border(
                list,
                &Some(border.clone()),
                Rect::new(left, y - border.width, width, border.width),
            );
        }
    }
    if last_line {
        if let Some(border) = &paragraph.borders.bottom {
            let border_y = y + height + border.space;
            draw_border(
                list,
                &Some(border.clone()),
                Rect::new(left, border_y, width, border.width),
            );
        }
    }
    if let Some(border) = &paragraph.borders.left {
        draw_border(
            list,
            &Some(border.clone()),
            Rect::new(left, y, border.width, height),
        );
    }
    if let Some(border) = &paragraph.borders.right {
        draw_border(
            list,
            &Some(border.clone()),
            Rect::new(left + width - border.width, y, border.width, height),
        );
    }
    // `w:bar`：段落左侧竖线。
    if let Some(border) = &paragraph.borders.bar {
        draw_border(
            list,
            &Some(border.clone()),
            Rect::new(left - border.space - border.width, y, border.width, height),
        );
    }
}

pub(crate) fn paragraph_line_indent(paragraph: &FlowParagraph, first_line: bool) -> f64 {
    if first_line {
        if paragraph.hanging_indent != 0.0 {
            -paragraph.hanging_indent
        } else {
            paragraph.first_line_indent
        }
    } else {
        0.0
    }
}

pub(crate) fn aligned_line_x(
    paragraph: &FlowParagraph,
    first_line: bool,
    line_width: f64,
    available_width: f64,
    left: f64,
) -> f64 {
    let indent = paragraph_line_indent(paragraph, first_line);
    let start = left + paragraph.left_indent + indent;
    let width =
        (available_width - paragraph.left_indent - paragraph.right_indent - indent).max(1.0);
    // bidi/RTL 段落在未显式指定对齐时默认右对齐。
    let rtl = paragraph.text_direction == TextDirection::RightToLeft;
    match paragraph.alignment {
        ParagraphAlignment::Center => start + (width - line_width).max(0.0) / 2.0,
        ParagraphAlignment::Right | ParagraphAlignment::End => {
            start + (width - line_width).max(0.0)
        }
        ParagraphAlignment::Left | ParagraphAlignment::Start if rtl => {
            start + (width - line_width).max(0.0)
        }
        ParagraphAlignment::Left | ParagraphAlignment::Start | ParagraphAlignment::Both => start,
    }
}
