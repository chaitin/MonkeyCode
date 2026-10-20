use crate::diagnostics::{ConvertError, Severity, Warning, WarningLocation};
use crate::package::xml::{unescape_text, Reader};
use crate::package::Package;
use crate::{Format, Output};
use quick_xml::events::{BytesStart, Event};
use std::collections::{BTreeMap, HashMap};
use std::io::Cursor;

/// 供结构化导出（Markdown）使用的公开工作簿模型。
#[derive(Debug, Clone, PartialEq, Default)]
pub struct WorkbookModel {
    /// 工作簿内的工作表，按原始顺序排列。
    pub sheets: Vec<SheetModel>,
}

/// 单个工作表的公开模型。
#[derive(Debug, Clone, PartialEq, Default)]
pub struct SheetModel {
    /// 工作表名。
    pub name: String,
    /// 是否可见（隐藏工作表为 `false`）。
    pub visible: bool,
    /// 最大行号（1-based）。
    pub max_row: usize,
    /// 最大列号（1-based）。
    pub max_col: usize,
    /// 稀疏单元格：键为 1-based `(row, col)`。
    pub cells: BTreeMap<(usize, usize), CellModel>,
    /// 合并区域：`(row, col, row_span, col_span)`，行列均 1-based。
    pub merges: Vec<(usize, usize, usize, usize)>,
}

/// 单元格的公开模型。
///
/// `bold`/`italic`/`strike` 仅反映**单元格级样式**（`style_css`）；
/// 共享字符串内的 run 级富文本尚未映射。
#[derive(Debug, Clone, PartialEq, Default)]
pub struct CellModel {
    /// 单元格显示文本。
    pub text: String,
    /// 是否加粗（仅单元格级样式）。
    pub bold: bool,
    /// 是否斜体（仅单元格级样式）。
    pub italic: bool,
    /// 是否删除线（仅单元格级样式）。
    pub strike: bool,
    /// 外部/内部超链接地址。
    pub hyperlink: Option<String>,
}

/// 富文本片段：文本 + 该片段的内联样式（用于 sharedStrings / ODS text:span）。
#[derive(Default, Clone)]
struct Run {
    text: String,
    css: String,
}

/// 一段富文本，由若干 Run 组成。
#[derive(Default, Clone)]
struct RichText {
    runs: Vec<Run>,
}

impl RichText {
    /// 拼接出纯文本内容（未转义）。
    fn text(&self) -> String {
        let mut text = String::new();
        for run in &self.runs {
            text.push_str(&run.text);
        }
        text
    }

    /// 是否存在任何格式化片段；没有则可直接按纯文本转义输出。
    fn has_formatting(&self) -> bool {
        self.runs.iter().any(|run| !run.css.is_empty())
    }

    /// 渲染为转义后的 HTML，带样式的片段包一层 `<span style>`。
    fn to_html(&self) -> String {
        if !self.has_formatting() {
            return escape(&self.text());
        }
        let mut html = String::new();
        for run in &self.runs {
            if run.text.is_empty() {
                continue;
            }
            if run.css.is_empty() {
                html.push_str(&escape(&run.text));
            } else {
                html.push_str(&format!(
                    "<span style=\"{}\">{}</span>",
                    run.css,
                    escape(&run.text)
                ));
            }
        }
        html
    }
}

#[derive(Default, Clone)]
struct Cell {
    value: String,
    /// 预先渲染好的富文本/超链接 HTML；为 None 时按 `value` 转义输出。
    html: Option<String>,
    style_css: String,
}

impl Cell {
    /// 返回可直接写入 `<td>` 的内容。
    fn content(&self) -> String {
        match &self.html {
            Some(html) => html.clone(),
            None => escape(&self.value),
        }
    }
}

#[derive(Default)]
struct Sheet {
    name: String,
    hidden: bool,
    cells: HashMap<(usize, usize), Cell>,
    max_row: usize,
    max_col: usize,
    col_widths: HashMap<usize, String>,
    row_heights: HashMap<usize, String>,
    hidden_cols: HashMap<usize, bool>,
    row_styles: HashMap<usize, usize>,
    col_styles: HashMap<usize, usize>,
    hidden_rows: HashMap<usize, bool>,
    merges: Vec<(usize, usize, usize, usize)>,
    /// 单元格 (行, 列) -> 超链接地址。
    hyperlinks: HashMap<(usize, usize), String>,
}

#[derive(Default, Clone)]
struct Style {
    css: String,
    /// XLSX numFmtId 解析出的数字格式代码；None 表示未指定。
    number_format: Option<String>,
}

/// ODS 中的样式定义（content.xml 的 automatic-styles）。
#[derive(Default, Clone)]
struct OdsStyle {
    css: String,
    column_width: Option<String>,
    row_height: Option<String>,
}

#[derive(PartialEq, Eq)]
enum Section {
    None,
    Fonts,
    Fills,
    Borders,
    CellXfs,
}

pub fn convert_to_html(bytes: &[u8], format: Format) -> Result<Output, ConvertError> {
    convert_to_html_with_options(bytes, format, None)
}

pub fn convert_to_html_with_options(
    bytes: &[u8],
    format: Format,
    selected_sheet: Option<&str>,
) -> Result<Output, ConvertError> {
    let package = Package::open(Cursor::new(bytes))?;
    let (mut sheets, warnings) = match format {
        Format::Xlsx => parse_xlsx(&package)?,
        Format::Ods => parse_ods(&package)?,
        other => return Err(ConvertError::unsupported(other)),
    };
    if let Some(name) = selected_sheet {
        let original_len = sheets.len();
        sheets.retain(|sheet| sheet.name == name);
        if sheets.is_empty() && original_len > 0 {
            return Err(ConvertError::Conversion(format!(
                "worksheet not found: {name}"
            )));
        }
    }
    Ok(Output {
        bytes: render_html_data(&sheets).into_bytes(),
        content_type: "text/html; charset=utf-8".into(),
        warnings,
    })
}

/// 解析工作簿并返回结构化模型与解析告警，供 Markdown 等导出复用。
///
/// `CellModel` 的加粗/斜体/删除线仅反映单元格级样式（`style_css`）；
/// 共享字符串 run 级富文本尚未映射。
pub fn extract_workbook(
    bytes: &[u8],
    format: Format,
) -> Result<(WorkbookModel, Vec<Warning>), ConvertError> {
    let package = Package::open(Cursor::new(bytes))?;
    let (sheets, warnings) = match format {
        Format::Xlsx => parse_xlsx(&package)?,
        Format::Ods => parse_ods(&package)?,
        other => return Err(ConvertError::unsupported(other)),
    };
    let model = WorkbookModel {
        sheets: sheets
            .into_iter()
            .map(|sheet| {
                let Sheet {
                    name,
                    hidden,
                    cells,
                    max_row,
                    max_col,
                    merges,
                    hyperlinks,
                    ..
                } = sheet;
                SheetModel {
                    name,
                    visible: !hidden,
                    max_row,
                    max_col,
                    cells: cells
                        .into_iter()
                        .map(|((row, col), cell)| {
                            let markers = css_markers(&cell.style_css);
                            (
                                (row, col),
                                CellModel {
                                    text: cell.value,
                                    bold: markers.bold,
                                    italic: markers.italic,
                                    strike: markers.strike,
                                    hyperlink: hyperlinks.get(&(row, col)).cloned(),
                                },
                            )
                        })
                        .collect(),
                    merges,
                }
            })
            .collect(),
    };
    Ok((model, warnings))
}

struct CssMarkers {
    bold: bool,
    italic: bool,
    strike: bool,
}

/// 从既有生成的 CSS 片段中提取语义标记（解析层目前只保留 CSS）。
fn css_markers(css: &str) -> CssMarkers {
    CssMarkers {
        bold: css.contains("font-weight:bold"),
        italic: css.contains("font-style:italic"),
        strike: css.contains("line-through"),
    }
}

fn parse_xlsx(package: &Package) -> Result<(Vec<Sheet>, Vec<Warning>), ConvertError> {
    let workbook = package.read("xl/workbook.xml")?;
    let rels = match package.read("xl/_rels/workbook.xml.rels") {
        Ok(bytes) => parse_relationships(bytes)?,
        Err(_) => HashMap::new(),
    };
    let shared = package
        .read("xl/sharedStrings.xml")
        .ok()
        .map(parse_shared_strings)
        .transpose()?
        .unwrap_or_default();
    let styles = package
        .read("xl/styles.xml")
        .ok()
        .map(parse_styles)
        .transpose()?
        .unwrap_or_default();
    let mut listed: Vec<(String, bool, String)> = Vec::new();
    read_xml(workbook, |event| {
        if let Event::Empty(element) | Event::Start(element) = event {
            if local(element.name().as_ref()) == b"sheet" {
                let name = attr(&element, b"name").unwrap_or_default();
                let rid = attr(&element, b"id").unwrap_or_default();
                let target = rels
                    .get(&rid)
                    .ok_or_else(|| invalid("worksheet relationship not found"))?;
                let hidden = attr(&element, b"state").is_some_and(|state| state != "visible");
                listed.push((name, hidden, target.clone()));
            }
        }
        Ok(())
    })?;
    let mut result = Vec::new();
    let mut warnings = Vec::new();
    for (name, hidden, target) in listed {
        let path = normalize_target("xl/workbook.xml", &target);
        let input = match package.read(&path) {
            Ok(bytes) => bytes,
            Err(_) => {
                warnings.push(warn(format!("worksheet part not found: {target}"), &path));
                continue;
            }
        };
        // 每个工作表的超链接关系存放在 worksheet 同级的 _rels 目录。
        let link_rels = match package.read(&rels_path(&path)) {
            Ok(bytes) => parse_hyperlink_rels(bytes),
            Err(_) => HashMap::new(),
        };
        let mut sheet_warnings = Vec::new();
        let mut sheet = parse_xlsx_sheet(input, &shared, &styles, &link_rels, &mut sheet_warnings)?;
        sheet.name = name;
        sheet.hidden = hidden;
        warnings.extend(sheet_warnings);
        result.push(sheet);
    }
    if result.is_empty() {
        warnings.push(warn("XLSX 未找到任何工作表".into(), "xl/workbook.xml"));
    }
    Ok((result, warnings))
}

fn parse_relationships(input: &[u8]) -> Result<HashMap<String, String>, ConvertError> {
    let mut result = HashMap::new();
    read_xml(input, |event| {
        if let Event::Empty(element) | Event::Start(element) = event {
            if local(element.name().as_ref()) == b"Relationship" {
                let id = attr(&element, b"Id").ok_or_else(|| invalid("relationship lacks Id"))?;
                let target = attr(&element, b"Target")
                    .ok_or_else(|| invalid("relationship lacks Target"))?;
                result.insert(id, target);
            }
        }
        Ok(())
    })?;
    Ok(result)
}

fn parse_shared_strings(input: &[u8]) -> Result<Vec<RichText>, ConvertError> {
    let mut result: Vec<RichText> = Vec::new();
    let mut runs: Vec<Run> = Vec::new();
    let mut current = Run::default();
    let mut in_si = false;
    let mut in_r = false;
    let mut in_rpr = false;
    let mut in_t = false;
    let mut in_phonetic = false;
    read_xml(input, |event| {
        match event {
            Event::Start(element) => match local(element.name().as_ref()) {
                b"si" => {
                    in_si = true;
                    runs.clear();
                    current = Run::default();
                }
                b"r" if in_si => {
                    in_r = true;
                    current = Run::default();
                }
                b"rPr" if in_si => in_rpr = true,
                b"rPh" if in_si => in_phonetic = true,
                b"t" if in_si && !in_phonetic => in_t = true,
                _ if in_si
                    && in_rpr
                    && !in_phonetic
                    && is_font_child(local(element.name().as_ref())) =>
                {
                    push_font_css(&element, &mut current.css);
                }
                _ => {}
            },
            Event::Empty(element) => {
                if in_si && in_rpr && !in_phonetic && is_font_child(local(element.name().as_ref()))
                {
                    push_font_css(&element, &mut current.css);
                }
            }
            Event::Text(text) if in_si && in_t && !in_phonetic => current
                .text
                .push_str(&unescape_text(&text).map_err(|e| invalid(e.to_string()))?),
            Event::CData(text) if in_si && in_t && !in_phonetic => {
                current.text.push_str(&String::from_utf8_lossy(&text))
            }
            Event::End(element) => match local(element.name().as_ref()) {
                b"t" if in_si => in_t = false,
                b"rPr" if in_si => in_rpr = false,
                b"rPh" if in_si => in_phonetic = false,
                b"r" if in_si => {
                    runs.push(std::mem::take(&mut current));
                    in_r = false;
                }
                b"si" if in_si => {
                    // `<si>` 允许直接内联 `<t>` 而不包 `<r>`。
                    if !in_r && (!current.text.is_empty() || !current.css.is_empty()) {
                        runs.push(std::mem::take(&mut current));
                    }
                    result.push(RichText {
                        runs: std::mem::take(&mut runs),
                    });
                    in_si = false;
                }
                _ => {}
            },
            _ => {}
        }
        Ok(())
    })?;
    Ok(result)
}

