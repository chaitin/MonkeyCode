//! 文字排版：断行、整形、双向文本、制表、下划线。

use super::*;

pub(crate) fn append_text_line(
    list: &mut DisplayList,
    graphemes: &[&str],
    size: f64,
    x: f64,
    y: f64,
    registry: &FontRegistry,
    font_ids: &[FontId],
    warnings: &mut Vec<Warning>,
) {
    append_styled_text(
        list,
        graphemes,
        size,
        x,
        y,
        registry,
        font_ids,
        warnings,
        &FlowRun::default(),
    );
}

/// 绘制一个右对齐到 `right_x` 的行号。
pub(crate) fn append_line_number(
    list: &mut DisplayList,
    number: usize,
    size: f64,
    right_x: f64,
    baseline: f64,
    registry: &FontRegistry,
    font_ids: &[FontId],
    warnings: &mut Vec<Warning>,
) {
    let text = number.to_string();
    let analysis = analyze_text(&text);
    let graphemes: Vec<&str> = analysis.graphemes.iter().map(String::as_str).collect();
    let width: f64 = graphemes
        .iter()
        .map(|g| shaped_grapheme_width(g, size, registry, font_ids))
        .sum();
    append_text_line(
        list,
        &graphemes,
        size,
        right_x - width,
        baseline,
        registry,
        font_ids,
        warnings,
    );
}

pub(crate) fn append_styled_text(
    list: &mut DisplayList,
    graphemes: &[&str],
    size: f64,
    x: f64,
    y: f64,
    registry: &FontRegistry,
    font_ids: &[FontId],
    warnings: &mut Vec<Warning>,
    style: &FlowRun,
) {
    let source_text = graphemes.concat();
    let x_scale = run_x_scale(style);
    // Split only at font boundaries. A missing grapheme must never discard its neighbours.
    let selected: Vec<_> = graphemes
        .iter()
        .map(|g| select_font(g, registry, font_ids))
        .collect();
    if selected.windows(2).any(|pair| pair[0] != pair[1]) {
        let mut start = 0;
        let mut cursor = x;
        while start < graphemes.len() {
            let mut end = start + 1;
            while end < graphemes.len() && selected[end] == selected[start] {
                end += 1;
            }
            append_styled_text(
                list,
                &graphemes[start..end],
                size,
                cursor,
                y,
                registry,
                font_ids,
                warnings,
                style,
            );
            cursor += graphemes[start..end]
                .iter()
                .map(|g| shaped_grapheme_width(g, size, registry, font_ids) * x_scale)
                .sum::<f64>();
            start = end;
        }
        return;
    }
    let font_id = font_ids.iter().copied().find(|candidate| {
        registry
            .fallback_clusters(&source_text, Some(*candidate))
            .iter()
            .all(|cluster| cluster.font == Some(*candidate))
    });
    let Some(font_id) = font_id else {
        if !font_ids.is_empty() {
            warnings.push(warning(
                &format!("no font covers grapheme(s) {source_text:?}; drawing visible missing-glyph boxes"),
                "flow",
            ));
        }
        let mut source_offset = 0usize;
        let glyphs = graphemes
            .iter()
            .map(|grapheme| {
                let cluster = source_offset;
                source_offset += grapheme.len();
                Glyph::new(0, cluster as u32, size)
            })
            .collect();
        let mut run = GlyphRun::new("flow-fallback", Pt(size), glyphs);
        run.source_text = Some(source_text);
        run.color = style.color.unwrap_or(Color::BLACK);
        run.synthetic_bold = style.bold == Some(true);
        for (i, _) in graphemes.iter().enumerate() {
            list.stroke(
                Path::rectangle(Rect::new(
                    x + i as f64 * size + size * 0.1,
                    y - size * 0.8,
                    size * 0.8,
                    size * 0.8,
                )),
                run.color,
                0.5,
            );
        }
        list.glyph_run(run, Point::new(x, y));
        return;
    };

    let Some(metrics) = registry.metrics(font_id) else {
        warnings.push(warning(
            "registered flow font has no metrics; using no-font fallback",
            "flow",
        ));
        return append_text_line(list, graphemes, size, x, y, registry, &[], warnings);
    };
    let direction = if style.rtl == Some(true) {
        TextDirection::RightToLeft
    } else {
        TextDirection::LeftToRight
    };
    let shaped = match registry.shape(&source_text, Some(font_id), direction) {
        Ok(shaped) => shaped,
        Err(error) => {
            warnings.push(warning(
                &format!("failed to shape flow text: {error}; using no-font fallback"),
                "flow",
            ));
            return append_text_line(list, graphemes, size, x, y, registry, &[], warnings);
        }
    };
    warnings.extend(shaped.warnings);
    let scale = size / f64::from(metrics.units_per_em);
    let glyphs = shaped
        .glyphs
        .into_iter()
        .map(|glyph| {
            let mut mapped = Glyph::new(
                glyph.glyph_id,
                glyph.cluster,
                f64::from(glyph.x_advance) * scale * x_scale,
            );
            mapped.offset = Point::new(
                f64::from(glyph.x_offset) * scale * x_scale,
                f64::from(glyph.y_offset) * scale,
            );
            mapped
        })
        .collect();
    let family = registry
        .font(font_id)
        .map(|font| font.family)
        .unwrap_or_else(|| "flow-default".into());
    let font_bytes = registry.font_bytes_shared(font_id);
    let mut run = GlyphRun::new(family, Pt(size), glyphs);
    run.source_text = Some(source_text);
    run.font_bytes = font_bytes;
    run.color = style.color.unwrap_or(Color::BLACK);
    // 仅当所选字体本身不是粗体/斜体时才做合成加粗/倾斜，避免重复加粗。
    let (font_bold, font_italic) = registry
        .metrics(font_id)
        .map(|metrics| (metrics.is_bold, metrics.is_italic))
        .unwrap_or((false, false));
    run.synthetic_bold = style.bold == Some(true) && !font_bold;
    run.italic = style.italic == Some(true) && !font_italic;
    run.underline = style.underline == Some(true);
    run.strike = style.strike == Some(true) || style.double_strike == Some(true);
    // `w:position`/super/subscript shift the baseline; display-list y grows
    // downward, so a positive shift raises the glyph.
    list.glyph_run(run, Point::new(x, y - style.position.unwrap_or(0.0)));
}

