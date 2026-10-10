use super::model::{GradientModel, ImageRef, RawShapeKind, TableModel, TextBody};
use super::resolve::{ResolvedPresentation, ResolvedShape, ResolvedSlide};
use crate::model::color::Color;
use crate::model::geometry::{Path, PathCommand, Point, Rect, Transform};
use std::collections::HashMap;

#[derive(Debug, Clone, PartialEq)]
pub struct Scene {
    pub bounds: Rect,
    pub nodes: Vec<SceneNode>,
    pub resources: SceneResources,
}

#[derive(Debug, Clone, PartialEq)]
pub enum SceneNode {
    Group(GroupNode),
    Path(PathNode),
    Image(ImageNode),
    Text(TextNode),
    Table(TableNode),
    Unsupported(UnsupportedNode),
}

#[derive(Debug, Clone, PartialEq)]
pub struct GroupNode {
    pub transform: Transform,
    pub children: Vec<SceneNode>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct PathNode {
    pub path: Path,
    pub transform: Transform,
    pub fill: Option<Color>,
    pub stroke: Option<Color>,
    pub stroke_width: f64,
    pub gradient: Option<GradientModel>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct ImageNode {
    pub resource: ResourceId,
    pub bounds: Rect,
    pub transform: Transform,
    pub crop: Option<super::model::CropModel>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct TextNode {
    pub body: TextBody,
    pub bounds: Rect,
    pub transform: Transform,
}

#[derive(Debug, Clone, PartialEq)]
pub struct TableNode {
    pub table: TableModel,
    pub bounds: Rect,
    pub transform: Transform,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct UnsupportedNode {
    pub kind: String,
    pub message: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct ResourceId(pub u32);

#[derive(Debug, Clone, PartialEq, Default)]
pub struct SceneResources {
    pub images: HashMap<ResourceId, ImageRef>,
    next: u32,
}

impl SceneResources {
    fn image(&mut self, image: &ImageRef) -> ResourceId {
        if let Some((id, _)) = self.images.iter().find(|(_, value)| *value == image) {
            return *id;
        }
        let id = ResourceId(self.next);
        self.next += 1;
        self.images.insert(id, image.clone());
        id
    }
}

pub fn build_scenes(model: &ResolvedPresentation) -> Vec<Scene> {
    model
        .slides
        .iter()
        .map(|slide| build_scene(model.page_size, slide))
        .collect()
}

fn build_scene(bounds: Rect, slide: &ResolvedSlide) -> Scene {
    let mut resources = SceneResources::default();
    let nodes = slide
        .shapes
        .iter()
        .map(|shape| node(shape, &mut resources))
        .collect();
    Scene {
        bounds,
        nodes,
        resources,
    }
}

fn node(shape: &ResolvedShape, resources: &mut SceneResources) -> SceneNode {
    let bounds = shape.raw.bounds.unwrap_or(Rect::new(0.0, 0.0, 0.0, 0.0));
    match shape.raw.kind {
        RawShapeKind::Group => SceneNode::Group(GroupNode {
            transform: shape.transform,
            children: shape
                .raw
                .children
                .iter()
                .map(|child| {
                    node(
                        &ResolvedShape {
                            raw: child.clone(),
                            transform: shape.transform,
                            inherited_from: None,
                        },
                        resources,
                    )
                })
                .collect(),
        }),
        RawShapeKind::Picture => shape
            .raw
            .image
            .as_ref()
            .map(|image| {
                SceneNode::Image(ImageNode {
                    resource: resources.image(image),
                    bounds,
                    transform: shape.transform,
                    crop: shape.raw.crop,
                })
            })
            .unwrap_or_else(|| unsupported("picture has no image relationship")),
        RawShapeKind::Table => shape
            .raw
            .table
            .as_ref()
            .map(|table| {
                SceneNode::Table(TableNode {
                    table: table.clone(),
                    bounds,
                    transform: shape.transform,
                })
            })
            .unwrap_or_else(|| unsupported("table has no parsed table model")),
        RawShapeKind::Chart => SceneNode::Path(PathNode {
            path: Path::rectangle(bounds),
            transform: shape.transform,
            fill: Some(Color::rgba(238, 242, 248, 255)),
            stroke: Some(Color::rgb(100, 110, 125)),
            stroke_width: 1.0,
            gradient: None,
        }),
        RawShapeKind::Diagram => SceneNode::Path(PathNode {
            path: Path::rectangle(bounds),
            transform: shape.transform,
            fill: Some(Color::rgba(245, 245, 245, 255)),
            stroke: Some(Color::rgb(120, 120, 120)),
            stroke_width: 1.0,
            gradient: None,
        }),
        RawShapeKind::Ole => unsupported("OLE preview is not implemented"),
        RawShapeKind::AutoShape | RawShapeKind::Connector => {
            let path = shape
                .raw
                .custom_path
                .clone()
                .unwrap_or_else(|| shape_path(shape.raw.preset_geometry.as_deref(), bounds));
            if shape.raw.text.is_some() {
                SceneNode::Group(GroupNode {
                    transform: Transform::IDENTITY,
                    children: vec![
                        SceneNode::Path(PathNode {
                            path,
                            transform: Transform::IDENTITY,
                            fill: if shape.raw.no_fill {
                                None
                            } else {
                                shape.raw.fill
                            },
                            stroke: if shape.raw.no_line {
                                None
                            } else {
                                shape.raw.stroke
                            },
                            stroke_width: shape.raw.stroke_width.unwrap_or(1.0),
                            gradient: shape.raw.gradient.clone(),
                        }),
                        SceneNode::Text(TextNode {
                            body: shape.raw.text.clone().unwrap(),
                            bounds,
                            transform: Transform::IDENTITY,
                        }),
                    ],
                })
            } else {
                SceneNode::Path(PathNode {
                    path,
                    transform: shape.transform,
                    fill: if shape.raw.no_fill {
                        None
                    } else {
                        shape.raw.fill
                    },
                    stroke: if shape.raw.no_line {
                        None
                    } else {
                        shape.raw.stroke
                    },
                    stroke_width: shape.raw.stroke_width.unwrap_or(1.0),
                    gradient: shape.raw.gradient.clone(),
                })
            }
        }
        RawShapeKind::Unknown => unsupported("unknown PPTX shape"),
    }
}

fn shape_path(preset: Option<&str>, rect: Rect) -> Path {
    let x = rect.x;
    let y = rect.y;
    let r = rect.x + rect.width;
    let b = rect.y + rect.height;
    match preset.unwrap_or("rect") {
        "ellipse" | "arc" => ellipse_path(rect),
        "triangle" => Path {
            commands: vec![
                PathCommand::MoveTo(Point::new((x + r) / 2.0, y)),
                PathCommand::LineTo(Point::new(r, b)),
                PathCommand::LineTo(Point::new(x, b)),
                PathCommand::Close,
            ],
        },
        "diamond" => Path {
            commands: vec![
                PathCommand::MoveTo(Point::new((x + r) / 2.0, y)),
                PathCommand::LineTo(Point::new(r, (y + b) / 2.0)),
                PathCommand::LineTo(Point::new((x + r) / 2.0, b)),
                PathCommand::LineTo(Point::new(x, (y + b) / 2.0)),
                PathCommand::Close,
            ],
        },
        "parallelogram" => {
            let dx = rect.width * 0.2;
            Path {
                commands: vec![
                    PathCommand::MoveTo(Point::new(x + dx, y)),
                    PathCommand::LineTo(Point::new(r, y)),
                    PathCommand::LineTo(Point::new(r - dx, b)),
                    PathCommand::LineTo(Point::new(x, b)),
                    PathCommand::Close,
                ],
            }
        }
        "chevron" => {
            let dx = rect.width * 0.25;
            Path {
                commands: vec![
                    PathCommand::MoveTo(Point::new(x, y)),
                    PathCommand::LineTo(Point::new(r - dx, y)),
                    PathCommand::LineTo(Point::new(r, (y + b) / 2.0)),
                    PathCommand::LineTo(Point::new(r - dx, b)),
                    PathCommand::LineTo(Point::new(x, b)),
                    PathCommand::LineTo(Point::new(x + dx, (y + b) / 2.0)),
                    PathCommand::Close,
                ],
            }
        }
        "line" | "straightConnector1" => Path {
            commands: vec![
                PathCommand::MoveTo(Point::new(x, y)),
                PathCommand::LineTo(Point::new(r, b)),
            ],
        },
        _ => Path::rectangle(rect),
    }
}

fn ellipse_path(rect: Rect) -> Path {
    let k = 0.5522847498;
    let cx = rect.x + rect.width / 2.0;
    let cy = rect.y + rect.height / 2.0;
    let rx = rect.width / 2.0;
    let ry = rect.height / 2.0;
    Path {
        commands: vec![
            PathCommand::MoveTo(Point::new(cx + rx, cy)),
            PathCommand::CubicTo {
                control1: Point::new(cx + rx, cy + k * ry),
                control2: Point::new(cx + k * rx, cy + ry),
                to: Point::new(cx, cy + ry),
            },
            PathCommand::CubicTo {
                control1: Point::new(cx - k * rx, cy + ry),
                control2: Point::new(cx - rx, cy + k * ry),
                to: Point::new(cx - rx, cy),
            },
            PathCommand::CubicTo {
                control1: Point::new(cx - rx, cy - k * ry),
                control2: Point::new(cx - k * rx, cy - ry),
                to: Point::new(cx, cy - ry),
            },
            PathCommand::CubicTo {
                control1: Point::new(cx + k * rx, cy - ry),
                control2: Point::new(cx + rx, cy - k * ry),
                to: Point::new(cx + rx, cy),
            },
            PathCommand::Close,
        ],
    }
}

fn unsupported(message: &str) -> SceneNode {
    SceneNode::Unsupported(UnsupportedNode {
        kind: "pptx".into(),
        message: message.into(),
    })
}