fn parse_styles(input: &[u8]) -> Result<Vec<Style>, ConvertError> {
    let mut fonts: Vec<String> = Vec::new();
    let mut fills: Vec<String> = Vec::new();
    let mut borders: Vec<String> = Vec::new();
    let mut numfmts: HashMap<String, String> = HashMap::new();
    let mut result = Vec::new();
    let mut section = Section::None;
    let mut current_font = String::new();
    let mut current_fill = String::new();
    let mut current_border = String::new();
    let mut current_edge: Option<(String, String)> = None;
    let mut current_edge_color: Option<String> = None;
    let mut current_style: Option<Style> = None;

    read_xml(input, |event| {
        match event {
            Event::Start(element) => {
                let element_name = element.name();
                let name = local(element_name.as_ref());
                match name {
                    b"fonts" => section = Section::Fonts,
                    b"fills" => section = Section::Fills,
                    b"borders" => section = Section::Borders,
                    b"cellXfs" => section = Section::CellXfs,
                    b"font" if section == Section::Fonts => {
                        current_font.clear();
                        push_font_css(&element, &mut current_font);
                    }
                    b"fill" if section == Section::Fills => current_fill.clear(),
                    b"patternFill" if section == Section::Fills => {
                        if attr(&element, b"patternType").as_deref() != Some("none") {
                            current_fill = color_css_from_element(&element)
                                .map(|color| format!("background-color:{color};"))
                                .unwrap_or_default();
                        }
                    }
                    b"fgColor" if section == Section::Fills => {
                        current_fill = color_css_from_element(&element)
                            .map(|color| format!("background-color:{color};"))
                            .unwrap_or_default();
                    }
                    b"border" if section == Section::Borders => {
                        current_border.clear();
                        current_edge = None;
                        current_edge_color = None;
                    }
                    b"left" | b"right" | b"top" | b"bottom" if section == Section::Borders => {
                        current_edge = Some((
                            String::from_utf8_lossy(name).into_owned(),
                            attr(&element, b"style").unwrap_or_default(),
                        ));
                        current_edge_color = None;
                    }
                    b"color" if section == Section::Borders => {
                        if current_edge.is_some() {
                            current_edge_color = attr(&element, b"rgb");
                        }
                    }
                    b"numFmt" => record_num_format(&element, &mut numfmts),
                    b"alignment" if section == Section::CellXfs => {
                        push_alignment(&element, current_style.as_mut());
                    }
                    b"xf" if section == Section::CellXfs => {
                        current_style =
                            Some(style_from_xf(&element, &fonts, &fills, &borders, &numfmts));
                    }
                    _ => {}
                }
                if section == Section::Fonts && is_font_child(name) {
                    push_font_css(&element, &mut current_font);
                }
            }
            Event::Empty(element) => {
                let element_name = element.name();
                let name = local(element_name.as_ref());
                match name {
                    b"font" if section == Section::Fonts => {
                        let mut css = String::new();
                        push_font_css(&element, &mut css);
                        fonts.push(css);
                    }
                    b"patternFill" if section == Section::Fills => {
                        if attr(&element, b"patternType").as_deref() != Some("none") {
                            current_fill = color_css_from_element(&element)
                                .map(|color| format!("background-color:{color};"))
                                .unwrap_or_default();
                        }
                    }
                    b"fgColor" if section == Section::Fills => {
                        current_fill = color_css_from_element(&element)
                            .map(|color| format!("background-color:{color};"))
                            .unwrap_or_default();
                    }
                    b"border" if section == Section::Borders => {
                        current_border.clear();
                        current_edge = None;
                        current_edge_color = None;
                        // 空边框也占用 borderId，不能让后续边框索引前移。
                        borders.push(String::new());
                    }
                    b"left" | b"right" | b"top" | b"bottom" if section == Section::Borders => {
                        push_border_edge(
                            &mut current_border,
                            &String::from_utf8_lossy(name),
                            attr(&element, b"style").as_deref(),
                            None,
                        );
                    }
                    b"color" if section == Section::Borders => {
                        if current_edge.is_some() {
                            current_edge_color = attr(&element, b"rgb");
                        }
                    }
                    b"numFmt" => record_num_format(&element, &mut numfmts),
                    b"alignment" if section == Section::CellXfs => {
                        push_alignment(&element, current_style.as_mut());
                    }
                    b"xf" if section == Section::CellXfs => {
                        result.push(style_from_xf(&element, &fonts, &fills, &borders, &numfmts));
                    }
                    _ if section == Section::Fonts && is_font_child(name) => {
                        let mut css = String::new();
                        push_font_css(&element, &mut css);
                        current_font.push_str(&css);
                    }
                    _ => {}
                }
            }
            Event::End(element) => {
                let element_name = element.name();
                let name = local(element_name.as_ref());
                match name {
                    b"fonts" | b"fills" | b"borders" | b"cellXfs" => section = Section::None,
                    b"font" if section == Section::Fonts => {
                        fonts.push(std::mem::take(&mut current_font));
                    }
                    b"fill" if section == Section::Fills => {
                        fills.push(std::mem::take(&mut current_fill));
                    }
                    b"left" | b"right" | b"top" | b"bottom" if section == Section::Borders => {
                        if let Some((edge, style)) = current_edge.take() {
                            push_border_edge(
                                &mut current_border,
                                &edge,
                                Some(&style),
                                current_edge_color.as_deref(),
                            );
                        }
                        current_edge_color = None;
                    }
                    b"border" if section == Section::Borders => {
                        borders.push(std::mem::take(&mut current_border));
                    }
                    b"xf" if section == Section::CellXfs => {
                        if let Some(style) = current_style.take() {
                            result.push(style);
                        }
                    }
                    _ => {}
                }
            }
            _ => {}
        }
        Ok(())
    })?;
    Ok(result)
}

/// 记录 numFmtId -> formatCode 的自定义映射。
fn record_num_format(element: &BytesStart<'_>, numfmts: &mut HashMap<String, String>) {
    if let (Some(id), Some(code)) = (attr(element, b"numFmtId"), attr(element, b"formatCode")) {
        numfmts.insert(id, code);
    }
}

/// 把 XLSX alignment 属性转成 CSS。
fn push_alignment(element: &BytesStart<'_>, style: Option<&mut Style>) {
    let Some(style) = style else {
        return;
    };
    if let Some(horizontal) = attr(element, b"horizontal") {
        if horizontal != "general" {
            style
                .css
                .push_str(&format!("text-align:{};", css_value(&horizontal)));
        }
    }
    if let Some(vertical) = attr(element, b"vertical") {
        let css = match vertical.as_str() {
            "top" => "vertical-align:top;",
            "center" => "vertical-align:middle;",
            "bottom" => "vertical-align:bottom;",
            _ => "",
        };
        style.css.push_str(css);
    }
    if attr(element, b"wrapText").is_some_and(|value| value == "1" || value == "true") {
        style.css.push_str("white-space:pre-wrap;");
    }
    if attr(element, b"shrinkToFit").is_some_and(|value| value == "1" || value == "true") {
        style.css.push_str("font-size:smaller;");
    }
    if let Some(rotation) =
        attr(element, b"textRotation").and_then(|value| value.parse::<i32>().ok())
    {
        if rotation != 0 && rotation <= 90 {
            style.css.push_str(&format!(
                "writing-mode:vertical-rl;transform:rotate({}deg);",
                -rotation
            ));
        }
    }
    if attr(element, b"readingOrder").as_deref() == Some("2") {
        style.css.push_str("direction:rtl;");
    }
    if let Some(indent) = attr(element, b"indent").and_then(|value| value.parse::<f64>().ok()) {
        style
            .css
            .push_str(&format!("padding-left:{}px;", indent * 8.0));
    }
}

/// 预览中的已有边框统一为黑色细线；未设置边框的边仍使用默认灰色网格。
fn push_border_edge(css: &mut String, edge: &str, style: Option<&str>, _color: Option<&str>) {
    let Some(spec) = style.and_then(border_line_style) else {
        return;
    };
    css.push_str(&format!("border-{edge}:{spec} #000000;"));
}

/// 只归一化已有线型，不为 none 或未知线型补黑色边框。
fn border_line_style(name: &str) -> Option<&'static str> {
    Some(match name {
        "thin" | "hair" | "medium" | "thick" | "double" | "dotted" | "dashed" | "dashDot"
        | "dashDotDot" | "mediumDashed" | "mediumDashDot" | "mediumDashDotDot"
        | "slantDashDot" => "1px solid",
        _ => return None,
    })
}

fn is_font_child(name: &[u8]) -> bool {
    matches!(
        name,
        b"b" | b"i"
            | b"u"
            | b"strike"
            | b"color"
            | b"sz"
            | b"name"
            | b"rFont"
            | b"family"
            | b"vertAlign"
    )
}

fn push_font_css(element: &BytesStart<'_>, css: &mut String) {
    match local(element.name().as_ref()) {
        b"b" => {
            if font_toggle_on(element) {
                css.push_str("font-weight:bold;");
            }
        }
        b"i" => {
            if font_toggle_on(element) {
                css.push_str("font-style:italic;");
            }
        }
        b"u" => {
            if attr(element, b"val").as_deref() != Some("none") && font_toggle_on(element) {
                css.push_str("text-decoration:underline;");
            }
        }
        b"strike" => {
            if font_toggle_on(element) {
                css.push_str("text-decoration:line-through;");
            }
        }
        b"vertAlign" => match attr(element, b"val").as_deref() {
            Some("superscript") => css.push_str("vertical-align:super;font-size:smaller;"),
            Some("subscript") => css.push_str("vertical-align:sub;font-size:smaller;"),
            _ => {}
        },
        b"color" => {
            if let Some(color) = attr(element, b"rgb") {
                css.push_str(&format!("color:{};", css_color(&color)));
            } else if let Some(theme) = attr(element, b"theme") {
                if let Some(color) = theme_color(&theme) {
                    css.push_str(&format!("color:{color};"));
                }
            }
        }
        b"sz" => {
            if let Some(size) = attr(element, b"val").and_then(|v| v.parse::<f64>().ok()) {
                css.push_str(&format!("font-size:{size}pt;"));
            }
        }
        b"name" | b"rFont" => {
            if let Some(name) = attr(element, b"val") {
                css.push_str(&format!("font-family:\"{}\";", css_font_family(&name)));
            }
        }
        _ => {}
    }
}

/// XLSX 布尔型字体开关：`val` 为 0/false/off 时视为关闭，缺省为开启。
fn font_toggle_on(element: &BytesStart<'_>) -> bool {
    match attr(element, b"val") {
        Some(value) => {
            !(value == "0"
                || value.eq_ignore_ascii_case("false")
                || value.eq_ignore_ascii_case("off"))
        }
        None => true,
    }
}

fn style_from_xf(
    element: &BytesStart<'_>,
    fonts: &[String],
    fills: &[String],
    borders: &[String],
    numfmts: &HashMap<String, String>,
) -> Style {
    let mut css = String::new();
    if let Some(font) = attr(element, b"fontId")
        .and_then(|value| value.parse::<usize>().ok())
        .and_then(|index| fonts.get(index))
    {
        css.push_str(font);
    }
    if let Some(fill) = attr(element, b"fillId")
        .and_then(|value| value.parse::<usize>().ok())
        .and_then(|index| fills.get(index))
    {
        css.push_str(fill);
    }
    if let Some(border) = attr(element, b"borderId")
        .and_then(|value| value.parse::<usize>().ok())
        .and_then(|index| borders.get(index))
    {
        css.push_str(border);
    }
    let number_format = attr(element, b"numFmtId").and_then(|id| {
        numfmts
            .get(&id)
            .cloned()
            .or_else(|| builtin_num_format(&id).map(str::to_owned))
    });
    Style { css, number_format }
}

fn parse_xlsx_sheet(
    input: &[u8],
    shared: &[RichText],
    styles: &[Style],
    hyperlink_rels: &HashMap<String, (String, bool)>,
    warnings: &mut Vec<Warning>,
) -> Result<Sheet, ConvertError> {
    let mut sheet = Sheet::default();
    let mut current_row = 0usize;
    let mut current_cell: Option<(usize, usize, usize)> = None;
    let mut value = String::new();
    let mut formula = String::new();
    let mut mode = 0u8;
    let mut cell_type = String::new();
    let mut runs: Vec<Run> = Vec::new();
    let mut run_text = String::new();
    let mut run_css = String::new();
    let mut in_run = false;
    let mut in_rpr = false;
    let mut in_phonetic = false;
    read_xml(input, |event| {
        match event {
            Event::Start(element) => {
                let element_name = element.name();
                let name = local(element_name.as_ref());
                match name {
                    b"row" => {
                        current_row = attr(&element, b"r")
                            .and_then(|x| x.parse().ok())
                            .unwrap_or(current_row + 1);
                        // 即使该行没有任何单元格，也要保留行号，渲染时补空 <tr>。
                        sheet.max_row = sheet.max_row.max(current_row);
                        if let Some(style) = attr(&element, b"s").and_then(|v| v.parse().ok()) {
                            sheet.row_styles.insert(current_row, style);
                        }
                        if let Some(height) = attr(&element, b"ht") {
                            sheet.row_heights.insert(current_row, height);
                        }
                        if attr(&element, b"hidden").is_some_and(|v| v == "1" || v == "true") {
                            sheet.hidden_rows.insert(current_row, true);
                        }
                    }
                    b"c" => {
                        let (row, col) = cell_reference(&attr(&element, b"r").unwrap_or_default());
                        let style = attr(&element, b"s")
                            .and_then(|x| x.parse().ok())
                            .or_else(|| sheet.row_styles.get(&row).copied())
                            .or_else(|| sheet.col_styles.get(&col).copied())
                            .unwrap_or(0);
                        current_cell = Some((row, col, style));
                        cell_type = attr(&element, b"t").unwrap_or_default();
                        value.clear();
                        formula.clear();
                        runs.clear();
                        run_text.clear();
                        run_css.clear();
                        in_run = false;
                        in_rpr = false;
                        in_phonetic = false;
                    }
                    b"v" => {
                        mode = 1;
                        value.clear();
                    }
                    // inlineStr 的多个 `<t>` 需要追加而不是清空。
                    b"t" => mode = 1,
                    b"f" => {
                        mode = 2;
                        formula.clear();
                    }
                    b"r" => {
                        in_run = true;
                        run_text.clear();
                        run_css.clear();
                    }
                    b"rPr" => in_rpr = true,
                    b"rPh" => in_phonetic = true,
                    b"col" => parse_col(&mut sheet, &element),
                    b"mergeCell" => {
                        if let Some(reference) = attr(&element, b"ref") {
                            add_merge(&mut sheet, &reference);
                        }
                    }
                    b"hyperlink" => {
                        record_hyperlink(&mut sheet, &element, hyperlink_rels, warnings)
                    }
                    _ if in_rpr && !in_phonetic && is_font_child(name) => {
                        push_font_css(&element, &mut run_css);
                    }
                    _ => {}
                }
            }
            Event::Empty(element) => {
                let element_name = element.name();
                let name = local(element_name.as_ref());
                match name {
                    b"col" => parse_col(&mut sheet, &element),
                    b"mergeCell" => {
                        if let Some(reference) = attr(&element, b"ref") {
                            add_merge(&mut sheet, &reference);
                        }
                    }
                    b"hyperlink" => {
                        record_hyperlink(&mut sheet, &element, hyperlink_rels, warnings)
                    }
                    _ if in_rpr && !in_phonetic && is_font_child(name) => {
                        push_font_css(&element, &mut run_css);
                    }
                    _ => {}
                }
            }
            Event::Text(text) if mode != 0 && !in_phonetic => {
                let value_text = unescape_text(&text).map_err(|e| invalid(e.to_string()))?;
                if mode == 1 {
                    value.push_str(&value_text);
                    if in_run {
                        run_text.push_str(&value_text);
                    }
                } else {
                    formula.push_str(&value_text);
                }
            }
            Event::CData(text) if mode != 0 && !in_phonetic => {
                let text = String::from_utf8_lossy(&text);
                if mode == 1 {
                    value.push_str(&text);
                    if in_run {
                        run_text.push_str(&text);
                    }
                } else {
                    formula.push_str(&text);
                }
            }
            Event::End(element) => match local(element.name().as_ref()) {
                b"v" | b"t" | b"f" => mode = 0,
                b"rPr" => in_rpr = false,
                b"rPh" => in_phonetic = false,
                b"r" => {
                    if in_run {
                        runs.push(Run {
                            text: std::mem::take(&mut run_text),
                            css: std::mem::take(&mut run_css),
                        });
                        in_run = false;
                    }
                }
                b"c" => {
                    if let Some((row, col, style_index)) = current_cell.take() {
                        let mut cell = Cell::default();
                        match cell_type.as_str() {
                            "s" => {
                                if let Some(rich) = value
                                    .parse::<usize>()
                                    .ok()
                                    .and_then(|index| shared.get(index))
                                {
                                    cell.value = rich.text();
                                    if rich.has_formatting() {
                                        cell.html = Some(rich.to_html());
                                    }
                                }
                            }
                            "inlineStr" => {
                                if runs.is_empty() {
                                    cell.value = value.clone();
                                } else {
                                    let rich = RichText {
                                        runs: std::mem::take(&mut runs),
                                    };
                                    cell.value = rich.text();
                                    if rich.has_formatting() {
                                        cell.html = Some(rich.to_html());
                                    }
                                }
                            }
                            "b" => {
                                cell.value = if value == "1" {
                                    "TRUE".to_owned()
                                } else {
                                    "FALSE".to_owned()
                                }
                            }
                            "e" => cell.value = format!("#{value}"),
                            "str" => cell.value = value.clone(),
                            _ => {
                                cell.value = value.clone();
                                apply_style_number_format(
                                    &mut cell,
                                    styles.get(style_index),
                                    warnings,
                                );
                            }
                        }
                        if let Some(style) = styles.get(style_index) {
                            cell.style_css = style.css.clone();
                        }
                        sheet.max_row = sheet.max_row.max(row);
                        sheet.max_col = sheet.max_col.max(col);
                        sheet.cells.insert((row, col), cell);
                    }
                    runs.clear();
                }
                _ => {}
            },
            _ => {}
        }
        Ok(())
    })?;
    Ok(sheet)
}