pub(crate) fn line_baseline(size: f64, height: f64) -> f64 {
    (height - size) / 2.0 + size * 1.06
}

/// 含内联图片的行：基线靠近行底，使图片底边贴基线，避免图片上方溢出/下方留白。
pub(crate) fn line_baseline_for(line: &[(&str, &FlowRun, f64)], size: f64, height: f64) -> f64 {
    let has_image = line.iter().any(|(_, run, _)| run.inline_image.is_some());
    let baseline = line_baseline(size, height);
    if has_image {
        (height - size * 0.28).max(0.0).max(baseline.min(height))
    } else {
        baseline
    }
}

pub(crate) fn paragraph_line_height(
    p: &FlowParagraph,
    grid: Option<&DocGrid>,
    registry: &FontRegistry,
    ids: &[FontId],
    no_leading: bool,
) -> f64 {
    // 文本自然行高（不含内联图片）。
    let text_natural = p
        .runs
        .iter()
        .map(|run| {
            let size = run.font_size.unwrap_or(11.0);
            let fonts = style_fonts(run, &run.text, registry, ids);
            let metric = analyze_text(&run.text)
                .graphemes
                .iter()
                .filter_map(|g| select_font(g, registry, &fonts))
                .filter_map(|id| registry.metrics(id))
                .map(|m| {
                    let gap = if no_leading { 0 } else { m.line_gap };
                    (f64::from(m.ascender) - f64::from(m.descender) + f64::from(gap))
                        / f64::from(m.units_per_em)
                        * size
                })
                .fold(size, f64::max);
            metric
        })
        .fold(p.list_run.font_size.unwrap_or(11.0), f64::max);
    // 段落标记字号也参与行高（空段落/封面撑高）。
    let natural = text_natural.max(p.mark_size.unwrap_or(0.0));
    // 内联图片高度：不参与行距倍率，只作为行高的下限。
    let image_height = p
        .runs
        .iter()
        .filter_map(|run| run.inline_image.as_ref())
        .map(|drawing| drawing.height.max(1.0))
        .fold(0.0, f64::max);
    let pitch = grid
        .filter(|_| p.snap_to_grid)
        .and_then(|g| g.line_pitch)
        .filter(|v| *v > 0.0);
    let line = match p.line_rule {
        LineRule::Exact => p.line_spacing.unwrap_or(natural),
        LineRule::AtLeast => natural
            .max(p.line_spacing.unwrap_or(0.0))
            .max(pitch.unwrap_or(0.0)),
        LineRule::Auto => {
            // With a document grid the natural line box is rounded up to whole
            // grid pitches and the proportion scales that base (LO behaviour).
            // Without a grid, LibreOffice uses H_nat + (p - 100)% * Base, which
            // equals the plain multiplier once Base == H_nat.
            if p.line_spacing.is_none() && pitch.is_none() {
                // 无 `w:line` 且无文档网格时的单倍行距：取字体自然行高与 1.3×字号
                // 的较大者（贴近 Word 对中西文的单倍行距）。
                let size = p
                    .runs
                    .first()
                    .and_then(|r| r.font_size)
                    .or(p.mark_size)
                    .unwrap_or(11.0);
                natural.max(size * 1.3)
            } else if let Some(pitch) = pitch {
                // With a document grid, Word keeps the natural line box rounded
                // up to whole grid rows as a floor and separately scales the
                // grid row by the multiplier, taking whichever is larger. It
                // does not multiply the already-rounded natural box, otherwise a
                // 1.5x line would consume 3 grid rows instead of Word's 2.
                let multiplier = p.line_spacing.unwrap_or(1.0).max(1.0);
                ((natural / pitch).ceil() * pitch).max(pitch * multiplier)
            } else {
                let multiplier = p.line_spacing.unwrap_or(1.0);
                natural + (multiplier - 1.0) * natural
            }
        }
    };
    line.max(image_height).max(1.0)
}

