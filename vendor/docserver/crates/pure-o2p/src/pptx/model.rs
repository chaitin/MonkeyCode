use crate::model::color::Color;
use crate::model::geometry::{Path, Point, Rect};

#[derive(Debug, Clone, PartialEq)]
pub struct PresentationModel {
    pub page_size: Rect,
    pub theme: ThemeModel,
    pub slides: Vec<SlideModel>,
}

#[derive(Debug, Clone, PartialEq, Default)]
pub struct ThemeModel {
    pub colors: std::collections::HashMap<String, Color>,
    pub major_font: Option<String>,
    pub minor_font: Option<String>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct SlideModel {
    pub id: String,
    pub part: String,
    pub layout_part: Option<String>,
    pub master_part: Option<String>,
    pub shapes: Vec<RawShape>,
    pub layout_shapes: Vec<RawShape>,
    pub master_shapes: Vec<RawShape>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct RawShape {
    pub kind: RawShapeKind,
    pub bounds: Option<Rect>,
    pub rotation: f64,
    pub children: Vec<RawShape>,
    pub fill: Option<Color>,
    pub stroke: Option<Color>,
    pub stroke_width: Option<f64>,
    pub text: Option<TextBody>,
    pub image: Option<ImageRef>,
    pub table: Option<TableModel>,
    pub placeholder: Option<PlaceholderRef>,
    pub preset_geometry: Option<String>,
    pub custom_path: Option<Path>,
    pub gradient: Option<GradientModel>,
    pub crop: Option<CropModel>,
    pub no_fill: bool,
    pub no_line: bool,
}

#[derive(Debug, Clone, PartialEq)]
pub struct GradientModel {
    pub angle: f64,
    pub stops: Vec<GradientStop>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GradientStop {
    pub position: u32,
    pub color: Color,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct CropModel {
    pub left: f64,
    pub top: f64,
    pub right: f64,
    pub bottom: f64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ImageRef {
    pub relationship: String,
    pub target: Option<String>,
    pub data: Option<Vec<u8>>,
    pub content_type: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PlaceholderRef {
    pub kind: Option<String>,
    pub index: Option<String>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct TextBody {
    pub paragraphs: Vec<Paragraph>,
    pub font_size: f64,
    pub bold: bool,
    pub italic: bool,
    pub color: Option<Color>,
    pub family: Option<String>,
    pub align: Option<String>,
    pub anchor: Option<String>,
    pub insets: [f64; 4],
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Paragraph {
    pub text: String,
    pub align: Option<String>,
    /// 段落层级（`a:pPr@lvl`）。
    pub list_level: Option<usize>,
    /// 项目符号类型：`buAutoNum` -> Ordered，`buChar` -> Char(符号)。
    pub bullet: Option<BulletKind>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum BulletKind {
    /// `a:buAutoNum`：有序编号。
    Ordered,
    /// `a:buChar`：无序项目符号。
    Char(String),
}

#[derive(Debug, Clone, PartialEq)]
pub struct TableModel {
    pub columns: Vec<f64>,
    pub rows: Vec<TableRow>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct TableRow {
    pub height: f64,
    pub cells: Vec<TableCell>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct TableCell {
    pub text: String,
    pub fill: Option<Color>,
    pub color: Option<Color>,
    pub size: Option<f64>,
    pub grid_span: usize,
    pub row_span: usize,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RawShapeKind {
    Group,
    AutoShape,
    Connector,
    Picture,
    Table,
    Chart,
    Diagram,
    Ole,
    Unknown,
}

impl RawShape {
    pub fn new(kind: RawShapeKind) -> Self {
        Self {
            kind,
            bounds: None,
            rotation: 0.0,
            children: Vec::new(),
            fill: None,
            stroke: None,
            stroke_width: None,
            text: None,
            image: None,
            table: None,
            placeholder: None,
            preset_geometry: None,
            custom_path: None,
            gradient: None,
            crop: None,
            no_fill: false,
            no_line: false,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct EmuPoint {
    pub x: f64,
    pub y: f64,
}

impl From<EmuPoint> for Point {
    fn from(value: EmuPoint) -> Self {
        Point::new(value.x * 72.0 / 914_400.0, value.y * 72.0 / 914_400.0)
    }
}
