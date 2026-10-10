//! 跨模块共享的小工具。

use super::*;

/// 单字素宽度/字体选择/`style_fonts` 缓存：整形（rustybuzz）与字体排序单价高，
/// 行布局对同一字素会反复测量，故缓存结果；每轮渲染开始时清空
/// （字体注册表在该轮内保持稳定）。键一律用**内容哈希**，不可用切片指针
/// （临时 `Vec` 会复用地址，导致脏命中）。
pub(crate) fn clear_grapheme_width_cache() {
    FONT_SELECT_CACHE.with(|cache| cache.borrow_mut().clear());
    GLYPH_WIDTH_CACHE.with(|cache| cache.borrow_mut().clear());
    STYLE_FONTS_CACHE.with(|cache| cache.borrow_mut().clear());
}

thread_local! {
    /// 字素→覆盖字体选择缓存，键为字体列表内容哈希。
    pub(crate) static FONT_SELECT_CACHE: std::cell::RefCell<
        HashMap<u64, HashMap<String, Option<FontId>>>,
    > = std::cell::RefCell::new(HashMap::new());
    /// 单字素宽度缓存：字体 id 哈希 → 字号 bits → 字素 → 宽度。
    pub(crate) static GLYPH_WIDTH_CACHE: std::cell::RefCell<
        HashMap<u64, HashMap<u64, HashMap<String, f64>>>,
    > = std::cell::RefCell::new(HashMap::new());
    /// `style_fonts` 结果缓存：键为 `(font_ids 内容哈希, 字体名哈希, 粗体, 斜体, 含东亚字符)`。
    pub(crate) static STYLE_FONTS_CACHE: std::cell::RefCell<
        HashMap<(u64, u64, bool, bool, bool), Vec<FontId>>,
    > = std::cell::RefCell::new(HashMap::new());
}

pub(crate) fn hash_font_ids(ids: &[FontId]) -> u64 {
    use std::hash::{Hash, Hasher};
    let mut hasher = std::collections::hash_map::DefaultHasher::new();
    ids.hash(&mut hasher);
    hasher.finish()
}

pub(crate) fn shaped_grapheme_width(
    grapheme: &str,
    size: f64,
    registry: &FontRegistry,
    font_ids: &[FontId],
) -> f64 {
    let ids_hash = hash_font_ids(font_ids);
    let cached_font = FONT_SELECT_CACHE.with(|cache| {
        cache
            .borrow()
            .get(&ids_hash)
            .and_then(|inner| inner.get(grapheme).copied())
    });
    let font_id = match cached_font {
        Some(value) => value,
        None => {
            let value = font_ids.iter().copied().find(|candidate| {
                registry
                    .fallback_clusters(grapheme, Some(*candidate))
                    .iter()
                    .all(|cluster| cluster.font == Some(*candidate))
            });
            FONT_SELECT_CACHE.with(|cache| {
                cache
                    .borrow_mut()
                    .entry(ids_hash)
                    .or_default()
                    .insert(grapheme.to_owned(), value);
            });
            value
        }
    };
    let Some(font_id) = font_id else {
        return size;
    };
    let Some(metrics) = registry.metrics(font_id) else {
        return size;
    };
    let size_bits = size.to_bits();
    if let Some(value) = GLYPH_WIDTH_CACHE.with(|cache| {
        cache
            .borrow()
            .get(&hash_font_ids(&[font_id]))
            .and_then(|by_size| by_size.get(&size_bits))
            .and_then(|by_grapheme| by_grapheme.get(grapheme).copied())
    }) {
        return value;
    }
    let value = registry
        .shape(grapheme, Some(font_id), TextDirection::LeftToRight)
        .map(|shaped| {
            shaped
                .glyphs
                .iter()
                .map(|glyph| f64::from(glyph.x_advance))
                .sum::<f64>()
                * size
                / f64::from(metrics.units_per_em)
        })
        .unwrap_or(size);
    GLYPH_WIDTH_CACHE.with(|cache| {
        cache
            .borrow_mut()
            .entry(hash_font_ids(&[font_id]))
            .or_default()
            .entry(size_bits)
            .or_default()
            .insert(grapheme.to_owned(), value);
    });
    value
}

#[cfg(test)]
pub(crate) fn flow_font_registry(warnings: &mut Vec<Warning>) -> (FontRegistry, Vec<FontId>) {
    crate::text::discovery::registry(&crate::text::discovery::default_roots(), None, warnings)
}

pub(crate) fn local<'a, 'input>(node: &Node<'a, 'input>) -> &'a str {
    node.tag_name()
        .name()
        .rsplit(':')
        .next()
        .unwrap_or(node.tag_name().name())
}

pub(crate) fn attr<'a, 'input>(node: &Node<'a, 'input>, name: &str) -> Option<&'a str> {
    node.attributes()
        .find(|attribute| {
            attribute
                .name()
                .rsplit(':')
                .next()
                .unwrap_or(attribute.name())
                == name
        })
        .map(|attribute| attribute.value())
}

pub(crate) fn twips(value: i64) -> f64 {
    value as f64 / 20.0
}

/// Word 会把样式的主题角色写进字体名（多见于 `w:cs`），如
/// `Times New Roman (标题 CS)`、`宋体 (中文标题)`、`Times New Roman (Headings CS)`。
/// 括号内是角色注解而非字体名的一部分；不清除会导致找不到对应字体而回退。
pub(crate) fn clean_font_name(value: &str) -> String {
    let trimmed = value.trim();
    let Some(open) = trimmed.rfind(" (") else {
        return trimmed.to_owned();
    };
    let (base, suffix) = trimmed.split_at(open);
    if !base.is_empty()
        && suffix.ends_with(')')
        && [
            "标题", "正文", "Heading", "Headings", "Body", "Text", " CS", " (CJK",
        ]
        .iter()
        .any(|marker| suffix.contains(marker))
    {
        return base.trim().to_owned();
    }
    trimmed.to_owned()
}

pub(crate) fn warning(message: &str, part: &str) -> Warning {
    Warning {
        severity: Severity::Warning,
        message: message.into(),
        location: Some(WarningLocation {
            part: Some(part.into()),
            line: None,
            column: None,
        }),
    }
}