pub(crate) fn is_cjk_grapheme(g: &str) -> bool {
    g.chars().any(|c| {
        matches!(
            c as u32,
            0x2e80..=0x9fff
                | 0x3000..=0x303f
                | 0xf900..=0xfaff
                | 0xff00..=0xffef
                | 0x20000..=0x3134f
        )
    })
}

/// 东亚字符（含假名、韩文、全角）——用于 CJK 与拉丁/数字间的自动间距。
pub(crate) fn is_east_asian_text(g: &str) -> bool {
    g.chars().any(|c| {
        matches!(
            c as u32,
            0x1100..=0x11ff
                | 0x2e80..=0xa4cf
                | 0xac00..=0xd7a3
                | 0xf900..=0xfaff
                | 0xfe30..=0xfe4f
                | 0xff00..=0xff60
                | 0xffe0..=0xffe6
                | 0x20000..=0x3fffd
        )
    })
}

pub(crate) fn is_closing_grapheme(g: &str) -> bool {
    g.chars()
        .next()
        .is_some_and(|c| "。，、；：！？）】》」』｝”’…·,.!?;:)]}".contains(c))
}

/// 行尾禁则字符（不能出现在行末）。
pub(crate) fn is_opening_grapheme(g: &str) -> bool {
    g.chars()
        .next()
        .is_some_and(|c| "（【《「『｛“‘([{<".contains(c))
}

pub(crate) fn is_latin_hyphen(g: &str) -> bool {
    matches!(g, "-" | "\u{2010}")
}

pub(crate) fn is_ascii_word_char(g: &str) -> bool {
    g.chars().next().is_some_and(|c| c.is_ascii_alphanumeric())
}

/// 判断两个相邻字素之间是否为合法断点，含 kinsoku 行首/行尾禁则与
/// Latin 连字符软断点。
pub(crate) fn legal_break_between(previous: &str, next: &str) -> bool {
    if previous.is_empty() || next.is_empty() {
        return false;
    }
    if is_closing_grapheme(next) {
        return false;
    }
    if is_opening_grapheme(previous) {
        return false;
    }
    if previous == " " {
        return true;
    }
    if is_latin_hyphen(previous) {
        return true;
    }
    if is_cjk_grapheme(previous) || is_cjk_grapheme(next) {
        return true;
    }
    !(is_ascii_word_char(previous) && is_ascii_word_char(next))
}

/// The number of graphemes to keep on the current line when an overflow forces
/// a break. Returns 0 when no earlier legal break exists, so the caller falls
/// back to breaking at the current position.
pub(crate) fn line_break_position(line: &[(&str, &FlowRun, f64)]) -> usize {
    let mut best = 0;
    for k in 1..line.len() {
        if legal_break_between(line[k - 1].0, line[k].0) {
            best = k;
        }
    }
    best
}

pub(crate) fn justify_line(line: &mut [(&str, &FlowRun, f64)], width: f64) {
    let cjk = |s: &str| {
        s.chars()
            .any(|c| matches!(c as u32, 0x2e80..=0x9fff | 0xf900..=0xfaff | 0x20000..=0x3134f))
    };
    let start = line
        .iter()
        .rposition(|(g, _, _)| *g == "\t")
        .map_or(0, |i| i + 1);
    let gaps: Vec<_> = (start..line.len().saturating_sub(1))
        .filter(|&i| line[i].0 == " " || cjk(line[i].0) || cjk(line[i + 1].0))
        .collect();
    if gaps.is_empty() {
        return;
    }
    let extra = (width - line.iter().map(|v| v.2).sum::<f64>()).max(0.0) / gaps.len() as f64;
    for i in gaps {
        line[i].2 += extra;
    }
}

pub(crate) fn select_font(text: &str, registry: &FontRegistry, ids: &[FontId]) -> Option<FontId> {
    ids.iter().copied().find(|id| {
        registry
            .fallback_clusters(text, Some(*id))
            .iter()
            .all(|c| c.font == Some(*id))
    })
}