/// 数值型单元格按 style 的 numFmt 格式化；无法识别时保留原值并告警。
fn apply_style_number_format(cell: &mut Cell, style: Option<&Style>, warnings: &mut Vec<Warning>) {
    let Some(code) = style.and_then(|style| style.number_format.as_deref()) else {
        return;
    };
    if is_general_format(code) {
        return;
    }
    match apply_number_format(&cell.value, code) {
        Some(formatted) => cell.value = formatted,
        None => warnings.push(warn(
            format!("XLSX 数字格式无法识别，已原样输出: {code}"),
            "xl/styles.xml",
        )),
    }
}

/// 解析 XLSX 超链接关系部件：Id -> (Target, 是否外部)。
fn parse_hyperlink_rels(input: &[u8]) -> HashMap<String, (String, bool)> {
    let mut result = HashMap::new();
    let _ = read_xml(input, |event| {
        if let Event::Empty(element) | Event::Start(element) = event {
            if local(element.name().as_ref()) == b"Relationship" {
                if let (Some(id), Some(target)) = (attr(&element, b"Id"), attr(&element, b"Target"))
                {
                    let external = attr(&element, b"TargetMode").as_deref() == Some("External");
                    result.insert(id, (target, external));
                }
            }
        }
        Ok(())
    });
    result
}

/// 记录一条超链接：外部关系用 Target 直链，内部用 location。
fn record_hyperlink(
    sheet: &mut Sheet,
    element: &BytesStart<'_>,
    rels: &HashMap<String, (String, bool)>,
    warnings: &mut Vec<Warning>,
) {
    let Some(reference) = attr(element, b"ref") else {
        return;
    };
    let first = reference.split(':').next().unwrap_or(&reference);
    let (row, col) = cell_reference(first);
    if let Some(rid) = attr(element, b"id") {
        if let Some((target, external)) = rels.get(&rid) {
            let href = if *external {
                target.clone()
            } else {
                attr(element, b"location").unwrap_or_else(|| target.clone())
            };
            sheet.hyperlinks.insert((row, col), href);
        } else {
            warnings.push(warn(format!("XLSX 超链接关系缺失: {rid}"), "xl/worksheets"));
        }
    } else if let Some(location) = attr(element, b"location") {
        sheet.hyperlinks.insert((row, col), location);
    }
}

/// 由部件路径推导对应的 .rels 路径。
fn rels_path(part: &str) -> String {
    match part.rsplit_once('/') {
        Some((dir, file)) => format!("{dir}/_rels/{file}.rels"),
        None => format!("_rels/{part}.rels"),
    }
}

fn parse_col(sheet: &mut Sheet, element: &BytesStart<'_>) {
    let min = attr(element, b"min")
        .and_then(|value| value.parse().ok())
        .unwrap_or(1);
    let max = attr(element, b"max")
        .and_then(|value| value.parse().ok())
        .unwrap_or(min);
    let hidden = attr(element, b"hidden").is_some_and(|v| v == "1" || v == "true");
    for col in min..=max {
        if let Some(style) = attr(element, b"style").and_then(|value| value.parse().ok()) {
            sheet.col_styles.insert(col, style);
        }
        if let Some(width) = attr(element, b"width") {
            sheet.col_widths.insert(col, width);
        }
        if hidden {
            sheet.hidden_cols.insert(col, true);
        }
    }
}

fn parse_ods(package: &Package) -> Result<(Vec<Sheet>, Vec<Warning>), ConvertError> {
    let input = package.read("content.xml")?;
    let mut sheets = Vec::new();
    let mut current: Option<Sheet> = None;
    let mut row = 0usize;
    let mut col = 0usize;
    let mut in_cell = false;
    let mut repeat_row = 1usize;
    let mut repeat_col = 1usize;
    let mut warnings = Vec::new();

    // content.xml 的 automatic-styles：style:name -> 样式属性。
    let mut style_map: HashMap<String, OdsStyle> = HashMap::new();
    let mut current_style_name: Option<String> = None;
    let mut current_style = OdsStyle::default();
    let mut definition_col = 0usize;

    // 当前单元格的文本与富文本内容。
    let mut text = String::new();
    let mut html = String::new();
    let mut fallback = String::new();
    let mut value_type = String::new();
    let mut cell_style_name: Option<String> = None;
    let mut col_span = 1usize;
    let mut row_span = 1usize;
    let mut span_stack: Vec<String> = Vec::new();
    let mut paragraph_seen = false;

    read_xml(input, |event| {
        match event {
            Event::Start(element) => match local(element.name().as_ref()) {
                b"style" => {
                    current_style_name = attr(&element, b"name");
                    current_style = OdsStyle::default();
                }
                b"text-properties" => push_ods_text_properties(&element, &mut current_style.css),
                b"cell-properties" => {
                    if let Some(color) = attr(&element, b"background-color") {
                        current_style
                            .css
                            .push_str(&format!("background-color:{};", css_color(&color)));
                    }
                }
                b"paragraph-properties" => {
                    if let Some(align) = attr(&element, b"text-align") {
                        current_style
                            .css
                            .push_str(&format!("text-align:{};", css_value(&align)));
                    }
                }
                b"table-column-properties" => {
                    if let Some(width) = attr(&element, b"column-width") {
                        current_style.column_width = Some(width);
                    }
                }
                b"table-row-properties" => {
                    if let Some(height) = attr(&element, b"row-height") {
                        current_style.row_height = Some(height);
                    }
                }
                b"table" => {
                    current = Some(Sheet {
                        name: attr(&element, b"name").unwrap_or_default(),
                        ..Sheet::default()
                    });
                    row = 0;
                    col = 0;
                    definition_col = 0;
                }
                b"table-column" => {
                    if let Some(sheet) = current.as_mut() {
                        definition_col =
                            apply_ods_column(sheet, &style_map, &element, definition_col);
                    }
                }
                b"table-row" => {
                    repeat_row = attr(&element, b"number-rows-repeated")
                        .and_then(|v| v.parse().ok())
                        .unwrap_or(1)
                        .min(10_000);
                    row += 1;
                    col = 0;
                    if let Some(sheet) = current.as_mut() {
                        sheet.max_row = sheet.max_row.max(row);
                        if let Some(height) = attr(&element, b"style-name")
                            .and_then(|name| style_map.get(&name))
                            .and_then(|style| style.row_height.clone())
                        {
                            sheet.row_heights.insert(row, height);
                        }
                    }
                }
                b"table-cell" | b"covered-table-cell" => {
                    repeat_col = attr(&element, b"number-columns-repeated")
                        .and_then(|v| v.parse().ok())
                        .unwrap_or(1)
                        .min(10_000);
                    col += 1;
                    in_cell = true;
                    text.clear();
                    html.clear();
                    span_stack.clear();
                    paragraph_seen = false;
                    value_type = attr(&element, b"value-type").unwrap_or_default();
                    cell_style_name = attr(&element, b"style-name");
                    fallback = ods_cell_value(&element).unwrap_or_default();
                    col_span = attr(&element, b"number-columns-spanned")
                        .and_then(|v| v.parse().ok())
                        .unwrap_or(1)
                        .max(1);
                    row_span = attr(&element, b"number-rows-spanned")
                        .and_then(|v| v.parse().ok())
                        .unwrap_or(1)
                        .max(1);
                }
                b"p" if in_cell => {
                    if paragraph_seen {
                        html.push_str("<br>");
                        text.push('\n');
                    }
                    paragraph_seen = true;
                    push_ods_wrapper(&element, &style_map, &mut html, &mut span_stack);
                }
                b"span" if in_cell => {
                    push_ods_wrapper(&element, &style_map, &mut html, &mut span_stack);
                }
                b"a" if in_cell => {
                    let href = attr(&element, b"href").unwrap_or_default();
                    html.push_str(&format!("<a href=\"{}\">", escape(&href)));
                    span_stack.push("</a>".to_owned());
                }
                b"s" if in_cell => push_ods_spaces(&element, &mut html, &mut text),
                b"tab" if in_cell => {
                    html.push('\t');
                    text.push('\t');
                }
                b"line-break" if in_cell => {
                    html.push_str("<br>");
                    text.push('\n');
                }
                _ => {}
            },
            Event::Empty(element) => match local(element.name().as_ref()) {
                b"text-properties" => push_ods_text_properties(&element, &mut current_style.css),
                b"cell-properties" => {
                    if let Some(color) = attr(&element, b"background-color") {
                        current_style
                            .css
                            .push_str(&format!("background-color:{};", css_color(&color)));
                    }
                }
                b"paragraph-properties" => {
                    if let Some(align) = attr(&element, b"text-align") {
                        current_style
                            .css
                            .push_str(&format!("text-align:{};", css_value(&align)));
                    }
                }
                b"table-column-properties" => {
                    if let Some(width) = attr(&element, b"column-width") {
                        current_style.column_width = Some(width);
                    }
                }
                b"table-row-properties" => {
                    if let Some(height) = attr(&element, b"row-height") {
                        current_style.row_height = Some(height);
                    }
                }
                b"table-column" => {
                    if let Some(sheet) = current.as_mut() {
                        definition_col =
                            apply_ods_column(sheet, &style_map, &element, definition_col);
                    }
                }
                // 自闭合的空白单元格：仅统计少量重复，避免尾部超大重复把表撑爆。
                b"table-cell" | b"covered-table-cell" => {
                    let repeat = attr(&element, b"number-columns-repeated")
                        .and_then(|value| value.parse::<usize>().ok())
                        .unwrap_or(1);
                    if repeat <= 512 {
                        col += repeat;
                        if let Some(sheet) = current.as_mut() {
                            sheet.max_col = sheet.max_col.max(col);
                        }
                    }
                }
                b"s" if in_cell => push_ods_spaces(&element, &mut html, &mut text),
                b"tab" if in_cell => {
                    html.push('\t');
                    text.push('\t');
                }
                b"line-break" if in_cell => {
                    html.push_str("<br>");
                    text.push('\n');
                }
                _ => {}
            },
            Event::Text(value) if in_cell => {
                let value = unescape_text(&value).map_err(|error| invalid(error.to_string()))?;
                text.push_str(&value);
                html.push_str(&escape(&value));
            }
            Event::CData(value) if in_cell => {
                let value = String::from_utf8_lossy(&value);
                text.push_str(&value);
                html.push_str(&escape(&value));
            }
            Event::End(element) => match local(element.name().as_ref()) {
                b"style" => {
                    if let Some(name) = current_style_name.take() {
                        style_map.insert(name, std::mem::take(&mut current_style));
                    }
                }
                b"table-cell" | b"covered-table-cell" => {
                    if let Some(sheet) = current.as_mut() {
                        let display = if !text.is_empty() {
                            text.clone()
                        } else {
                            format_ods_value(&value_type, &fallback, &mut warnings)
                        };
                        let html_value = if html.is_empty() {
                            None
                        } else {
                            Some(html.clone())
                        };
                        let style_css = cell_style_name
                            .as_ref()
                            .and_then(|name| style_map.get(name))
                            .map(|style| style.css.clone())
                            .unwrap_or_default();
                        for row_offset in 0..repeat_row {
                            for col_offset in 0..repeat_col {
                                let r = row + row_offset;
                                let c = col + col_offset;
                                if display.is_empty() && html_value.is_none() {
                                    continue;
                                }
                                sheet.cells.insert(
                                    (r, c),
                                    Cell {
                                        value: display.clone(),
                                        html: html_value.clone(),
                                        style_css: style_css.clone(),
                                    },
                                );
                                sheet.max_row = sheet.max_row.max(r);
                                sheet.max_col = sheet.max_col.max(c);
                            }
                        }
                        if col_span > 1 || row_span > 1 {
                            sheet.merges.push((row, col, row_span, col_span));
                            sheet.max_row = sheet.max_row.max(row + row_span - 1);
                            sheet.max_col = sheet.max_col.max(col + col_span - 1);
                        }
                    }
                    if repeat_col > 1 {
                        col += repeat_col - 1;
                    }
                    in_cell = false;
                }
                b"p" | b"span" | b"a" if in_cell => {
                    if let Some(closing) = span_stack.pop() {
                        html.push_str(&closing);
                    }
                }
                b"table-row" => {
                    if repeat_row > 1 {
                        row += repeat_row - 1;
                    }
                }
                b"table" => {
                    if let Some(sheet) = current.take() {
                        sheets.push(sheet);
                    }
                }
                _ => {}
            },
            _ => {}
        }
        Ok(())
    })?;
    if sheets.is_empty() {
        warnings.push(warn("ODS 未找到 table 结构".into(), "content.xml"));
    }
    Ok((sheets, warnings))
}

/// 依据 style-name 给 ODS 的 text:p / text:span 包一层 `<span style>`。
fn push_ods_wrapper(
    element: &BytesStart<'_>,
    style_map: &HashMap<String, OdsStyle>,
    html: &mut String,
    span_stack: &mut Vec<String>,
) {
    let css = attr(element, b"style-name")
        .and_then(|name| style_map.get(&name))
        .map(|style| style.css.clone())
        .unwrap_or_default();
    if css.is_empty() {
        span_stack.push(String::new());
    } else {
        html.push_str(&format!("<span style=\"{css}\">"));
        span_stack.push("</span>".to_owned());
    }
}

