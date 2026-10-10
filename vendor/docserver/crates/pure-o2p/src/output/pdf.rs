use crate::diagnostics::{ConvertError, Severity, Warning};
use crate::model::color::Color;
use crate::model::display_list::{DisplayList, DisplayOp};
use crate::model::fixed::FixedDocument;
use crate::model::geometry::{PathCommand, Point, Rect};
use crate::model::text::GlyphRun;
use std::collections::{BTreeMap, BTreeSet};
use std::hash::{Hash, Hasher};
use std::sync::Arc;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PdfOutput {
    pub bytes: Vec<u8>,
    pub warnings: Vec<Warning>,
}

pub fn render_display_list(list: &DisplayList) -> Result<Vec<u8>, ConvertError> {
    Ok(render_display_list_with_warnings(list)?.bytes)
}

pub fn render_display_list_with_warnings(list: &DisplayList) -> Result<PdfOutput, ConvertError> {
    let mut document = FixedDocument::new();
    let mut page = crate::model::fixed::FixedPage::new(list.page_size);
    page.display_list = Some(list.clone());
    document.pages.push(page);
    render_document_with_warnings(&document)
}

pub fn render_document(document: &FixedDocument) -> Result<Vec<u8>, ConvertError> {
    Ok(render_document_with_warnings(document)?.bytes)
}

pub fn render_document_with_warnings(document: &FixedDocument) -> Result<PdfOutput, ConvertError> {
    if document.pages.is_empty() {
        return Err(ConvertError::Conversion(
            "fixed document has no pages".into(),
        ));
    }
    let mut builder = PdfBuilder::default();
    let mut warnings = Vec::new();
    let pages_id = builder.reserve();
    let catalog_id = builder.reserve();
    // 先扫描整篇文档，收集每种字体的全部字形，以便一次性构建子集。
    builder.register_fonts(document)?;
    let mut page_ids = Vec::new();

    for page in &document.pages {
        let list = page
            .display_list
            .as_ref()
            .cloned()
            .unwrap_or_else(|| DisplayList::new(page.bounds));
        let content = build_content(&list, page.bounds, &mut builder, &mut warnings)?;
        let content_id = builder.stream(b"", content.as_bytes());
        let page_id = builder.reserve();
        let mut resources = String::from("<< /Font <<");
        for font in builder.fonts_for_last_page() {
            resources.push_str(&format!(" /{} {} 0 R", font.name, font.id));
        }
        resources.push_str(" >> /XObject <<");
        for image in builder.images_for_last_page() {
            resources.push_str(&format!(" /{} {} 0 R", image.name, image.id));
        }
        resources.push_str(" >> /ExtGState <<");
        for state in builder.extgstates_for_last_page() {
            resources.push_str(&format!(" /{} {} 0 R", state.name, state.id));
        }
        resources.push_str(" >> >>");
        let annotations = builder.annotations_for_last_page();
        let annotation_text = if annotations.is_empty() {
            String::new()
        } else {
            format!(
                " /Annots [{}]",
                annotations
                    .iter()
                    .map(|id| format!("{id} 0 R"))
                    .collect::<Vec<_>>()
                    .join(" ")
            )
        };
        builder.set(
            page_id,
            format!(
                "<< /Type /Page /Parent {} 0 R /MediaBox [0 0 {} {}] /Resources {} /Contents {} 0 R{} >>",
                pages_id,
                fmt(page.bounds.width),
                fmt(page.bounds.height),
                resources,
                content_id,
                annotation_text
            )
            .into_bytes(),
        );
        page_ids.push(page_id);
        builder.finish_page();
    }
    builder.set(
        pages_id,
        format!(
            "<< /Type /Pages /Kids [{}] /Count {} >>",
            page_ids
                .iter()
                .map(|id| format!("{id} 0 R"))
                .collect::<Vec<_>>()
                .join(" "),
            page_ids.len()
        )
        .into_bytes(),
    );
    builder.set(
        catalog_id,
        format!("<< /Type /Catalog /Pages {} 0 R >>", pages_id).into_bytes(),
    );
    Ok(PdfOutput {
        bytes: builder.finish(catalog_id),
        warnings,
    })
}

fn build_content(
    list: &DisplayList,
    bounds: Rect,
    builder: &mut PdfBuilder,
    warnings: &mut Vec<Warning>,
) -> Result<String, ConvertError> {
    let mut content = format!("1 0 0 -1 0 {} cm\n", fmt(bounds.height));
    let page_height = bounds.height;
    for operation in list.operations() {
        match operation {
            DisplayOp::PageSize(_) => {}
            DisplayOp::Save => content.push_str("q\n"),
            DisplayOp::Restore => content.push_str("Q\n"),
            DisplayOp::Transform(value) => {
                content.push_str(&format!(
                    "{} {} {} {} {} {} cm\n",
                    fmt(value.a),
                    fmt(value.b),
                    fmt(value.c),
                    fmt(value.d),
                    fmt(value.e),
                    fmt(value.f)
                ));
            }
            DisplayOp::Clip(rect) => content.push_str(&format_rect(*rect, "W n\n")),
            DisplayOp::Path(path) => {
                if let Some(rect) = path_as_rectangle(path) {
                    content.push_str(&format_rect(rect, "h S\n"));
                } else {
                    content.push_str(&path_content(path, "S\n"));
                }
            }
            DisplayOp::Fill { path, color } => {
                if let Some(name) = builder.alpha_state(color.a) {
                    content.push_str(&format!("/{name} gs\n"));
                }
                set_fill_color(&mut content, *color);
                content.push_str(&path_content(path, "f\n"));
            }
            DisplayOp::Stroke { path, color, width } => {
                if let Some(name) = builder.alpha_state(color.a) {
                    content.push_str(&format!("/{name} gs\n"));
                }
                set_stroke_color(&mut content, *color);
                content.push_str(&format!("{} w\n", fmt(*width)));
                content.push_str(&path_content(path, "S\n"));
            }
            DisplayOp::Image { image, bounds } => {
                match builder.image_object(&image.data, &image.content_type) {
                    Some(name) => {
                        // Page content runs under a top-left `1 0 0 -1 0 H cm`,
                        // which mirrors images vertically; negate the image
                        // height and shift its origin down to cancel that flip.
                        content.push_str(&format!(
                            "q {} 0 0 {} {} {} cm /{} Do Q\n",
                            fmt(bounds.width),
                            fmt(-bounds.height),
                            fmt(bounds.x),
                            fmt(bounds.y + bounds.height),
                            name
                        ));
                    }
                    None => warnings.push(Warning {
                        severity: Severity::Warning,
                        message: format!("unsupported image format {}", image.content_type),
                        location: None,
                    }),
                }
            }
            DisplayOp::GlyphRun { run, origin } => {
                let font = builder.font_for_run(run, warnings)?;
                content.push_str(&glyph_content(run, *origin, &font));
            }
            DisplayOp::Link { bounds, target } => {
                builder.annotation(*bounds, page_height, target.clone())
            }
        }
    }
    Ok(content)
}