/// 内联图片在文本流中占位使用的对象替换符。
pub(crate) const INLINE_OBJECT: &str = "\u{FFFC}";

/// `w:w` 字符横向缩放因子（百分比 → 倍率）。
pub(crate) fn run_x_scale(run: &FlowRun) -> f64 {
    run.character_scale
        .map(|value| (value / 100.0).clamp(0.1, 6.0))
        .unwrap_or(1.0)
}

pub(crate) fn apply_run_case(run: &mut FlowRun, grapheme: &str) -> String {
    let base_size = run.font_size.unwrap_or(11.0);
    let mut value = grapheme.to_owned();
    if run.all_caps == Some(true) {
        value = value.to_uppercase();
    } else if run.small_caps == Some(true) && value.chars().any(|c| c.is_lowercase()) {
        value = value.to_uppercase();
        run.font_size = Some(base_size * 0.8);
    }
    if run.superscript == Some(true) {
        run.font_size = Some(base_size * 0.58);
        run.position = Some(run.position.unwrap_or(0.0) + base_size * 0.34);
    } else if run.subscript == Some(true) {
        run.font_size = Some(base_size * 0.58);
        run.position = Some(run.position.unwrap_or(0.0) - base_size * 0.12);
    }
    value
}

pub(crate) fn styled_graphemes(paragraph: &FlowParagraph, text: &str) -> Vec<(String, FlowRun)> {
    let mut result: Vec<(String, FlowRun)> = Vec::new();
    let rtl = paragraph.text_direction == TextDirection::RightToLeft;
    // 列表标签前缀（用 list_run 的样式）。
    if let Some(label) = &paragraph.list_label {
        let prefix = format!("{label}{}", paragraph.list_suffix);
        for grapheme in prefix.graphemes(true) {
            let mut run = paragraph.list_run.clone();
            if rtl {
                run.rtl = Some(true);
            }
            let value = apply_run_case(&mut run, grapheme);
            result.push((value, run));
        }
    }
    // 无显式 runs 时退回按整段文本（含制表符）切分。
    if paragraph.runs.is_empty() {
        for grapheme in text.graphemes(true) {
            let mut run = FlowRun::default();
            if rtl {
                run.rtl = Some(true);
            }
            let value = apply_run_case(&mut run, grapheme);
            result.push((value, run));
        }
        return result;
    }
    for run in &paragraph.runs {
        if run.inline_image.is_some() {
            let mut image_run = run.clone();
            if rtl {
                image_run.rtl = Some(true);
            }
            result.push((INLINE_OBJECT.to_owned(), image_run));
            continue;
        }
        for grapheme in run.text.graphemes(true) {
            let mut styled = run.clone();
            if rtl {
                styled.rtl = Some(true);
            }
            let value = apply_run_case(&mut styled, grapheme);
            result.push((value, styled));
        }
    }
    result
}

pub(crate) fn east_asian_em(
    paragraph: &FlowParagraph,
    registry: &FontRegistry,
    ids: &[FontId],
) -> f64 {
    // East Asian character-based indents use the East Asian font's line height,
    // not the first Latin run's point size.
    paragraph
        .runs
        .iter()
        .find_map(|run| {
            let east_asian = run.east_asia_font.clone().or_else(|| {
                run.text
                    .chars()
                    .any(|c| c as u32 >= 0x2e80)
                    .then(|| run.font_family.clone())
                    .flatten()
            })?;
            let size = run.font_size.unwrap_or(11.0);
            let id = registry.resolve_family(
                &east_asian,
                run.bold == Some(true),
                run.italic == Some(true),
            )?;
            let metrics = registry.metrics(id)?;
            Some(
                (f64::from(metrics.ascender) - f64::from(metrics.descender)
                    + f64::from(metrics.line_gap))
                    / f64::from(metrics.units_per_em)
                    * size,
            )
        })
        .or_else(|| {
            ids.iter()
                .find_map(|id| registry.metrics(*id))
                .map(|metrics| {
                    (f64::from(metrics.ascender) - f64::from(metrics.descender)
                        + f64::from(metrics.line_gap))
                        / f64::from(metrics.units_per_em)
                        * paragraph
                            .runs
                            .first()
                            .and_then(|r| r.font_size)
                            .unwrap_or(11.0)
                })
        })
        .unwrap_or_else(|| {
            paragraph
                .runs
                .first()
                .and_then(|r| r.font_size)
                .unwrap_or(11.0)
        })
}

