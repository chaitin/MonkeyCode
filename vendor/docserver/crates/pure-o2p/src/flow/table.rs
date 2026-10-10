//! 表格解析（样式）与排版渲染。

use super::*;

pub(crate) fn parse_docx_table(
    node: &Node<'_, '_>,
    package: &Package,
    relationships: &HashMap<String, String>,
    numbering: Option<&DocxNumbering>,
    styles: Option<&Document<'_>>,
    warnings: &mut Vec<Warning>,
) -> FlowTable {
    let table_properties = node.children().find(|child| local(child) == "tblPr");
    let cell_default_size = styles
        .and_then(|doc| find_style_size(doc, "Normal"))
        .unwrap_or(11.0);
    let table_mar = table_cell_margins(table_properties);
    let layout_table_mar = CellMargins {
        left: 0.0,
        right: 0.0,
        ..table_mar
    };
    let mut columns = node
        .children()
        .find(|child| local(child) == "tblGrid")
        .map(|grid| {
            grid.children()
                .filter(|child| local(child) == "gridCol")
                .filter_map(|column| {
                    attr(&column, "w")
                        .and_then(|value| value.parse().ok())
                        .map(twips)
                })
                .collect::<Vec<_>>()
        })
        .unwrap_or_default();
    let mut rows = Vec::new();
    for row_node in node.children().filter(|child| local(child) == "tr") {
        let row_properties = row_node.children().find(|child| local(child) == "trPr");
        let header = row_properties
            .is_some_and(|props| props.children().any(|child| local(&child) == "tblHeader"));
        let cant_split = row_properties
            .is_some_and(|props| props.children().any(|child| local(&child) == "cantSplit"));
        let (height, height_exact) = row_properties
            .and_then(|props| props.children().find(|child| local(child) == "trHeight"))
            .map(|height| {
                (
                    twips_attr(&height, "val"),
                    matches!(attr(&height, "hRule"), Some("exact")),
                )
            })
            .unwrap_or((None, false));
        let grid_before = row_properties
            .and_then(|props| props.children().find(|child| local(child) == "gridBefore"))
            .and_then(|value| attr(&value, "val").and_then(|value| value.parse().ok()))
            .unwrap_or(0);
        let grid_after = row_properties
            .and_then(|props| props.children().find(|child| local(child) == "gridAfter"))
            .and_then(|value| attr(&value, "val").and_then(|value| value.parse().ok()))
            .unwrap_or(0);
        let mut cells = Vec::new();
        for cell_node in row_node.children().filter(|child| local(child) == "tc") {
            let props = cell_node.children().find(|child| local(child) == "tcPr");
            let grid_span = props
                .and_then(|props| props.children().find(|child| local(child) == "gridSpan"))
                .and_then(|value| attr(&value, "val").and_then(|value| value.parse().ok()))
                .unwrap_or(1)
                .max(1);
            // `w:tcW`：`dxa` 为 twips；`pct`（1/50%）相对表格宽，交由列网格处理。
            let width = props
                .and_then(|props| props.children().find(|child| local(child) == "tcW"))
                .and_then(|value| {
                    if matches!(
                        attr(&value, "type"),
                        Some("pct") | Some("auto") | Some("nil")
                    ) {
                        return None;
                    }
                    attr(&value, "w")
                        .and_then(|value| value.parse().ok())
                        .map(twips)
                });
            if columns.len()
                < cells
                    .iter()
                    .map(|cell: &FlowTableCell| cell.grid_span)
                    .sum::<usize>()
                    + grid_span
            {
                columns.resize(
                    cells.iter().map(|cell| cell.grid_span).sum::<usize>() + grid_span,
                    0.0,
                );
            }
            let margins = parse_cell_margins(props, layout_table_mar);
            let borders = parse_cell_borders(props);
            let shading = props
                .and_then(|props| props.children().find(|child| local(child) == "shd"))
                .and_then(|shd| attr(&shd, "fill"))
                .map(str::to_owned)
                .filter(|value| value != "auto");
            let vertical_alignment = props
                .and_then(|props| props.children().find(|child| local(child) == "vAlign"))
                .and_then(|value| attr(&value, "val"))
                .unwrap_or("top")
                .to_owned();
            let vertical_merge = props
                .and_then(|props| props.children().find(|child| local(child) == "vMerge"))
                .map(|value| attr(&value, "val").unwrap_or("continue").to_owned());
            let text = cell_node
                .descendants()
                .filter(|child| local(child) == "t")
                .filter_map(|child| child.text())
                .collect::<String>();
            // 收集单元格内所有段落（含嵌套表格内的段落，避免嵌套表内容丢失；
            // 文本框段落单独走 drawing 路径，不在此列）。
            let cell_paragraphs: Vec<Node<'_, '_>> = cell_node
                .descendants()
                .filter(|child| {
                    local(child) == "p"
                        && !child
                            .ancestors()
                            .any(|ancestor| local(&ancestor) == "txbxContent")
                })
                .collect();
            // 单元格内段落也需渲染列表编号（用例表的步骤常为 `1. 2. 3.`），
            // 编号计数在单元格内独立重置；标签直接前缀到文本，与正文渲染保持一致。
            // 同时保留每个 run 的样式（粗体/颜色/字号/下划线），供表格绘制使用。
            let mut cell_counters = DocxListCounters::default();
            let mut paragraphs = Vec::new();
            let mut styled_paragraphs: Vec<Vec<CellRun>> = Vec::new();
            let mut paragraph_indent: Vec<(f64, f64, f64)> = Vec::new();
            let mut paragraph_tabs: Vec<Vec<CellTabStop>> = Vec::new();
            let mut paragraph_align: Vec<CellAlign> = Vec::new();
            for paragraph in &cell_paragraphs {
                let style_id = paragraph
                    .descendants()
                    .find(|n| local(n) == "pStyle")
                    .and_then(|n| attr(&n, "val"));
                let inherited = style_id
                    .and_then(|id| styles.and_then(|doc| find_style_size_inherited(doc, id)))
                    .unwrap_or(cell_default_size);
                let mut parsed = parse_docx_paragraph(
                    paragraph,
                    inherited,
                    style_id,
                    styles,
                    &mut Vec::new(),
                    warnings,
                    None,
                );
                let style_fallback = styles.and_then(|styles| style_numbering(styles, style_id));
                // 编号（含悬挂缩进）直接作用到解析结果，标签前缀到文本。
                apply_docx_numbering_with(
                    paragraph,
                    numbering,
                    &mut cell_counters,
                    &mut parsed,
                    style_fallback,
                );
                let mut runs: Vec<CellRun> = Vec::new();
                if let Some(label) = parsed.list_label.as_deref() {
                    let suffix = if parsed.list_suffix == "\t" {
                        " "
                    } else {
                        parsed.list_suffix.as_str()
                    };
                    runs.push(run_to_cell_run(
                        &parsed.list_run,
                        &format!("{label}{suffix}"),
                        true,
                    ));
                }
                for run in &parsed.runs {
                    runs.push(run_to_cell_run(run, &run.text, false));
                }
                if runs.is_empty() {
                    runs.push(CellRun::plain(std::mem::take(&mut parsed.text)));
                }
                paragraphs.push(runs.iter().map(|run| run.text.as_str()).collect::<String>());
                styled_paragraphs.push(runs);
                paragraph_indent.push((
                    parsed.left_indent,
                    parsed.hanging_indent,
                    parsed.first_line_indent,
                ));
                paragraph_tabs.push(
                    parsed
                        .tab_stops
                        .iter()
                        .map(|stop| CellTabStop {
                            position: stop.position,
                            alignment: match stop.alignment {
                                TabAlignment::Left => CellTabAlign::Left,
                                TabAlignment::Right => CellTabAlign::Right,
                                TabAlignment::Center => CellTabAlign::Center,
                            },
                            leader: match stop.leader {
                                TabLeader::None => CellTabLeader::None,
                                TabLeader::Dot => CellTabLeader::Dot,
                                TabLeader::Hyphen => CellTabLeader::Hyphen,
                                TabLeader::Underscore => CellTabLeader::Underscore,
                                TabLeader::Heavy => CellTabLeader::Heavy,
                                TabLeader::MiddleDot => CellTabLeader::MiddleDot,
                            },
                        })
                        .collect(),
                );
                paragraph_align.push(match parsed.alignment {
                    ParagraphAlignment::Center => CellAlign::Center,
                    ParagraphAlignment::Right | ParagraphAlignment::End => CellAlign::Right,
                    ParagraphAlignment::Both => CellAlign::Both,
                    _ => CellAlign::Left,
                });
            }
            let paragraph_spacing = cell_paragraph_spacing(&cell_paragraphs);
            let mut cell_drawings = cell_node
                .descendants()
                .filter(|child| local(child) == "drawing")
                .filter_map(|drawing| {
                    parse_docx_drawing(
                        &drawing,
                        package,
                        relationships,
                        warnings,
                        numbering,
                        styles,
                    )
                })
                .collect::<Vec<_>>();
            for pict in cell_node
                .descendants()
                .filter(|child| local(child) == "pict")
            {
                if vml_fallback_shadowed(&pict) {
                    continue;
                }
                cell_drawings.extend(parse_docx_vml(
                    &pict,
                    package,
                    relationships,
                    warnings,
                    numbering,
                    styles,
                ));
            }
            let mut content_order = Vec::new();
            let mut drawing_cursor = 0usize;
            for child in cell_node.children().filter(|child| local(child) == "p") {
                if let Some(index) = cell_paragraphs
                    .iter()
                    .position(|paragraph| *paragraph == child)
                {
                    content_order.push(CellContentOrder::Paragraph(index));
                }
                let drawing_count = child
                    .descendants()
                    .filter(|node| local(node) == "drawing")
                    .count();
                for _ in 0..drawing_count {
                    if drawing_cursor < cell_drawings.len() {
                        content_order.push(CellContentOrder::Drawing(drawing_cursor));
                    }
                    drawing_cursor += 1;
                }
            }
            cells.push(FlowTableCell {
                text,
                paragraphs,
                styled_paragraphs,
                grid_span,
                vertical_merge,
                width,
                margins,
                borders,
                shading,
                vertical_alignment,
                drawings: cell_drawings,
                paragraph_spacing,
                paragraph_indent,
                paragraph_tabs,
                paragraph_align,
                paragraph_line: cell_paragraph_lines(&cell_paragraphs),
                content_order,
            });
        }
        rows.push(FlowTableRow {
            cells,
            header,
            cant_split,
            height,
            height_exact,
            grid_before,
            grid_after,
        });
    }
    if columns.iter().all(|width| *width <= 0.0) {
        let count = columns.len().max(
            rows.iter()
                .map(|row| row.cells.iter().map(|cell| cell.grid_span).sum::<usize>())
                .max()
                .unwrap_or(1),
        );
        columns = vec![0.0; count];
    }
    // `w:tblW`：`dxa` 是 twips；`pct` 是 1/50%，相对版心宽；`auto`/`nil` 走自动。
    let width_node =
        table_properties.and_then(|props| props.children().find(|child| local(child) == "tblW"));
    let width_type = width_node.and_then(|value| attr(&value, "type"));
    let width_raw = width_node
        .and_then(|value| attr(&value, "w"))
        .and_then(|value| value.parse::<f64>().ok());
    let (width, width_pct) = match width_type {
        Some("pct") => (None, width_raw.map(|value| value / 50.0)),
        Some("auto") | Some("nil") => (None, None),
        _ => (width_raw.map(|value| value / 20.0), None),
    };
    let indent = table_properties
        .and_then(|props| props.children().find(|child| local(child) == "tblInd"))
        .and_then(|value| twips_attr(&value, "w"))
        .unwrap_or(0.0);
    let fixed_layout = table_properties
        .and_then(|props| props.children().find(|child| local(child) == "tblLayout"))
        .is_some_and(|layout| attr(&layout, "type") == Some("fixed"));
    let mut borders = table_properties
        .and_then(|props| props.children().find(|child| local(child) == "tblBorders"))
        .map(parse_border_set)
        .unwrap_or_default();
    // 表样式（`w:tblStyle` + `w:tblLook` → `w:tblStylePr` 条件区域）合并到单元格。
    let look = parse_table_look(table_properties);
    let style_id = table_properties
        .and_then(|props| props.children().find(|child| local(child) == "tblStyle"))
        .and_then(|style| attr(&style, "val"));
    if let (Some(styles), Some(style_id)) = (styles, style_id) {
        if let Some(def) = parse_table_style(styles, style_id) {
            let grid_columns = columns.len().max(
                rows.iter()
                    .map(|row| row.cells.iter().map(|cell| cell.grid_span).sum::<usize>())
                    .max()
                    .unwrap_or(0),
            );
            apply_table_style(&mut rows, grid_columns, &def, look);
            // 表本身未声明边框时，用表样式的基表边框（如某些章节外层表格）。
            if borders.top.is_none()
                && borders.bottom.is_none()
                && borders.left.is_none()
                && borders.right.is_none()
                && borders.inside_h.is_none()
                && borders.inside_v.is_none()
            {
                borders = def.borders;
            }
        }
    }
    inherit_vertical_merge_properties(&mut rows);
    FlowTable {
        columns,
        rows,
        cell_margins: table_mar,
        width,
        width_pct,
        indent,
        fixed_layout,
        autofit: !fixed_layout,
        borders,
    }
}