fn set_fill_color(content: &mut String, color: Color) {
    content.push_str(&format!(
        "{} {} {} rg\n",
        color.r as f64 / 255.0,
        color.g as f64 / 255.0,
        color.b as f64 / 255.0
    ));
}

fn set_stroke_color(content: &mut String, color: Color) {
    content.push_str(&format!(
        "{} {} {} RG\n",
        color.r as f64 / 255.0,
        color.g as f64 / 255.0,
        color.b as f64 / 255.0
    ));
}

fn quad_to_cubic(control: Point, point: Point) -> String {
    // Caller only supplies the quadratic control point; approximate with a
    // cubic whose second control point is the endpoint (a close match for the
    // short segments office shapes use).
    format!(
        "{} {} {} {} {} {} c\n",
        fmt(control.x),
        fmt(control.y),
        fmt(point.x),
        fmt(point.y),
        fmt(point.x),
        fmt(point.y)
    )
}

fn path_content(path: &crate::model::geometry::Path, suffix: &str) -> String {
    let mut content = String::new();
    for command in &path.commands {
        match command {
            PathCommand::MoveTo(point) => {
                content.push_str(&format!("{} {} m\n", fmt(point.x), fmt(point.y)))
            }
            PathCommand::LineTo(point) => {
                content.push_str(&format!("{} {} l\n", fmt(point.x), fmt(point.y)))
            }
            PathCommand::QuadTo { control, to } => content.push_str(&quad_to_cubic(*control, *to)),
            PathCommand::CubicTo {
                control1,
                control2,
                to,
            } => content.push_str(&format!(
                "{} {} {} {} {} {} c\n",
                fmt(control1.x),
                fmt(control1.y),
                fmt(control2.x),
                fmt(control2.y),
                fmt(to.x),
                fmt(to.y)
            )),
            PathCommand::Close => content.push_str(&format!("h {suffix}")),
        }
    }
    if !path
        .commands
        .iter()
        .any(|command| matches!(command, PathCommand::Close))
    {
        content.push_str(suffix);
    }
    content
}

fn glyph_content(run: &GlyphRun, origin: Point, font: &FontResource) -> String {
    // 普通文本无需 q/Q：填充色由每个绘制操作自行设置；合成加粗会改动线宽，
    // 因此只在那种情况下用 q/Q 隔离图形状态。
    let mut content = String::new();
    if run.synthetic_bold {
        content.push_str("q\n");
    }
    set_fill_color(&mut content, run.color);
    if run.synthetic_bold {
        set_stroke_color(&mut content, run.color);
        content.push_str(&format!("{} w\n", fmt(run.font_size.0 / 40.0)));
    }
    content.push_str(&format!("BT /{} {} Tf ", font.name, fmt(run.font_size.0)));
    if run.synthetic_bold {
        content.push_str("2 Tr ");
    }
    let mut pen_x = origin.x;
    for glyph in &run.glyphs {
        let bytes = if font.embedded {
            let gid = glyph.glyph_id.min(u16::MAX as u32) as u16;
            // CFF 子集化会重排字形，内容流必须写重排后的 CID；glyf 路径 identity。
            let code = font
                .gid_to_cid
                .as_ref()
                .and_then(|mapping| mapping.get(&gid).copied())
                .unwrap_or(gid);
            format!("{code:04X}")
        } else {
            // Type3 回退：优先使用字形 id 作为字符码，超出 0-255 时用分配到的码位。
            let code = font
                .codes
                .as_ref()
                .and_then(|codes| codes.get(&glyph.glyph_id).copied())
                .unwrap_or(glyph.glyph_id.min(255) as u8);
            format!("{code:02X}")
        };
        // Shaping offsets use a Y-up baseline; display-list coordinates are Y-down.
        // Synthetic italic (`run.italic`) applies a shear to the text matrix.
        if run.italic {
            content.push_str(&format!(
                "1 0 0.21 -1 {} {} Tm <{}> Tj ",
                fmt(pen_x + glyph.offset.x),
                fmt(origin.y - glyph.offset.y),
                bytes
            ));
        } else {
            content.push_str(&format!(
                "1 0 0 -1 {} {} Tm <{}> Tj ",
                fmt(pen_x + glyph.offset.x),
                fmt(origin.y - glyph.offset.y),
                bytes
            ));
        }
        pen_x += glyph.advance;
    }
    content.push_str("ET\n");
    if run.synthetic_bold {
        content.push_str("Q\n");
    }
    content
}

fn format_rect(rect: Rect, suffix: &str) -> String {
    format!(
        "{} {} {} {} re {}",
        fmt(rect.x),
        fmt(rect.y),
        fmt(rect.width),
        fmt(rect.height),
        suffix
    )
}

fn path_as_rectangle(path: &crate::model::geometry::Path) -> Option<Rect> {
    let [PathCommand::MoveTo(top_left), PathCommand::LineTo(top_right), PathCommand::LineTo(bottom_right), PathCommand::LineTo(bottom_left), PathCommand::Close] =
        path.commands.as_slice()
    else {
        return None;
    };

    if top_left.y != top_right.y
        || top_right.x != bottom_right.x
        || bottom_right.y != bottom_left.y
        || bottom_left.x != top_left.x
    {
        return None;
    }

    Some(Rect::new(
        top_left.x,
        top_left.y,
        top_right.x - top_left.x,
        bottom_left.y - top_left.y,
    ))
}

fn pdf_name(value: &str) -> String {
    let mut name = value
        .chars()
        .map(|character| {
            if character.is_ascii_alphanumeric() || character == '-' || character == '_' {
                character
            } else {
                '_'
            }
        })
        .collect::<String>();
    if name.is_empty() {
        name.push_str("EmbeddedFont");
    }
    name
}

fn unicode_mappings(run: &GlyphRun) -> BTreeMap<u16, String> {
    let mut mappings = BTreeMap::new();
    let Some(source) = run.source_text.as_deref() else {
        return mappings;
    };
    for glyph in &run.glyphs {
        let start = glyph.cluster as usize;
        if start >= source.len() || !source.is_char_boundary(start) {
            continue;
        }
        let end = run
            .glyphs
            .iter()
            .map(|other| other.cluster as usize)
            .filter(|&cluster| cluster > start && cluster <= source.len())
            .min()
            .unwrap_or(source.len());
        let text = &source[start..end];
        let unicode = text
            .encode_utf16()
            .map(|unit| format!("{unit:04X}"))
            .collect::<String>();
        if !unicode.is_empty() {
            mappings
                .entry(glyph.glyph_id.min(u16::MAX as u32) as u16)
                .or_insert(unicode);
        }
    }
    mappings
}