pub(crate) fn style_fonts(
    style: &FlowRun,
    text: &str,
    registry: &FontRegistry,
    ids: &[FontId],
) -> Vec<FontId> {
    let wide = text.chars().any(|c| c as u32 >= 0x2e80);
    let mut hasher = std::collections::hash_map::DefaultHasher::new();
    use std::hash::{Hash, Hasher};
    style.font_family.hash(&mut hasher);
    style.east_asia_font.hash(&mut hasher);
    let key = (
        hash_font_ids(ids),
        hasher.finish(),
        style.bold == Some(true),
        style.italic == Some(true),
        wide || style.hint_east_asia,
    );
    if let Some(value) = STYLE_FONTS_CACHE.with(|cache| cache.borrow().get(&key).cloned()) {
        return value;
    }
    let value = compute_style_fonts(style, wide, registry, ids);
    STYLE_FONTS_CACHE.with(|cache| {
        cache.borrow_mut().insert(key, value.clone());
    });
    value
}

pub(crate) fn compute_style_fonts(
    style: &FlowRun,
    wide: bool,
    registry: &FontRegistry,
    ids: &[FontId],
) -> Vec<FontId> {
    let family = if wide || style.hint_east_asia {
        style.east_asia_font.as_ref().or(style.font_family.as_ref())
    } else {
        style.font_family.as_ref()
    };
    let preferred = family.and_then(|family| {
        registry.resolve_family(family, style.bold == Some(true), style.italic == Some(true))
    });
    let mut result = ids.to_vec();
    result.sort_by_key(|id| {
        if Some(*id) == preferred || family.is_some_and(|f| registry.matches_family(*id, f)) {
            0
        } else {
            1
        }
    });
    result
}

/// 行内是否含 RTL 字符（希伯来/阿拉伯/叙利亚等）。
pub(crate) fn line_needs_bidi(text: &str) -> bool {
    text.chars().any(|c| {
        matches!(
            c as u32,
            0x0590..=0x08ff
                | 0xfb1d..=0xfdff
                | 0xfe70..=0xfeff
                | 0x10800..=0x10fff
                | 0x1e800..=0x1efff
        )
    })
}

/// 按 UAX#9 L2 规则返回行内字素的视觉顺序索引。
pub(crate) fn bidi_visual_order(line: &[(&str, &FlowRun, f64)], text: &str) -> Vec<usize> {
    use unicode_bidi::BidiInfo;
    let bidi = BidiInfo::new(text, None);
    // 每个字素的起始字节 -> 字符级别。
    let mut offsets = Vec::with_capacity(line.len());
    let mut offset = 0usize;
    for (grapheme, _, _) in line {
        offsets.push(offset);
        offset += grapheme.len();
    }
    let levels: Vec<u8> = offsets
        .iter()
        .map(|start| {
            bidi.levels
                .get(*start)
                .map(|level| level.number())
                .unwrap_or(0)
        })
        .collect();
    let max = levels.iter().copied().max().unwrap_or(0);
    let mut order: Vec<usize> = (0..line.len()).collect();
    for level in (1..=max).rev() {
        let mut index = 0;
        while index < order.len() {
            if levels[order[index]] >= level {
                let start = index;
                while index < order.len() && levels[order[index]] >= level {
                    index += 1;
                }
                order[start..index].reverse();
            } else {
                index += 1;
            }
        }
    }
    order
}

/// 在制表空隙 `[x, x + width]` 内绘制前导填充（点线等）。用矩形近似，
/// 避免为填充符单独整形。
pub(crate) fn draw_tab_leader(
    list: &mut DisplayList,
    leader: TabLeader,
    x: f64,
    width: f64,
    size: f64,
    baseline_y: f64,
    color: Color,
) {
    // (每段长度, 段间步进, 距基线偏移, 厚度)
    let (segment, step, offset, thickness) = match leader {
        TabLeader::Dot => (size * 0.12, size * 0.28, -size * 0.02, size * 0.12),
        TabLeader::MiddleDot => (size * 0.12, size * 0.3, -size * 0.22, size * 0.12),
        TabLeader::Hyphen => (size * 0.2, size * 0.36, -size * 0.06, size * 0.08),
        TabLeader::Underscore | TabLeader::Heavy => {
            (size * 0.5, size * 0.5, size * 0.2, size * 0.06)
        }
        TabLeader::None => return,
    };
    if step <= 0.0 {
        return;
    }
    let mut cursor = x;
    while cursor + segment <= x + width - size * 0.1 {
        list.fill(
            Path::rectangle(Rect::new(cursor, baseline_y + offset, segment, thickness)),
            color,
        );
        cursor += step;
    }
}