/// `w:tblStyle` 引用的表样式经 `w:tblLook` 位掩码应用到单元格。
#[derive(Debug, Clone, Default)]
pub(crate) struct TableStyleProps {
    shading: Option<String>,
    bold: bool,
    color: Option<Color>,
    /// `w:tcPr/w:tcBorders` 条件边框。
    borders: Option<CellBorders>,
}

#[derive(Debug, Clone, Default)]
pub(crate) struct TableStyleDef {
    whole: TableStyleProps,
    /// 样式基表边框（`w:tblPr/w:tblBorders`），表本身未给边框时启用。
    borders: CellBorders,
    first_row: TableStyleProps,
    last_row: TableStyleProps,
    first_col: TableStyleProps,
    last_col: TableStyleProps,
    band1_horz: TableStyleProps,
    band2_horz: TableStyleProps,
    band1_vert: TableStyleProps,
    band2_vert: TableStyleProps,
    nw: TableStyleProps,
    ne: TableStyleProps,
    sw: TableStyleProps,
    se: TableStyleProps,
}

#[derive(Debug, Clone, Copy, Default)]
pub(crate) struct TableLook {
    first_row: bool,
    last_row: bool,
    first_col: bool,
    last_col: bool,
    no_hband: bool,
    no_vband: bool,
}

pub(crate) fn parse_table_look(table_properties: Option<Node<'_, '_>>) -> TableLook {
    let Some(look) =
        table_properties.and_then(|props| props.children().find(|child| local(child) == "tblLook"))
    else {
        // OOXML 缺省：firstRow + firstColumn + noVBand。
        return TableLook {
            first_row: true,
            first_col: true,
            no_vband: true,
            ..TableLook::default()
        };
    };
    let on = |node: Option<&str>| matches!(node, Some("1" | "true" | "on"));
    // 出现任一子属性时忽略 w:val，未出现者按 true（LO 行为）。
    let has_attrs = look.attributes().any(|attribute| {
        matches!(
            attribute.name(),
            "firstRow" | "lastRow" | "firstColumn" | "lastColumn" | "noHBand" | "noVBand"
        )
    });
    if has_attrs {
        let present = |name: &str| attr(&look, name);
        return TableLook {
            first_row: present("firstRow").map_or(true, |value| on(Some(value))),
            last_row: present("lastRow").map_or(true, |value| on(Some(value))),
            first_col: present("firstColumn").map_or(true, |value| on(Some(value))),
            last_col: present("lastColumn").map_or(true, |value| on(Some(value))),
            no_hband: present("noHBand").map_or(true, |value| on(Some(value))),
            no_vband: present("noVBand").map_or(true, |value| on(Some(value))),
        };
    }
    let val = attr(&look, "val").unwrap_or("04A0");
    let bits = i32::from_str_radix(val, 16).unwrap_or(0x04A0);
    TableLook {
        first_row: bits & 0x020 != 0,
        last_row: bits & 0x040 != 0,
        first_col: bits & 0x080 != 0,
        last_col: bits & 0x100 != 0,
        no_hband: bits & 0x200 != 0,
        no_vband: bits & 0x400 != 0,
    }
}

pub(crate) fn style_props_from(node: Option<Node<'_, '_>>) -> TableStyleProps {
    let Some(node) = node else {
        return TableStyleProps::default();
    };
    let shading = node
        .children()
        .find(|child| local(child) == "shd")
        .and_then(|shd| attr(&shd, "fill"))
        .map(str::to_owned)
        .filter(|value| value != "auto");
    let rpr = node.children().find(|child| local(child) == "rPr");
    let bold = rpr
        .as_ref()
        .and_then(|rpr| rpr.children().find(|child| local(child) == "b"))
        .is_some_and(|b| !matches!(attr(&b, "val"), Some("0" | "false" | "off")));
    let color = rpr
        .as_ref()
        .and_then(|rpr| rpr.children().find(|child| local(child) == "color"))
        .and_then(|color| attr(&color, "val"))
        .filter(|value| *value != "auto")
        .and_then(|value| Color::parse(&format!("#{value}")).ok());
    let borders = node
        .children()
        .find(|child| local(child) == "tcBorders")
        .map(parse_border_set);
    TableStyleProps {
        shading,
        bold,
        color,
        borders,
    }
}

