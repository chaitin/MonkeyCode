//! DOCX 主题字体/颜色解析与应用。

use super::*;

pub(crate) fn parse_theme_fonts(doc: &Document<'_>) -> HashMap<String, String> {
    let mut result = HashMap::new();
    for scheme in doc.descendants().filter(|node| local(node) == "fontScheme") {
        for group in scheme
            .children()
            .filter(|node| matches!(local(node), "majorFont" | "minorFont"))
        {
            let major = local(&group) == "majorFont";
            let key = if major { "majorHAnsi" } else { "minorHAnsi" };
            if let Some(font) = group
                .children()
                .find(|node| local(node) == "latin")
                .and_then(|node| attr(&node, "typeface"))
            {
                result.insert(key.to_owned(), font.to_owned());
            }
            // 东亚主题字体在 `<a:ea>`；为空时（很常见）不映射，交由默认东亚字体回退。
            if let Some(font) = group
                .children()
                .find(|node| local(node) == "ea")
                .and_then(|node| attr(&node, "typeface"))
                .filter(|value| !value.is_empty())
            {
                result.insert(
                    if major {
                        "majorEastAsia"
                    } else {
                        "minorEastAsia"
                    }
                    .to_owned(),
                    font.to_owned(),
                );
            }
        }
    }
    result
}

/// 默认东亚字体（文档默认段落样式的 `w:rFonts@w:eastAsia`），用于主题东亚字体为空时的回退。
pub(crate) fn default_east_asia_font(styles: Option<&Document<'_>>) -> Option<String> {
    let styles = styles?;
    let id = default_paragraph_style(styles);
    let style = find_style(styles, id)?;
    style
        .children()
        .find(|child| local(child) == "rPr")
        .and_then(|rpr| rpr.children().find(|child| local(child) == "rFonts"))
        .and_then(|fonts| attr(&fonts, "eastAsia"))
        .map(clean_font_name)
}

/// 解析运行的主题字体/主题色（含东亚主题为空时回退默认东亚字体）。
pub(crate) fn resolve_theme_run(
    run: &mut FlowRun,
    theme_fonts: &HashMap<String, String>,
    default_east_asia: Option<&str>,
    theme_colors: &HashMap<String, Color>,
) {
    for family in [&mut run.font_family, &mut run.east_asia_font] {
        let Some(theme_name) = family
            .as_deref()
            .and_then(|value| value.strip_prefix("theme:"))
        else {
            continue;
        };
        let theme_name = theme_name.to_owned();
        if let Some(resolved) = theme_fonts.get(&theme_name) {
            *family = Some(resolved.clone());
        } else if theme_name.ends_with("EastAsia") {
            // 主题东亚字体为空 → 回退文档默认东亚字体；再没有就交给默认字体发现。
            *family = default_east_asia.map(str::to_owned);
        } else {
            *family = None;
        }
    }
    if let Some(theme_name) = run.theme_color.as_deref() {
        if let Some(color) = theme_colors.get(theme_name) {
            run.color = Some(apply_theme_tint(*color, run.theme_tint, run.theme_shade));
        }
    }
}

pub(crate) fn resolve_theme_in_paragraphs(
    paragraphs: &mut [FlowParagraph],
    theme_fonts: &HashMap<String, String>,
    default_east_asia: Option<&str>,
    theme_colors: &HashMap<String, Color>,
) {
    for paragraph in paragraphs {
        for run in &mut paragraph.runs {
            resolve_theme_run(run, theme_fonts, default_east_asia, theme_colors);
        }
        resolve_theme_run(
            &mut paragraph.list_run,
            theme_fonts,
            default_east_asia,
            theme_colors,
        );
    }
}

pub(crate) fn resolve_theme_in_cell_run(
    run: &mut CellRun,
    theme_fonts: &HashMap<String, String>,
    default_east_asia: Option<&str>,
    theme_colors: &HashMap<String, Color>,
) {
    for family in [&mut run.font_family, &mut run.east_asia_font] {
        let Some(theme_name) = family
            .as_deref()
            .and_then(|value| value.strip_prefix("theme:"))
        else {
            continue;
        };
        let theme_name = theme_name.to_owned();
        if let Some(resolved) = theme_fonts.get(&theme_name) {
            *family = Some(resolved.clone());
        } else if theme_name.ends_with("EastAsia") {
            *family = default_east_asia.map(str::to_owned);
        } else {
            *family = None;
        }
    }
    if let Some(theme_name) = run.theme_color.as_deref() {
        if let Some(color) = theme_colors.get(theme_name) {
            run.color = Some(apply_theme_tint(*color, run.theme_tint, run.theme_shade));
        }
    }
}

pub(crate) fn resolve_theme_in_cells(
    tables: &mut [FlowTable],
    theme_fonts: &HashMap<String, String>,
    default_east_asia: Option<&str>,
    theme_colors: &HashMap<String, Color>,
) {
    for table in tables {
        for row in &mut table.rows {
            for cell in &mut row.cells {
                for runs in &mut cell.styled_paragraphs {
                    for run in runs {
                        resolve_theme_in_cell_run(
                            run,
                            theme_fonts,
                            default_east_asia,
                            theme_colors,
                        );
                    }
                }
            }
        }
    }
}

