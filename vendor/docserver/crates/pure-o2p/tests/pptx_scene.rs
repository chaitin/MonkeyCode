use pure_o2p::package::Package;
use pure_o2p::pptx::model::{PlaceholderRef, RawShape, RawShapeKind};
use pure_o2p::pptx::parse_model;
use pure_o2p::pptx::render_scenes;
use pure_o2p::pptx::resolve::find_placeholder;
use pure_o2p::pptx::{resolve, scene};
use std::fs::File;
use std::io::BufReader;
use std::path::Path;

/// 精简的 vendored/打包源码树不带文档 fixture；缺失时相关回归测试跳过。
fn fixture(name: &str) -> Option<Package> {
    let path = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../tests/documents")
        .join(name);
    Package::open(BufReader::new(File::open(path).ok()?)).ok()
}

#[test]
fn parses_muyun_presentation_model() {
    let Some(package) = fixture("技术支持培训 - 牧云架构简介.pptx") else {
        return;
    };
    let model = parse_model(&package).unwrap();
    assert_eq!(model.slides.len(), 20);
    assert_eq!(model.page_size.width, 960.0);
    assert_eq!(model.page_size.height, 540.0);
    assert!(model
        .slides
        .iter()
        .all(|slide| slide.layout_part.is_some() && slide.master_part.is_some()));
    assert!(model.slides.iter().any(|slide| !slide.shapes.is_empty()));
    assert!(model.theme.colors.contains_key("accent1"));
    assert!(model
        .slides
        .iter()
        .flat_map(|slide| slide
            .shapes
            .iter()
            .chain(slide.layout_shapes.iter())
            .chain(slide.master_shapes.iter()))
        .any(|shape| shape.text.is_some()));
}

#[test]
fn parses_secwaf_presentation_model() {
    let Some(package) = fixture("32-网神SecWAF 3600 Web应用防火墙系统主打胶片[V20.4.1].pptx") else {
        return;
    };
    let model = parse_model(&package).unwrap();
    assert_eq!(model.slides.len(), 41);
    assert!(model.page_size.width > 0.0);
    assert!(model.page_size.height > 0.0);
    assert!(model
        .slides
        .iter()
        .flat_map(|slide| &slide.shapes)
        .any(|shape| shape.image.is_some()));
    assert!(model
        .slides
        .iter()
        .flat_map(|slide| &slide.shapes)
        .any(|shape| matches!(shape.kind, pure_o2p::pptx::model::RawShapeKind::Group)));
}

#[test]
fn matches_placeholder_by_index_before_type() {
    let mut title = RawShape::new(RawShapeKind::AutoShape);
    title.placeholder = Some(PlaceholderRef {
        kind: Some("title".into()),
        index: Some("1".into()),
    });
    let mut body = RawShape::new(RawShapeKind::AutoShape);
    body.placeholder = Some(PlaceholderRef {
        kind: Some("body".into()),
        index: Some("2".into()),
    });
    let shapes = vec![title, body];
    assert_eq!(
        find_placeholder(&shapes, Some("body"), Some("1"))
            .unwrap()
            .placeholder
            .as_ref()
            .unwrap()
            .kind
            .as_deref(),
        Some("title")
    );
}

#[test]
fn builds_scene_nodes_and_deduplicates_image_resources() {
    let Some(package) = fixture("技术支持培训 - 牧云架构简介.pptx") else {
        return;
    };
    let model = parse_model(&package).unwrap();
    let resolved = resolve::resolve(&model);
    let scenes = scene::build_scenes(&resolved);
    assert_eq!(scenes.len(), 20);
    assert!(scenes.iter().any(|scene| !scene.nodes.is_empty()));
    assert!(scenes
        .iter()
        .any(|scene| !scene.resources.images.is_empty()));
}

#[test]
fn paints_scene_graph_into_fixed_pages() {
    let path = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../tests/documents/技术支持培训 - 牧云架构简介.pptx");
    let Ok(file) = File::open(path) else {
        return;
    };
    let output = render_scenes(std::io::BufReader::new(file)).unwrap();
    assert_eq!(output.document.pages.len(), 20);
    assert!(output
        .document
        .pages
        .iter()
        .all(|page| page.display_list.is_some()));
}