/// 解析 `styles.xml` 中 type=table 的样式（含 `tblStylePr` 条件区域）。
pub(crate) fn parse_table_style(styles: &Document<'_>, style_id: &str) -> Option<TableStyleDef> {
    let style = find_style(styles, style_id)?;
    if attr(&style, "type") != Some("table") {
        return None;
    }
    let mut def = TableStyleDef {
        whole: style_props_from(style.children().find(|child| local(child) == "tcPr")),
        borders: style
            .children()
            .find(|child| local(child) == "tblPr")
            .and_then(|tbl_pr| tbl_pr.children().find(|child| local(child) == "tblBorders"))
            .map(parse_border_set)
            .unwrap_or_default(),
        ..TableStyleDef::default()
    };
    for conditional in style
        .children()
        .filter(|child| local(child) == "tblStylePr")
    {
        let props = style_props_from(conditional.children().find(|child| local(child) == "tcPr"));
        match attr(&conditional, "type").unwrap_or("") {
            "wholeTable" => def.whole = props,
            "firstRow" => def.first_row = props,
            "lastRow" => def.last_row = props,
            "firstCol" => def.first_col = props,
            "lastCol" => def.last_col = props,
            "band1Horz" => def.band1_horz = props,
            "band2Horz" => def.band2_horz = props,
            "band1Vert" => def.band1_vert = props,
            "band2Vert" => def.band2_vert = props,
            "nwCell" => def.nw = props,
            "neCell" => def.ne = props,
            "swCell" => def.sw = props,
            "seCell" => def.se = props,
            _ => {}
        }
    }
    Some(def)
}

/// 按 `tblLook` 与行列位置把表样式条件区域合并到单元格。
pub(crate) fn merge_style_props(target: &mut TableStyleProps, add: &TableStyleProps) {
    if add.shading.is_some() {
        target.shading = add.shading.clone();
    }
    if add.bold {
        target.bold = true;
    }
    if add.color.is_some() {
        target.color = add.color;
    }
    if let Some(borders) = &add.borders {
        let merged = target.borders.get_or_insert_with(CellBorders::default);
        if borders.top.is_some() {
            merged.top = borders.top;
        }
        if borders.right.is_some() {
            merged.right = borders.right;
        }
        if borders.bottom.is_some() {
            merged.bottom = borders.bottom;
        }
        if borders.left.is_some() {
            merged.left = borders.left;
        }
        if borders.inside_h.is_some() {
            merged.inside_h = borders.inside_h;
        }
        if borders.inside_v.is_some() {
            merged.inside_v = borders.inside_v;
        }
    }
}

pub(crate) fn apply_table_style(
    rows: &mut [FlowTableRow],
    columns: usize,
    style: &TableStyleDef,
    look: TableLook,
) {
    let row_count = rows.len();
    for (row_index, row) in rows.iter_mut().enumerate() {
        let is_first_row = look.first_row && row_index == 0;
        let is_last_row = look.last_row && row_index + 1 == row_count;
        let band_row = row_index as isize - i32::from(look.first_row) as isize;
        let mut column = row.grid_before;
        for cell in row.cells.iter_mut() {
            let start = column;
            let end = column + cell.grid_span;
            let is_first_col = look.first_col && start == 0;
            let is_last_col = look.last_col && end >= columns;
            let band_col = start as isize - i32::from(look.first_col) as isize;
            // 叠加优先级（低→高，见 §36.3）。
            let mut props = style.whole.clone();
            if !look.no_hband && band_row >= 0 {
                merge_style_props(
                    &mut props,
                    if band_row % 2 == 0 {
                        &style.band1_horz
                    } else {
                        &style.band2_horz
                    },
                );
            }
            if !look.no_vband && band_col >= 0 {
                merge_style_props(
                    &mut props,
                    if band_col % 2 == 0 {
                        &style.band1_vert
                    } else {
                        &style.band2_vert
                    },
                );
            }
            if is_last_col {
                merge_style_props(&mut props, &style.last_col);
            }
            if is_first_col {
                merge_style_props(&mut props, &style.first_col);
            }
            if is_last_row {
                merge_style_props(&mut props, &style.last_row);
            }
            if is_first_row {
                merge_style_props(&mut props, &style.first_row);
            }
            if is_first_row && is_first_col {
                merge_style_props(&mut props, &style.nw);
            } else if is_first_row && is_last_col {
                merge_style_props(&mut props, &style.ne);
            } else if is_last_row && is_first_col {
                merge_style_props(&mut props, &style.sw);
            } else if is_last_row && is_last_col {
                merge_style_props(&mut props, &style.se);
            }
            if cell.shading.is_none() {
                if let Some(shading) = &props.shading {
                    cell.shading = Some(shading.clone());
                }
            }
            if let Some(borders) = &props.borders {
                if cell.borders.top.is_none() {
                    cell.borders.top = borders.top;
                }
                if cell.borders.right.is_none() {
                    cell.borders.right = borders.right;
                }
                if cell.borders.bottom.is_none() {
                    cell.borders.bottom = borders.bottom;
                }
                if cell.borders.left.is_none() {
                    cell.borders.left = borders.left;
                }
                if cell.borders.inside_h.is_none() {
                    cell.borders.inside_h = borders.inside_h;
                }
                if cell.borders.inside_v.is_none() {
                    cell.borders.inside_v = borders.inside_v;
                }
            }
            if props.bold || props.color.is_some() {
                for runs in &mut cell.styled_paragraphs {
                    for run in runs.iter_mut() {
                        if props.bold {
                            run.bold = true;
                        }
                        if run.color.is_none() {
                            run.color = props.color;
                        }
                    }
                }
            }
            column = end;
        }
    }
}

/// `vMerge=continue` 单元格的底纹/边距/左右边框应随上方 `restart` 单元格延续，
/// 否则合并区会露出断裂的填充与竖线。这里做一次属性继承。
pub(crate) fn inherit_vertical_merge_properties(rows: &mut [FlowTableRow]) {
    // 列起始 -> 最近的 restart 单元格属性。
    let mut pending: HashMap<usize, (CellBorders, Option<String>, CellMargins)> = HashMap::new();
    for row in rows.iter_mut() {
        let mut column = row.grid_before;
        for cell in row.cells.iter_mut() {
            match cell.vertical_merge.as_deref() {
                Some("restart") => {
                    pending.insert(
                        column,
                        (cell.borders.clone(), cell.shading.clone(), cell.margins),
                    );
                }
                Some("continue") => {
                    if let Some((borders, shading, margins)) = pending.get(&column) {
                        // 左右/底纹/边距延续；顶边仍由单元格自身或 restart 决定。
                        cell.borders.left = cell.borders.left.or(borders.left);
                        cell.borders.right = cell.borders.right.or(borders.right);
                        if cell.shading.is_none() {
                            cell.shading = shading.clone();
                        }
                        cell.margins = *margins;
                    }
                }
                _ => {}
            }
            column += cell.grid_span.max(1);
        }
    }
}

/// 解析单元格内每一段的段前/段后距，并让 contextualSpacing 生效：
/// 相邻同样式段落之间不再产生额外间距。
pub(crate) fn cell_paragraph_spacing(paragraphs: &[Node<'_, '_>]) -> Vec<(f64, f64)> {
    let mut entries: Vec<(f64, f64, bool, Option<String>)> = Vec::new();
    for paragraph in paragraphs {
        let properties = paragraph.children().find(|child| local(child) == "pPr");
        let spacing = properties
            .as_ref()
            .and_then(|props| props.children().find(|child| local(child) == "spacing"));
        let before = spacing
            .and_then(|spacing| twips_attr(&spacing, "before"))
            .unwrap_or(0.0);
        let after = spacing
            .and_then(|spacing| twips_attr(&spacing, "after"))
            .unwrap_or(0.0);
        let contextual = properties.as_ref().is_some_and(|props| {
            props
                .children()
                .any(|child| local(&child) == "contextualSpacing")
        });
        let style = properties
            .as_ref()
            .and_then(|props| props.children().find(|child| local(child) == "pStyle"))
            .and_then(|style| attr(&style, "val"))
            .map(str::to_owned);
        entries.push((before, after, contextual, style));
    }
    for index in 1..entries.len() {
        if entries[index].2 && entries[index].3 == entries[index - 1].3 {
            entries[index].0 = 0.0;
            entries[index - 1].1 = 0.0;
        }
    }
    entries
        .into_iter()
        .map(|(before, after, _, _)| (before, after))
        .collect()
}

