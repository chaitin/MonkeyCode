use pure_o2p::text::{analyze_text, FontRegistry, FontStyle, ShapeOptions, TextDirection};
use std::fs;
use std::path::Path;

fn test_font() -> Option<Vec<u8>> {
    [
        "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
        "/usr/share/fonts/truetype/liberation2/LiberationSans-Regular.ttf",
        "/usr/share/fonts/opentype/noto/NotoSans-Regular.ttf",
    ]
    .iter()
    .map(Path::new)
    .find(|path| path.is_file())
    .and_then(|path| fs::read(path).ok())
}

#[test]
fn analyzes_normalized_graphemes_and_bidi_order() {
    let result = analyze_text("e\u{301} אב");

    assert_eq!(result.normalized, "é אב");
    assert_eq!(result.graphemes, vec!["é", " ", "א", "ב"]);
    assert_eq!(result.paragraph_level, 0);
    assert!(!result.visual_text.is_empty());
}

#[test]
fn rejects_invalid_font_bytes() {
    let error = FontRegistry::new()
        .register_font("broken", vec![1, 2, 3])
        .unwrap_err();
    assert!(error.to_string().contains("invalid font"));
}

#[test]
fn registers_font_reports_metrics_and_shapes() {
    let Some(bytes) = test_font() else {
        eprintln!("skipping font test: no test font installed");
        return;
    };
    let mut registry = FontRegistry::new();
    let id = registry.register_font("test", bytes.clone()).unwrap();
    let metrics = registry.metrics(id).unwrap();
    assert!(metrics.units_per_em > 0);
    assert!(metrics.glyph_count > 0);
    assert_eq!(registry.len(), 1);
    assert_eq!(registry.font_bytes(id).unwrap(), bytes);

    let shaped = registry
        .shape("Office", Some(id), TextDirection::LeftToRight)
        .unwrap();
    assert!(!shaped.glyphs.is_empty());
    assert!(shaped.warnings.is_empty());
    assert_eq!(shaped.clusters.len(), 6);
}

#[test]
fn fallback_clusters_preserve_byte_ranges_and_warn_when_missing() {
    let Some(bytes) = test_font() else {
        eprintln!("skipping fallback test: no test font installed");
        return;
    };
    let mut registry = FontRegistry::new();
    let id = registry.register_font("test", bytes).unwrap();
    let clusters = registry.fallback_clusters("A\u{1f600}", Some(id));
    assert_eq!(clusters[0].text, "A");
    assert_eq!(clusters[0].font, Some(id));
    assert_eq!(clusters[1].byte_start, 1);
    assert_eq!(clusters[1].byte_end, "A\u{1f600}".len());

    let shaped = registry
        .shape("A\u{1f600}", Some(id), TextDirection::LeftToRight)
        .unwrap();
    assert_eq!(
        shaped.warnings.len(),
        usize::from(clusters[1].font.is_none())
    );
}

#[test]
fn resolves_office_alias_and_requested_style() {
    let Some(bytes) = test_font() else { return };
    let mut registry = FontRegistry::new();
    let regular = registry
        .register_font_with_style("SimSun", bytes.clone(), FontStyle::default())
        .unwrap();
    let bold = registry
        .register_font_with_style(
            "SimSun",
            bytes,
            FontStyle {
                bold: true,
                italic: false,
            },
        )
        .unwrap();

    assert_eq!(registry.resolve_family("宋体", false, false), Some(regular));
    assert_eq!(registry.resolve_family("宋体", true, false), Some(bold));
    assert!(registry.font(bold).unwrap().style.bold);
}

#[test]
fn shapes_with_optional_script_and_language() {
    let Some(bytes) = test_font() else { return };
    let mut registry = FontRegistry::new();
    let id = registry.register_font("test", bytes).unwrap();
    let shaped = registry
        .shape_with_options(
            "Office",
            Some(id),
            TextDirection::LeftToRight,
            ShapeOptions {
                script: Some("Latn"),
                language: Some("en"),
                features: &[],
            },
        )
        .unwrap();

    assert!(!shaped.glyphs.is_empty());
    assert!(shaped.warnings.is_empty());
}

#[test]
fn exposes_extended_metrics_without_breaking_legacy_fields() {
    let Some(bytes) = test_font() else { return };
    let mut registry = FontRegistry::new();
    let id = registry.register_font("test", bytes).unwrap();
    let metrics = registry.metrics(id).unwrap();

    // 旧字段保持可用且语义未变。
    assert!(metrics.units_per_em > 0);
    assert!(metrics.ascender >= metrics.descender);
    assert!(metrics.glyph_count > 0);

    // 新增 OS/2 / hhea 字段在缺表时回退，而不是产生幻影零。
    assert!(metrics.weight <= 1000);
    assert!((1..=9).contains(&metrics.width));
    assert!(metrics.typo_ascender >= metrics.typo_descender);
    assert!(metrics.win_ascent >= metrics.win_descent);

    // 推荐行盒：设置了 USE_TYPO_METRICS 时采用 typo，否则沿用聚合值。
    let line_box = metrics.recommended_line_box();
    if metrics.use_typo_metrics && (metrics.typo_ascender != 0 || metrics.typo_descender != 0) {
        assert_eq!(line_box.ascender, metrics.typo_ascender);
        assert_eq!(line_box.descender, metrics.typo_descender);
        assert_eq!(line_box.line_gap, metrics.typo_line_gap);
    } else {
        assert_eq!(line_box.ascender, metrics.ascender);
        assert_eq!(line_box.descender, metrics.descender);
        assert_eq!(line_box.line_gap, metrics.line_gap);
    }
    assert!(metrics.line_box_height() > 0.0);
}

#[test]
fn analyze_text_is_stable_and_shared_between_entry_points() {
    let first = analyze_text("Repeat \u{5b57}");
    // 重复文本命中缓存但仍返回相同结果。
    for _ in 0..8 {
        assert_eq!(analyze_text("Repeat \u{5b57}"), first);
    }
    // 不同文本不会互相污染。
    assert_ne!(analyze_text("Repeat \u{5b57}!"), first);
    // 注册表入口与自由函数复用同一份分析。
    let registry = FontRegistry::new();
    assert_eq!(registry.analyze("Repeat \u{5b57}"), first);
}

#[test]
fn fallback_selects_by_coverage_without_touching_font_bytes() {
    let Some(bytes) = test_font() else { return };
    let mut registry = FontRegistry::new();
    let id = registry.register_font("test", bytes).unwrap();

    // 覆盖区间命中时优先选择该字体，且每个字素都落在字节范围内。
    let clusters = registry.fallback_clusters("AZ", Some(id));
    assert!(clusters.iter().all(|cluster| cluster.font == Some(id)));
    assert_eq!(clusters[0].byte_start, 0);
    assert_eq!(clusters[1].byte_end, 2);
}