/// 依据 `w:u@w:val` 线型绘制下划线（18 种取值的常用子集）。
pub(crate) fn draw_underline(
    list: &mut DisplayList,
    style: Option<&str>,
    x: f64,
    y: f64,
    width: f64,
    size: f64,
    color: Color,
) {
    if width <= 0.0 {
        return;
    }
    let style = style.unwrap_or("single");
    let thickness = (size / 16.0).max(0.5);
    let top = y + size * 0.1;
    let mut segment = |start: f64, len: f64, thickness: f64, offset: f64| {
        if len > 0.0 {
            list.fill(
                Path::rectangle(Rect::new(x + start, top + offset, len, thickness)),
                color,
            );
        }
    };
    match style {
        "double" | "wavyDouble" => {
            segment(0.0, width, thickness, 0.0);
            segment(0.0, width, thickness, thickness * 2.2);
        }
        "thick" | "dashLongHeavy" | "dottedHeavy" | "dashedHeavy" | "dotDashHeavy"
        | "dotDotDashHeavy" => {
            segment(0.0, width, thickness * 2.0, 0.0);
        }
        "dotted" => {
            let step = thickness * 2.4;
            let mut cursor = 0.0;
            while cursor < width {
                segment(cursor, thickness.min(width - cursor), thickness, 0.0);
                cursor += step;
            }
        }
        "dash" | "dashed" | "dashLong" => {
            let on = (size * 0.28).max(thickness * 2.0);
            let step = on * 2.0;
            let mut cursor = 0.0;
            while cursor < width {
                segment(cursor, on.min(width - cursor), thickness, 0.0);
                cursor += step;
            }
        }
        "dotDash" | "dotDotDash" => {
            let dot = thickness;
            let dash = (size * 0.24).max(thickness * 2.0);
            let mut cursor = 0.0;
            while cursor < width {
                segment(cursor, dot.min(width - cursor), thickness, 0.0);
                cursor += dot * 2.2;
                if cursor < width {
                    segment(cursor, dash.min(width - cursor), thickness, 0.0);
                    cursor += dash * 1.6;
                }
                if style == "dotDotDash" && cursor < width {
                    segment(cursor, dot.min(width - cursor), thickness, 0.0);
                    cursor += dot * 2.2;
                }
            }
        }
        "wave" | "wavyHeavy" => {
            // 波浪线用密集短横段近似。
            let step = thickness * 3.0;
            let thickness = if style == "wavyHeavy" {
                thickness * 1.8
            } else {
                thickness
            };
            let mut cursor = 0.0;
            while cursor < width {
                segment(cursor, (step * 0.6).min(width - cursor), thickness, 0.0);
                cursor += step;
            }
        }
        // single / words / 其它统一按单实线。
        _ => segment(0.0, width, thickness, 0.0),
    }
}