/// 将段落解析得到的 `FlowRun` 转为单元格可存储的 `CellRun`。
pub(crate) fn run_to_cell_run(run: &FlowRun, text: &str, is_list_label: bool) -> CellRun {
    CellRun {
        text: text.to_owned(),
        bold: run.bold == Some(true),
        italic: run.italic == Some(true),
        underline: run.underline == Some(true),
        strike: run.strike == Some(true) || run.double_strike == Some(true),
        color: run.color,
        theme_color: run.theme_color.clone(),
        theme_tint: run.theme_tint,
        theme_shade: run.theme_shade,
        size: run.font_size.unwrap_or(11.0),
        font_family: run.font_family.clone(),
        east_asia_font: run.east_asia_font.clone(),
        is_list_label,
    }
}

/// `CellRun` → `FlowRun`（用于单元格内文本整形与装饰绘制）。
pub(crate) fn cell_run_to_flow(run: &CellRun) -> FlowRun {
    FlowRun {
        bold: Some(run.bold),
        italic: Some(run.italic),
        underline: Some(run.underline),
        strike: Some(run.strike),
        color: run.color,
        font_size: Some(run.size),
        font_family: run.font_family.clone(),
        east_asia_font: run.east_asia_font.clone(),
        ..FlowRun::default()
    }
}

/// 解析单元格内每段的行高（pt）。Word 表格默认单倍行距，需按段落实际字号与
/// `w:spacing w:line`/`w:lineRule` 计算；否则单元格行高会显著偏离。
pub(crate) fn cell_paragraph_lines(paragraphs: &[Node<'_, '_>]) -> Vec<f64> {
    paragraphs
        .iter()
        .map(|paragraph| {
            let properties = paragraph.children().find(|child| local(child) == "pPr");
            let spacing = properties
                .as_ref()
                .and_then(|props| props.children().find(|child| local(child) == "spacing"));
            let line = spacing
                .and_then(|spacing| attr(&spacing, "line"))
                .and_then(|value| value.parse::<f64>().ok());
            let rule = spacing
                .and_then(|spacing| attr(&spacing, "lineRule"))
                .unwrap_or("auto");
            // 字号：段落标记 rPr 优先，其次段落内首个 run，其次文档默认 11pt。
            let half_points = properties
                .as_ref()
                .and_then(|props| props.children().find(|child| local(child) == "rPr"))
                .and_then(|rpr| rpr.children().find(|child| local(child) == "sz"))
                .and_then(|sz| attr(&sz, "val"))
                .and_then(|value| value.parse::<f64>().ok())
                .or_else(|| {
                    paragraph
                        .descendants()
                        .find(|child| local(child) == "rPr")
                        .and_then(|rpr| rpr.children().find(|child| local(child) == "sz"))
                        .and_then(|sz| attr(&sz, "val"))
                        .and_then(|value| value.parse::<f64>().ok())
                });
            let size = half_points.map(|value| value / 2.0).unwrap_or(11.0);
            let natural = size * 1.29;
            match rule {
                "exact" => line.map(|value| value / 20.0).unwrap_or(natural),
                "atLeast" => natural.max(line.map(|value| value / 20.0).unwrap_or(0.0)),
                _ => line.map(|value| natural * value / 240.0).unwrap_or(natural),
            }
        })
        .collect()
}

pub(crate) fn parse_cell_margins(
    props: Option<Node<'_, '_>>,
    defaults: CellMargins,
) -> CellMargins {
    let Some(margins) =
        props.and_then(|props| props.children().find(|child| local(child) == "tcMar"))
    else {
        return defaults;
    };
    let value = |side: &str, fallback: f64| {
        margins
            .children()
            .find(|child| local(child) == side)
            .and_then(|node| attr(&node, "w"))
            .and_then(|value| value.parse().ok())
            .map(twips)
            .unwrap_or(fallback)
    };
    CellMargins {
        top: value("top", defaults.top),
        right: value("right", defaults.right),
        bottom: value("bottom", defaults.bottom),
        left: value("left", defaults.left),
    }
}

/// 读取 `w:tblCellMar` 的表级默认内边距（缺省左右 108twip≈5.4pt，上下 0）。
pub(crate) fn table_cell_margins(table_properties: Option<Node<'_, '_>>) -> CellMargins {
    let defaults = CellMargins {
        top: 0.0,
        right: 5.4,
        bottom: 0.0,
        left: 5.4,
    };
    let Some(margins) = table_properties
        .and_then(|props| props.children().find(|child| local(child) == "tblCellMar"))
    else {
        return defaults;
    };
    let value = |side: &str, fallback: f64| {
        margins
            .children()
            .find(|child| local(child) == side)
            .and_then(|node| attr(&node, "w"))
            .and_then(|value| value.parse().ok())
            .map(twips)
            .unwrap_or(fallback)
    };
    CellMargins {
        top: value("top", defaults.top),
        right: value("right", defaults.right),
        bottom: value("bottom", defaults.bottom),
        left: value("left", defaults.left),
    }
}

pub(crate) fn parse_cell_borders(props: Option<Node<'_, '_>>) -> CellBorders {
    let Some(borders) =
        props.and_then(|props| props.children().find(|child| local(child) == "tcBorders"))
    else {
        return CellBorders::default();
    };
    let border = |side: &str| {
        borders
            .children()
            .find(|child| local(child) == side)
            .and_then(parse_cell_border)
    };
    CellBorders {
        top: border("top"),
        right: border("right"),
        bottom: border("bottom"),
        left: border("left"),
        inside_v: None,
        inside_h: None,
    }
}

/// 从一组边框子元素（tblBorders/tcBorders）解析四边与内部线。
pub(crate) fn parse_border_set(node: Node<'_, '_>) -> CellBorders {
    let border = |side: &str| {
        node.children()
            .find(|child| local(child) == side)
            .and_then(parse_cell_border)
    };
    CellBorders {
        top: border("top"),
        right: border("right"),
        bottom: border("bottom"),
        left: border("left"),
        inside_v: border("insideV"),
        inside_h: border("insideH"),
    }
}

pub(crate) fn parse_cell_border(node: Node<'_, '_>) -> Option<Border> {
    let style = attr(&node, "val")?;
    if matches!(style, "none" | "nil") {
        return None;
    }
    let width = attr(&node, "sz")
        .and_then(|value| value.parse::<f64>().ok())
        .unwrap_or(4.0)
        / 8.0;
    Some(Border {
        width,
        color: attr(&node, "color")
            .and_then(|value| Color::parse(&format!("#{value}")).ok())
            .unwrap_or(Color::BLACK),
        style: border_line_style(style),
    })
}

/// 单元格内一行：折行字形（含样式）、段前/段后距、行高（pt）。
pub(crate) struct CellLine {
    graphemes: Vec<(String, CellRun)>,
    before: f64,
    after: f64,
    height: f64,
    /// 该行的水平缩进（pt）：首行含悬挂/首行缩进。
    indent: f64,
    /// 该行所属段落的制表位（相对栏左文本边距，pt）。
    tabs: Vec<CellTabStop>,
    /// 该行所属段落的对齐（`w:jc`）。
    align: CellAlign,
}

/// 单元格内的一项：文本行或图片。整行被拆成可跨页的“步”。
pub(crate) enum CellItem {
    Text(CellLine),
    Image(crate::model::geometry::Image, f64, f64),
}

impl CellItem {
    fn step_height(&self) -> f64 {
        match self {
            CellItem::Text(line) => line.before + line.height + line.after,
            CellItem::Image(_, _, height) => height + 2.0,
        }
    }
}

/// 一行表格的排版结果：各单元格的项、全局步高、列位置与上下边距。
pub(crate) struct RowLayout {
    cells: Vec<Vec<CellItem>>,
    steps: Vec<f64>,
    lefts: Vec<f64>,
    widths: Vec<f64>,
    margin_top: f64,
    margin_bottom: f64,
}

impl RowLayout {
    pub(crate) fn content_height(&self) -> f64 {
        // Word 的行高就是单元格内容行盒加上下内边距，不额外加常量。
        self.steps.iter().sum::<f64>() + self.margin_top + self.margin_bottom
    }
}