/// 把「原始字形 id -> Unicode」的映射改写为「PDF CID -> Unicode」。CFF 子集化
/// 后 CID 与原始字形 id 不同，内容流和 ToUnicode 都以此为准；`gid_to_cid`
/// 为 None 时保持不变（glyf 路径 CID 即原始字形 id）。
fn remap_mappings(
    mappings: &BTreeMap<u16, String>,
    gid_to_cid: Option<&BTreeMap<u16, u16>>,
) -> BTreeMap<u16, String> {
    match gid_to_cid {
        None => mappings.clone(),
        Some(map) => mappings
            .iter()
            .filter_map(|(gid, unicode)| map.get(gid).map(|cid| (*cid, unicode.clone())))
            .collect(),
    }
}

fn to_unicode_cmap(mappings: &BTreeMap<u16, String>) -> Vec<u8> {
    let mut cmap = String::from(
        "/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def\n/CMapName /Adobe-Identity-UCS def\n/CMapType 2 def\n1 begincodespacerange\n<0000> <FFFF>\nendcodespacerange\n",
    );
    cmap.push_str(&format!("{} beginbfchar\n", mappings.len()));
    for (glyph_id, unicode) in mappings {
        cmap.push_str(&format!("<{glyph_id:04X}> <{unicode}>\n"));
    }
    cmap.push_str("endbfchar\nendcmap\nCMapName currentdict /CMap defineresource pop\nend\nend\n");
    cmap.into_bytes()
}

fn fmt(value: f64) -> String {
    if value.fract() == 0.0 {
        format!("{value:.0}")
    } else {
        format!("{value:.4}")
            .trim_end_matches('0')
            .trim_end_matches('.')
            .to_owned()
    }
}

/// 读取大端 u16。
fn read_u16(data: &[u8], offset: usize) -> Option<u16> {
    let bytes = data.get(offset..offset + 2)?;
    Some(u16::from_be_bytes([bytes[0], bytes[1]]))
}

/// 读取大端 i16。
fn read_i16(data: &[u8], offset: usize) -> Option<i16> {
    let bytes = data.get(offset..offset + 2)?;
    Some(i16::from_be_bytes([bytes[0], bytes[1]]))
}

/// 读取大端 u32。
fn read_u32(data: &[u8], offset: usize) -> Option<u32> {
    let bytes = data.get(offset..offset + 4)?;
    Some(u32::from_be_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]))
}

/// 解析 `loca` 表为每个字形的起始偏移（共 numGlyphs + 1 项）。
fn parse_loca(loca: &[u8], format: i16, num_glyphs: u16) -> Option<Vec<u32>> {
    let count = usize::from(num_glyphs) + 1;
    let mut offsets = Vec::with_capacity(count);
    if format == 0 {
        if loca.len() < count * 2 {
            return None;
        }
        for index in 0..count {
            let value = read_u16(loca, index * 2)?;
            offsets.push(u32::from(value) * 2);
        }
    } else {
        if loca.len() < count * 4 {
            return None;
        }
        for index in 0..count {
            offsets.push(read_u32(loca, index * 4)?);
        }
    }
    Some(offsets)
}

/// 返回某个字形在 `glyf` 表中的原始数据切片；空字形返回空切片。
fn glyph_data<'a>(glyf: &'a [u8], offsets: &[u32], glyph_id: u16) -> Option<&'a [u8]> {
    let start = usize::try_from(*offsets.get(usize::from(glyph_id))?).ok()?;
    let end = usize::try_from(*offsets.get(usize::from(glyph_id) + 1)?).ok()?;
    if start == end {
        return Some(&[]);
    }
    if end < start {
        return None;
    }
    glyf.get(start..end)
}

/// 解析复合字形的组件字形 id 列表。`data` 必须从字形头部开始。
fn composite_components(data: &[u8]) -> Option<Vec<u16>> {
    let mut components = Vec::new();
    let mut offset = 10usize;
    loop {
        let flags = read_u16(data, offset)?;
        components.push(read_u16(data, offset + 2)?);
        offset += 4;
        if flags & 0x0001 != 0 {
            offset += 4;
        } else {
            offset += 2;
        }
        if flags & 0x0008 != 0 {
            offset += 2;
        } else if flags & 0x0040 != 0 {
            offset += 4;
        } else if flags & 0x0080 != 0 {
            offset += 8;
        }
        if flags & 0x0020 == 0 {
            break;
        }
    }
    Some(components)
}

/// 计算字形闭包：所有直接使用的字形，以及复合字形递归引用的组件。
fn collect_glyph_closure(
    glyf: &[u8],
    offsets: &[u32],
    used: &BTreeSet<u16>,
    num_glyphs: u16,
) -> Option<BTreeSet<u16>> {
    let mut closure = BTreeSet::new();
    let mut stack: Vec<u16> = used.iter().copied().collect();
    // 字形 0（.notdef）始终保留。
    stack.push(0);
    while let Some(glyph_id) = stack.pop() {
        if glyf.is_empty() && glyph_id == 0 {
            closure.insert(0);
            continue;
        }
        if !closure.insert(glyph_id) {
            continue;
        }
        if glyph_id >= num_glyphs {
            return None;
        }
        let data = glyph_data(glyf, offsets, glyph_id)?;
        if data.len() >= 2 {
            let contours = i16::from_be_bytes([data[0], data[1]]);
            if contours < 0 {
                for component in composite_components(data)? {
                    if !closure.contains(&component) {
                        stack.push(component);
                    }
                }
            }
        }
    }
    Some(closure)
}

/// 把复合字形中的组件字形 id 重写为子集内的紧凑 id。
fn remap_composite(data: &mut [u8], mapping: &BTreeMap<u16, u16>) -> Option<()> {
    let mut offset = 10usize;
    loop {
        let flags = read_u16(data, offset)?;
        let old_id = read_u16(data, offset + 2)?;
        let new_id = *mapping.get(&old_id)?;
        data[offset + 2..offset + 4].copy_from_slice(&new_id.to_be_bytes());
        offset += 4;
        if flags & 0x0001 != 0 {
            offset += 4;
        } else {
            offset += 2;
        }
        if flags & 0x0008 != 0 {
            offset += 2;
        } else if flags & 0x0040 != 0 {
            offset += 4;
        } else if flags & 0x0080 != 0 {
            offset += 8;
        }
        if flags & 0x0020 == 0 {
            break;
        }
    }
    Some(())
}

/// 子集化结果：新的字体程序，以及原始字形 id 到紧凑新 id 的映射。
struct FontSubset {
    data: Vec<u8>,
    cid_to_gid: BTreeMap<u16, u16>,
}

