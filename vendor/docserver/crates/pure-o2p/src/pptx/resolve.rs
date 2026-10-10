use super::model::{PresentationModel, RawShape, RawShapeKind, SlideModel};
use crate::model::geometry::{Rect, Transform};

#[derive(Debug, Clone, PartialEq)]
pub struct ResolvedPresentation {
    pub page_size: Rect,
    pub slides: Vec<ResolvedSlide>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct ResolvedSlide {
    pub id: String,
    pub shapes: Vec<ResolvedShape>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct ResolvedShape {
    pub raw: RawShape,
    pub transform: Transform,
    pub inherited_from: Option<String>,
}

pub fn resolve(model: &PresentationModel) -> ResolvedPresentation {
    ResolvedPresentation {
        page_size: model.page_size,
        slides: model
            .slides
            .iter()
            .map(|slide| resolve_slide(model, slide))
            .collect(),
    }
}

fn resolve_slide(model: &PresentationModel, slide: &SlideModel) -> ResolvedSlide {
    let mut shapes = slide
        .master_shapes
        .iter()
        .filter(|shape| shape.placeholder.is_none())
        .chain(
            slide
                .layout_shapes
                .iter()
                .filter(|shape| shape.placeholder.is_none()),
        )
        .map(|shape| resolve_shape(shape, Transform::IDENTITY))
        .collect::<Vec<_>>();
    for shape in &slide.shapes {
        let inherited = shape.placeholder.as_ref().and_then(|placeholder| {
            find_placeholder(
                &slide.layout_shapes,
                placeholder.kind.as_deref(),
                placeholder.index.as_deref(),
            )
            .or_else(|| {
                find_placeholder(
                    &slide.master_shapes,
                    placeholder.kind.as_deref(),
                    placeholder.index.as_deref(),
                )
            })
        });
        let mut effective = shape.clone();
        if let Some(source) = inherited {
            merge_shape_properties(&mut effective, source);
        }
        let mut resolved = resolve_shape(&effective, Transform::IDENTITY);
        if let Some(source) = inherited {
            resolved.inherited_from = Some(placeholder_part(source));
        }
        shapes.push(resolved);
    }
    let _ = model;
    ResolvedSlide {
        id: slide.id.clone(),
        shapes,
    }
}

fn merge_shape_properties(target: &mut RawShape, source: &RawShape) {
    if target.bounds.is_none() {
        target.bounds = source.bounds;
    }
    if target.fill.is_none() {
        target.fill = source.fill;
    }
    if target.stroke.is_none() {
        target.stroke = source.stroke;
    }
    if target.stroke_width.is_none() {
        target.stroke_width = source.stroke_width;
    }
    if target.gradient.is_none() {
        target.gradient = source.gradient.clone();
    }
    if target.crop.is_none() {
        target.crop = source.crop;
    }
    if target.preset_geometry.is_none() {
        target.preset_geometry = source.preset_geometry.clone();
    }
    if target.custom_path.is_none() {
        target.custom_path = source.custom_path.clone();
    }
    target.no_fill |= source.no_fill;
    target.no_line |= source.no_line;
    match (&mut target.text, &source.text) {
        (None, Some(text)) => target.text = Some(text.clone()),
        (Some(target_text), Some(source_text)) => {
            if target_text.font_size <= 0.0 {
                target_text.font_size = source_text.font_size;
            }
            if target_text.color.is_none() {
                target_text.color = source_text.color;
            }
            if target_text.family.is_none() {
                target_text.family = source_text.family.clone();
            }
            if target_text.align.is_none() {
                target_text.align = source_text.align.clone();
            }
            if target_text.anchor.is_none() {
                target_text.anchor = source_text.anchor.clone();
            }
            if target_text.insets == [0.0; 4] {
                target_text.insets = source_text.insets;
            }
        }
        _ => {}
    }
}

fn placeholder_part(shape: &RawShape) -> String {
    shape
        .placeholder
        .as_ref()
        .and_then(|p| p.index.clone().or_else(|| p.kind.clone()))
        .unwrap_or_else(|| "placeholder".into())
}

fn resolve_shape(shape: &RawShape, parent: Transform) -> ResolvedShape {
    let transform = parent.then(shape_transform(shape));
    let mut raw = shape.clone();
    raw.children = shape
        .children
        .iter()
        .map(|child| resolve_shape(child, transform).raw)
        .collect();
    ResolvedShape {
        raw,
        transform,
        inherited_from: None,
    }
}

fn shape_transform(shape: &RawShape) -> Transform {
    let Some(bounds) = shape.bounds else {
        return Transform::IDENTITY;
    };
    let rotation = shape.rotation.to_radians();
    if rotation == 0.0 {
        Transform::IDENTITY
    } else {
        let center = Transform::translation(
            bounds.x + bounds.width / 2.0,
            bounds.y + bounds.height / 2.0,
        );
        let rotate = Transform {
            a: rotation.cos(),
            b: rotation.sin(),
            c: -rotation.sin(),
            d: rotation.cos(),
            e: 0.0,
            f: 0.0,
        };
        center.then(rotate).then(Transform::translation(
            -bounds.x - bounds.width / 2.0,
            -bounds.y - bounds.height / 2.0,
        ))
    }
}

pub fn find_placeholder<'a>(
    shapes: &'a [RawShape],
    kind: Option<&str>,
    index: Option<&str>,
) -> Option<&'a RawShape> {
    shapes.iter().find(|shape| {
        let Some(placeholder) = &shape.placeholder else {
            return false;
        };
        if index.is_some() && placeholder.index.as_deref() == index {
            return true;
        }
        kind.is_some() && placeholder.kind.as_deref() == kind
    })
}

pub fn is_inheritable(shape: &RawShape) -> bool {
    matches!(
        shape.kind,
        RawShapeKind::AutoShape
            | RawShapeKind::Connector
            | RawShapeKind::Picture
            | RawShapeKind::Table
    )
}