/// 将单元格排成统一的“行列表”，供高度计算与绘制共用，保证二者一致。
/// 段间间距按 Word 规则塌陷为 `max(前段 after, 后段 before)`，而非相加。
pub(crate) fn cell_lines(
    cell: &FlowTableCell,
    text_width: f64,
    registry: &FontRegistry,
    font_ids: &[FontId],
) -> Vec<CellLine> {
    // 优先使用带样式 run；缺失时退回纯文本（ODT 等）。
    let paragraphs: Vec<Vec<CellRun>> = if cell.styled_paragraphs.len() == cell.paragraphs.len()
        && !cell.styled_paragraphs.is_empty()
    {
        cell.styled_paragraphs.clone()
    } else if cell.paragraphs.is_empty() {
        vec![vec![CellRun::plain(cell.text.clone())]]
    } else {
        cell.paragraphs
            .iter()
            .map(|paragraph| vec![CellRun::plain(paragraph.clone())])
            .collect()
    };
    let default_height = 11.0 * 1.29;
    let mut result: Vec<CellLine> = Vec::new();
    for (index, runs) in paragraphs.iter().enumerate() {
        let (mut before, after) = cell
            .paragraph_spacing
            .get(index)
            .copied()
            .unwrap_or((0.0, 0.0));
        if let Some(previous) = result.last_mut() {
            previous.after = previous.after.max(before);
            before = 0.0;
        }
        let height = cell
            .paragraph_line
            .get(index)
            .copied()
            .filter(|value| *value > 0.0)
            .unwrap_or(default_height);
        // 段落缩进：左缩进 + 首行悬挂/首行缩进。
        let (left_indent, hanging, first_line) = cell
            .paragraph_indent
            .get(index)
            .copied()
            .unwrap_or((0.0, 0.0, 0.0));
        let first_indent = left_indent + if hanging > 0.0 { -hanging } else { first_line };
        let rest_indent = left_indent.max(0.0);
        let base_size = runs.first().map(|run| run.size).unwrap_or(11.0);
        let wrap_width = (text_width - left_indent).max(1.0);
        let tabs = cell.paragraph_tabs.get(index).cloned().unwrap_or_default();
        let align = cell.paragraph_align.get(index).copied().unwrap_or_default();
        let mut wrapped = styled_table_lines(runs, wrap_width, base_size, registry, font_ids);
        if wrapped.is_empty() {
            wrapped.push(Vec::new());
        }
        let last = wrapped.len() - 1;
        for (line_index, line) in wrapped.into_iter().enumerate() {
            result.push(CellLine {
                graphemes: line,
                before: if line_index == 0 { before } else { 0.0 },
                after: if line_index == last { after } else { 0.0 },
                height,
                indent: if line_index == 0 {
                    first_indent
                } else {
                    rest_indent
                },
                tabs: tabs.clone(),
                align,
            });
        }
    }
    result
}

/// 解析整行的排版：每个单元格的文本行与图片作为有序“步”，行高按步的最大值累计。
pub(crate) fn row_layout(
    row: &FlowTableRow,
    columns: &[f64],
    left: f64,
    registry: &FontRegistry,
    font_ids: &[FontId],
) -> RowLayout {
    let mut cells: Vec<Vec<CellItem>> = Vec::new();
    let mut lefts = Vec::new();
    let mut widths = Vec::new();
    let mut margin_top: f64 = 0.0;
    let mut margin_bottom: f64 = 0.0;
    let mut column = row.grid_before;
    for cell in row.cells.iter() {
        let width = columns[column..(column + cell.grid_span).min(columns.len())]
            .iter()
            .sum::<f64>()
            .max(1.0);
        let x = left + columns[..column.min(columns.len())].iter().sum::<f64>();
        if cell.vertical_merge.as_deref() != Some("continue") {
            margin_top = margin_top.max(cell.margins.top);
            margin_bottom = margin_bottom.max(cell.margins.bottom);
        }
        lefts.push(x);
        widths.push(width);
        let mut items: Vec<CellItem> = if cell.vertical_merge.as_deref() == Some("continue") {
            Vec::new()
        } else {
            let text_width = (width - cell.margins.left - cell.margins.right - 4.0).max(1.0);
            let mut items = Vec::new();
            let mut append_drawing = |drawing: &FlowDrawing, items: &mut Vec<CellItem>| {
                if let Some(image) = &drawing.image {
                    let scale = if drawing.width > 0.0 {
                        (text_width / drawing.width).min(1.0)
                    } else {
                        1.0
                    };
                    items.push(CellItem::Image(
                        image.clone(),
                        drawing.width.max(1.0) * scale,
                        drawing.height.max(1.0) * scale,
                    ));
                }
            };
            if cell.content_order.is_empty() {
                items.extend(
                    cell_lines(cell, text_width, registry, font_ids)
                        .into_iter()
                        .map(CellItem::Text),
                );
                for drawing in &cell.drawings {
                    append_drawing(drawing, &mut items);
                }
            } else {
                for content in &cell.content_order {
                    match content {
                        CellContentOrder::Paragraph(index) => {
                            let Some(runs) = cell.styled_paragraphs.get(*index) else {
                                continue;
                            };
                            let mut scoped = cell.clone();
                            scoped.paragraphs =
                                cell.paragraphs.get(*index).cloned().into_iter().collect();
                            scoped.styled_paragraphs = vec![runs.clone()];
                            scoped.paragraph_spacing = cell
                                .paragraph_spacing
                                .get(*index)
                                .copied()
                                .into_iter()
                                .collect();
                            scoped.paragraph_indent = cell
                                .paragraph_indent
                                .get(*index)
                                .copied()
                                .into_iter()
                                .collect();
                            scoped.paragraph_line = cell
                                .paragraph_line
                                .get(*index)
                                .copied()
                                .into_iter()
                                .collect();
                            scoped.drawings.clear();
                            items.extend(
                                cell_lines(&scoped, text_width, registry, font_ids)
                                    .into_iter()
                                    .map(CellItem::Text),
                            );
                        }
                        CellContentOrder::Drawing(index) => {
                            if let Some(drawing) = cell.drawings.get(*index) {
                                append_drawing(drawing, &mut items);
                            }
                        }
                    }
                }
            }
            items
        };
        items.shrink_to_fit();
        cells.push(items);
        column += cell.grid_span;
    }
    let max_items = cells.iter().map(|cell| cell.len()).max().unwrap_or(0);
    let mut steps = vec![0.0f64; max_items];
    for items in &cells {
        for (index, item) in items.iter().enumerate() {
            let height = item.step_height();
            if height > steps[index] {
                steps[index] = height;
            }
        }
    }
    RowLayout {
        cells,
        steps,
        lefts,
        widths,
        margin_top,
        margin_bottom,
    }
}

#[allow(dead_code)]
pub(crate) fn table_row_height(
    row: &FlowTableRow,
    columns: &[f64],
    registry: &FontRegistry,
    font_ids: &[FontId],
) -> f64 {
    if row.height_exact {
        return row.height.unwrap_or(18.0).max(1.0);
    }
    let layout = row_layout(row, columns, 0.0, registry, font_ids);
    layout
        .content_height()
        .max(18.0)
        .max(row.height.unwrap_or(0.0))
}

pub(crate) fn wrapped_table_lines(
    text: &str,
    width: f64,
    size: f64,
    registry: &FontRegistry,
    font_ids: &[FontId],
) -> Vec<Vec<String>> {
    let analysis = analyze_text(text);
    let mut lines: Vec<Vec<String>> = Vec::new();
    let mut line: Vec<String> = Vec::new();
    let mut line_width = 0.0;
    for grapheme in &analysis.graphemes {
        let value = grapheme.as_str();
        let value_width = shaped_grapheme_width(value, size, registry, font_ids);
        if !line.is_empty() && line_width + value_width > width {
            let break_at = table_break_position(&line);
            if break_at == 0 {
                lines.push(std::mem::take(&mut line));
                line_width = 0.0;
            } else {
                let carry = line.split_off(break_at);
                lines.push(std::mem::take(&mut line));
                line = carry;
                line_width = line
                    .iter()
                    .map(|item| shaped_grapheme_width(item, size, registry, font_ids))
                    .sum();
            }
        }
        line.push(value.to_owned());
        line_width += value_width;
    }
    if !line.is_empty() {
        lines.push(line);
    }
    lines
}

/// 表格单元格内的断行回退位置：返回当前行应保留的字素数。
pub(crate) fn table_break_position(line: &[String]) -> usize {
    let mut best = 0;
    for index in 1..line.len() {
        if legal_break_between(&line[index - 1], &line[index]) {
            best = index;
        }
    }
    best
}

pub(crate) fn cell_run_width(
    g: &str,
    run: &CellRun,
    base: f64,
    registry: &FontRegistry,
    ids: &[FontId],
) -> f64 {
    let flow = cell_run_to_flow(run);
    let size = flow.font_size.unwrap_or(base);
    shaped_grapheme_width(g, size, registry, &style_fonts(&flow, g, registry, ids))
}