/// 处理 ODS `<text:s text:c="n"/>` 连续空格。
fn push_ods_spaces(element: &BytesStart<'_>, html: &mut String, text: &mut String) {
    let count = attr(element, b"c")
        .and_then(|value| value.parse::<usize>().ok())
        .unwrap_or(1)
        .min(1_000);
    for _ in 0..count {
        html.push(' ');
        text.push(' ');
    }
}

/// 解析 `table:table-column`，累计列号并登记宽度/隐藏。
fn apply_ods_column(
    sheet: &mut Sheet,
    style_map: &HashMap<String, OdsStyle>,
    element: &BytesStart<'_>,
    mut definition_col: usize,
) -> usize {
    let repeat = attr(element, b"number-columns-repeated")
        .and_then(|value| value.parse::<usize>().ok())
        .unwrap_or(1)
        .min(10_000);
    let style = attr(element, b"style-name").and_then(|name| style_map.get(&name).cloned());
    let hidden = attr(element, b"visibility").as_deref() == Some("collapse");
    for _ in 0..repeat {
        definition_col += 1;
        if let Some(style) = &style {
            if let Some(width) = &style.column_width {
                sheet.col_widths.insert(definition_col, width.clone());
            }
        }
        if hidden {
            sheet.hidden_cols.insert(definition_col, true);
        }
    }
    definition_col
}

/// 当 ODS 单元格没有 `<text:p>` 文本时，按 value-type 生成兜底显示。
fn format_ods_value(value_type: &str, raw: &str, warnings: &mut Vec<Warning>) -> String {
    if raw.is_empty() {
        return String::new();
    }
    match value_type {
        "" | "string" => raw.to_owned(),
        "boolean" => {
            if raw == "true" {
                "TRUE".to_owned()
            } else {
                "FALSE".to_owned()
            }
        }
        "date" | "time" | "float" | "currency" => raw.to_owned(),
        "percentage" => match raw.parse::<f64>() {
            Ok(number) => format!("{}%", plain_number(number * 100.0)),
            Err(_) => raw.to_owned(),
        },
        other => {
            warnings.push(warn(
                format!("ODS 值类型暂不支持，已原样输出: {other}"),
                "content.xml",
            ));
            raw.to_owned()
        }
    }
}

/// 简易数字输出：整数去掉小数点。
fn plain_number(value: f64) -> String {
    if value.fract() == 0.0 {
        format!("{value:.0}")
    } else {
        format!("{value}")
    }
}

/// 把 ODS `style:text-properties` 属性转成 CSS。
fn push_ods_text_properties(element: &BytesStart<'_>, css: &mut String) {
    if attr(element, b"font-weight").as_deref() == Some("bold") {
        css.push_str("font-weight:bold;");
    }
    if attr(element, b"font-style").as_deref() == Some("italic") {
        css.push_str("font-style:italic;");
    }
    if attr(element, b"text-underline-style").is_some_and(|value| value != "none") {
        css.push_str("text-decoration:underline;");
    }
    if attr(element, b"text-line-through-style").is_some_and(|value| value != "none") {
        css.push_str("text-decoration:line-through;");
    }
    if let Some(color) = attr(element, b"color") {
        css.push_str(&format!("color:{};", css_color(&color)));
    }
    if let Some(size) = attr(element, b"font-size") {
        css.push_str(&format!("font-size:{};", css_dimension(&size)));
    }
    if let Some(family) = attr(element, b"font-family").or_else(|| attr(element, b"font-name")) {
        css.push_str(&format!("font-family:{};", css_value(&family)));
    }
}

fn ods_cell_value(element: &BytesStart<'_>) -> Option<String> {
    if let Some(value) = attr(element, b"value") {
        return Some(value);
    }
    if let Some(value) = attr(element, b"boolean-value") {
        return Some(value);
    }
    if let Some(value) = attr(element, b"date-value") {
        return Some(value);
    }
    None
}

/// 深色主题：仅在 `prefers-color-scheme: dark` 时生效。宿主把应用主题落成
/// Electron `nativeTheme`，iframe 里的媒体查询因此能反映应用主题，不需要 URL 参数。
///
/// 用 `filter: invert(1) hue-rotate(180deg)` 对公式栏和表格区域反色，而不是逐类覆盖颜色：产物里每个
/// 单元格都带内联 `color`/`background`（如默认 `color:#000000`），逐类规则要么被内联
/// 压住、要么得用 `!important` 硬压而毁掉用户设的彩色文字。区域反色不改任何内联样式：
/// 反色把黑字变浅、浅底变深，`hue-rotate(180deg)` 再把色相转回，彩色单元格大致保持原色。
/// Sheet 标签栏使用独立主题色，不参与反色，保证 Office 绿色在两种主题下保持可辨认。
///
/// 深色选区用反色前的 #055e2b，经过上述滤镜后接近页签的 #75ce9b。
/// 内容选区只叠加中性灰；淡绿色仅用于选中标题，绿色边线只画在选区外缘，保留原文件的格式。
const DARK_MODE_STYLE: &str = r##"<style>@media (prefers-color-scheme: dark){:root{color-scheme:dark}html,body{background:#0f1115}.formula,.viewer{background:#fff;filter:invert(1) hue-rotate(180deg)}.grid,.selection-outline{--selection-green:#055e2b}.grid th.selected{color:var(--selection-green)}}</style>"##;