/// 计算 sfnt 表的校验和（按 4 字节对齐，尾部补零）。
fn table_checksum(data: &[u8]) -> u32 {
    let mut sum = 0u32;
    let mut chunks = data.chunks_exact(4);
    for chunk in &mut chunks {
        sum = sum.wrapping_add(u32::from_be_bytes([chunk[0], chunk[1], chunk[2], chunk[3]]));
    }
    let remainder = chunks.remainder();
    if !remainder.is_empty() {
        let mut padded = [0u8; 4];
        padded[..remainder.len()].copy_from_slice(remainder);
        sum = sum.wrapping_add(u32::from_be_bytes(padded));
    }
    sum
}

/// 由若干（标签, 数据）表组装一个最小的 sfnt 文件。
fn build_sfnt(tables: &[(u32, Vec<u8>)]) -> Vec<u8> {
    let mut sorted = tables.to_vec();
    sorted.sort_by_key(|(tag, _)| *tag);
    let num_tables = sorted.len() as u16;
    // floor(log2(numTables))，numTables 为 0 时取 0。
    let entry_selector = if num_tables == 0 {
        0u32
    } else {
        31 - u32::from(num_tables).leading_zeros()
    };
    let search_range = ((1u32 << entry_selector) * 16) as u16;
    let range_shift = num_tables.wrapping_mul(16).wrapping_sub(search_range);
    let entry_selector = entry_selector as u16;

    let mut output = Vec::new();
    output.extend_from_slice(&0x0001_0000u32.to_be_bytes());
    output.extend_from_slice(&num_tables.to_be_bytes());
    output.extend_from_slice(&search_range.to_be_bytes());
    output.extend_from_slice(&entry_selector.to_be_bytes());
    output.extend_from_slice(&range_shift.to_be_bytes());

    let mut offset = 12 + 16 * sorted.len();
    let mut records = Vec::with_capacity(sorted.len());
    let mut body = Vec::new();
    for (tag, bytes) in &sorted {
        let checksum = table_checksum(bytes);
        records.push((*tag, checksum, offset as u32, bytes.len() as u32));
        body.extend_from_slice(bytes);
        while body.len() % 4 != 0 {
            body.push(0);
        }
        offset = 12 + 16 * sorted.len() + body.len();
    }
    for (tag, checksum, table_offset, length) in records {
        output.extend_from_slice(&tag.to_be_bytes());
        output.extend_from_slice(&checksum.to_be_bytes());
        output.extend_from_slice(&table_offset.to_be_bytes());
        output.extend_from_slice(&length.to_be_bytes());
    }
    output.extend_from_slice(&body);
    output
}

/// 拷贝并修补一个既有表，失败时返回 None。
fn copy_table(raw: &ttf_parser::RawFace<'_>, tag: [u8; 4]) -> Option<Vec<u8>> {
    raw.table(ttf_parser::Tag::from_bytes(&tag))
        .map(|bytes| bytes.to_vec())
}

/// 构建 glyf 子集。任一步失败返回 None，调用方回退为完整字体嵌入。
///
/// 保留 `glyf/loca/head/maxp/hhea/hmtx` 与 `name/post/OS/2/cvt/fpgm/prep/gasp`，
/// 丢弃解析信息与排版表（cmap、GSUB、GPOS 等在重编号后都不再成立）。
fn build_font_subset(font_bytes: &[u8], used: &BTreeSet<u16>) -> Option<FontSubset> {
    let face = ttf_parser::Face::parse(font_bytes, 0).ok()?;
    let num_glyphs = face.number_of_glyphs();
    let raw = face.raw_face();
    let glyf = raw.table(ttf_parser::Tag::from_bytes(b"glyf"))?;
    let loca = raw.table(ttf_parser::Tag::from_bytes(b"loca"))?;
    let head = raw.table(ttf_parser::Tag::from_bytes(b"head"))?;
    let maxp = raw.table(ttf_parser::Tag::from_bytes(b"maxp"))?;
    let hhea = raw.table(ttf_parser::Tag::from_bytes(b"hhea"))?;
    if head.len() < 54 || maxp.len() < 6 || hhea.len() < 36 {
        return None;
    }
    let loca_format = read_i16(head, 50)?;
    let offsets = parse_loca(loca, loca_format, num_glyphs)?;

    let closure = collect_glyph_closure(glyf, &offsets, used, num_glyphs)?;
    if closure.is_empty() {
        return None;
    }
    // 保持字形 0 位于新 id 0；其余按原始 id 升序紧凑编号。
    let mut mapping = BTreeMap::new();
    for (new_id, old_id) in closure.iter().enumerate() {
        mapping.insert(*old_id, u16::try_from(new_id).ok()?);
    }

    let mut new_glyf = Vec::new();
    let mut new_offsets = Vec::with_capacity(closure.len() + 1);
    new_offsets.push(0u32);
    for old_id in &closure {
        let mut data = glyph_data(glyf, &offsets, *old_id)?.to_vec();
        if data.len() >= 2 {
            let contours = i16::from_be_bytes([data[0], data[1]]);
            if contours < 0 {
                remap_composite(&mut data, &mapping)?;
            }
        }
        new_glyf.extend_from_slice(&data);
        while new_glyf.len() % 2 != 0 {
            new_glyf.push(0);
        }
        new_offsets.push(u32::try_from(new_glyf.len()).ok()?);
    }

    let short_loca = new_glyf.len() <= 0x1FFFE;
    let mut new_loca = Vec::new();
    for offset in &new_offsets {
        if short_loca {
            new_loca.extend_from_slice(&((*offset / 2) as u16).to_be_bytes());
        } else {
            new_loca.extend_from_slice(&offset.to_be_bytes());
        }
    }

    let mut new_head = head.to_vec();
    new_head[8..12].fill(0); // checkSumAdjustment 稍后不再适用，置零。
    let loca_format_value: i16 = if short_loca { 0 } else { 1 };
    new_head[50..52].copy_from_slice(&loca_format_value.to_be_bytes());

    let mut new_maxp = maxp.to_vec();
    let new_count = u16::try_from(closure.len()).ok()?;
    new_maxp[4..6].copy_from_slice(&new_count.to_be_bytes());

    let mut new_hhea = hhea.to_vec();
    new_hhea[34..36].copy_from_slice(&new_count.to_be_bytes());

    // 重建 hmtx，使每个新字形都带有完整的水平度量。
    let mut new_hmtx = Vec::with_capacity(closure.len() * 4);
    for old_id in &closure {
        let advance = face
            .glyph_hor_advance(ttf_parser::GlyphId(*old_id))
            .unwrap_or(0);
        let bearing = face
            .glyph_hor_side_bearing(ttf_parser::GlyphId(*old_id))
            .unwrap_or(0);
        new_hmtx.extend_from_slice(&advance.to_be_bytes());
        new_hmtx.extend_from_slice(&bearing.to_be_bytes());
    }

    let mut tables: Vec<(u32, Vec<u8>)> = Vec::new();
    tables.push((ttf_parser::Tag::from_bytes(b"head").0, new_head));
    tables.push((ttf_parser::Tag::from_bytes(b"hhea").0, new_hhea));
    tables.push((ttf_parser::Tag::from_bytes(b"maxp").0, new_maxp));
    tables.push((ttf_parser::Tag::from_bytes(b"hmtx").0, new_hmtx));
    tables.push((ttf_parser::Tag::from_bytes(b"loca").0, new_loca));
    tables.push((ttf_parser::Tag::from_bytes(b"glyf").0, new_glyf));
    for tag in [
        b"name", b"post", b"OS/2", b"cvt ", b"fpgm", b"prep", b"gasp",
    ] {
        if let Some(bytes) = copy_table(raw, *tag) {
            tables.push((ttf_parser::Tag::from_bytes(tag).0, bytes));
        }
    }

    Some(FontSubset {
        data: build_sfnt(&tables),
        cid_to_gid: mapping,
    })
}