/// 带样式的单元格折行：返回每行的 `(字素, 样式)` 序列，支持 `\n` 软换行。
pub(crate) fn styled_table_lines(
    runs: &[CellRun],
    width: f64,
    base_size: f64,
    registry: &FontRegistry,
    font_ids: &[FontId],
) -> Vec<Vec<(String, CellRun)>> {
    let mut lines: Vec<Vec<(String, CellRun)>> = Vec::new();
    let mut line: Vec<(String, CellRun)> = Vec::new();
    let mut line_width = 0.0;
    let flush = |line: &mut Vec<(String, CellRun)>, lines: &mut Vec<Vec<(String, CellRun)>>| {
        lines.push(std::mem::take(line));
    };
    for run in runs {
        for grapheme in run.text.graphemes(true) {
            if grapheme == "\n" {
                flush(&mut line, &mut lines);
                line_width = 0.0;
                continue;
            }
            let mut style = run.clone();
            style.text = grapheme.to_owned();
            let value_width = cell_run_width(grapheme, &style, base_size, registry, font_ids);
            if !line.is_empty()
                && line_width + value_width > width
                && !is_closing_grapheme(grapheme)
            {
                let break_at = styled_break_position(&line);
                if break_at == 0 {
                    lines.push(std::mem::take(&mut line));
                    line_width = 0.0;
                } else {
                    let carry = line.split_off(break_at);
                    lines.push(std::mem::take(&mut line));
                    line = carry;
                    line_width = line
                        .iter()
                        .map(|(g, s)| cell_run_width(g, s, base_size, registry, font_ids))
                        .sum();
                }
            }
            line.push((grapheme.to_owned(), style));
            line_width += value_width;
        }
    }
    if !line.is_empty() {
        lines.push(line);
    }
    lines
}

/// 单元格文本中制表符的推进量：命中光标之后最近的制表位；右对齐/居中制表位
/// 按其后文字宽度回退。无显式制表位时退回 36pt 等距。
pub(crate) fn cell_tab_advance(tabs: &[CellTabStop], cursor: f64, following: f64) -> f64 {
    for stop in tabs {
        if stop.position <= cursor + 0.001 {
            continue;
        }
        let target = stop.position
            - match stop.alignment {
                CellTabAlign::Left => 0.0,
                CellTabAlign::Right => following,
                CellTabAlign::Center => following / 2.0,
            };
        return (target - cursor).max(0.0);
    }
    let interval = 36.0;
    ((cursor / interval).floor() + 1.0) * interval - cursor
}

pub(crate) fn styled_break_position(line: &[(String, CellRun)]) -> usize {
    let mut best = 0;
    for index in 1..line.len() {
        if legal_break_between(&line[index - 1].0, &line[index].0) {
            best = index;
        }
    }
    best
}

pub(crate) fn append_table_row(
    list: &mut DisplayList,
    row: &FlowTableRow,
    layout: &RowLayout,
    y: f64,
    height: f64,
    borders: &[CellBorders],
    registry: &FontRegistry,
    font_ids: &[FontId],
    warnings: &mut Vec<Warning>,
    step_range: std::ops::Range<usize>,
    first_fragment: bool,
    last_fragment: bool,
) {
    // 前缀和：第 k 项的顶部偏移（不含单元格上边距）。
    let mut prefix = vec![0.0f64; layout.steps.len() + 1];
    for (index, step) in layout.steps.iter().enumerate() {
        prefix[index + 1] = prefix[index] + step;
    }
    // 跨页拆分时本片段从 `step_range.start` 开始，偏移需以该步为基准（片段顶部）。
    let base = prefix[step_range.start.min(prefix.len() - 1)];
    let content_top = y + if first_fragment {
        layout.margin_top
    } else {
        0.0
    };
    let whole_row = first_fragment && last_fragment;
    for (cell_index, cell) in row.cells.iter().enumerate() {
        if cell.vertical_merge.as_deref() == Some("continue") {
            continue;
        }
        let rect = Rect::new(
            layout.lefts[cell_index],
            y,
            layout.widths[cell_index],
            height,
        );
        // 使用冲突解析后的有效边框（单元格边框胜表格边框、宽者胜、无让位）。
        let effective = borders.get(cell_index).unwrap_or(&cell.borders);
        if let Some(fill) = cell
            .shading
            .as_deref()
            .and_then(|value| Color::parse(&format!("#{value}")).ok())
        {
            list.fill(Path::rectangle(rect), fill);
        }
        let draw_border = |side: &Option<Border>, border_rect: Rect, list: &mut DisplayList| {
            if let Some(border) = side {
                paint_rule(list, border.style, border.color, border.width, border_rect);
            }
        };
        if first_fragment {
            draw_border(
                &effective.top,
                Rect::new(
                    rect.x,
                    rect.y,
                    rect.width,
                    effective.top.as_ref().map(|b| b.width).unwrap_or(0.0),
                ),
                list,
            );
        }
        if last_fragment {
            draw_border(
                &effective.bottom,
                Rect::new(
                    rect.x,
                    rect.y + rect.height
                        - effective.bottom.as_ref().map(|b| b.width).unwrap_or(0.0),
                    rect.width,
                    effective.bottom.as_ref().map(|b| b.width).unwrap_or(0.0),
                ),
                list,
            );
        }
        draw_border(
            &effective.left,
            Rect::new(
                rect.x,
                rect.y,
                effective.left.as_ref().map(|b| b.width).unwrap_or(0.0),
                rect.height,
            ),
            list,
        );
        draw_border(
            &effective.right,
            Rect::new(
                rect.x + rect.width - effective.right.as_ref().map(|b| b.width).unwrap_or(0.0),
                rect.y,
                effective.right.as_ref().map(|b| b.width).unwrap_or(0.0),
                rect.height,
            ),
            list,
        );
        let items = &layout.cells[cell_index];
        // 整行在同一页时保留垂直对齐；跨页片段一律顶端对齐。
        let content_height = if whole_row {
            items.iter().map(CellItem::step_height).sum::<f64>()
        } else {
            0.0
        };
        let align_offset = if whole_row {
            match cell.vertical_alignment.as_str() {
                "center" => {
                    ((height - layout.margin_top - layout.margin_bottom) - content_height).max(0.0)
                        / 2.0
                }
                "bottom" => {
                    ((height - layout.margin_top - layout.margin_bottom) - content_height).max(0.0)
                }
                _ => 0.0,
            }
        } else {
            0.0
        };
        let text_x = rect.x + cell.margins.left + 2.0;
        for index in step_range.clone() {
            let Some(item) = items.get(index) else {
                continue;
            };
            let item_y = content_top + align_offset + (prefix[index] - base);
            match item {
                CellItem::Text(line) => {
                    if line.graphemes.is_empty() {
                        continue;
                    }
                    let runs: Vec<FlowRun> = line
                        .graphemes
                        .iter()
                        .map(|(_, run)| cell_run_to_flow(run))
                        .collect();
                    // 制表位（目录单元格）：宽度按右对齐制表位推进，前导填充由
                    // `append_styled_line` 依据 `paragraph.tab_stops` 绘制。
                    let mut advances: Vec<f64> = Vec::with_capacity(line.graphemes.len());
                    let mut cursor = 0.0f64;
                    for (i, (grapheme, _run)) in line.graphemes.iter().enumerate() {
                        if grapheme == "\t" {
                            let following: f64 = line
                                .graphemes
                                .iter()
                                .zip(&runs)
                                .skip(i + 1)
                                .take_while(|((g, _), _)| !matches!(g.as_str(), "\t" | "\n"))
                                .map(|((g, _), run)| {
                                    let size = run.font_size.unwrap_or(11.0);
                                    shaped_grapheme_width(
                                        g,
                                        size,
                                        registry,
                                        &style_fonts(run, g, registry, font_ids),
                                    )
                                })
                                .sum();
                            let advance = cell_tab_advance(&line.tabs, cursor, following);
                            advances.push(advance);
                            cursor += advance;
                            continue;
                        }
                        let run = &runs[i];
                        let size = run.font_size.unwrap_or(11.0);
                        let width = shaped_grapheme_width(
                            grapheme,
                            size,
                            registry,
                            &style_fonts(run, grapheme, registry, font_ids),
                        );
                        advances.push(width);
                        cursor += width;
                    }
                    let refs: Vec<(&str, &FlowRun, f64)> = line
                        .graphemes
                        .iter()
                        .zip(&runs)
                        .zip(&advances)
                        .map(|(((grapheme, _), run), advance)| (grapheme.as_str(), run, *advance))
                        .collect();
                    let fallback_size = 11.0;
                    let baseline = item_y + line.before + line.height * 0.78;
                    // 单元格段落对齐（`w:jc`）：按文本区宽度相对行宽偏移。
                    let total: f64 = advances.iter().sum();
                    let text_area =
                        (rect.width - cell.margins.left - cell.margins.right - 4.0).max(1.0);
                    let align_offset = match line.align {
                        CellAlign::Center => ((text_area - total) / 2.0).max(0.0),
                        CellAlign::Right => (text_area - total).max(0.0),
                        CellAlign::Left | CellAlign::Both => 0.0,
                    };
                    let line_x = text_x + line.indent + align_offset;
                    let tab_paragraph = FlowParagraph {
                        tab_stops: line
                            .tabs
                            .iter()
                            .map(|stop| TabStop {
                                position: stop.position,
                                alignment: match stop.alignment {
                                    CellTabAlign::Left => TabAlignment::Left,
                                    CellTabAlign::Right => TabAlignment::Right,
                                    CellTabAlign::Center => TabAlignment::Center,
                                },
                                leader: match stop.leader {
                                    CellTabLeader::None => TabLeader::None,
                                    CellTabLeader::Dot => TabLeader::Dot,
                                    CellTabLeader::Hyphen => TabLeader::Hyphen,
                                    CellTabLeader::Underscore => TabLeader::Underscore,
                                    CellTabLeader::Heavy => TabLeader::Heavy,
                                    CellTabLeader::MiddleDot => TabLeader::MiddleDot,
                                },
                            })
                            .collect(),
                        ..FlowParagraph::default()
                    };
                    append_styled_line(
                        list,
                        &refs,
                        fallback_size,
                        line_x,
                        baseline,
                        registry,
                        font_ids,
                        warnings,
                        &tab_paragraph,
                        line_x,
                    );
                }
                CellItem::Image(image, draw_width, draw_height) => {
                    list.image(
                        image.clone(),
                        Rect::new(text_x, item_y, *draw_width, *draw_height),
                    );
                }
            }
        }
    }
}

