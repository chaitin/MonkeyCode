//! Ordered, backend-neutral drawing commands.

use super::{
    color::Color,
    geometry::{Image, Path, Rect, Transform},
    text::GlyphRun,
};

#[derive(Debug, Clone, PartialEq)]
pub enum DisplayOp {
    PageSize(Rect),
    Save,
    Restore,
    Transform(Transform),
    Clip(Rect),
    Path(Path),
    Fill {
        path: Path,
        color: Color,
    },
    Stroke {
        path: Path,
        color: Color,
        width: f64,
    },
    Image {
        image: Image,
        bounds: Rect,
    },
    GlyphRun {
        run: GlyphRun,
        origin: super::geometry::Point,
    },
    Link {
        bounds: Rect,
        target: String,
    },
}

#[derive(Debug, Clone, PartialEq)]
pub struct DisplayList {
    pub page_size: Rect,
    operations: Vec<DisplayOp>,
}

impl DisplayList {
    pub fn new(page_size: Rect) -> Self {
        Self {
            page_size,
            operations: Vec::new(),
        }
    }
    pub fn operations(&self) -> &[DisplayOp] {
        &self.operations
    }
    pub fn save(&mut self) {
        self.operations.push(DisplayOp::Save);
    }
    pub fn restore(&mut self) {
        self.operations.push(DisplayOp::Restore);
    }
    pub fn transform(&mut self, value: Transform) {
        self.operations.push(DisplayOp::Transform(value));
    }
    pub fn clip(&mut self, value: Rect) {
        self.operations.push(DisplayOp::Clip(value));
    }
    pub fn path(&mut self, value: Path) {
        self.operations.push(DisplayOp::Path(value));
    }
    pub fn fill(&mut self, path: Path, color: Color) {
        self.operations.push(DisplayOp::Fill { path, color });
    }
    pub fn stroke(&mut self, path: Path, color: Color, width: f64) {
        self.operations
            .push(DisplayOp::Stroke { path, color, width });
    }
    pub fn image(&mut self, image: Image, bounds: Rect) {
        self.operations.push(DisplayOp::Image { image, bounds });
    }
    pub fn glyph_run(&mut self, run: GlyphRun, origin: super::geometry::Point) {
        self.operations.push(DisplayOp::GlyphRun { run, origin });
    }
    pub fn link(&mut self, bounds: Rect, target: impl Into<String>) {
        self.operations.push(DisplayOp::Link {
            bounds,
            target: target.into(),
        });
    }

    /// 把落在正文区 `[top, bottom_y]` 内的绘制操作整体沿 Y 平移 `delta`，
    /// 用于节的垂直对齐（页眉/页脚在正文区外，不受影响）。
    pub fn translate_body(&mut self, delta: f64, top: f64, bottom_y: f64) {
        if delta == 0.0 {
            return;
        }
        let inside = |y: f64| y >= top - 1.0 && y <= bottom_y + 1.0;
        let shift = |point: &mut super::geometry::Point, inside: bool| {
            if inside {
                point.y += delta;
            }
        };
        let shift_rect = |rect: &mut Rect, inside: bool| {
            if inside {
                rect.y += delta;
            }
        };
        for operation in &mut self.operations {
            match operation {
                DisplayOp::GlyphRun { origin, .. } => {
                    if inside(origin.y) {
                        origin.y += delta;
                    }
                }
                DisplayOp::Fill { path, .. } | DisplayOp::Stroke { path, .. } => {
                    translate_path(path, &shift, inside);
                }
                DisplayOp::Path(path) => translate_path(path, &shift, inside),
                DisplayOp::Image { bounds, .. } => shift_rect(bounds, inside(bounds.y)),
                DisplayOp::Link { bounds, .. } => shift_rect(bounds, inside(bounds.y)),
                DisplayOp::Clip(rect) => shift_rect(rect, inside(rect.y)),
                _ => {}
            }
        }
    }
}

fn translate_path(
    path: &mut super::geometry::Path,
    shift: &impl Fn(&mut super::geometry::Point, bool),
    inside: impl Fn(f64) -> bool,
) {
    for command in &mut path.commands {
        match command {
            super::geometry::PathCommand::MoveTo(point)
            | super::geometry::PathCommand::LineTo(point) => shift(point, inside(point.y)),
            super::geometry::PathCommand::QuadTo { control, to } => {
                shift(control, inside(control.y));
                shift(to, inside(to.y));
            }
            super::geometry::PathCommand::CubicTo {
                control1,
                control2,
                to,
            } => {
                shift(control1, inside(control1.y));
                shift(control2, inside(control2.y));
                shift(to, inside(to.y));
            }
            super::geometry::PathCommand::Close => {}
        }
    }
}