// 只定义预览控件与行列标题，不覆盖工作簿的单元格字体、填色或边框。
const WORKBOOK_CHROME_STYLE: &str = r##"<style>
.formula{display:flex;flex:none;align-items:center;gap:0;height:40px;padding:5px 12px;border-bottom:1px solid #e1e6e2;background:#fafbfa}
.formula input,.formula textarea{height:28px;padding:4px 8px;border:1px solid transparent;border-radius:3px;outline:none;color:#35423a;font:13px/18px system-ui,"PingFang SC","Microsoft YaHei",sans-serif;box-shadow:none}
.formula input{flex:none;width:72px;border-color:#d6ded8;background:#fff;font-weight:500;font-variant-numeric:tabular-nums;text-align:center}
.formula textarea{flex:1;min-width:0;resize:none;overflow:auto;background:transparent;text-align:left}
.formula textarea:hover{border-color:#dce3de;background:#fff}
.formula input:focus-visible,.formula textarea:focus-visible{border-color:#82ac93;box-shadow:0 0 0 2px rgba(33,115,70,.12);background:#fff}
.formula-symbol{display:flex;flex:none;align-items:center;justify-content:center;width:32px;height:18px;margin-left:10px;border-left:1px solid #dde3df;color:#7d8981;font:italic 15px Georgia,serif;user-select:none}
.sheet{position:relative;overscroll-behavior:contain;scrollbar-width:thin;scrollbar-color:#bfc8c2 #f7f8f7}
.grid th{background:#f3f3f3;color:#666;font:500 12px/1.3 system-ui,"PingFang SC","Microsoft YaHei",sans-serif;text-align:center;font-variant-numeric:tabular-nums}
.grid thead th{position:sticky;top:0;z-index:2;height:26px;padding:0 6px}
.grid .row-number{position:sticky;top:auto;left:0;z-index:3;width:40px;padding:0 6px}
.grid thead .grid-corner{left:0;z-index:4;cursor:default}
.grid-corner::after{position:absolute;right:5px;bottom:5px;width:0;height:0;border-left:7px solid transparent;border-bottom:7px solid #b8c2bb;content:""}
.grid thead th[data-c]:hover:not(.selected),.grid .row-number:hover:not(.selected){background:#e9eeeb;color:#46554b}
</style>"##;

const GRID_SELECTION_STYLE: &str = r##"<style>
:root{color-scheme:light}
.viewer,.grid{user-select:none}
.grid{--selection-green:#217346}
.grid td.selected{--selection-shade:rgba(0,0,0,.22);outline:none;box-shadow:inset 0 0 0 9999px var(--selection-shade)}
.grid td.selection-anchor{--selection-shade:transparent}
.grid.is-axis-selection td.selected{box-shadow:none}
.selection-outline{position:absolute;z-index:1;pointer-events:none;--selection-green:#217346}
.axis-selection-shade{position:absolute;inset:0;background-repeat:no-repeat}
/* 折叠边框的坐标落在线条中心，向外各半像素才能与原网格重合，而非并排叠粗。 */
.selection-outline::after{position:absolute;inset:-.5px;box-shadow:inset 0 0 0 1px var(--selection-green);content:""}
.grid th.selected{background:#a0d4b7;color:#185c37;font-weight:500}
.grid thead th.selected{border-bottom-color:var(--selection-green)}
.grid .row-number.selected{border-right-color:var(--selection-green)}
.formula,.formula input,.formula textarea{user-select:text}
.grid thead th,.grid tbody th.row-number{cursor:pointer}
</style>"##;

const SHEET_TABS_STYLE: &str = r##"<style>
.tabs{--sheet-bar:#f1f2f1;--sheet-text:#5f6361;--sheet-line:#d4d8d5;--sheet-hover:#e4e9e5;--sheet-active:#fff;--sheet-green:#217346;display:flex;align-items:flex-start;flex:none;gap:0;min-height:36px;padding:0 12px 4px;border-top:1px solid var(--sheet-line);background:var(--sheet-bar);overflow-x:auto;overflow-y:hidden;scrollbar-width:thin}
.tabs button{flex:none;min-width:72px;height:30px;padding:0 18px;border:1px solid transparent;border-top:0;border-radius:0 0 5px 5px;background:transparent;color:var(--sheet-text);font:inherit;font-size:13px;white-space:nowrap;cursor:pointer}
.tabs button:hover{background:var(--sheet-hover)}
.tabs button.active{border-color:var(--sheet-line);background:var(--sheet-active);color:var(--sheet-green);font-weight:600;box-shadow:inset 0 -2px var(--sheet-green)}
.tabs button:focus-visible{outline:2px solid var(--sheet-green);outline-offset:-4px}
@media (prefers-color-scheme: dark){.tabs{--sheet-bar:#1c211e;--sheet-text:#b9c3bc;--sheet-line:#39443c;--sheet-hover:#2b352e;--sheet-active:#27382e;--sheet-green:#75ce9b}}
</style>"##;

fn render_html_data(sheets: &[Sheet]) -> String {
    let initial = sheets.iter().position(|sheet| !sheet.hidden).unwrap_or(0);
    let mut workbook = String::from("{\"sheets\":[");
    for (si, sheet) in sheets.iter().enumerate() {
        if si > 0 {
            workbook.push(',');
        }
        workbook.push_str(&format!(
            "{{\"name\":\"{}\",\"hidden\":{},\"rows\":{},\"cols\":{},\"widths\":{{",
            json_escape(&sheet.name),
            sheet.hidden,
            sheet.max_row,
            sheet.max_col
        ));
        for (i, (col, width)) in sheet.col_widths.iter().enumerate() {
            if i > 0 {
                workbook.push(',');
            }
            workbook.push_str(&format!("\"{col}\":\"{}\"", json_escape(width)));
        }
        workbook.push_str("},\"heights\":{");
        for (i, (row, height)) in sheet.row_heights.iter().enumerate() {
            if i > 0 {
                workbook.push(',');
            }
            workbook.push_str(&format!("\"{row}\":\"{}\"", json_escape(height)));
        }
        workbook.push_str("},\"hiddenRows\":[");
        for (i, row) in sheet.hidden_rows.keys().enumerate() {
            if i > 0 {
                workbook.push(',');
            }
            workbook.push_str(&row.to_string());
        }
        workbook.push_str("],\"hiddenCols\":[");
        for (i, col) in sheet.hidden_cols.keys().enumerate() {
            if i > 0 {
                workbook.push(',');
            }
            workbook.push_str(&col.to_string());
        }
        workbook.push_str("],\"merges\":[");
        for (i, (r, c, rs, cs)) in sheet.merges.iter().enumerate() {
            if i > 0 {
                workbook.push(',');
            }
            workbook.push_str(&format!("[{r},{c},{rs},{cs}]"));
        }
        workbook.push_str("],\"cells\":[");
        for (i, ((row, col), cell)) in sheet.cells.iter().enumerate() {
            if i > 0 {
                workbook.push(',');
            }
            let rich = cell
                .html
                .as_ref()
                .map(|value| format!("\"{}\"", json_escape(value)))
                .unwrap_or_else(|| "null".into());
            let link = sheet
                .hyperlinks
                .get(&(*row, *col))
                .map(|value| format!("\"{}\"", json_escape(value)))
                .unwrap_or_else(|| "null".into());
            let mut style = cell.style_css.clone();
            if !style.contains("white-space:pre-wrap")
                && cell_clips_overflow_into_neighbor(sheet, *row, *col)
            {
                style.push_str("overflow:hidden;");
            }
            workbook.push_str(&format!(
                "{{\"r\":{row},\"c\":{col},\"v\":\"{}\",\"h\":{rich},\"s\":\"{}\",\"l\":{link}}}",
                json_escape(&cell.value),
                json_escape(&style)
            ));
        }
        workbook.push_str("]}");
    }
    workbook.push_str("]}");
    let template = r##"<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>html,body{margin:0;width:100%;height:100%;overflow:hidden;font:14px system-ui;color:#202532}*{box-sizing:border-box}.app{height:100vh;display:flex;flex-direction:column}.topbar{flex:none;border-bottom:1px solid #e4e7ef;padding:8px 12px}.topbar{display:flex;justify-content:flex-end;gap:8px}.viewer{flex:1;min-height:0}.sheet{display:none;height:100%;overflow:auto}.sheet.active{display:block}.grid{border-collapse:collapse;table-layout:fixed;width:max-content}.grid th,.grid td{border:1px solid #dedede;padding:6px 8px;white-space:nowrap;vertical-align:middle}.grid td.selected{background:#dfe5ff;outline:1px solid #635bff}</style></head><body><main class="app"><div class="formula"><input id="address" readonly aria-label="当前单元格"><span class="formula-symbol" aria-hidden="true">ƒx</span><textarea id="value" rows="1" readonly aria-label="单元格内容"></textarea></div><section id="viewer" class="viewer"></section><nav id="tabs" class="tabs"></nav></main><script>const workbook={workbook};const initial={initial};const viewer=document.getElementById('viewer'),tabs=document.getElementById('tabs'),address=document.getElementById('address'),value=document.getElementById('value');const esc=s=>s.replace(/[&<>"']/g,m=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[m]));const colLabel=n=>{let s='';while(n){n--;s=String.fromCharCode(65+n%26)+s;n=Math.floor(n/26)}return s};let selected=null;function render(){workbook.sheets.forEach((sheet,si)=>{const section=document.createElement('section');section.className='sheet'+(si===initial?' active':'');section.dataset.cols=sheet.cols;section.dataset.rows=sheet.rows;const table=document.createElement('table');table.className='grid';const colgroup=document.createElement('colgroup');let corner=document.createElement('col');corner.style.width='40px';colgroup.appendChild(corner);let totalWidth=40;for(let c=1;c<=sheet.cols;c++){if(sheet.hiddenCols.includes(c))continue;const col=document.createElement('col');const w=sheet.widths[c]?Math.ceil(+sheet.widths[c]*7+5):64;totalWidth+=w;col.style.width=w+'px';colgroup.appendChild(col)}table.style.width=totalWidth+'px';table.appendChild(colgroup);const thead=document.createElement('thead'),trh=document.createElement('tr'),cornerHead=document.createElement('th');cornerHead.className='grid-corner';trh.appendChild(cornerHead);for(let c=1;c<=sheet.cols;c++){if(sheet.hiddenCols.includes(c))continue;const th=document.createElement('th');th.dataset.c=c;th.textContent=colLabel(c);trh.appendChild(th)}thead.appendChild(trh);table.appendChild(thead);const body=document.createElement('tbody');const cells=new Map(sheet.cells.map(c=>[c.r+':'+c.c,c]));for(let r=1;r<=sheet.rows;r++){if(sheet.hiddenRows.includes(r))continue;const tr=document.createElement('tr');if(sheet.heights[r])tr.style.height=sheet.heights[r]+'px';const rn=document.createElement('th');rn.className='row-number';rn.textContent=r;tr.appendChild(rn);for(let c=1;c<=sheet.cols;c++){if(sheet.hiddenCols.includes(c))continue;const td=document.createElement('td');td.dataset.r=r;td.dataset.c=c;const cell=cells.get(r+':'+c);if(cell){td.style.cssText=cell.s;if(cell.h)td.innerHTML=cell.h;else td.textContent=cell.v;if(cell.l){const a=document.createElement('a');a.href=cell.l;a.textContent=td.textContent;td.replaceChildren(a)}}tr.appendChild(td)}body.appendChild(tr)}table.appendChild(body);section.appendChild(table);viewer.appendChild(section);const tab=document.createElement('button');tab.textContent=sheet.name;tab.className=si===initial?'active':'';tab.onclick=()=>activate(si);tabs.appendChild(tab)});};function activate(i){document.querySelectorAll('.sheet').forEach((s,n)=>s.classList.toggle('active',n===i));tabs.querySelectorAll('button').forEach((b,n)=>b.classList.toggle('active',n===i));selected=null}function selectCell(td){document.querySelectorAll('td.selected').forEach(c=>c.classList.remove('selected'));td.classList.add('selected');selected={r:+td.dataset.r,c:+td.dataset.c,td};address.value=colLabel(selected.c)+selected.r;value.value=td.innerText}document.addEventListener('keydown',e=>{if((e.ctrlKey||e.metaKey)&&e.key==='c'&&selected){e.preventDefault();navigator.clipboard.writeText(value.value)}if(selected&&['ArrowUp','ArrowDown','ArrowLeft','ArrowRight'].includes(e.key)){e.preventDefault();let r=selected.r+(e.key==='ArrowDown'?1:e.key==='ArrowUp'?-1:0),c=selected.c+(e.key==='ArrowRight'?1:e.key==='ArrowLeft'?-1:0);const td=document.querySelector('.sheet.active td[data-r="'+r+'"][data-c="'+c+'"]');if(td)selectCell(td)}});render();</script></body></html>"##;
    let mut output = template
        .replace("{workbook}", &workbook)
        .replace("{initial}", &initial.to_string());
    output.push_str(r##"<script>(function(){workbook.sheets.forEach(function(data,index){const sheet=document.querySelectorAll('.sheet')[index];if(!sheet)return;data.merges.forEach(function(m){const r=m[0],c=m[1],rs=m[2],cs=m[3],a=sheet.querySelector('td[data-r="'+r+'"][data-c="'+c+'"]');if(!a)return;a.rowSpan=rs;a.colSpan=cs;for(let y=r;y<r+rs;y++)for(let x=c;x<c+cs;x++)if(y!==r||x!==c){const covered=sheet.querySelector('td[data-r="'+y+'"][data-c="'+x+'"]');if(covered)covered.style.display='none'}})})})();</script>"##);
    output.push_str(r##"<style>:root{color-scheme:light}.grid td{color:#202532}.grid td.selected{background:#dfe5ff!important;outline:2px solid #635bff;outline-offset:-2px}</style><script>(function(){const viewer=document.getElementById('viewer'),address=document.getElementById('address'),value=document.getElementById('value'),search=document.getElementById('search');let anchor=null,focus=null,dragging=false;const active=()=>document.querySelector('.sheet.active');const cell=(r,c)=>active()?.querySelector('td[data-r="'+r+'"][data-c="'+c+'"]');const label=n=>{let s='';while(n){n--;s=String.fromCharCode(65+n%26)+s;n=Math.floor(n/26)}return s};const paint=()=>{const sheet=active();if(!sheet||!anchor||!focus)return;const r1=Math.min(anchor.r,focus.r),r2=Math.max(anchor.r,focus.r),c1=Math.min(anchor.c,focus.c),c2=Math.max(anchor.c,focus.c);sheet.querySelectorAll('td[data-r]').forEach(td=>td.classList.toggle('selected',+td.dataset.r>=r1&&+td.dataset.r<=r2&&+td.dataset.c>=c1&&+td.dataset.c<=c2))};const select=(td,extend)=>{const p={r:+td.dataset.r,c:+td.dataset.c};if(!extend)anchor=p;focus=p;address.value=label(p.c)+p.r;value.value=td.innerText;paint()};const move=key=>{if(!focus)return;let r=focus.r,c=focus.c;if(key==='ArrowUp')r--;if(key==='ArrowDown'||key==='Enter')r++;if(key==='ArrowLeft')c--;if(key==='ArrowRight')c++;if(key==='Home')c=1;if(key==='End')c=+active().dataset.cols;const td=cell(r,c);if(td){select(td,event.shiftKey);td.scrollIntoView({block:'nearest',inline:'nearest'})}};viewer.addEventListener('mousedown',e=>{const td=e.target.closest('td[data-r]');if(td){dragging=true;select(td,e.shiftKey);e.preventDefault()}});viewer.addEventListener('mouseover',e=>{const td=e.target.closest('td[data-r]');if(td&&dragging)select(td,true)});document.addEventListener('mouseup',()=>dragging=false);document.addEventListener('keydown',e=>{if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='c'&&anchor&&focus){e.preventDefault();const rows=[];for(let r=Math.min(anchor.r,focus.r);r<=Math.max(anchor.r,focus.r);r++){const row=[];for(let c=Math.min(anchor.c,focus.c);c<=Math.max(anchor.c,focus.c);c++)row.push(cell(r,c)?.innerText||'');rows.push(row.join('\t'))}navigator.clipboard?.writeText(rows.join('\n'));return}if(['ArrowUp','ArrowDown','ArrowLeft','ArrowRight','Home','End','Enter'].includes(e.key)&&focus&&document.activeElement!==search&&document.activeElement!==value){e.preventDefault();move(e.key)}})})();</script>"##);
    output.push_str(r##"<style>:root{color-scheme:light}.viewer,.grid{user-select:none}.formula,.formula input,.formula textarea{user-select:text}.grid thead th,.grid tbody th.row-number{cursor:pointer}</style><script>(function(){const viewer=document.getElementById('viewer'),address=document.getElementById('address'),value=document.getElementById('value'),search=document.getElementById('search');let anchor=null,focus=null,activeCell=null,selectionBounds=null,axisSelection=null,drag=false,headerDrag=null,mouseX=0,mouseY=0,scrollFrame=0;const sheet=()=>document.querySelector('.sheet.active'),get=(r,c)=>sheet()?.querySelector('td[data-r="'+r+'"][data-c="'+c+'"]'),label=n=>{let s='';while(n){n--;s=String.fromCharCode(65+n%26)+s;n=Math.floor(n/26)}return s};function paintSelectionEdges(kind,axisRange=null){
  const view=sheet();if(!view)return;
  const cells=[...view.querySelectorAll('td[data-r]')];
  const visible=cells.filter(td=>td.style.display!=='none');
  let chosen=visible.filter(td=>td.classList.contains('selected'));
  const boundsOf=list=>list.reduce((b,td)=>({r1:Math.min(b.r1,+td.dataset.r),r2:Math.max(b.r2,+td.dataset.r+td.rowSpan-1),c1:Math.min(b.c1,+td.dataset.c),c2:Math.max(b.c2,+td.dataset.c+td.colSpan-1)}),{r1:Infinity,r2:-Infinity,c1:Infinity,c2:-Infinity});
  let bounds=boundsOf(chosen),expanded=true;
  const axis=kind==='row'||kind==='col';
  if(axis){
    // 标题选择严格按行列坐标裁切，合并格只参与显示，不扩大逻辑范围或复制范围。
    bounds={r1:kind==='row'?axisRange.lo:1,r2:kind==='row'?axisRange.hi:+view.dataset.rows,c1:kind==='col'?axisRange.lo:1,c2:kind==='col'?axisRange.hi:+view.dataset.cols};
    chosen=visible.filter(td=>+td.dataset.r<=bounds.r2&&+td.dataset.r+td.rowSpan-1>=bounds.r1&&+td.dataset.c<=bounds.c2&&+td.dataset.c+td.colSpan-1>=bounds.c1);
  }
  // 普通框选才按合并格扩展为完整矩形。
  while(!axis&&chosen.length&&expanded){
    chosen=visible.filter(td=>+td.dataset.r<=bounds.r2&&+td.dataset.r+td.rowSpan-1>=bounds.r1&&+td.dataset.c<=bounds.c2&&+td.dataset.c+td.colSpan-1>=bounds.c1);
    const next=boundsOf(chosen);expanded=next.r1!==bounds.r1||next.r2!==bounds.r2||next.c1!==bounds.c1||next.c2!==bounds.c2;bounds=next;
  }
  selectionBounds=chosen.length?bounds:null;axisSelection=axis?kind:null;
  view.querySelector('.grid').classList.toggle('is-axis-selection',axis);
  const {r1,r2,c1,c2}=bounds,chosenSet=new Set(chosen);
  if(!chosenSet.has(activeCell))activeCell=chosen[0]||null;
  cells.forEach(td=>{
    const on=chosenSet.has(td),r=+td.dataset.r,c=+td.dataset.c;
    td.classList.toggle('selected',on);
    td.classList.toggle('selection-anchor',on&&td===activeCell);
    td.classList.toggle('selection-top',!axis&&on&&r===r1);
    td.classList.toggle('selection-bottom',!axis&&on&&r+td.rowSpan-1===r2);
    td.classList.toggle('selection-left',!axis&&on&&c===c1);
    td.classList.toggle('selection-right',!axis&&on&&c+td.colSpan-1===c2);
  });
  view.querySelectorAll('.row-number').forEach(th=>th.classList.toggle('selected',kind!=='col'&&+th.textContent>=r1&&+th.textContent<=r2));
  view.querySelectorAll('thead th').forEach(th=>th.classList.toggle('selected',kind!=='row'&&+th.dataset.c>=c1&&+th.dataset.c<=c2));
  drawSelectionOverlay(view,selectionBounds,axis);
}
function drawSelectionOverlay(view,bounds,axis){
  let overlay=view.querySelector('.selection-outline');
  if(!bounds){overlay?.remove();return}
  const columns=[...view.querySelectorAll('thead th[data-c]')].filter(th=>+th.dataset.c>=bounds.c1&&+th.dataset.c<=bounds.c2);
  const rows=[...view.querySelectorAll('.row-number')].filter(th=>+th.textContent>=bounds.r1&&+th.textContent<=bounds.r2);
  if(!columns.length||!rows.length){overlay?.remove();return}
  if(!overlay){overlay=document.createElement('div');overlay.className='selection-outline';overlay.setAttribute('aria-hidden','true');const shade=document.createElement('div');shade.className='axis-selection-shade';overlay.appendChild(shade);view.appendChild(overlay)}
  const origin=view.getBoundingClientRect(),left=columns[0].getBoundingClientRect().left,right=columns[columns.length-1].getBoundingClientRect().right,top=rows[0].getBoundingClientRect().top,bottom=rows[rows.length-1].getBoundingClientRect().bottom;
  const width=right-left,height=bottom-top;
  Object.assign(overlay.style,{left:(left-origin.left+view.scrollLeft-view.clientLeft)+'px',top:(top-origin.top+view.scrollTop-view.clientTop)+'px',width:width+'px',height:height+'px'});
  overlay.classList.toggle('axis-selection',axis);
  const shade=overlay.firstElementChild;shade.style.display=axis?'':'none';
  if(!axis)return;
  // 四块背景留出活动格，合并格的留白也裁切在指定行列内；边框统一由覆盖层绘制为 1px。
  const active=activeCell.getBoundingClientRect(),x1=Math.max(0,Math.min(width,active.left-left)),x2=Math.max(0,Math.min(width,active.right-left)),y1=Math.max(0,Math.min(height,active.top-top)),y2=Math.max(0,Math.min(height,active.bottom-top));
  const fill='linear-gradient(rgba(0,0,0,.22),rgba(0,0,0,.22))';
  shade.style.backgroundImage=[fill,fill,fill,fill].join(',');
  shade.style.backgroundPosition=`0px 0px,0px ${y2}px,0px ${y1}px,${x2}px ${y1}px`;
  shade.style.backgroundSize=`${width}px ${y1}px,${width}px ${height-y2}px,${x1}px ${y2-y1}px,${width-x2}px ${y2-y1}px`;
}
const selectionResizeObserver=new ResizeObserver(()=>{if(selectionBounds)drawSelectionOverlay(sheet(),selectionBounds,!!axisSelection)});
document.querySelectorAll('.grid').forEach(table=>selectionResizeObserver.observe(table));
function paint(){if(!anchor||!focus)return;const r1=Math.min(anchor.r,focus.r),r2=Math.max(anchor.r,focus.r),c1=Math.min(anchor.c,focus.c),c2=Math.max(anchor.c,focus.c);sheet()?.querySelectorAll('td[data-r]').forEach(td=>td.classList.toggle('selected',+td.dataset.r+td.rowSpan-1>=r1&&+td.dataset.r<=r2&&+td.dataset.c+td.colSpan-1>=c1&&+td.dataset.c<=c2));paintSelectionEdges('cells')}function choose(td,extend){const p={r:+td.dataset.r,c:+td.dataset.c};if(!extend||!anchor){anchor=p;activeCell=td}focus=p;address.value=label(p.c)+p.r;value.value=td.innerText;paint()}function dragHeaderSelection(kind,start,end){const lo=Math.min(start,end),hi=Math.max(start,end);if(kind==='row'){sheet().querySelectorAll('td[data-r]').forEach(td=>td.classList.toggle('selected',+td.dataset.r+td.rowSpan-1>=lo&&+td.dataset.r<=hi));sheet().querySelectorAll('.row-number').forEach(th=>th.classList.toggle('selected',+th.textContent>=lo&&+th.textContent<=hi))}else{sheet().querySelectorAll('td[data-c]').forEach(td=>td.classList.toggle('selected',+td.dataset.c+td.colSpan-1>=lo&&+td.dataset.c<=hi));sheet().querySelectorAll('thead th').forEach(th=>th.classList.toggle('selected',+th.dataset.c>=lo&&+th.dataset.c<=hi))}const chosen=[...sheet().querySelectorAll('td.selected')].filter(td=>td.style.display!=='none');if(chosen.length){paintSelectionEdges(kind,{lo,hi});anchor=focus={r:Math.max(selectionBounds.r1,Math.min(selectionBounds.r2,+activeCell.dataset.r)),c:Math.max(selectionBounds.c1,Math.min(selectionBounds.c2,+activeCell.dataset.c))};address.value=kind==='col'?label(lo)+':'+label(hi):lo+':'+hi;value.value=activeCell.innerText}}function autoScroll(){if(!drag){scrollFrame=0;return}const view=sheet();if(!view){scrollFrame=0;return}const rect=view.getBoundingClientRect(),edge=48,maxSpeed=32;let dx=0,dy=0;if(mouseX<rect.left+edge)dx=-Math.ceil((rect.left+edge-mouseX)/edge*maxSpeed);else if(mouseX>rect.right-edge)dx=Math.ceil((mouseX-(rect.right-edge))/edge*maxSpeed);if(mouseY<rect.top+edge)dy=-Math.ceil((rect.top+edge-mouseY)/edge*maxSpeed);else if(mouseY>rect.bottom-edge)dy=Math.ceil((mouseY-(rect.bottom-edge))/edge*maxSpeed);if(dx||dy){view.scrollBy(dx,dy);const td=document.elementFromPoint(mouseX,mouseY)?.closest('td[data-r]');if(td)choose(td,true)}scrollFrame=requestAnimationFrame(autoScroll)}function copy(text){if(navigator.clipboard?.writeText){navigator.clipboard.writeText(text).catch(()=>fallback(text))}else fallback(text)}function fallback(text){const ta=document.createElement('textarea');ta.value=text;ta.style.cssText='position:fixed;left:-9999px;top:0';document.body.appendChild(ta);ta.focus();ta.select();try{document.execCommand('copy')}finally{ta.remove()}}document.getElementById('tabs').addEventListener('click',()=>{anchor=focus=activeCell=selectionBounds=axisSelection=null;document.querySelectorAll('.selection-outline').forEach(el=>el.remove());document.querySelectorAll('.is-axis-selection').forEach(el=>el.classList.remove('is-axis-selection'));document.querySelectorAll('.grid .selected').forEach(cell=>cell.classList.remove('selected','selection-anchor','selection-top','selection-bottom','selection-left','selection-right'));address.value='';value.value=''});function copyRange(){if(!selectionBounds)return;const rows=[];for(let r=selectionBounds.r1;r<=selectionBounds.r2;r++){const row=[];for(let c=selectionBounds.c1;c<=selectionBounds.c2;c++)row.push(get(r,c)?.innerText||'');rows.push(row.join('\t'))}copy(rows.join('\n'))}document.addEventListener('mousedown',e=>{if(e.button===2){e.preventDefault();e.stopImmediatePropagation();return}const row=e.target.closest('.row-number'),head=e.target.closest('thead th');if(row||head?.dataset.c){headerDrag=row?{kind:'row',start:+row.textContent,end:+row.textContent}:{kind:'col',start:+head.dataset.c,end:+head.dataset.c};dragHeaderSelection(headerDrag.kind,headerDrag.start,headerDrag.end);e.preventDefault();e.stopImmediatePropagation()}},true);document.addEventListener('mouseover',e=>{if(headerDrag){const row=e.target.closest('.row-number'),head=e.target.closest('thead th');const end=headerDrag.kind==='row'?(row&&+row.textContent):(head&&+head.dataset.c);if(end){headerDrag.end=end;dragHeaderSelection(headerDrag.kind,headerDrag.start,end)}}},true);document.addEventListener('contextmenu',e=>{if(e.target.closest('.grid')){e.preventDefault();e.stopImmediatePropagation()}},true);document.addEventListener('keydown',e=>{if((e.target===value||e.target===address)&&(e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='c'){e.stopImmediatePropagation();return}},true);viewer.addEventListener('mousedown',e=>{const td=e.target.closest('td[data-r]');if(td){drag=true;mouseX=e.clientX;mouseY=e.clientY;choose(td,e.shiftKey);if(!scrollFrame)scrollFrame=requestAnimationFrame(autoScroll);e.preventDefault()}});viewer.addEventListener('mouseover',e=>{if(drag){mouseX=e.clientX;mouseY=e.clientY;const td=e.target.closest('td[data-r]');if(td)choose(td,true)}});document.addEventListener('mousemove',e=>{if(drag){mouseX=e.clientX;mouseY=e.clientY;if(!scrollFrame)scrollFrame=requestAnimationFrame(autoScroll)}});document.addEventListener('mouseup',()=>{drag=false;headerDrag=null;if(scrollFrame){cancelAnimationFrame(scrollFrame);scrollFrame=0}});document.addEventListener('keydown',e=>{if(e.target===value||e.target===address)return;if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='c'&&anchor&&focus){e.preventDefault();e.stopImmediatePropagation();copyRange();return}if(!focus||!['ArrowUp','ArrowDown','ArrowLeft','ArrowRight','Home','End','Enter'].includes(e.key)||e.target===search)return;e.preventDefault();e.stopImmediatePropagation();let r=focus.r,c=focus.c;if(e.key==='ArrowUp')r--;if(e.key==='ArrowDown'||e.key==='Enter')r++;if(e.key==='ArrowLeft')c--;if(e.key==='ArrowRight')c++;if(e.key==='Home')c=1;if(e.key==='End')c=+sheet().dataset.cols;const td=get(r,c);if(td){choose(td,e.shiftKey);td.scrollIntoView({block:'nearest',inline:'nearest'})}},true)})();</script>"##);
    sanitize_generated_page(&mut output);
    output.push_str(WORKBOOK_CHROME_STYLE);
    output.push_str(GRID_SELECTION_STYLE);
    output.push_str(SHEET_TABS_STYLE);
    output.push_str(DARK_MODE_STYLE);
    output
}

fn sanitize_generated_page(html: &mut String) {
    // 先移除旧监听器：若先改写它的 CSS，标记会失配，鼠标拖选会同时触发两套状态。
    let legacy_marker = "<style>:root{color-scheme:light}.grid td{color:#202532}.grid td.selected{background:#dfe5ff!important";
    if let Some(start) = html.find(legacy_marker) {
        if let Some(script_end) = html[start..].find("</script>") {
            let end = start + script_end + "</script>".len();
            html.replace_range(start..end, "");
        }
    }
    *html = html.replace(
        ".grid td.selected{background:#dfe5ff;outline:1px solid #635bff}",
        "",
    );
}

fn render_html_legacy(sheets: &[Sheet]) -> String {
    let initial = sheets.iter().position(|sheet| !sheet.hidden).unwrap_or(0);
    let mut html = String::from(
        "<!doctype html><html><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\"><style>:root{--bg:#f5f6fa;--panel:#fff;--line:#e4e7ef;--text:#202532;--muted:#737b8c;--accent:#635bff;--accent-soft:#eeedff;--header:#f8f9fc}*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--text);font:14px/1.45 system-ui,-apple-system,BlinkMacSystemFont,\"Segoe UI\",sans-serif}.app{min-height:100vh;padding:24px}.topbar,.viewer,.tabs{max-width:1400px;margin:auto;background:var(--panel);border:1px solid var(--line);box-shadow:0 12px 32px rgba(35,42,66,.06)}.topbar{padding:20px 24px;border-radius:16px 16px 0 0;display:flex;gap:20px;align-items:center;justify-content:space-between}.title{font-size:18px;font-weight:700}.meta{color:var(--muted);font-size:12px;margin-top:3px}.tools{display:flex;gap:8px;align-items:center}.search{width:240px;border:1px solid var(--line);border-radius:9px;padding:9px 12px;font:inherit;outline:none}.search:focus{border-color:var(--accent);box-shadow:0 0 0 3px var(--accent-soft)}button{border:1px solid var(--line);background:#fff;color:var(--text);border-radius:8px;padding:8px 11px;font:inherit;cursor:pointer}button:hover,button:focus-visible{border-color:var(--accent);color:var(--accent)}.viewer{border-top:0;padding:0 14px 14px}.sheet{display:none}.sheet.active{display:block}.sheet-head{display:flex;align-items:center;justify-content:space-between;padding:14px 4px 10px}.sheet-name{font-size:15px;font-weight:650}.viewport{height:min(68vh,720px);overflow:auto;border:1px solid var(--line);border-radius:10px;background:#fff}.grid{border-collapse:separate;border-spacing:0;min-width:100%}.grid th,.grid td{border-right:1px solid var(--line);border-bottom:1px solid var(--line);padding:7px 10px;white-space:pre-wrap;vertical-align:middle}.grid thead th{position:sticky;top:0;z-index:3;background:var(--header);color:var(--muted);font-size:11px;font-weight:700;text-align:center}.grid .corner{left:0;z-index:5;width:48px;min-width:48px}.grid .row-number{position:sticky;left:0;z-index:2;width:48px;min-width:48px;background:var(--header);color:var(--muted);font-size:11px;text-align:center;font-weight:600}.grid thead .corner{position:sticky}.grid td{min-width:72px}.grid td.match{background:#fff2bd}.grid td.current-match{outline:2px solid var(--accent);outline-offset:-2px;background:#e8e6ff}.tabs{border-top:0;border-radius:0 0 16px 16px;padding:10px 14px;display:flex;gap:6px;overflow:auto}.tab{white-space:nowrap}.tab[aria-selected=\"true\"]{background:var(--accent);border-color:var(--accent);color:#fff}.tab.hidden-sheet:after{content:\" · hidden\";font-size:11px;opacity:.7}.empty{padding:48px;text-align:center;color:var(--muted)}.backtop{margin-left:auto}@media(max-width:700px){.app{padding:10px}.topbar{padding:16px;align-items:flex-start;flex-direction:column}.tools{width:100%;flex-wrap:wrap}.search{flex:1;min-width:160px}.viewport{height:65vh}}
        </style></head><body><main class=\"app\"><header class=\"topbar\"><div><div class=\"meta\">".to_owned(),
    );
    html.push_str("<div class=\"tools\"><input class=\"search\" aria-label=\"Search cells\" placeholder=\"Search cells…\"><button type=\"button\" data-prev aria-label=\"Previous result\">↑</button><button type=\"button\" data-next aria-label=\"Next result\">↓</button><span class=\"meta\" data-results>0 results</span></div></header><div class=\"formula-bar\"><input class=\"cell-address\" data-cell-address readonly value=\"\"><textarea class=\"cell-value\" data-cell-value readonly aria-label=\"Selected cell value\"></textarea></div><section class=\"viewer\">");
    html.push_str("<style>html,body{width:100%;height:100%;overflow:hidden}.app{height:100vh;min-height:0;padding:0;display:flex;flex-direction:column}.topbar,.viewer,.tabs{width:100%;max-width:none;margin:0;border:0;border-radius:0;box-shadow:none}.topbar{padding:12px 18px;border-bottom:1px solid var(--line)}.topbar>div:first-child,.sheet-head{display:none}.formula-bar{height:42px;display:flex;gap:8px;padding:6px 10px;border-bottom:1px solid var(--line);background:#fff}.cell-address{width:76px;border:1px solid var(--line);border-radius:4px;padding:5px 8px;font:13px monospace;color:var(--text);background:#fafbfe}.cell-value{flex:1;resize:none;overflow:auto;border:1px solid var(--line);border-radius:4px;padding:5px 8px;font:13px system-ui,sans-serif;color:var(--text);background:#fff}.viewer{flex:1;min-height:0;padding:0}.sheet{height:100%}.sheet.active{display:flex;flex-direction:column}.sheet-head{padding:9px 18px}.viewport{height:auto;flex:1;min-height:0;border:0;border-top:1px solid var(--line);border-radius:0}.grid{width:max-content;min-width:0;table-layout:fixed}.grid th,.grid td{box-sizing:border-box}.grid td{user-select:none}.grid td.selected{background:#dfe5ff!important;box-shadow:inset 0 0 0 1px #7c83ff}.tabs{padding:7px 12px;border-top:1px solid var(--line)}@media(max-width:700px){.topbar{padding:10px 12px}.sheet-head{padding:7px 12px}}</style>");
    for (index, sheet) in sheets.iter().enumerate() {
        html.push_str(&format!("<section id=\"sheet-{index}\" class=\"sheet{}\" data-sheet-state=\"{}\" data-sheet-index=\"{index}\" data-rows=\"{}\" data-cols=\"{}\"><div class=\"viewport\"><table class=\"grid\"><colgroup><col style=\"width:48px;min-width:48px;max-width:48px\">", if index == initial { " active" } else { "" }, if sheet.hidden { "hidden" } else { "visible" }, sheet.max_row, sheet.max_col));
        for col in 1..=sheet.max_col {
            if !sheet.hidden_cols.contains_key(&col) {
                let width = sheet
                    .col_widths
                    .get(&col)
                    .map(|value| css_column_width(value))
                    .unwrap_or_else(|| "64px".to_owned());
                html.push_str(&format!(
                    "<col style=\"width:{width};min-width:{width};max-width:{width}\">"
                ));
            }
        }
        html.push_str("</colgroup><thead><tr><th class=\"corner\">#</th>");
        for col in 1..=sheet.max_col {
            if !sheet.hidden_cols.contains_key(&col) {
                html.push_str(&format!("<th>{}</th>", column_label(col)));
            }
        }
        html.push_str("</tr></thead><tbody>");
        for row in 1..=sheet.max_row {
            if sheet.hidden_rows.contains_key(&row) {
                continue;
            }
            html.push_str("<tr");
            if let Some(height) = sheet.row_heights.get(&row) {
                html.push_str(&format!(" style=\"height:{}\"", css_dimension(height)));
            }
            html.push_str(&format!("><th class=\"row-number\">{row}</th>"));
            for col in 1..=sheet.max_col {
                if sheet.hidden_cols.contains_key(&col) {
                    continue;
                }
                if is_covered_by_merge(sheet, row, col) {
                    continue;
                }
                if let Some(cell) = sheet.cells.get(&(row, col)) {
                    let (span_rows, span_cols) = merge_span(sheet, row, col).unwrap_or((1, 1));
                    let mut style = String::new();
                    style.push_str(&cell.style_css);
                    let mut content = cell.content();
                    if let Some(href) = sheet.hyperlinks.get(&(row, col)) {
                        content = format!("<a href=\"{}\">{content}</a>", escape(href));
                    }
                    html.push_str(&format!(
                        "<td data-cell-row=\"{row}\" data-cell-col=\"{col}\" onclick=\"selectCell(this,event)\"{}{}{}>{content}</td>",
                        span_attribute("colspan", span_cols),
                        span_attribute("rowspan", span_rows),
                        if style.is_empty() {
                            String::new()
                        } else {
                            format!(" style=\"{style}\"")
                        },
                    ));
                } else {
                    html.push_str(&format!(
                        "<td data-cell-row=\"{row}\" data-cell-col=\"{col}\" onclick=\"selectCell(this,event)\"></td>"
                    ));
                }
            }
            html.push_str("</tr>");
        }
        html.push_str("</tbody></table></div></section>");
    }
    html.push_str("</section><nav class=\"tabs\" role=\"tablist\">");
    for (index, sheet) in sheets.iter().enumerate() {
        html.push_str(&format!("<button class=\"tab{}{}\" role=\"tab\" aria-selected=\"{}\" aria-controls=\"sheet-{index}\" data-target=\"sheet-{index}\">{}</button>", if index == initial { " active" } else { "" }, if sheet.hidden { " hidden-sheet" } else { "" }, index == initial, escape(&sheet.name)));
    }
    html.push_str("</nav></main><script>const sheets=[...document.querySelectorAll('.sheet')],tabs=[...document.querySelectorAll('.tab')],search=document.querySelector('.search'),result=document.querySelector('[data-results]');let matches=[],current=0;function activate(i){sheets.forEach((s,n)=>s.classList.toggle('active',n===i));tabs.forEach((t,n)=>{t.classList.toggle('active',n===i);t.setAttribute('aria-selected',n===i)});find();}function find(){matches=[];const q=search.value.trim().toLowerCase(),sheet=document.querySelector('.sheet.active');sheet?.querySelectorAll('tbody td').forEach(c=>{c.classList.remove('match','current-match');if(q&&c.textContent.toLowerCase().includes(q)){c.classList.add('match');matches.push(c)}});current=matches.length?Math.min(current,matches.length-1):0;mark();}function mark(){matches.forEach(c=>c.classList.remove('current-match'));if(matches[current]){matches[current].classList.add('current-match');matches[current].scrollIntoView({block:'center',inline:'center'})}result.textContent=matches.length?(current+1)+' / '+matches.length+' results':'0 results';}tabs.forEach((t,i)=>t.addEventListener('click',()=>activate(i)));search.addEventListener('input',find);search.addEventListener('keydown',e=>{if(e.key==='Escape'){search.value='';find()}if(e.key==='Enter'&&matches.length){current=(current+(e.shiftKey?-1:1)+matches.length)%matches.length;mark()}});document.querySelector('[data-next]').onclick=()=>{if(matches.length){current=(current+1)%matches.length;mark()}};document.querySelector('[data-prev]').onclick=()=>{if(matches.length){current=(current-1+matches.length)%matches.length;mark()}};activate(");
    html.push_str(&initial.to_string());
    html.push_str(");const address=document.querySelector('[data-cell-address]'),valueBox=document.querySelector('[data-cell-value]');function column_label_js(n){let s='';while(n){n--;s=String.fromCharCode(65+n%26)+s;n=Math.floor(n/26)}return s}function updateCellBar(cell){if(!cell)return;address.value=column_label_js(+cell.dataset.cellCol)+cell.dataset.cellRow;valueBox.value=cell.innerText}document.addEventListener('mousedown',e=>{const cell=e.target.closest('td[data-cell-row]');if(cell)updateCellBar(cell)});");
    html.push_str("/*");
    html.push_str(");const selection={anchor:null,focus:null};function cells(sheet){return [...sheet.querySelectorAll('tbody td[data-cell-row]')]}function clearSelection(){cells(document.querySelector('.sheet.active')).forEach(c=>c.classList.remove('selected'));selection.anchor=null;selection.focus=null}function paintSelection(){const sheet=document.querySelector('.sheet.active');if(!sheet||!selection.anchor||!selection.focus)return;const r1=Math.min(selection.anchor.r,selection.focus.r),r2=Math.max(selection.anchor.r,selection.focus.r),c1=Math.min(selection.anchor.c,selection.focus.c),c2=Math.max(selection.anchor.c,selection.focus.c);cells(sheet).forEach(cell=>{const r=+cell.dataset.cellRow,c=+cell.dataset.cellCol;cell.classList.toggle('selected',r>=r1&&r<=r2&&c>=c1&&c<=c2)})}function selectedCells(){const sheet=document.querySelector('.sheet.active');if(!selection.anchor||!selection.focus)return [];const r1=Math.min(selection.anchor.r,selection.focus.r),r2=Math.max(selection.anchor.r,selection.focus.r),c1=Math.min(selection.anchor.c,selection.focus.c),c2=Math.max(selection.anchor.c,selection.focus.c),out=[];for(let r=r1;r<=r2;r++){const row=[];for(let c=c1;c<=c2;c++){const cell=sheet.querySelector('[data-cell-row=\"'+r+'\"][data-cell-col=\"'+c+'\"]');row.push(cell?cell.innerText:'')}out.push(row.join('\t'))}return out.join('\n')}document.addEventListener('mousedown',e=>{const cell=e.target.closest('td[data-cell-row]');if(!cell)return;const point={r:+cell.dataset.cellRow,c:+cell.dataset.cellCol};if(e.shiftKey&&selection.anchor)selection.focus=point;else{selection.anchor=point;selection.focus=point}paintSelection()});document.addEventListener('mouseover',e=>{const cell=e.target.closest('td[data-cell-row]');if(cell&&selection.anchor&&(e.buttons&1)){selection.focus={r:+cell.dataset.cellRow,c:+cell.dataset.cellCol};paintSelection()}});document.addEventListener('keydown',e=>{if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='c'&&selection.anchor){e.preventDefault();navigator.clipboard.writeText(selectedCells())}});tabs.forEach(t=>t.addEventListener('click',clearSelection));");
    html.push_str("*/<script>const selection={anchor:null,focus:null};const addressBox=document.querySelector('[data-cell-address]'),valueBox2=document.querySelector('[data-cell-value]');function selectedSheet(){return document.querySelector('.sheet.active')}function cellAt(r,c){return selectedSheet()?.querySelector('[data-cell-row=\"'+r+'\"][data-cell-col=\"'+c+'\"]')}function clearCellSelection(){selectedSheet()?.querySelectorAll('td.selected').forEach(c=>c.classList.remove('selected'));selection.anchor=null;selection.focus=null}function updateCellBar2(cell){addressBox.value=column_label_js(+cell.dataset.cellCol)+cell.dataset.cellRow;valueBox2.value=cell.innerText}function paintSelection2(){const sheet=selectedSheet();if(!sheet||!selection.anchor||!selection.focus)return;const r1=Math.min(selection.anchor.r,selection.focus.r),r2=Math.max(selection.anchor.r,selection.focus.r),c1=Math.min(selection.anchor.c,selection.focus.c),c2=Math.max(selection.anchor.c,selection.focus.c);sheet.querySelectorAll('td[data-cell-row]').forEach(cell=>{const r=+cell.dataset.cellRow,c=+cell.dataset.cellCol;cell.classList.toggle('selected',r>=r1&&r<=r2&&c>=c1&&c<=c2)})}function selectCell(cell,event){const point={r:+cell.dataset.cellRow,c:+cell.dataset.cellCol};if(event&&event.shiftKey&&selection.anchor)selection.focus=point;else{selection.anchor=point;selection.focus=point}updateCellBar2(cell);paintSelection2()}function moveSelection2(key,extend){if(!selection.focus)return;let r=selection.focus.r,c=selection.focus.c;if(key==='ArrowUp')r--;if(key==='ArrowDown'||key==='Enter')r++;if(key==='ArrowLeft')c--;if(key==='ArrowRight')c++;if(key==='Home')c=1;if(key==='End')c=+selectedSheet().dataset.cols;const cell=cellAt(r,c);if(!cell)return;selection.focus={r:r,c:c};if(!extend)selection.anchor={r:r,c:c};updateCellBar2(cell);paintSelection2();cell.scrollIntoView({block:'nearest',inline:'nearest'})}document.addEventListener('keydown',event=>{if((event.ctrlKey||event.metaKey)&&event.key.toLowerCase()==='c'&&selection.anchor){event.preventDefault();const rows=[];const r1=Math.min(selection.anchor.r,selection.focus.r),r2=Math.max(selection.anchor.r,selection.focus.r),c1=Math.min(selection.anchor.c,selection.focus.c),c2=Math.max(selection.anchor.c,selection.focus.c);for(let r=r1;r<=r2;r++){const row=[];for(let c=c1;c<=c2;c++)row.push(cellAt(r,c)?.innerText||'');rows.push(row.join('\t'))}navigator.clipboard.writeText(rows.join('\n'));return}if(['ArrowUp','ArrowDown','ArrowLeft','ArrowRight','Home','End','Enter'].includes(event.key)&&selection.focus&&document.activeElement!==search&&document.activeElement!==valueBox2){event.preventDefault();moveSelection2(event.key,event.shiftKey)}});tabs.forEach(tab=>tab.addEventListener('click',clearCellSelection));</script>");
    html.push_str("function moveSelection(key,extend){if(!selection.focus)return;let r=selection.focus.r,c=selection.focus.c;if(key==='ArrowUp')r--;if(key==='ArrowDown'||key==='Enter')r++;if(key==='ArrowLeft')c--;if(key==='ArrowRight')c++;if(key==='Home')c=1;if(key==='End')c=+document.querySelector('.sheet.active').dataset.cols;const target=document.querySelector('.sheet.active [data-cell-row=\\\"'+r+'\\\"][data-cell-col=\\\"'+c+'\\\"]');if(!target)return;selection.focus={r:r,c:c};if(!extend)selection.anchor={r:r,c:c};updateCellBar(target);paintSelection();target.scrollIntoView({block:'nearest',inline:'nearest'})}document.addEventListener('keydown',e=>{if(['ArrowUp','ArrowDown','ArrowLeft','ArrowRight','Home','End','Enter'].includes(e.key)&&selection.focus&&!e.ctrlKey&&!e.metaKey&&!e.altKey&&document.activeElement!==search&&document.activeElement!==valueBox){e.preventDefault();moveSelection(e.key,e.shiftKey)}});");
    html.push_str("</script></body></html>");
    html
}

fn column_label(mut column: usize) -> String {
    let mut label = String::new();
    while column > 0 {
        column -= 1;
        label.push((b'A' + (column % 26) as u8) as char);
        column /= 26;
    }
    label.chars().rev().collect()
}

/// XLSX 列宽使用“字符数”单位，不是 CSS 像素。按 Excel 常用 Calibri 11
/// 的近似值转换，避免把 `width="20"` 错当成 20px 导致列被挤成窄条。
fn css_column_width(value: &str) -> String {
    let width = value.trim().parse::<f64>().unwrap_or(8.43).max(0.0);
    let pixels = ((width * 7.0 + 5.0).ceil() as u32).max(18);
    format!("{pixels}px")
}

fn span_attribute(name: &str, span: usize) -> String {
    if span > 1 {
        format!(" {name}=\"{span}\"")
    } else {
        String::new()
    }
}

fn is_covered_by_merge(sheet: &Sheet, row: usize, col: usize) -> bool {
    sheet.merges.iter().any(|(mr, mc, rows, cols)| {
        row >= *mr && row < mr + rows && col >= *mc && col < mc + cols && (row, col) != (*mr, *mc)
    })
}

/// Excel 只在右侧相邻单元格被占用时，才把未换行的溢出文本裁在列边界；
/// 相邻为空时允许文字溢出显示。返回 true 表示应裁断。
fn cell_clips_overflow_into_neighbor(sheet: &Sheet, row: usize, col: usize) -> bool {
    let span = merge_span(sheet, row, col)
        .map(|(_, cols)| cols)
        .unwrap_or(1);
    let mut neighbor = col + span;
    while neighbor <= sheet.max_col && sheet.hidden_cols.contains_key(&neighbor) {
        neighbor += 1;
    }
    if neighbor > sheet.max_col {
        return false;
    }
    if is_covered_by_merge(sheet, row, neighbor) {
        return true;
    }
    sheet
        .cells
        .get(&(row, neighbor))
        .is_some_and(|cell| !cell.value.is_empty() || cell.html.is_some())
}

fn merge_span(sheet: &Sheet, row: usize, col: usize) -> Option<(usize, usize)> {
    sheet
        .merges
        .iter()
        .find(|(r, c, _, _)| *r == row && *c == col)
        .map(|(_, _, rows, cols)| (*rows, *cols))
}

fn add_merge(sheet: &mut Sheet, reference: &str) {
    let mut parts = reference.split(':');
    if let (Some(a), Some(b)) = (parts.next(), parts.next()) {
        let (r1, c1) = cell_reference(a);
        let (r2, c2) = cell_reference(b);
        sheet.max_row = sheet.max_row.max(r2);
        sheet.max_col = sheet.max_col.max(c2);
        sheet.merges.push((r1, c1, r2 - r1 + 1, c2 - c1 + 1));
    }
}

fn cell_reference(reference: &str) -> (usize, usize) {
    let split = reference
        .find(|c: char| c.is_ascii_digit())
        .unwrap_or(reference.len());
    let mut col = 0;
    for byte in reference[..split].bytes() {
        col = col * 26 + usize::from(byte.to_ascii_uppercase() - b'A' + 1);
    }
    (reference[split..].parse().unwrap_or(1), col.max(1))
}

fn normalize_target(base: &str, target: &str) -> String {
    let target = target.replace('\\', "/");
    if let Some(absolute) = target.strip_prefix('/') {
        return absolute.to_owned();
    }
    let mut parts: Vec<String> = base
        .rsplitn(2, '/')
        .nth(1)
        .unwrap_or("")
        .split('/')
        .filter(|segment| !segment.is_empty())
        .map(str::to_owned)
        .collect();
    for segment in target.split('/') {
        match segment {
            "" | "." => {}
            ".." => {
                parts.pop();
            }
            other => parts.push(other.to_owned()),
        }
    }
    parts.join("/")
}

fn css_value(value: &str) -> String {
    value
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || matches!(c, '#' | '.' | '%' | '-' | '_' | ' '))
        .collect()
}

/// 清洗字体名，同时保留中文和其他 Unicode 字符。
/// 字体名放在双引号中，禁止 CSS 控制字符和引号，避免破坏 style 声明。
fn css_font_family(value: &str) -> String {
    value
        .chars()
        .filter(|character| {
            !character.is_control() && !matches!(character, '"' | '\'' | ';' | '{' | '}' | '\\')
        })
        .collect::<String>()
        .trim()
        .to_owned()
}

/// 无单位的数值补 `px`，带单位的（如 `2.5cm`）原样保留。
fn css_dimension(value: &str) -> String {
    let sanitized = css_value(value);
    if sanitized.is_empty() {
        sanitized
    } else if sanitized.chars().all(|c| c.is_ascii_digit() || c == '.') {
        format!("{sanitized}px")
    } else {
        sanitized
    }
}

fn css_color(value: &str) -> String {
    let value = value.trim();
    if value.starts_with('#') {
        let value = css_value(value);
        normalize_argb_color(&value)
    } else if !value.is_empty() && value.chars().all(|c| c.is_ascii_hexdigit()) {
        normalize_argb_color(&format!("#{}", css_value(value)))
    } else if value.eq_ignore_ascii_case("transparent") {
        "transparent".to_owned()
    } else {
        css_value(value)
    }
}

/// Office Open XML 颜色通常是 AARRGGBB，CSS 使用 RRGGBB。
fn normalize_argb_color(value: &str) -> String {
    let Some(hex) = value.strip_prefix('#') else {
        return value.to_owned();
    };
    if hex.len() == 8 {
        format!("#{}", &hex[2..])
    } else {
        format!("#{hex}")
    }
}

fn theme_color(theme: &str) -> Option<&'static str> {
    match theme {
        // Office theme: dk1 is normally black, lt1 is normally white.
        "0" => Some("#FFFFFF"),
        "1" => Some("#000000"),
        "2" => Some("#44546A"),
        "3" => Some("#E7E6E6"),
        "4" => Some("#5B9BD5"),
        "5" => Some("#ED7D31"),
        "6" => Some("#A5A5A5"),
        "7" => Some("#FFC000"),
        "8" => Some("#4472C4"),
        "9" => Some("#70AD47"),
        _ => None,
    }
}

fn color_css_from_element(element: &BytesStart<'_>) -> Option<String> {
    let color = attr(element, b"rgb")
        .map(|value| css_color(&value))
        .or_else(|| {
            attr(element, b"theme").and_then(|theme| theme_color(&theme).map(str::to_owned))
        })?;
    let tint = attr(element, b"tint")
        .and_then(|value| value.parse::<f64>().ok())
        .unwrap_or(0.0);
    Some(apply_color_tint(&color, tint))
}

fn apply_color_tint(color: &str, tint: f64) -> String {
    let Some(hex) = color.strip_prefix('#') else {
        return color.to_owned();
    };
    if hex.len() != 6 || tint == 0.0 {
        return color.to_owned();
    }
    let channels = (0..3)
        .map(|index| u8::from_str_radix(&hex[index * 2..index * 2 + 2], 16).unwrap_or(0))
        .map(|channel| {
            let value = if tint > 0.0 {
                f64::from(channel) + (255.0 - f64::from(channel)) * tint
            } else {
                f64::from(channel) * (1.0 + tint)
            };
            value.round().clamp(0.0, 255.0) as u8
        })
        .collect::<Vec<_>>();
    format!("#{:02X}{:02X}{:02X}", channels[0], channels[1], channels[2])
}

/// XLSX 内置数字格式（numFmtId 0-49 常用项）。
fn builtin_num_format(id: &str) -> Option<&'static str> {
    Some(match id {
        "1" => "0",
        "2" => "0.00",
        "3" => "#,##0",
        "4" => "#,##0.00",
        "9" => "0%",
        "10" => "0.00%",
        "11" => "0.00E+00",
        "12" => "# ?/?",
        "13" => "# ??/??",
        "14" => "mm-dd-yy",
        "15" => "d-mmm-yy",
        "16" => "d-mmm",
        "17" => "mmm-yy",
        "18" => "h:mm AM/PM",
        "19" => "h:mm:ss AM/PM",
        "20" => "h:mm",
        "21" => "h:mm:ss",
        "22" => "m/d/yy h:mm",
        "37" => "#,##0 ;(#,##0)",
        "38" => "#,##0 ;[Red](#,##0)",
        "39" => "#,##0.00;(#,##0.00)",
        "40" => "#,##0.00;[Red](#,##0.00)",
        "45" => "mm:ss",
        "46" => "[h]:mm:ss",
        "47" => "mmss.0",
        "48" => "##0.0E+0",
        "49" => "@",
        _ => return None,
    })
}

/// General / 文本格式无需处理，原样输出。
fn is_general_format(code: &str) -> bool {
    let code = code.trim();
    code.is_empty() || code.eq_ignore_ascii_case("general") || code == "@"
}

/// 去掉格式代码里的引号文本与方括号段落，便于判断类别。
fn strip_literals(code: &str) -> String {
    let mut output = String::new();
    let mut in_quote = false;
    let mut in_bracket = false;
    for character in code.chars() {
        match character {
            '"' => in_quote = !in_quote,
            '[' if !in_quote => in_bracket = true,
            ']' if !in_quote => in_bracket = false,
            _ if in_quote || in_bracket => {}
            _ => output.push(character),
        }
    }
    output
}

/// 是否为日期/时间格式代码。
fn is_date_format(code: &str) -> bool {
    let lower = strip_literals(code).to_ascii_lowercase();
    let has = |needle: char| lower.contains(needle);
    has('y')
        || has('d')
        || (has('h') && lower.contains(':'))
        || (has('s') && lower.contains(':'))
        || (has('m') && lower.contains(':'))
}

/// 统计格式代码小数位（第一个点之后连续的 0/# 个数）。
fn format_decimals(code: &str) -> usize {
    let mut in_quote = false;
    let mut chars = code.chars().peekable();
    while let Some(character) = chars.next() {
        if character == '"' {
            in_quote = !in_quote;
            continue;
        }
        if in_quote {
            continue;
        }
        if character == '.' {
            let mut count = 0;
            while let Some(&next) = chars.peek() {
                if next == '0' || next == '#' {
                    count += 1;
                    chars.next();
                } else {
                    break;
                }
            }
            return count.min(10);
        }
    }
    0
}

/// 千分位分组。
fn group_thousands(text: &str) -> String {
    let (sign, rest) = match text.strip_prefix('-') {
        Some(rest) => ("-", rest),
        None => ("", text),
    };
    let (integer, fraction) = match rest.split_once('.') {
        Some((integer, fraction)) => (integer, Some(fraction)),
        None => (rest, None),
    };
    let mut grouped = String::new();
    for (index, character) in integer.chars().enumerate() {
        if index > 0 && (integer.len() - index) % 3 == 0 {
            grouped.push(',');
        }
        grouped.push(character);
    }
    match fraction {
        Some(fraction) => format!("{sign}{grouped}.{fraction}"),
        None => format!("{sign}{grouped}"),
    }
}

/// 从格式代码中提取货币符号（引号内或裸符号）。
fn currency_symbol(code: &str) -> String {
    let is_currency =
        |character: char| matches!(character, '$' | '\u{20ac}' | '\u{00a3}' | '\u{00a5}');
    let mut symbol = String::new();
    let mut in_quote = false;
    for character in code.chars() {
        if character == '"' {
            in_quote = !in_quote;
            continue;
        }
        if in_quote {
            if is_currency(character) {
                symbol.push(character);
            }
        } else if is_currency(character) {
            symbol.push(character);
        }
    }
    symbol
}

/// 应用数字格式：识别则返回格式化文本，无法识别返回 None（调用方原样输出）。
fn apply_number_format(raw: &str, code: &str) -> Option<String> {
    if is_general_format(code) || raw.is_empty() || raw.starts_with('#') {
        return None;
    }
    let stripped = strip_literals(code).to_ascii_lowercase();
    // 科学计数法与分数暂不支持。
    if stripped.contains('e') || code.contains('/') {
        return None;
    }
    if is_date_format(code) {
        return raw
            .parse::<f64>()
            .ok()
            .map(|serial| format_datetime(serial, code));
    }
    let value = raw.parse::<f64>().ok()?;
    let decimals = format_decimals(code);
    if code.contains('%') {
        let mut text = format!("{:.*}", decimals, value * 100.0);
        if code.contains(',') {
            text = group_thousands(&text);
        }
        return Some(format!("{text}%"));
    }
    let mut text = format!("{:.*}", decimals, value);
    if code.contains(',') {
        text = group_thousands(&text);
    }
    let currency = currency_symbol(code);
    if currency.is_empty() {
        Some(text)
    } else {
        Some(format!("{currency}{text}"))
    }
}

/// Excel 序列号 -> 日期/时间文本。
fn format_datetime(serial: f64, code: &str) -> String {
    let stripped = strip_literals(code).to_ascii_lowercase();
    let has_time = stripped.contains('h') || stripped.contains('s') || stripped.contains(':');
    let has_date =
        stripped.contains('y') || stripped.contains('d') || (stripped.contains('m') && !has_time);
    let total_seconds = (serial * 86_400.0).round() as i64;
    let days = total_seconds.div_euclid(86_400);
    let seconds = total_seconds.rem_euclid(86_400);
    let (year, month, day) = civil_from_days(days - 25_569);
    let hour = seconds / 3_600;
    let minute = (seconds % 3_600) / 60;
    let second = seconds % 60;
    let has_seconds = stripped.contains('s');
    let ampm = stripped.contains("am/pm") || stripped.contains("a/p");
    let (hour_display, suffix) = if ampm {
        let suffix = if hour < 12 { " AM" } else { " PM" };
        let hour12 = match hour % 12 {
            0 => 12,
            other => other,
        };
        (hour12, suffix)
    } else {
        (hour, "")
    };
    let date = if stripped.contains("mmm") && (1..=12).contains(&month) {
        format!("{year}-{}-{day}", MONTHS[(month - 1) as usize])
    } else {
        format!("{year}-{month}-{day}")
    };
    let time = if has_seconds {
        format!("{hour_display}:{minute:02}:{second:02}{suffix}")
    } else {
        format!("{hour_display}:{minute:02}{suffix}")
    };
    match (has_date, has_time) {
        (true, true) => format!("{date} {time}"),
        (true, false) => date,
        (false, true) => time,
        (false, false) => date,
    }
}

const MONTHS: [&str; 12] = [
    "Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
];

/// 儒略日 -> 公历（Howard Hinnant 算法）。
fn civil_from_days(days: i64) -> (i64, u32, u32) {
    let z = days + 719_468;
    let era = (if z >= 0 { z } else { z - 146_096 }) / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let year = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let month = (if mp < 10 { mp + 3 } else { mp - 9 }) as u32;
    (if month <= 2 { year + 1 } else { year }, month, day)
}

fn escape(value: &str) -> String {
    value
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&#39;")
}

fn json_escape(value: &str) -> String {
    let mut output = String::with_capacity(value.len());
    for character in value.chars() {
        match character {
            '"' => output.push_str("\\\""),
            '\\' => output.push_str("\\\\"),
            '\n' => output.push_str("\\n"),
            '\r' => output.push_str("\\r"),
            '\t' => output.push_str("\\t"),
            character if (character as u32) < 0x20 => {
                output.push_str(&format!("\\u{:04x}", character as u32));
            }
            character => output.push(character),
        }
    }
    output
}

fn local(name: &[u8]) -> &[u8] {
    name.rsplit(|byte| *byte == b':').next().unwrap_or(name)
}

fn attr(element: &BytesStart<'_>, name: &[u8]) -> Option<String> {
    element
        .attributes()
        .with_checks(false)
        .filter_map(Result::ok)
        .find(|attribute| local(attribute.key.as_ref()) == local(name))
        .and_then(|attribute| attribute.unescape_value().ok())
        .map(|value| value.into_owned())
}

fn invalid(message: impl Into<String>) -> ConvertError {
    ConvertError::InvalidInput(message.into())
}

fn warn(message: String, part: &str) -> Warning {
    Warning {
        severity: Severity::Warning,
        message,
        location: Some(WarningLocation {
            part: Some(part.into()),
            line: None,
            column: None,
        }),
    }
}

fn read_xml<F>(input: &[u8], mut callback: F) -> Result<(), ConvertError>
where
    F: FnMut(Event<'_>) -> Result<(), ConvertError>,
{
    if input.len() > crate::package::MAX_XML_BYTES {
        return Err(invalid("workbook XML exceeds the size limit"));
    }
    let mut reader = Reader::from_reader(input);
    let mut buffer = Vec::new();
    loop {
        let event = reader
            .read_event_into(&mut buffer)
            .map_err(|error| invalid(format!("invalid XML: {error}")))?;
        if matches!(event, Event::Eof) {
            return Ok(());
        }
        callback(event)?;
        buffer.clear();
    }
}

#[cfg(test)]
mod md_tests {
    use super::*;

    #[test]
    fn shared_string_entities_preserve_spaces_and_skip_phonetics() {
        let strings = parse_shared_strings(br#"<sst><si><r><t>A &amp; B</t></r><rPh><t>&amp;ignored</t></rPh><r><t>&#32;&#x43;&amp;lt;</t></r></si></sst>"#)
            .unwrap();
        let text: String = strings[0].runs.iter().map(|run| run.text.as_str()).collect();
        assert_eq!(text, "A & B C&lt;");
        assert!(parse_shared_strings(b"<sst><si><t>&unknown;</t></si></sst>").is_err());
    }

    #[test]
    fn extract_workbook_lists_sheets_and_cells() {
        let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../tests/documents/市平台2021-07-08告警处理结果.xlsx");
        // 精简的 vendored/打包环境可能不带文档 fixture，跳过即可。
        let Ok(bytes) = std::fs::read(&path) else {
            return;
        };
        let (model, _warnings) = extract_workbook(&bytes, Format::Xlsx).unwrap();
        assert!(!model.sheets.is_empty());
        assert!(model.sheets.iter().any(|s| !s.cells.is_empty()));
        assert!(model.sheets.iter().any(|s| s.visible));
        assert!(model.sheets.iter().any(|s| s.max_row > 0));
        assert!(model
            .sheets
            .iter()
            .flat_map(|s| s.cells.values())
            .any(|cell| !cell.text.is_empty()));
    }

    #[test]
    fn extract_workbook_rejects_unsupported_format() {
        let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../tests/documents/市平台2021-07-08告警处理结果.xlsx");
        // 精简的 vendored/打包环境可能不带文档 fixture，跳过即可。
        let Ok(bytes) = std::fs::read(&path) else {
            return;
        };
        let error = extract_workbook(&bytes, Format::Docx).unwrap_err();
        assert!(matches!(error, ConvertError::UnsupportedFormat { .. }));
    }

    #[test]
    fn css_markers_reads_bold_italic_and_strike() {
        let bold = css_markers("font-weight:bold;");
        assert!(bold.bold && !bold.italic && !bold.strike);

        let italic = css_markers("font-style:italic;");
        assert!(italic.italic && !italic.bold && !italic.strike);

        let strike = css_markers("text-decoration:line-through;");
        assert!(strike.strike && !strike.bold && !strike.italic);

        let none = css_markers("text-align:center;");
        assert!(!none.bold && !none.italic && !none.strike);
    }
}