/// 生成稀疏的 `/W` 数组内容：连续 CID 合并为一个区间。
fn format_widths(widths: &BTreeMap<u16, f64>) -> String {
    let mut parts = Vec::new();
    let mut iter = widths.iter().peekable();
    while let Some((&start, _)) = iter.peek() {
        let mut group = Vec::new();
        let mut expected = u32::from(start);
        while let Some((&cid, &width)) = iter.peek() {
            if u32::from(cid) != expected {
                break;
            }
            group.push(fmt(width));
            expected += 1;
            iter.next();
        }
        parts.push(format!("{start} [{}]", group.join(" ")));
    }
    parts.join(" ")
}

/// 生成 CIDToGIDMap 流数据：每个 CID 两字节大端，未列出的 CID 映射到 0。
fn cid_to_gid_bytes(mapping: &BTreeMap<u16, u16>) -> Vec<u8> {
    let max_cid = mapping.keys().copied().max().unwrap_or(0);
    let mut data = vec![0u8; (usize::from(max_cid) + 1) * 2];
    for (cid, gid) in mapping {
        let offset = usize::from(*cid) * 2;
        data[offset..offset + 2].copy_from_slice(&gid.to_be_bytes());
    }
    data
}

#[derive(Default)]
struct PdfBuilder {
    objects: Vec<Option<Vec<u8>>>,
    images: Vec<ImageObject>,
    page_images: Vec<ImageObject>,
    page_annotations: Vec<usize>,
    page_fonts: Vec<FontResource>,
    page_extgstates: Vec<ExtGStateObject>,
    extgstate_cache: BTreeMap<u8, (String, usize)>,
    next_extgstate_id: usize,
    font_cache: BTreeMap<FontCacheKey, CachedFont>,
    /// 按字体程序分配地址缓存的哈希，避免对同一份大字体反复哈希。
    font_hash_by_ptr: BTreeMap<usize, u64>,
    next_font_id: usize,
}

#[derive(Clone)]
struct FontResource {
    id: usize,
    name: String,
    embedded: bool,
    /// Type3 回退时字形 id 到字符码的映射；嵌入字体为 None。
    codes: Option<BTreeMap<u32, u8>>,
    /// 嵌入字体中「原始字形 id -> PDF CID」的映射。CFF 子集化后 CID 被重排，
    /// 内容流与 ToUnicode 都要用它；glyf 路径 CID 即原始 id，为 None（identity）。
    gid_to_cid: Option<Arc<BTreeMap<u16, u16>>>,
}

#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord)]
struct FontCacheKey {
    family: String,
    bytes_hash: u64,
}

struct CachedFont {
    resource: FontResource,
    to_unicode: usize,
    mappings: BTreeMap<u16, String>,
}

/// 同一份字体数据在一次渲染中被用到的全部字形与 Unicode 映射。
struct FontUsage {
    bytes: Arc<Vec<u8>>,
    glyphs: BTreeSet<u16>,
    mappings: BTreeMap<u16, String>,
}

struct ImageObject {
    id: usize,
    name: String,
}

struct ExtGStateObject {
    id: usize,
    name: String,
}