/// 单元格内容的最长不可断片段宽度（含内边距），作为 autofit 的列宽下限。
/// 数字串内部视为可断（Word 会断长数字），避免撑爆列宽。
pub(crate) fn cell_min_content_width(
    cell: &FlowTableCell,
    registry: &FontRegistry,
    font_ids: &[FontId],
) -> f64 {
    let paragraphs: Vec<Vec<CellRun>> = if cell.styled_paragraphs.len() == cell.paragraphs.len()
        && !cell.styled_paragraphs.is_empty()
    {
        cell.styled_paragraphs.clone()
    } else if cell.paragraphs.is_empty() {
        vec![vec![CellRun::plain(cell.text.clone())]]
    } else {
        cell.paragraphs
            .iter()
            .map(|paragraph| vec![CellRun::plain(paragraph.clone())])
            .collect()
    };
    let mut content = 0.0f64;
    for runs in &paragraphs {
        let mut current = 0.0f64;
        let mut previous: Option<String> = None;
        for run in runs {
            for grapheme in run.text.graphemes(true) {
                if grapheme == "\n" {
                    content = content.max(current);
                    current = 0.0;
                    previous = None;
                    continue;
                }
                if let Some(prev) = previous.as_deref() {
                    let digit_break = prev.chars().last().is_some_and(|c| c.is_ascii_digit())
                        && grapheme.chars().next().is_some_and(|c| c.is_ascii_digit());
                    if digit_break || legal_break_between(prev, grapheme) {
                        content = content.max(current);
                        current = 0.0;
                    }
                }
                current += cell_run_width(grapheme, run, run.size, registry, font_ids);
                previous = Some(grapheme.to_owned());
            }
        }
        content = content.max(current);
    }
    for drawing in &cell.drawings {
        content = content.max(drawing.width.max(1.0));
    }
    content + cell.margins.left + cell.margins.right + 4.0
}

/// 单元格内容单行铺满时的宽度（含内边距），作为 autofit 首选宽。
pub(crate) fn cell_preferred_width(
    cell: &FlowTableCell,
    registry: &FontRegistry,
    font_ids: &[FontId],
) -> f64 {
    let paragraphs: Vec<Vec<CellRun>> = if cell.styled_paragraphs.len() == cell.paragraphs.len()
        && !cell.styled_paragraphs.is_empty()
    {
        cell.styled_paragraphs.clone()
    } else if cell.paragraphs.is_empty() {
        vec![vec![CellRun::plain(cell.text.clone())]]
    } else {
        cell.paragraphs
            .iter()
            .map(|paragraph| vec![CellRun::plain(paragraph.clone())])
            .collect()
    };
    let mut content = 0.0f64;
    for runs in &paragraphs {
        // 每个 run 按 '\n' 分段，行内累加；取该段（一整行）宽度。
        let mut current = 0.0f64;
        for run in runs {
            for grapheme in run.text.graphemes(true) {
                if grapheme == "\n" {
                    content = content.max(current);
                    current = 0.0;
                    continue;
                }
                current += cell_run_width(grapheme, run, run.size, registry, font_ids);
            }
        }
        content = content.max(current);
    }
    for drawing in &cell.drawings {
        content = content.max(drawing.width.max(1.0));
    }
    (content + cell.margins.left + cell.margins.right + 4.0).min(240.0)
}

pub(crate) fn column_preferred_widths(
    table: &FlowTable,
    columns: usize,
    registry: &FontRegistry,
    font_ids: &[FontId],
) -> Vec<f64> {
    let mut pref = vec![0.0f64; columns];
    for row in &table.rows {
        let mut column = row.grid_before;
        for cell in &row.cells {
            let span = cell.grid_span.max(1);
            let per = cell_preferred_width(cell, registry, font_ids) / span as f64;
            for index in column..(column + span).min(columns) {
                if per > pref[index] {
                    pref[index] = per;
                }
            }
            column += span;
        }
    }
    pref
}

pub(crate) fn column_min_widths(
    table: &FlowTable,
    columns: usize,
    registry: &FontRegistry,
    font_ids: &[FontId],
) -> Vec<f64> {
    let mut mins = vec![0.0f64; columns];
    for row in &table.rows {
        let mut column = row.grid_before;
        for cell in &row.cells {
            let span = cell.grid_span.max(1);
            let per = cell_min_content_width(cell, registry, font_ids) / span as f64;
            for index in column..(column + span).min(columns) {
                if per > mins[index] {
                    mins[index] = per;
                }
            }
            column += span;
        }
    }
    mins
}

