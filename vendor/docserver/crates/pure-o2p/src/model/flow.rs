//! Flow-layout document model. It deliberately does not contain fixed pages.

use super::geometry::Image;

#[derive(Debug, Clone, PartialEq, Default)]
pub struct FlowDocument {
    pub paragraphs: Vec<Paragraph>,
    pub blocks: Vec<FlowBlock>,
}

/// 浮动对象锚定信息。`relative_from` 记录基准（page/margin/column/paragraph/line
/// 等），`align` 记录 `wp:align`（left/center/right/inside/outside/top/bottom），
/// `offset` 记录 posOffset（已换算为 pt）。
#[derive(Debug, Clone, PartialEq)]
pub struct FlowAnchor {
    pub relative_from: String,
    pub align: Option<String>,
    pub offset: f64,
}

impl Default for FlowAnchor {
    fn default() -> Self {
        Self {
            relative_from: "page".into(),
            align: None,
            offset: 0.0,
        }
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct FlowDrawing {
    pub image: Option<Image>,
    pub text: Option<String>,
    pub width: f64,
    pub height: f64,
    pub x: Option<f64>,
    pub y: Option<f64>,
    pub behind_doc: bool,
    pub wrap_square: bool,
    /// 水平浮动锚定（VML / DrawingML anchor）。
    pub horizontal: Option<FlowAnchor>,
    /// 垂直浮动锚定（VML / DrawingML anchor）。
    pub vertical: Option<FlowAnchor>,
    /// topBottom 环绕（上下型），渲染时当前行让位。
    pub wrap_top_bottom: bool,
    /// VML z-index，负值表示衬于文字下方。
    pub z_index: Option<i32>,
    /// SmartArt 数据节点文本，渲染为方框网格。
    pub diagram_nodes: Vec<String>,
    /// VML 纯色填充形状的填充色（如封面装饰色块）。
    pub fill_color: Option<super::color::Color>,
    /// DrawingML 形状（文本框）描边色与宽度（pt）。
    pub stroke_color: Option<super::color::Color>,
    pub stroke_width: f64,
    /// 描边线型（VML `v:stroke@dashstyle` / `a:ln`）。
    pub stroke_style: BorderLineStyle,
    /// OLE 对象：无可用图标图像时按通用“文件”图标近似绘制。
    pub ole_icon: bool,
    /// 文本框（`wps:txbx` / `v:textbox`）内容样式：字体/字号/颜色/对齐/内边距/垂直锚定。
    pub text_box: Option<TextBoxStyle>,
}

/// 文本框内容样式。
#[derive(Debug, Clone, Default, PartialEq)]
pub struct TextBoxStyle {
    pub size: Option<f64>,
    pub color: Option<super::color::Color>,
    pub bold: bool,
    pub font_family: Option<String>,
    pub east_asia_font: Option<String>,
    /// `left` / `center` / `right` / `both`（段落 `w:jc`）。
    pub align: Option<String>,
    /// `t` / `ctr` / `b`（`a:bodyPr@anchor`）。
    pub anchor: Option<String>,
    /// 内边距（pt）：左、上、右、下（`lIns`/`tIns`/`rIns`/`bIns`）。
    pub insets: Option<(f64, f64, f64, f64)>,
}

impl FlowDocument {
    pub fn new() -> Self {
        Self::default()
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Paragraph {
    pub text: String,
    pub list_label: Option<String>,
    pub list_level: usize,
}

#[derive(Debug, Clone, PartialEq)]
pub enum FlowBlock {
    Paragraph(Paragraph),
    Table(FlowTable),
}

#[derive(Debug, Clone, PartialEq)]
pub struct FlowTable {
    pub columns: Vec<f64>,
    pub rows: Vec<FlowTableRow>,
    /// 表级默认单元格内边距（`w:tblCellMar`）。列宽重分配仍由布局器决定。
    pub cell_margins: CellMargins,
    pub width: Option<f64>,
    /// `w:tblW type="pct"` 的百分比（已从 1/50% 换算为 %）。相对版心宽。
    pub width_pct: Option<f64>,
    pub indent: f64,
    pub fixed_layout: bool,
    pub autofit: bool,
    /// 表格级边框，用于单元格边框冲突回退。
    pub borders: CellBorders,
}

#[derive(Debug, Clone, PartialEq)]
pub struct FlowTableRow {
    pub cells: Vec<FlowTableCell>,
    pub header: bool,
    pub cant_split: bool,
    pub height: Option<f64>,
    pub height_exact: bool,
    pub grid_before: usize,
    pub grid_after: usize,
}

/// 单元格内一段带样式的 run（供表格文字保留粗体/颜色/字号/下划线等）。
#[derive(Debug, Clone, PartialEq)]
pub struct CellRun {
    pub text: String,
    pub bold: bool,
    pub italic: bool,
    pub underline: bool,
    pub strike: bool,
    pub color: Option<super::color::Color>,
    pub theme_color: Option<String>,
    pub theme_tint: Option<u8>,
    pub theme_shade: Option<u8>,
    pub size: f64,
    pub font_family: Option<String>,
    pub east_asia_font: Option<String>,
    /// 该 run 是否为列表编号前缀（绘制时用 list_run 的样式）。
    pub is_list_label: bool,
}

impl Default for CellRun {
    fn default() -> Self {
        Self {
            text: String::new(),
            bold: false,
            italic: false,
            underline: false,
            strike: false,
            color: None,
            theme_color: None,
            theme_tint: None,
            theme_shade: None,
            size: 11.0,
            font_family: None,
            east_asia_font: None,
            is_list_label: false,
        }
    }
}

impl CellRun {
    pub fn plain(text: impl Into<String>) -> Self {
        Self {
            text: text.into(),
            ..Self::default()
        }
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct FlowTableCell {
    pub text: String,
    pub paragraphs: Vec<String>,
    /// 每段的带样式 run 序列（与 `paragraphs` 一一对应）。
    pub styled_paragraphs: Vec<Vec<CellRun>>,
    pub grid_span: usize,
    pub vertical_merge: Option<String>,
    pub width: Option<f64>,
    pub margins: CellMargins,
    pub borders: CellBorders,
    pub shading: Option<String>,
    pub vertical_alignment: String,
    pub drawings: Vec<FlowDrawing>,
    /// 单元格内每段的段前/段后距（pt），用于 contextualSpacing 生效后的高度与绘制。
    pub paragraph_spacing: Vec<(f64, f64)>,
    /// 单元格内每段的 `(左缩进, 悬挂, 首行缩进)`（pt），用于列表编号的悬挂对齐。
    pub paragraph_indent: Vec<(f64, f64, f64)>,
    /// 单元格内每段的行高（pt），来自段落的 `w:spacing w:line`/字号，默认单倍。
    pub paragraph_line: Vec<f64>,
    /// 单元格内每段的制表位（pt），用于目录单元格的右对齐制表位与前导填充。
    pub paragraph_tabs: Vec<Vec<CellTabStop>>,
    /// 单元格内每段的对齐（`w:jc`）。
    pub paragraph_align: Vec<CellAlign>,
    /// 单元格内段落与图片的原始顺序（索引分别指向 `paragraphs` 和 `drawings`）。
    pub content_order: Vec<CellContentOrder>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum CellContentOrder {
    Paragraph(usize),
    Drawing(usize),
}

/// 单元格内段落的制表位（用于目录等含右对齐制表位+前导填充的单元格文本）。
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct CellTabStop {
    /// 相对栏左文本边距的位置（pt）。
    pub position: f64,
    pub alignment: CellTabAlign,
    pub leader: CellTabLeader,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CellTabAlign {
    Left,
    Right,
    Center,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CellTabLeader {
    None,
    Dot,
    Hyphen,
    Underscore,
    Heavy,
    MiddleDot,
}

/// 单元格内段落的水平对齐（`w:jc`）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum CellAlign {
    #[default]
    Left,
    Center,
    Right,
    Both,
}

#[derive(Debug, Clone, Copy, PartialEq, Default)]
pub struct CellMargins {
    pub top: f64,
    pub right: f64,
    pub bottom: f64,
    pub left: f64,
}

#[derive(Debug, Clone, PartialEq, Default)]
pub struct CellBorders {
    pub top: Option<Border>,
    pub right: Option<Border>,
    pub bottom: Option<Border>,
    pub left: Option<Border>,
    /// 表格内部竖线（`w:tblBorders/w:insideV`），分配到相邻单元格的 facing 边。
    pub inside_v: Option<Border>,
    /// 表格内部横线（`w:tblBorders/w:insideH`）。
    pub inside_h: Option<Border>,
}

/// 边框线型（`w:bdr@w:val` 的常用子集）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum BorderLineStyle {
    #[default]
    Single,
    Double,
    Triple,
    Dotted,
    Dashed,
    DotDash,
    DotDotDash,
    DashLong,
    Thick,
    Wave,
    DoubleWave,
}

/// `w:bdr@w:val` → 线型。艺术边框（170 种）统一按实线处理。
pub fn border_line_style(value: &str) -> BorderLineStyle {
    match value {
        "double" => BorderLineStyle::Double,
        "triple" => BorderLineStyle::Triple,
        "dotted" | "dotStroked" | "dotDotDash" => BorderLineStyle::Dotted,
        "dashed" | "dashSmallGap" => BorderLineStyle::Dashed,
        "dotDash" | "dashDotStroked" => BorderLineStyle::DotDash,
        "dashLong" | "dashLongHeavy" => BorderLineStyle::DashLong,
        "thick" => BorderLineStyle::Thick,
        "wave" => BorderLineStyle::Wave,
        "doubleWave" => BorderLineStyle::DoubleWave,
        // 复合/细粗组合（thinThick*/thickThin*/thinThickThin* 各 gap）近似为双线。
        "thinThickSmallGap"
        | "thickThinSmallGap"
        | "thinThickThinSmallGap"
        | "thinThickMediumGap"
        | "thickThinMediumGap"
        | "thinThickThinMediumGap"
        | "thinThickLargeGap"
        | "thickThinLargeGap"
        | "thinThickThinLargeGap" => BorderLineStyle::Double,
        // 3D 边框（outset/inset/threeDEmboss/Engrave）需双色明暗，近似为实线。
        "threeDEmboss" | "threeDEngrave" | "outset" | "inset" => BorderLineStyle::Single,
        _ => BorderLineStyle::Single,
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Border {
    pub width: f64,
    pub color: super::color::Color,
    pub style: BorderLineStyle,
}

impl Default for FlowTable {
    fn default() -> Self {
        Self {
            columns: Vec::new(),
            rows: Vec::new(),
            cell_margins: CellMargins::default(),
            width: None,
            width_pct: None,
            indent: 0.0,
            fixed_layout: false,
            autofit: true,
            borders: CellBorders::default(),
        }
    }
}

impl Default for FlowTableRow {
    fn default() -> Self {
        Self {
            cells: Vec::new(),
            header: false,
            cant_split: false,
            height: None,
            height_exact: false,
            grid_before: 0,
            grid_after: 0,
        }
    }
}

impl Paragraph {
    pub fn new(text: impl Into<String>) -> Self {
        Self {
            text: text.into(),
            list_label: None,
            list_level: 0,
        }
    }

    pub fn with_list(
        text: impl Into<String>,
        list_label: Option<String>,
        list_level: usize,
    ) -> Self {
        Self {
            text: text.into(),
            list_label,
            list_level,
        }
    }
}