impl PdfBuilder {
    fn reserve(&mut self) -> usize {
        self.objects.push(None);
        self.objects.len()
    }
    fn set(&mut self, id: usize, body: Vec<u8>) {
        self.objects[id - 1] = Some(body);
    }
    fn stream(&mut self, prefix: &[u8], data: &[u8]) -> usize {
        let id = self.reserve();
        let mut body =
            format!("<< /Length {} >>\nstream\n", prefix.len() + data.len()).into_bytes();
        body.extend_from_slice(prefix);
        body.extend_from_slice(data);
        body.extend_from_slice(b"\nendstream");
        self.set(id, body);
        id
    }
    fn set_stream(&mut self, id: usize, prefix: &[u8], data: &[u8]) {
        let mut body =
            format!("<< /Length {} >>\nstream\n", prefix.len() + data.len()).into_bytes();
        body.extend_from_slice(prefix);
        body.extend_from_slice(data);
        body.extend_from_slice(b"\nendstream");
        self.set(id, body);
    }
    /// 写入一个使用 Flate 压缩的流对象。
    fn stream_filtered(&mut self, filter: &str, data: &[u8]) -> usize {
        let compressed = deflate(data);
        let id = self.reserve();
        let mut body = format!(
            "<< /Length {} /Filter /{} >>\nstream\n",
            compressed.len(),
            filter
        )
        .into_bytes();
        body.extend_from_slice(&compressed);
        body.extend_from_slice(b"\nendstream");
        self.set(id, body);
        id
    }
    /// 写入一个带 `/Subtype` 的字体程序流（如 `FontFile3` 的 `/OpenType`）。
    fn stream_typed(&mut self, subtype: &str, data: &[u8]) -> usize {
        let id = self.reserve();
        let mut body = format!(
            "<< /Length {} /Subtype /{} >>\nstream\n",
            data.len(),
            subtype
        )
        .into_bytes();
        body.extend_from_slice(data);
        body.extend_from_slice(b"\nendstream");
        self.set(id, body);
        id
    }
    /// Register (once per alpha value) a transparency group and return its
    /// resource name, or `None` for fully opaque colours.
    fn alpha_state(&mut self, alpha: u8) -> Option<String> {
        if alpha >= 255 {
            return None;
        }
        if let Some((name, id)) = self.extgstate_cache.get(&alpha).cloned() {
            if !self.page_extgstates.iter().any(|state| state.id == id) {
                self.page_extgstates.push(ExtGStateObject {
                    id,
                    name: name.clone(),
                });
            }
            return Some(name);
        }
        let name = format!("GS{}", self.next_extgstate_id + 1);
        self.next_extgstate_id += 1;
        let value = f64::from(alpha) / 255.0;
        let id = self.reserve();
        self.set(
            id,
            format!(
                "<< /Type /ExtGState /ca {} /CA {} >>",
                fmt(value),
                fmt(value)
            )
            .into_bytes(),
        );
        self.extgstate_cache.insert(alpha, (name.clone(), id));
        self.page_extgstates.push(ExtGStateObject {
            id,
            name: name.clone(),
        });
        Some(name)
    }
    /// Embed an image and return its XObject resource name.
    fn image_object(&mut self, data: &[u8], content_type: &str) -> Option<String> {
        let (width, height, colorspace, filter, samples, smask) = match content_type {
            "image/jpeg" => {
                let (width, height, components) = jpeg_dimensions(data).unwrap_or((1, 1, 3));
                let colorspace = if components == 1 {
                    "DeviceGray"
                } else {
                    "DeviceRGB"
                };
                (
                    width,
                    height,
                    colorspace.to_owned(),
                    "DCTDecode",
                    data.to_vec(),
                    None,
                )
            }
            "image/png" | "image/gif" | "image/bmp" | "image/tiff" | "image/webp" => {
                let decoded = image::load_from_memory(data).ok()?.to_rgba8();
                let (width, height) = decoded.dimensions();
                let mut rgb = Vec::with_capacity((width * height * 3) as usize);
                let mut alpha = Vec::with_capacity((width * height) as usize);
                let mut has_alpha = false;
                for pixel in decoded.pixels() {
                    rgb.extend_from_slice(&pixel.0[0..3]);
                    alpha.push(pixel.0[3]);
                    has_alpha |= pixel.0[3] != 255;
                }
                let smask = has_alpha.then(|| (width, height, deflate(&alpha)));
                (
                    width,
                    height,
                    "DeviceRGB".to_owned(),
                    "FlateDecode",
                    deflate(&rgb),
                    smask,
                )
            }
            _ => return None,
        };
        let smask_id = smask.map(|(width, height, bytes)| {
            let mut body = format!(
                "<< /Type /XObject /Subtype /Image /Width {width} /Height {height} /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /FlateDecode /Length {} >>\nstream\n",
                bytes.len()
            )
            .into_bytes();
            body.extend_from_slice(&bytes);
            body.extend_from_slice(b"\nendstream");
            let id = self.reserve();
            self.set(id, body);
            id
        });
        let mut body = format!(
            "<< /Type /XObject /Subtype /Image /Width {width} /Height {height} /ColorSpace /{colorspace} /BitsPerComponent 8 /Filter /{filter}"
        )
        .into_bytes();
        if let Some(smask_id) = smask_id {
            body.extend_from_slice(format!(" /SMask {smask_id} 0 R").as_bytes());
        }
        body.extend_from_slice(format!(" /Length {} >>\nstream\n", samples.len()).as_bytes());
        body.extend_from_slice(&samples);
        body.extend_from_slice(b"\nendstream");
        let id = self.reserve();
        self.set(id, body);
        let name = format!("Im{}", self.images.len() + 1);
        self.images.push(ImageObject {
            id,
            name: name.clone(),
        });
        self.page_images.push(ImageObject {
            id,
            name: name.clone(),
        });
        Some(name)
    }
    fn annotation(&mut self, bounds: Rect, page_height: f64, target: String) {
        let id = self.reserve();
        self.set(
            id,
            format!(
                "<< /Type /Annot /Subtype /Link /Rect [{} {} {} {}] /Border [0 0 0] /A << /S /URI /URI ({}) >> >>",
                fmt(bounds.x),
                fmt(page_height - bounds.y - bounds.height),
                fmt(bounds.x + bounds.width),
                fmt(page_height - bounds.y),
                escape_pdf_string(&target)
            )
            .into_bytes(),
        );
        self.page_annotations.push(id);
    }
    /// 计算字体缓存键；按 Arc 地址缓存哈希，避免重复哈希大字体。
    fn font_cache_key(&mut self, family: &str, bytes: &Arc<Vec<u8>>) -> FontCacheKey {
        let pointer = Arc::as_ptr(bytes) as usize;
        let bytes_hash = if let Some(hash) = self.font_hash_by_ptr.get(&pointer) {
            *hash
        } else {
            let hash = hash_font_bytes(bytes);
            self.font_hash_by_ptr.insert(pointer, hash);
            hash
        };
        FontCacheKey {
            family: family.to_owned(),
            bytes_hash,
        }
    }
    /// 扫描整篇文档，统计每种嵌入字体实际使用的字形与 Unicode 映射，并构建子集。
    fn register_fonts(&mut self, document: &FixedDocument) -> Result<(), ConvertError> {
        let mut usage: BTreeMap<FontCacheKey, FontUsage> = BTreeMap::new();
        for page in &document.pages {
            let Some(list) = page.display_list.as_ref() else {
                continue;
            };
            for operation in list.operations() {
                if let DisplayOp::GlyphRun { run, .. } = operation {
                    let Some(bytes) = run.font_bytes.as_ref() else {
                        continue;
                    };
                    let key = self.font_cache_key(&run.font_family, bytes);
                    let entry = usage.entry(key).or_insert_with(|| FontUsage {
                        bytes: Arc::clone(bytes),
                        glyphs: BTreeSet::new(),
                        mappings: BTreeMap::new(),
                    });
                    for glyph in &run.glyphs {
                        if glyph.glyph_id <= u32::from(u16::MAX) {
                            entry.glyphs.insert(glyph.glyph_id as u16);
                        }
                    }
                    for (glyph_id, unicode) in unicode_mappings(run) {
                        entry.mappings.entry(glyph_id).or_insert(unicode);
                    }
                }
            }
        }
        for (key, usage) in usage {
            self.build_embedded_font(key, &usage)?;
        }
        Ok(())
    }
    fn font_for_run(
        &mut self,
        run: &GlyphRun,
        warnings: &mut Vec<Warning>,
    ) -> Result<FontResource, ConvertError> {
        if let Some(bytes) = &run.font_bytes {
            let key = self.font_cache_key(&run.font_family, bytes);
            // 正常情况下 register_fonts 已构建好；若没有则就地补建。
            if !self.font_cache.contains_key(&key) {
                let mut usage = FontUsage {
                    bytes: Arc::clone(bytes),
                    glyphs: BTreeSet::new(),
                    mappings: BTreeMap::new(),
                };
                for glyph in &run.glyphs {
                    if glyph.glyph_id <= u32::from(u16::MAX) {
                        usage.glyphs.insert(glyph.glyph_id as u16);
                    }
                }
                usage.mappings = unicode_mappings(run);
                self.build_embedded_font(key.clone(), &usage)?;
            }
            let mappings = unicode_mappings(run);
            let (resource, to_unicode, cmap) = if let Some(cached) = self.font_cache.get_mut(&key) {
                // CFF 子集化重排了 CID，ToUnicode 也要按新 CID 建表。
                let remap = cached.resource.gid_to_cid.clone();
                for (glyph_id, unicode) in remap_mappings(&mappings, remap.as_deref()) {
                    cached.mappings.entry(glyph_id).or_insert(unicode);
                }
                (
                    cached.resource.clone(),
                    cached.to_unicode,
                    to_unicode_cmap(&cached.mappings),
                )
            } else {
                return Err(ConvertError::Conversion(
                    "embedded font resource was not registered".into(),
                ));
            };
            self.set_stream(to_unicode, b"", &cmap);
            self.bind_page_font(resource.clone());
            Ok(resource)
        } else {
            warnings.push(Warning {
                severity: Severity::Warning,
                message: format!(
                    "glyph run {} has no font data; using Type3 fallback",
                    run.font_family
                ),
                location: None,
            });
            let resource = self.fallback_font(run);
            self.bind_page_font(resource.clone());
            Ok(resource)
        }
    }
    fn bind_page_font(&mut self, resource: FontResource) {
        if !self.page_fonts.iter().any(|font| font.id == resource.id) {
            self.page_fonts.push(resource);
        }
    }
    /// 构建一份嵌入字体资源：glyf 走自带的子集器（FontFile2/CIDFontType2），
    /// CFF 走 `subsetter`（FontFile3/CIDFontType0）。两者都保证内容流的
    /// CID 与字体程序一致，失败时返回错误而不是产出损坏 PDF。
    fn build_embedded_font(
        &mut self,
        key: FontCacheKey,
        usage: &FontUsage,
    ) -> Result<(), ConvertError> {
        if self.font_cache.contains_key(&key) {
            return Ok(());
        }
        let bytes = usage.bytes.as_slice();
        let face = ttf_parser::Face::parse(bytes, 0)
            .map_err(|e| ConvertError::Conversion(format!("invalid embedded font: {e:?}")))?;
        let scale = 1000.0 / f64::from(face.units_per_em().max(1));

        let mut widths = BTreeMap::new();
        let mut gid_to_cid: Option<Arc<BTreeMap<u16, u16>>> = None;
        let mut cff = false;
        let mut cid_to_gid_map = "/Identity".to_string();
        let font_file;

        if face.tables().glyf.is_some() {
            // glyf：/W 以原始字形 id 为 CID；子集通过 CIDToGIDMap 映射到紧凑新 id，
            // 完整嵌入时二者一致。
            for glyph_id in &usage.glyphs {
                let advance = face
                    .glyph_hor_advance(ttf_parser::GlyphId(*glyph_id))
                    .unwrap_or(0);
                widths.insert(*glyph_id, f64::from(advance) * scale);
            }
            let (font_data, cid_map) = match build_font_subset(bytes, &usage.glyphs) {
                Some(subset) => (subset.data, Some(subset.cid_to_gid)),
                None => (bytes.to_vec(), None),
            };
            font_file = self.stream(b"", &font_data);
            if let Some(mapping) = &cid_map {
                let id = self.stream_filtered("FlateDecode", &cid_to_gid_bytes(mapping));
                cid_to_gid_map = format!("{id} 0 R");
            }
        } else if face.tables().cff.is_some() {
            // CFF：subsetter 会输出 GID=CID 恒等映射的子集，故内容流写新 GID
            // 即 CID，无需 CIDToGIDMap（CIDFontType0 也不支持它）。
            cff = true;
            let mut remapper = subsetter::GlyphRemapper::new();
            remapper.remap(0);
            for glyph_id in &usage.glyphs {
                remapper.remap(*glyph_id);
            }
            let subset = subsetter::subset(bytes, 0, &remapper).map_err(|e| {
                ConvertError::Conversion(format!("CFF subsetting failed: {e:?}"))
            })?;
            let mut mapping = BTreeMap::new();
            for glyph_id in &usage.glyphs {
                let cid = remapper.get(*glyph_id).ok_or_else(|| {
                    ConvertError::Conversion("CFF subset lost a required glyph".into())
                })?;
                let advance = face
                    .glyph_hor_advance(ttf_parser::GlyphId(*glyph_id))
                    .unwrap_or(0);
                widths.insert(cid, f64::from(advance) * scale);
                mapping.insert(*glyph_id, cid);
            }
            gid_to_cid = Some(Arc::new(mapping));
            font_file = self.stream_typed("OpenType", &subset);
        } else {
            return Err(ConvertError::Conversion(
                "embedded font has no embeddable outlines".into(),
            ));
        }

        let name = self.next_font_name();
        let base_name = pdf_name(&key.family);
        let descriptor = self.reserve();
        let font_file_key = if cff { "FontFile3" } else { "FontFile2" };
        self.set(
            descriptor,
            format!(
                "<< /Type /FontDescriptor /FontName /{} /Flags 4 /FontBBox [0 -300 1000 900] /ItalicAngle 0 /Ascent 800 /Descent -200 /CapHeight 700 /StemV 80 /{} {} 0 R >>",
                base_name, font_file_key, font_file
            )
            .into_bytes(),
        );
        let widths_text = format_widths(&widths);
        let cid_font = self.reserve();
        if cff {
            self.set(
                cid_font,
                format!(
                    "<< /Type /Font /Subtype /CIDFontType0 /BaseFont /{} /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> /FontDescriptor {} 0 R /DW 1000 /W [{}] >>",
                    base_name, descriptor, widths_text
                )
                .into_bytes(),
            );
        } else {
            self.set(
                cid_font,
                format!(
                    "<< /Type /Font /Subtype /CIDFontType2 /BaseFont /{} /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> /FontDescriptor {} 0 R /CIDToGIDMap {} /DW 1000 /W [{}] >>",
                    base_name, descriptor, cid_to_gid_map, widths_text
                )
                .into_bytes(),
            );
        }
        let mappings = remap_mappings(&usage.mappings, gid_to_cid.as_deref());
        let to_unicode = self.stream(b"", &to_unicode_cmap(&mappings));
        let type0 = self.reserve();
        self.set(
            type0,
            format!(
                "<< /Type /Font /Subtype /Type0 /BaseFont /{} /Encoding /Identity-H /DescendantFonts [{} 0 R] /ToUnicode {} 0 R >>",
                base_name, cid_font, to_unicode
            )
            .into_bytes(),
        );
        let resource = FontResource {
            id: type0,
            name,
            embedded: true,
            codes: None,
            gid_to_cid,
        };
        self.font_cache.insert(
            key,
            CachedFont {
                resource,
                to_unicode,
                mappings,
            },
        );
        Ok(())
    }
    fn next_font_name(&mut self) -> String {
        let name = format!("F{}", self.next_font_id + 1);
        self.next_font_id += 1;
        name
    }
    /// 无字体数据时的 Type3 回退：按字形 advance 绘制可见方块，而不是空 char proc。
    fn fallback_font(&mut self, run: &GlyphRun) -> FontResource {
        // 为字形分配字符码：先让 0-255 内的字形沿用自身 id，再为更大的字形
        // 挑选空闲码位，避免产生碰撞。
        let mut codes: BTreeMap<u32, u8> = BTreeMap::new();
        for glyph in &run.glyphs {
            if glyph.glyph_id <= 255 {
                codes.entry(glyph.glyph_id).or_insert(glyph.glyph_id as u8);
            }
        }
        for glyph in &run.glyphs {
            if glyph.glyph_id <= 255 || codes.contains_key(&glyph.glyph_id) {
                continue;
            }
            let code = (0u16..=255)
                .map(|candidate| candidate as u8)
                .find(|candidate| !codes.values().any(|used| used == candidate))
                .unwrap_or(0);
            codes.insert(glyph.glyph_id, code);
        }

        // 以方块近似字形：advance 由点换算到千分之一 em。
        let em = if run.font_size.0 > 0.0 {
            run.font_size.0
        } else {
            1.0
        };
        let mut widths: BTreeMap<u8, f64> = BTreeMap::new();
        for glyph in &run.glyphs {
            let Some(&code) = codes.get(&glyph.glyph_id) else {
                continue;
            };
            let width = (glyph.advance / em * 1000.0).clamp(0.0, 2000.0);
            widths.entry(code).or_insert(width);
        }
        if widths.is_empty() {
            widths.insert(0, 0.0);
        }

        let mut char_procs = String::new();
        let mut differences = Vec::new();
        for (code, width) in &widths {
            let box_width = width.max(40.0);
            let content = format!("{} 0 d0\n0 -150 {} 750 re f\n", fmt(*width), fmt(box_width));
            let proc_id = self.stream(b"", content.as_bytes());
            char_procs.push_str(&format!(" /g{code} {proc_id} 0 R"));
            differences.push(format!("{code} /g{code}"));
        }
        let first = widths.keys().copied().next().unwrap_or(0);
        let last = widths.keys().copied().last().unwrap_or(0);
        let widths_array = (first..=last)
            .map(|code| fmt(widths.get(&code).copied().unwrap_or(0.0)))
            .collect::<Vec<_>>()
            .join(" ");

        let name = self.next_font_name();
        let font = self.reserve();
        self.set(
            font,
            format!(
                "<< /Type /Font /Subtype /Type3 /Name /{} /FontBBox [0 0 1000 1000] /FontMatrix [0.001 0 0 0.001 0 0] /CharProcs <<{} >> /Encoding << /Type /Encoding /Differences [{}] >> /FirstChar {} /LastChar {} /Widths [{}] /Resources << >> >>",
                name,
                char_procs,
                differences.join(" "),
                first,
                last,
                widths_array
            )
            .into_bytes(),
        );
        FontResource {
            id: font,
            name,
            embedded: false,
            codes: Some(codes),
            gid_to_cid: None,
        }
    }
    fn images_for_last_page(&self) -> &[ImageObject] {
        &self.page_images
    }
    fn extgstates_for_last_page(&self) -> &[ExtGStateObject] {
        &self.page_extgstates
    }
    fn annotations_for_last_page(&self) -> &[usize] {
        &self.page_annotations
    }
    fn fonts_for_last_page(&self) -> &[FontResource] {
        &self.page_fonts
    }
    fn finish_page(&mut self) {
        self.page_images.clear();
        self.page_annotations.clear();
        self.page_fonts.clear();
        self.page_extgstates.clear();
    }
    fn finish(self, root: usize) -> Vec<u8> {
        let mut output = b"%PDF-1.7\n%\xE2\xE3\xCF\xD3\n".to_vec();
        let mut offsets = vec![0usize];
        for (index, object) in self.objects.into_iter().enumerate() {
            offsets.push(output.len());
            output.extend_from_slice(format!("{} 0 obj\n", index + 1).as_bytes());
            output.extend_from_slice(&object.unwrap_or_default());
            output.extend_from_slice(b"\nendobj\n");
        }
        let xref = output.len();
        output.extend_from_slice(
            format!("xref\n0 {}\n0000000000 65535 f \n", offsets.len()).as_bytes(),
        );
        for offset in offsets.iter().skip(1) {
            output.extend_from_slice(format!("{offset:010} 00000 n \n").as_bytes());
        }
        output.extend_from_slice(
            format!(
                "trailer\n<< /Size {} /Root {} 0 R >>\nstartxref\n{}\n%%EOF\n",
                offsets.len(),
                root,
                xref
            )
            .as_bytes(),
        );
        output
    }
}