pub(crate) fn render_table_block(
    table: &FlowTable,
    y: &mut f64,
    list: &mut DisplayList,
    pages: &mut Vec<(DisplayList, Rect)>,
    page_number: &mut usize,
    bounds: Rect,
    top: f64,
    bottom_y: f64,
    left: f64,
    available_width: f64,
    header: Option<&HeaderFooter>,
    footer: Option<&HeaderFooter>,
    content_left: f64,
    content_right: f64,
    header_distance: f64,
    footer_distance: f64,
    even_and_odd: bool,
    page_num_fmt: &str,
    total_pages: usize,
    layout: &SectionLayout,
    column_lines: &[f64],
    registry: &FontRegistry,
    font_ids: &[FontId],
    warnings: &mut Vec<Warning>,
) {
    let mut columns = table.columns.clone();
    let natural_width = columns.iter().sum::<f64>();
    // `tblW pct` 相对版心宽；`dxa` 为绝对值；`auto`/未声明时取网格自然宽
    // （Word 不会把 auto 表拉伸到整个版心，只有内容需要时才生长）。都不得超过
    // 当前栏可用宽。
    let target_width = if let Some(pct) = table.width_pct {
        (available_width * pct / 100.0)
            .max(1.0)
            .min(available_width)
    } else if let Some(width) = table.width {
        width.min(available_width).max(1.0)
    } else if natural_width > 0.0 {
        // `tblW auto`：表宽取网格自然宽与内容首选宽的较大者（Word 会为放不下
        // 表头/内容的窄列生长），但不超过版心宽——不会像以前那样一律撑满版心。
        let pref_sum: f64 = column_preferred_widths(table, columns.len(), registry, font_ids)
            .iter()
            .sum();
        natural_width.max(pref_sum).min(available_width)
    } else {
        available_width
    };
    if columns.is_empty() {
        columns.push(target_width);
    } else if natural_width <= 0.0 {
        let equal_width = target_width / columns.len() as f64;
        columns.fill(equal_width);
    } else {
        // 有网格定义时按网格比例缩放（autofit 也以网格为首选），否则等比。
        let scale = target_width / natural_width;
        columns.iter_mut().for_each(|width| *width *= scale);
    }
    // autofit：以网格等比列宽为起点，把窄列抬到内容下限，再向内容首选宽生长；
    // 超出表宽时从高于下限的列回收，保证表宽不变。贴近 Word 的 autofit，
    // 使 `w:tblCellMar` 左右内边距生效后窄列（如「序号」）不再被压折。
    if table.autofit {
        let mins = column_min_widths(table, columns.len(), registry, font_ids);
        let prefs = column_preferred_widths(table, columns.len(), registry, font_ids);
        // 起点：网格等比列宽（不低于内容下限）。
        let mut cols: Vec<f64> = columns
            .iter()
            .zip(&mins)
            .map(|(width, min)| width.max(*min))
            .collect();
        let mut sum: f64 = cols.iter().sum();
        if sum < target_width {
            let mut deficit = target_width - sum;
            let cap: Vec<f64> = cols.iter().zip(&prefs).map(|(w, p)| w.max(*p)).collect();
            for _ in 0..4 {
                let slack: Vec<f64> = cols
                    .iter()
                    .zip(&cap)
                    .map(|(w, c)| (c - w).max(0.0))
                    .collect();
                let total: f64 = slack.iter().sum();
                if total <= 1e-6 || deficit <= 1e-6 {
                    break;
                }
                let take = deficit.min(total);
                for (index, column) in cols.iter_mut().enumerate() {
                    *column += take * slack[index] / total;
                }
                deficit = (deficit - take).max(0.0);
            }
            if deficit > 1e-6 {
                let base: f64 = cols.iter().sum();
                if base > 0.0 {
                    for column in cols.iter_mut() {
                        *column += deficit * (*column / base);
                    }
                }
            }
        } else if sum > target_width {
            let excess = sum - target_width;
            let flexible: f64 = cols.iter().zip(&mins).map(|(w, m)| (w - m).max(0.0)).sum();
            if flexible > 1e-6 {
                let take = excess.min(flexible);
                for (index, column) in cols.iter_mut().enumerate() {
                    *column -= take * (*column - mins[index]).max(0.0) / flexible;
                }
            } else {
                let scale = target_width / sum.max(1.0);
                cols.iter_mut().for_each(|width| *width *= scale);
            }
        }
        columns = cols;
    }
    let table_left = left + table.indent;
    let mut header_rows = Vec::new();
    macro_rules! new_page {
        () => {{
            pages.push((std::mem::replace(list, DisplayList::new(bounds)), bounds));
            *page_number += 1;
            *y = top;
            append_page_chrome(
                list,
                *page_number,
                page_num_fmt,
                total_pages,
                bounds,
                content_left,
                content_right,
                header,
                footer,
                header_distance,
                footer_distance,
                even_and_odd,
                registry,
                font_ids,
                warnings,
            );
            append_page_frame(list, bounds, layout, column_lines, *page_number);
            for header_index in header_rows.iter().copied() {
                let header_row = &table.rows[header_index];
                let header_layout =
                    row_layout(header_row, &columns, table_left, registry, font_ids);
                let header_height = if header_row.height_exact {
                    header_row.height.unwrap_or(18.0).max(1.0)
                } else {
                    header_layout
                        .content_height()
                        .max(header_row.height.unwrap_or(0.0))
                };
                let header_borders = effective_row_borders(table, header_index);
                let header_steps = header_layout.steps.len();
                append_table_row(
                    list,
                    header_row,
                    &header_layout,
                    *y,
                    header_height,
                    &header_borders,
                    registry,
                    font_ids,
                    warnings,
                    0..header_steps,
                    true,
                    true,
                );
                *y += header_height;
            }
        }};
    }
    for (row_index, row) in table.rows.iter().enumerate() {
        let row_borders = effective_row_borders(table, row_index);
        let row_layout = row_layout(row, &columns, table_left, registry, font_ids);
        let row_height = if row.height_exact {
            row.height.unwrap_or(18.0).max(1.0)
        } else {
            row_layout.content_height().max(row.height.unwrap_or(0.0))
        };
        let steps = &row_layout.steps;
        let total = steps.len();
        // `cantSplit`/固定行高的行必须整体放置；其余行按“步”跨页拆分（与 Word 一致）。
        // 即使单行内容高于整页，也要拆分，不能整行溢出正文底边。
        let can_split = !row.cant_split && !row.height_exact && total > 0;
        if *y + row_height <= bottom_y || total == 0 {
            append_table_row(
                list,
                row,
                &row_layout,
                *y,
                row_height,
                &row_borders,
                registry,
                font_ids,
                warnings,
                0..total,
                true,
                true,
            );
            *y += row_height;
        } else if !can_split {
            if *y > top {
                new_page!();
            }
            append_table_row(
                list,
                row,
                &row_layout,
                *y,
                row_height,
                &row_borders,
                registry,
                font_ids,
                warnings,
                0..total,
                true,
                true,
            );
            *y += row_height;
        } else {
            let mut start = 0usize;
            let mut first = true;
            loop {
                let top_margin = if first { row_layout.margin_top } else { 0.0 };
                let avail = bottom_y - *y;
                let mut acc = top_margin;
                let mut end = start;
                while end < total {
                    let is_last = end + 1 == total;
                    let extra = if is_last {
                        row_layout.margin_bottom
                    } else {
                        0.0
                    };
                    if acc + steps[end] + extra <= avail {
                        acc += steps[end];
                        end += 1;
                    } else {
                        break;
                    }
                }
                if end == start {
                    // 本页放不下任何一项：空页则强制放置至少一项，否则换页重试。
                    if *y > top {
                        new_page!();
                        continue;
                    }
                    acc = top_margin + steps[start];
                    end = start + 1;
                }
                let is_last = end == total;
                let fragment_height = acc
                    + if is_last {
                        row_layout.margin_bottom
                    } else {
                        0.0
                    };
                append_table_row(
                    list,
                    row,
                    &row_layout,
                    *y,
                    fragment_height,
                    &row_borders,
                    registry,
                    font_ids,
                    warnings,
                    start..end,
                    first,
                    is_last,
                );
                *y += fragment_height;
                if is_last {
                    break;
                }
                new_page!();
                start = end;
                first = false;
            }
        }
        if row.header {
            header_rows.push(row_index);
        }
    }
}

pub(crate) fn row_cell_span(row: &FlowTableRow, cell_index: usize) -> (usize, usize) {
    let mut start = row.grid_before;
    for (index, cell) in row.cells.iter().enumerate() {
        if index == cell_index {
            return (start, cell.grid_span);
        }
        start += cell.grid_span;
    }
    (start, 0)
}

pub(crate) fn cell_covering(row: &FlowTableRow, column: usize) -> Option<&FlowTableCell> {
    let mut current = row.grid_before;
    for cell in &row.cells {
        if column >= current && column < current + cell.grid_span {
            return Some(cell);
        }
        current += cell.grid_span;
    }
    None
}

pub(crate) fn effective_row_borders(table: &FlowTable, row_index: usize) -> Vec<CellBorders> {
    let Some(row) = table.rows.get(row_index) else {
        return Vec::new();
    };
    let mut result = Vec::new();
    for (cell_index, cell) in row.cells.iter().enumerate() {
        let (start, span) = row_cell_span(row, cell_index);
        let end = start + span;
        // 内部边：相邻单元格边框冲突解析；两侧都无显式边框时回退表格 inside 线。
        // 内部边只画一次：横向内部边由上一行的 bottom 画、纵向内部边由左侧格的
        // right 画，否则相邻两格各画一次会让内部线比外框更粗更黑。
        let left_neighbor = if start > 0 {
            cell_covering(row, start - 1)
        } else {
            None
        };
        let left = if start == 0 {
            resolve_border_pair(cell.borders.left.as_ref(), table.borders.left.as_ref())
        } else if left_neighbor.is_none() {
            // 左侧无相邻格（gridBefore 空隙）：保留自身解析结果。
            resolve_border_pair(cell.borders.left.as_ref(), table.borders.left.as_ref())
        } else {
            None
        };
        let right = match cell_covering(row, end) {
            Some(neighbor) => {
                resolve_border_pair(cell.borders.right.as_ref(), neighbor.borders.left.as_ref())
                    .or(table.borders.inside_v)
            }
            None => resolve_border_pair(cell.borders.right.as_ref(), table.borders.right.as_ref()),
        };
        let top = if row_index == 0 {
            resolve_border_pair(cell.borders.top.as_ref(), table.borders.top.as_ref())
        } else {
            // 由上一行的 bottom 画，避免重复。
            None
        };
        let bottom = if row_index + 1 >= table.rows.len() {
            resolve_border_pair(cell.borders.bottom.as_ref(), table.borders.bottom.as_ref())
        } else {
            match cell_covering(&table.rows[row_index + 1], start) {
                Some(neighbor) => {
                    resolve_border_pair(cell.borders.bottom.as_ref(), neighbor.borders.top.as_ref())
                        .or(table.borders.inside_h)
                }
                None => {
                    resolve_border_pair(cell.borders.bottom.as_ref(), table.borders.bottom.as_ref())
                        .or(table.borders.inside_h)
                }
            }
        };
        result.push(CellBorders {
            top,
            right,
            bottom,
            left,
            inside_v: None,
            inside_h: None,
        });
    }
    result
}