pub(crate) fn append_styled_line(
    list: &mut DisplayList,
    line: &[(&str, &FlowRun, f64)],
    size: f64,
    mut x: f64,
    y: f64,
    registry: &FontRegistry,
    ids: &[FontId],
    warnings: &mut Vec<Warning>,
    paragraph: &FlowParagraph,
    left: f64,
) {
    // 混合 LTR/RTL 的行按 UAX#9 重排为视觉顺序；纯 LTR 行不做处理。
    let text: String = line.iter().map(|(g, _, _)| *g).collect();
    let visual: Vec<(&str, &FlowRun, f64)>;
    let line: &[(&str, &FlowRun, f64)] = if line_needs_bidi(&text) {
        let order = bidi_visual_order(line, &text);
        visual = order.iter().map(|&index| line[index]).collect();
        &visual
    } else {
        line
    };
    let mut start = 0;
    while start < line.len() {
        if line[start].0 == "\t" {
            let advance = line[start].2;
            let cursor = x - left;
            // 命中的制表位若有前导填充字符，用点/下划线等填满这段空隙。
            if let Some(stop) = paragraph
                .tab_stops
                .iter()
                .find(|stop| stop.position > cursor + 0.001)
            {
                if stop.leader != TabLeader::None && advance > 0.5 {
                    let style = line[start].1;
                    let size = style.font_size.unwrap_or(size);
                    let color = style.color.unwrap_or(Color::BLACK);
                    draw_tab_leader(list, stop.leader, x, advance, size, y, color);
                }
            }
            x += advance;
            start += 1;
            continue;
        }
        // 内联图片：在当前位置绘制，底边贴基线。
        if let Some(drawing) = line[start].1.inline_image.as_ref() {
            if drawing.horizontal.is_none() && drawing.vertical.is_none() {
                let width = drawing.width.max(1.0);
                let height = drawing.height.max(1.0);
                draw_drawing_content(drawing, list, x, y - height, 1.0, registry, ids, warnings);
                x += line[start].2.max(width);
                start += 1;
                continue;
            }
        }
        let style = line[start].1;
        let fonts = style_fonts(style, line[start].0, registry, ids);
        // `style_fonts` 只按「是否含东亚字符」区分字体顺序，故分组判据与它等价，
        // 避免逐字素重复调用 `style_fonts`（每次都会排序+分配）。
        let wide = |g: &str| g.chars().any(|c| c as u32 >= 0x2e80);
        let first_wide = wide(line[start].0);
        let adjusted = |i: usize| {
            (line[i].2
                - shaped_grapheme_width(
                    line[i].0,
                    line[i].1.font_size.unwrap_or(size),
                    registry,
                    &fonts,
                ) * run_x_scale(line[i].1))
            .abs()
                > 0.001
        };
        let mut end = start + 1;
        while end < line.len()
            && !adjusted(end - 1)
            && line[end].0 != "\t"
            && line[end].1 == style
            && wide(line[end].0) == first_wide
        {
            end += 1;
        }
        let text: Vec<_> = line[start..end].iter().map(|(g, _, _)| *g).collect();
        let size = style.font_size.unwrap_or(size);
        let width = line[start..end].iter().map(|v| v.2).sum::<f64>();
        if style.hidden == Some(true) {
            start = end;
            continue;
        }
        if let Some(color) = style.highlight {
            list.fill(
                Path::rectangle(Rect::new(x, y - size, width, size * 1.2)),
                color,
            );
        }
        append_styled_text(list, &text, size, x, y, registry, &fonts, warnings, style);
        if let Some(target) = &style.hyperlink {
            list.link(Rect::new(x, y - size, width, size * 1.2), target.clone());
        }
        if style.underline == Some(true) {
            draw_underline(
                list,
                style.underline_style.as_deref(),
                x,
                y,
                width,
                size,
                style.color.unwrap_or(Color::BLACK),
            );
        }
        if style.strike == Some(true) || style.double_strike == Some(true) {
            let color = style.color.unwrap_or(Color::BLACK);
            let thickness = (size / 18.0).max(0.5);
            if style.double_strike == Some(true) {
                list.fill(
                    Path::rectangle(Rect::new(x, y - size * 0.22, width, thickness)),
                    color,
                );
                list.fill(
                    Path::rectangle(Rect::new(x, y - size * 0.34, width, thickness)),
                    color,
                );
            } else {
                list.fill(
                    Path::rectangle(Rect::new(x, y - size * 0.28, width, thickness)),
                    color,
                );
            }
        }
        x += line[start..end]
            .iter()
            .map(|(_, _, advance)| advance)
            .sum::<f64>();
        start = end;
    }
}

pub(crate) fn inline_advance(
    paragraph: &FlowParagraph,
    styled: &[(String, FlowRun)],
    index: usize,
    size: f64,
    cursor: f64,
    registry: &FontRegistry,
    ids: &[FontId],
) -> f64 {
    let measure = |g: &str, style: &FlowRun| {
        shaped_grapheme_width(
            g,
            style.font_size.unwrap_or(size),
            registry,
            &style_fonts(style, g, registry, ids),
        ) * run_x_scale(style)
    };
    let (g, style) = &styled[index];
    // 内联图片：按图片宽度推进。
    if let Some(drawing) = style.inline_image.as_ref() {
        return drawing.width.max(1.0);
    }
    if g != "\t" {
        // Hidden text is neither drawn nor advanced.
        if style.hidden == Some(true) {
            return 0.0;
        }
        let advance = measure(g, style) + style.character_spacing.unwrap_or(0.0);
        // 文档字符网格：东亚字符对齐到 charSpace 的整数倍。
        let advance =
            if paragraph.snap_to_grid && paragraph.grid_char_space > 0.0 && is_east_asian_text(g) {
                let grid = paragraph.grid_char_space;
                let cells = (advance / grid).round().max(1.0);
                cells * grid
            } else {
                advance
            };
        return advance + auto_space_gap(paragraph, styled, index, size);
    }
    if paragraph.list_label.is_some() && cursor < paragraph.left_indent {
        return paragraph.left_indent - cursor;
    }
    let following: f64 = styled[index + 1..]
        .iter()
        .enumerate()
        .take_while(|(_, (g, _))| !matches!(g.as_str(), "\t" | "\n" | "\r"))
        .map(|(offset, (g, s))| {
            let mut width = measure(g, s);
            if paragraph.snap_to_grid && paragraph.grid_char_space > 0.0 && is_east_asian_text(g) {
                let grid = paragraph.grid_char_space;
                width = (width / grid).round().max(1.0) * grid;
            }
            width + auto_space_gap(paragraph, styled, index + 1 + offset, size)
        })
        .sum();
    for stop in &paragraph.tab_stops {
        if stop.position <= cursor + 0.001 {
            continue;
        }
        let target = stop.position
            - match stop.alignment {
                TabAlignment::Left => 0.0,
                TabAlignment::Right => following,
                TabAlignment::Center => following / 2.0,
            };
        return (target - cursor).max(0.0);
    }
    let interval = if paragraph.default_tab_stop.is_finite() && paragraph.default_tab_stop > 0.0 {
        paragraph.default_tab_stop
    } else {
        36.0
    };
    ((cursor / interval).floor() + 1.0) * interval - cursor
}