fn hash_font_bytes(bytes: &[u8]) -> u64 {
    let mut hasher = std::collections::hash_map::DefaultHasher::new();
    bytes.hash(&mut hasher);
    hasher.finish()
}

/// Escape a string for a PDF literal `(...)` token.
fn escape_pdf_string(value: &str) -> String {
    value
        .replace('\\', "\\\\")
        .replace('(', "\\(")
        .replace(')', "\\)")
}

/// Read JPEG dimensions and colour components from the first SOFn marker.
fn jpeg_dimensions(data: &[u8]) -> Option<(u32, u32, u8)> {
    if data.len() < 4 || data[0] != 0xFF || data[1] != 0xD8 {
        return None;
    }
    let mut index = 2;
    while index + 1 < data.len() {
        if data[index] != 0xFF {
            index += 1;
            continue;
        }
        let marker = data[index + 1];
        index += 2;
        // Standalone markers carry no length segment.
        if marker == 0x01 || (0xD0..=0xD9).contains(&marker) {
            continue;
        }
        if index + 1 >= data.len() {
            return None;
        }
        let length = usize::from(u16::from_be_bytes([data[index], data[index + 1]]));
        if matches!(
            marker,
            0xC0..=0xC3 | 0xC5..=0xC7 | 0xC9..=0xCB | 0xCD..=0xCF
        ) {
            if index + 7 >= data.len() {
                return None;
            }
            let height = u32::from(u16::from_be_bytes([data[index + 3], data[index + 4]]));
            let width = u32::from(u16::from_be_bytes([data[index + 5], data[index + 6]]));
            return Some((width, height, data[index + 7]));
        }
        index += length;
    }
    None
}

fn deflate(data: &[u8]) -> Vec<u8> {
    use flate2::write::ZlibEncoder;
    use flate2::Compression;
    use std::io::Write;
    let mut encoder = ZlibEncoder::new(Vec::new(), Compression::default());
    if encoder.write_all(data).is_err() {
        return Vec::new();
    }
    encoder.finish().unwrap_or_default()
}