pub(crate) fn resolve_theme_in_chrome(
    chrome: &mut HeaderFooter,
    theme_fonts: &HashMap<String, String>,
    default_east_asia: Option<&str>,
    theme_colors: &HashMap<String, Color>,
) {
    resolve_theme_in_paragraphs(
        &mut chrome.paragraphs,
        theme_fonts,
        default_east_asia,
        theme_colors,
    );
    if let Some(even) = chrome.even.as_mut() {
        resolve_theme_in_chrome(even, theme_fonts, default_east_asia, theme_colors);
    }
    if let Some(first) = chrome.first.as_mut() {
        resolve_theme_in_chrome(first, theme_fonts, default_east_asia, theme_colors);
    }
}

pub(crate) fn parse_theme_colors(doc: &Document<'_>) -> HashMap<String, Color> {
    let mut result = HashMap::new();
    for scheme in doc.descendants().filter(|node| local(node) == "clrScheme") {
        for color in scheme.children() {
            let value = color
                .children()
                .find_map(|node| attr(&node, "val").or_else(|| attr(&node, "lastClr")));
            if let Some(value) = value.and_then(|value| Color::parse(&format!("#{value}")).ok()) {
                result.insert(local(&color).to_owned(), value);
            }
        }
    }
    result
}

pub(crate) fn apply_theme_tint(color: Color, tint: Option<u8>, shade: Option<u8>) -> Color {
    let mut transform = |value: u8| {
        let mut value = value as f64;
        if let Some(tint) = tint {
            value += (255.0 - value) * (tint as f64 / 255.0);
        }
        if let Some(shade) = shade {
            value *= 1.0 - shade as f64 / 255.0;
        }
        value.round().clamp(0.0, 255.0) as u8
    };
    Color::rgb(transform(color.r), transform(color.g), transform(color.b))
}

/// 默认 Office 主题调色板（`theme1.xml` 缺失 schemeClr 时使用）。
pub(crate) fn default_theme_palette(name: &str) -> Option<Color> {
    let hex = match name {
        "dk1" | "tx1" | "windowText" => "000000",
        "lt1" | "bg1" | "window" => "FFFFFF",
        "dk2" | "tx2" => "44546A",
        "lt2" | "bg2" => "E7E6E6",
        "accent1" => "4472C4",
        "accent2" => "ED7D31",
        "accent3" => "A5A5A5",
        "accent4" => "FFC000",
        "accent5" => "5B9BD5",
        "accent6" => "70AD47",
        "hlink" => "0563C1",
        "folHlink" => "954F72",
        _ => return None,
    };
    Color::parse(&format!("#{hex}")).ok()
}

pub(crate) const PRESET_COLORS: &[(&str, &str)] = &[
    ("black", "000000"),
    ("white", "FFFFFF"),
    ("red", "FF0000"),
    ("green", "008000"),
    ("blue", "0000FF"),
    ("yellow", "FFFF00"),
    ("orange", "FFA500"),
    ("gray", "808080"),
    ("grey", "808080"),
    ("purple", "800080"),
    ("cyan", "00FFFF"),
    ("magenta", "FF00FF"),
];

pub(crate) fn rgb_to_hsl(color: Color) -> (f64, f64, f64) {
    let r = color.r as f64 / 255.0;
    let g = color.g as f64 / 255.0;
    let b = color.b as f64 / 255.0;
    let max = r.max(g).max(b);
    let min = r.min(g).min(b);
    let l = (max + min) / 2.0;
    if (max - min).abs() < f64::EPSILON {
        return (0.0, 0.0, l);
    }
    let d = max - min;
    let s = if l > 0.5 {
        d / (2.0 - max - min)
    } else {
        d / (max + min)
    };
    let h = if max == r {
        ((g - b) / d + if g < b { 6.0 } else { 0.0 }) / 6.0
    } else if max == g {
        ((b - r) / d + 2.0) / 6.0
    } else {
        ((r - g) / d + 4.0) / 6.0
    };
    (h, s, l)
}

pub(crate) fn hsl_to_rgb(h: f64, s: f64, l: f64) -> Color {
    if s <= 0.0 {
        let value = (l * 255.0).round().clamp(0.0, 255.0) as u8;
        return Color::rgb(value, value, value);
    }
    let q = if l < 0.5 {
        l * (1.0 + s)
    } else {
        l + s - l * s
    };
    let p = 2.0 * l - q;
    let channel = |mut t: f64| {
        if t < 0.0 {
            t += 1.0;
        }
        if t > 1.0 {
            t -= 1.0;
        }
        let value = if t < 1.0 / 6.0 {
            p + (q - p) * 6.0 * t
        } else if t < 1.0 / 2.0 {
            q
        } else if t < 2.0 / 3.0 {
            p + (q - p) * (2.0 / 3.0 - t) * 6.0
        } else {
            p
        };
        (value * 255.0).round().clamp(0.0, 255.0) as u8
    };
    Color::rgb(channel(h + 1.0 / 3.0), channel(h), channel(h - 1.0 / 3.0))
}