/// 东亚“文字”字符（不含标点/符号）——自动间距只在文字与拉丁字母/数字间生效。
pub(crate) fn is_cjk_word(g: &str) -> bool {
    g.chars().any(|c| {
        matches!(
            c as u32,
            0x1100..=0x11ff   // 韩文字母
                | 0x3040..=0x30ff // 假名
                | 0x3400..=0x4dbf // CJK 扩展 A
                | 0x4e00..=0x9fff // CJK 统一表意
                | 0xac00..=0xd7a3 // 韩文音节
                | 0xf900..=0xfaff
                | 0x20000..=0x3134f
        )
    })
}

/// 拉丁字母/数字（自动间距的另一侧）。
pub(crate) fn is_latin_word(g: &str) -> bool {
    g.chars().next().is_some_and(|c| c.is_ascii_alphanumeric())
}

/// CJK 与拉丁/数字边界上的四分之一 em 自动间距（autoSpaceDE/DN）。
/// 仅在东亚“文字”与拉丁字母/数字相邻时插入，标点（`]`、`。`、`（` 等）不参与。
pub(crate) fn auto_space_gap(
    paragraph: &FlowParagraph,
    styled: &[(String, FlowRun)],
    index: usize,
    size: f64,
) -> f64 {
    let Some((current, style)) = styled.get(index) else {
        return 0.0;
    };
    if current == "\t" || current == "\n" || current == "\r" || current == INLINE_OBJECT {
        return 0.0;
    }
    let Some((next, _)) = styled.get(index + 1) else {
        return 0.0;
    };
    if next.is_empty() || next == "\t" || next == "\n" || next == "\r" || next == INLINE_OBJECT {
        return 0.0;
    }
    let latin_side = if is_cjk_word(current) && is_latin_word(next) {
        next
    } else if is_latin_word(current) && is_cjk_word(next) {
        current
    } else {
        return 0.0;
    };
    let is_number = latin_side
        .chars()
        .next()
        .is_some_and(|c| c.is_ascii_digit());
    let allowed = if is_number {
        paragraph.auto_space_dn
    } else {
        paragraph.auto_space_de
    };
    if allowed {
        style.font_size.unwrap_or(size) * 0.25
    } else {
        0.0
    }
}

pub(crate) fn inline_advances(
    paragraph: &FlowParagraph,
    styled: &[(String, FlowRun)],
    size: f64,
    mut cursor: f64,
    registry: &FontRegistry,
    ids: &[FontId],
) -> Vec<f64> {
    (0..styled.len())
        .map(|index| {
            let advance = inline_advance(paragraph, styled, index, size, cursor, registry, ids);
            cursor += advance;
            advance
        })
        .collect()
}

pub(crate) fn prelayout_paragraph(
    paragraph: &FlowParagraph,
    available_width: f64,
    grid: Option<&DocGrid>,
    registry: &FontRegistry,
    font_ids: &[FontId],
    no_leading: bool,
) -> ParagraphLayout {
    let line_height = paragraph_line_height(paragraph, grid, registry, font_ids, no_leading);
    let styled = styled_graphemes(paragraph, &paragraph.text);
    let size = paragraph
        .runs
        .first()
        .and_then(|run| run.font_size)
        .unwrap_or(11.0);
    let advances = inline_advances(
        paragraph,
        &styled,
        size,
        paragraph.left_indent,
        registry,
        font_ids,
    );
    let mut widths = Vec::new();
    let mut width = 0.0;
    let mut has_content = false;
    let max_width = (available_width - paragraph.left_indent - paragraph.right_indent)
        .max(1.0)
        .max(paragraph.max_tab_extent());
    for ((grapheme, _), advance) in styled.iter().zip(advances) {
        // `<w:br/>` 的软换行必须结束当前行，否则底纹等装饰会按偏少的行数绘制。
        if matches!(grapheme.as_str(), "\n" | "\u{000c}" | "\u{000b}") {
            if has_content {
                widths.push(width);
                width = 0.0;
                has_content = false;
            }
            continue;
        }
        if has_content && width + advance > max_width && !is_closing_grapheme(grapheme) {
            widths.push(width);
            width = 0.0;
            has_content = false;
        }
        width += advance;
        has_content = true;
    }
    if has_content || widths.is_empty() {
        widths.push(width);
    }
    ParagraphLayout {
        line_count: widths.len(),
        line_height,
        line_widths: widths,
    }
}
