//! 公共数据类型（段落/表格/节/输出）与设置。

use super::*;

#[derive(Debug, Clone, PartialEq, Default)]
pub struct FlowRun {
    pub text: String,
    pub bold: Option<bool>,
    pub italic: Option<bool>,
    pub font_size: Option<f64>,
    pub underline: Option<bool>,
    /// `w:u@w:val` 的下划线线型（single/double/dotted/dashed/wave…）。
    pub underline_style: Option<String>,
    pub highlight: Option<Color>,
    pub strike: Option<bool>,
    pub double_strike: Option<bool>,
    pub hidden: Option<bool>,
    pub superscript: Option<bool>,
    pub subscript: Option<bool>,
    pub small_caps: Option<bool>,
    pub all_caps: Option<bool>,
    pub rtl: Option<bool>,
    pub language: Option<String>,
    pub character_spacing: Option<f64>,
    /// `w:w` 字符横向缩放百分比（1–600，100 为正常）。
    pub character_scale: Option<f64>,
    pub kern: Option<f64>,
    pub position: Option<f64>,
    pub color: Option<Color>,
    pub theme_color: Option<String>,
    pub theme_tint: Option<u8>,
    pub theme_shade: Option<u8>,
    pub font_family: Option<String>,
    pub east_asia_font: Option<String>,
    /// `w:rFonts@hint="eastAsia"`：歧义字符优先用东亚字体。
    pub hint_east_asia: bool,
    pub page_field: bool,
    pub field_code: Option<String>,
    pub hyperlink: Option<String>,
    /// 内联图片（`wp:inline`/内联 VML）：作为文本流中的一个对象参与折行与绘制。
    pub inline_image: Option<Box<FlowDrawing>>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FlowField {
    pub code: String,
    pub cached: String,
    pub target: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FlowBreakType {
    Page,
    Column,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct FlowBreak {
    pub kind: FlowBreakType,
}

#[derive(Debug, Clone, PartialEq)]
pub struct FlowParagraph {
    pub text: String,
    pub runs: Vec<FlowRun>,
    pub list_label: Option<String>,
    pub list_run: FlowRun,
    pub list_suffix: String,
    pub list_level: usize,
    /// 列表类型：由编号定义 `w:numFmt` 判定，供结构化导出使用。
    pub list_kind: ListKind,
    pub alignment: ParagraphAlignment,
    pub left_indent: f64,
    pub right_indent: f64,
    pub first_line_indent: f64,
    pub hanging_indent: f64,
    pub first_line_chars: Option<f64>,
    pub hanging_chars: Option<f64>,
    pub left_chars: Option<f64>,
    pub right_chars: Option<f64>,
    pub tab_stops: Vec<TabStop>,
    pub default_tab_stop: f64,
    pub spacing_before: f64,
    pub spacing_after: f64,
    pub before_lines: f64,
    pub after_lines: f64,
    pub contextual_spacing: bool,
    /// 段落样式 id（`w:pStyle`），用于 contextualSpacing 的“同一样式”判定。
    pub style_id: Option<String>,
    pub text_direction: TextDirection,
    pub outline_level: Option<usize>,
    pub keep_next_explicit: Option<bool>,
    pub keep_lines_explicit: Option<bool>,
    pub line_spacing: Option<f64>,
    pub line_rule: LineRule,
    /// 段落标记字号（`w:pPr/w:rPr/w:sz`，pt）。空段落行高据此计算。
    pub mark_size: Option<f64>,
    pub snap_to_grid: bool,
    /// 所在节的文档字符网格宽度（`w:docGrid@charSpace`，pt）。为 0 时不生效。
    pub grid_char_space: f64,
    /// `w:autoSpaceDE`（东亚与拉丁文间自动间距，默认开）。
    pub auto_space_de: bool,
    /// `w:autoSpaceDN`（东亚与数字间自动间距，默认开）。
    pub auto_space_dn: bool,
    pub shading: Option<String>,
    pub borders: ParagraphBorders,
    pub keep_next: bool,
    pub keep_lines: bool,
    pub page_break_before: bool,
    pub widow_control: bool,
    pub fields: Vec<FlowField>,
    pub breaks: Vec<FlowBreak>,
    /// `w:framePr@dropCap`：首字下沉的行数（`drop`/`margin`）。
    pub drop_cap_lines: Option<usize>,
}

/// 段落所属列表的类型。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum ListKind {
    /// 非列表，或编号定义 `w:numFmt="none"`。
    #[default]
    None,
    Bullet,
    Ordered,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TabAlignment {
    Left,
    Right,
    Center,
}

/// 制表位前导填充字符（`w:tab@w:leader`）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TabLeader {
    None,
    Dot,
    Hyphen,
    Underscore,
    Heavy,
    MiddleDot,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LineRule {
    Auto,
    Exact,
    AtLeast,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct TabStop {
    /// Position relative to the column's left text margin, in points.
    pub position: f64,
    pub alignment: TabAlignment,
    pub leader: TabLeader,
}

#[derive(Debug, Clone, PartialEq, Default)]
pub struct ParagraphBorders {
    pub top: Option<BorderSpec>,
    pub bottom: Option<BorderSpec>,
    pub left: Option<BorderSpec>,
    pub right: Option<BorderSpec>,
    /// `w:pBdr/w:between`：相邻同边框段落之间的分隔线。
    pub between: Option<BorderSpec>,
    /// `w:pBdr/w:bar`：段落左侧竖线。
    pub bar: Option<BorderSpec>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct BorderSpec {
    pub width: f64,
    pub color: Color,
    pub space: f64,
    pub style: BorderLineStyle,
}

#[derive(Debug, Clone, PartialEq)]
pub struct HeaderFooter {
    pub text: String,
    pub page_field: bool,
    pub paragraphs: Vec<FlowParagraph>,
    /// 页眉/页脚中的图片与图形（`w:drawing`/`w:pict`）。
    pub drawings: Vec<FlowDrawing>,
    pub even: Option<Box<HeaderFooter>>,
    pub first: Option<Box<HeaderFooter>>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FlowNote {
    pub citation: String,
    pub text: String,
    /// 多段脚注/尾注/批注的逐段文本；为空时退回到 `text`。
    pub paragraphs: Vec<String>,
}

/// OMML（Office Math）命名空间。
pub(crate) const MATH_NS: &str = "http://schemas.openxmlformats.org/officeDocument/2006/math";

/// `w:beforeLines`/`w:afterLines` 中“一行”的跨度（pt）：固定 240 twip = 12pt，
/// 与字体、字号、文档网格均无关。
pub(crate) const SPACING_LINE_UNIT: f64 = 12.0;

#[derive(Debug, Clone, PartialEq)]
pub enum FlowBodyBlock {
    Paragraph(usize),
    Table(usize),
    Drawing(usize),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SectionBreak {
    NextPage,
    Continuous,
    EvenPage,
    OddPage,
}

#[derive(Debug, Clone, PartialEq)]
pub struct SectionColumn {
    pub width: Option<f64>,
    pub space: f64,
}

#[derive(Debug, Clone, PartialEq)]
pub struct DocGrid {
    pub line_pitch: Option<f64>,
    /// `w:docGrid@charSpace`（1/4096 pt），用于字符网格。
    pub char_space: Option<f64>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct SectionLayout {
    pub page_size: (f64, f64),
    pub margins: (f64, f64, f64, f64),
    pub gutter: f64,
    pub mirror_margins: bool,
    pub title_page: bool,
    pub page_num_start: Option<usize>,
    pub page_num_fmt: String,
    pub columns: Vec<SectionColumn>,
    pub doc_grid: Option<DocGrid>,
    /// 节垂直对齐：top / center / bottom / both。
    pub vertical_align: String,
    /// 节文本方向（textDirection）。
    pub text_direction: TextDirection,
    /// `w:cols@sep`：列间是否绘制分隔线。
    pub column_separator: bool,
    /// 节页边框（pgBorders）。
    pub page_borders: PageBorders,
    /// 行号（`w:lnNumType`）。
    pub line_numbers: Option<LineNumbers>,
}

/// 行号设置（`w:lnNumType`）。
#[derive(Debug, Clone, PartialEq)]
pub struct LineNumbers {
    pub count_by: usize,
    pub start: usize,
    /// `newPage` / `newSection` / `continuous`。
    pub restart: String,
    /// 行号到正文右边界的距离（pt，`@w:distance`）。
    pub distance: f64,
}

impl Default for LineNumbers {
    fn default() -> Self {
        Self {
            count_by: 1,
            start: 1,
            restart: "newPage".into(),
            distance: 18.0,
        }
    }
}

/// 页边框四边规格。
#[derive(Debug, Clone, PartialEq, Default)]
pub struct PageBorders {
    pub top: Option<BorderSpec>,
    pub bottom: Option<BorderSpec>,
    pub left: Option<BorderSpec>,
    pub right: Option<BorderSpec>,
    /// `w:pgBorders@offsetFrom`：`page`（页边）或 `text`（版心边）。
    pub offset_from: String,
    /// `w:pgBorders@appliesTo`：`allPages` / `firstPage` / `notFirstPage`。
    pub applies_to: String,
}

#[derive(Debug, Clone, PartialEq)]
pub struct FlowSection {
    pub layout: SectionLayout,
    pub break_type: SectionBreak,
    pub paragraph_start: usize,
    pub header: Option<HeaderFooter>,
    pub footer: Option<HeaderFooter>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ParagraphAlignment {
    Left,
    Center,
    Right,
    Both,
    Start,
    End,
}

impl FlowParagraph {
    /// A right/center tab stop is measured from the left text margin and may
    /// extend past the paragraph's right indent; the line may reach it.
    pub(crate) fn max_tab_extent(&self) -> f64 {
        self.tab_stops
            .iter()
            .map(|stop| stop.position + 0.5)
            .fold(0.0_f64, f64::max)
    }
}

impl Default for FlowParagraph {
    fn default() -> Self {
        Self {
            text: String::new(),
            runs: Vec::new(),
            list_label: None,
            list_run: FlowRun::default(),
            list_suffix: "\t".into(),
            list_level: 0,
            list_kind: ListKind::None,
            alignment: ParagraphAlignment::Left,
            left_indent: 0.0,
            right_indent: 0.0,
            first_line_indent: 0.0,
            hanging_indent: 0.0,
            first_line_chars: None,
            hanging_chars: None,
            left_chars: None,
            right_chars: None,
            tab_stops: Vec::new(),
            default_tab_stop: 36.0,
            spacing_before: 0.0,
            spacing_after: 0.0,
            before_lines: 0.0,
            after_lines: 0.0,
            contextual_spacing: false,
            style_id: None,
            text_direction: TextDirection::LeftToRight,
            outline_level: None,
            keep_next_explicit: None,
            keep_lines_explicit: None,
            line_spacing: None,
            line_rule: LineRule::Auto,
            mark_size: None,
            snap_to_grid: true,
            grid_char_space: 0.0,
            auto_space_de: true,
            auto_space_dn: true,
            shading: None,
            borders: ParagraphBorders::default(),
            keep_next: false,
            keep_lines: false,
            page_break_before: false,
            widow_control: true,
            fields: Vec::new(),
            breaks: Vec::new(),
            drop_cap_lines: None,
        }
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct FlowOutput {
    pub document: FlowDocument,
    pub paragraphs: Vec<FlowParagraph>,
    pub page_size: (f64, f64),
    pub tables: usize,
    pub table_rows: Vec<usize>,
    pub table_has_text: Vec<bool>,
    pub table_details: Vec<FlowTable>,
    pub images: usize,
    pub drawings: Vec<FlowDrawing>,
    pub fields: Vec<String>,
    pub warnings: Vec<Warning>,
    pub header: Option<HeaderFooter>,
    pub footer: Option<HeaderFooter>,
    pub margins: (f64, f64),
    pub header_distance: f64,
    pub footer_distance: f64,
    pub sections: Vec<FlowSection>,
    pub footnotes: Vec<FlowNote>,
    pub endnotes: Vec<FlowNote>,
    pub body: Vec<FlowBodyBlock>,
    pub comments: Vec<FlowNote>,
    pub even_and_odd_headers: bool,
    pub gutter_at_top: bool,
    /// `settings.xml` 的兼容开关（`w:compat`）。
    pub settings: DocSettings,
    /// 文档内嵌字体：`(文档字体名, 已解混淆的字体字节)`。
    pub embedded_fonts: Vec<(String, Vec<u8>)>,
}

#[derive(Debug, Clone)]
pub struct ParagraphLayout {
    pub(crate) line_count: usize,
    pub(crate) line_height: f64,
    pub(crate) line_widths: Vec<f64>,
}

/// `word/settings.xml` 中影响排版的开关（`w:compat` 等）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DocSettings {
    pub compatibility_mode: i32,
    /// `w:compat/noLeading`：不加外部行距（`ADD_EXT_LEADING=false`）。
    pub no_leading: bool,
    pub suppress_sp_bf_after_pg_brk: bool,
    pub do_not_use_html_paragraph_auto_spacing: bool,
    pub balance_single_byte_double_byte: bool,
    pub ul_trail_space: bool,
    pub adjust_line_height_in_table: bool,
    pub no_column_balance: bool,
}

impl Default for DocSettings {
    fn default() -> Self {
        Self {
            compatibility_mode: 15,
            no_leading: false,
            suppress_sp_bf_after_pg_brk: true,
            do_not_use_html_paragraph_auto_spacing: false,
            balance_single_byte_double_byte: false,
            ul_trail_space: false,
            adjust_line_height_in_table: false,
            no_column_balance: false,
        }
    }
}

pub(crate) fn parse_doc_settings(doc: &Document<'_>) -> DocSettings {
    let mut settings = DocSettings::default();
    for node in doc.descendants().filter(|node| node.is_element()) {
        match local(&node) {
            "noLeading" => settings.no_leading = true,
            "suppressSpBfAfterPgBrk" => {
                settings.suppress_sp_bf_after_pg_brk =
                    !matches!(attr(&node, "val"), Some("0" | "false" | "off"))
            }
            "doNotUseHTMLParagraphAutoSpacing" => {
                settings.do_not_use_html_paragraph_auto_spacing = true
            }
            "balanceSingleByteDoubleByteWidth" => settings.balance_single_byte_double_byte = true,
            "ulTrailSpace" => settings.ul_trail_space = true,
            "adjustLineHeightInTable" => settings.adjust_line_height_in_table = true,
            "noColumnBalance" => settings.no_column_balance = true,
            "compatSetting" => {
                if attr(&node, "name") == Some("compatibilityMode") {
                    settings.compatibility_mode = attr(&node, "val")
                        .and_then(|value| value.parse().ok())
                        .unwrap_or(15);
                }
            }
            _ => {}
        }
    }
    settings
}
