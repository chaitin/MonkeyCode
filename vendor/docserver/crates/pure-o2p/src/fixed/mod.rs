use crate::api::Options;
use crate::diagnostics::{Severity, Warning, WarningLocation};
use crate::model::color::Color;
use crate::model::display_list::DisplayList;
use crate::model::fixed::{FixedDocument, FixedPage};
use crate::model::geometry::{Image, Path, PathCommand, Point, Rect, Transform};
use crate::model::text::{Glyph, GlyphRun};
use crate::model::units::Pt;
use crate::package::xml::{unescape_text, Reader};
use crate::package::{Manifest, OpcPackage, Package, RelationshipType};
use crate::text::{FontId, FontRegistry, TextDirection};
use crate::ConvertError;
use quick_xml::events::{BytesStart, BytesText, Event};
use std::collections::HashMap;
use std::io::{Read, Seek};

#[derive(Debug, Clone, PartialEq)]
pub struct FixedOutput {
    pub document: FixedDocument,
    pub warnings: Vec<Warning>,
}

pub fn pptx_to_fixed<R: Read + Seek>(reader: R) -> Result<FixedOutput, ConvertError> {
    pptx_to_fixed_with_options(reader, &Options::default())
}

/// 与 [`pptx_to_fixed`] 相同，但使用调用方传入的字体配置，与 docx/odt 对齐。
pub(crate) fn pptx_to_fixed_with_options<R: Read + Seek>(
    reader: R,
    options: &Options,
) -> Result<FixedOutput, ConvertError> {
    let package = Package::open(reader)?;
    let opc = OpcPackage::open(&package)?;
    let presentation = opc
        .relationships("/")?
        .iter()
        .find(|relation| relation.kind == RelationshipType::OfficeDocument)
        .map(|relation| relation.target.trim_start_matches('/').to_owned())
        .ok_or_else(|| ConvertError::InvalidInput("presentation relationship not found".into()))?;
    let xml = package.read(&presentation)?;
    let (width, height, slide_ids) = presentation_info(xml)?;
    let mut document = FixedDocument::new();
    let mut warnings = Vec::new();
    let (registry, font_ids) = crate::text::discovery::registry_for_options(options, &mut warnings);
    let theme = parse_theme(&package);
    for (index, (id, relation)) in slide_ids.iter().enumerate() {
        let slide = opc.resolve_relationship(&presentation, relation)?;
        let mut list = DisplayList::new(Rect::new(0.0, 0.0, width, height));
        parse_pptx_slide(
            &mut list,
            package.read(&slide)?,
            &mut warnings,
            &slide,
            id,
            index,
            &package,
            &opc,
            &registry,
            &font_ids,
            &theme,
        )?;
        let mut page = FixedPage::new(Rect::new(0.0, 0.0, width, height));
        page.display_list = Some(list);
        document.pages.push(page);
    }
    Ok(FixedOutput { document, warnings })
}

pub fn odp_to_fixed<R: Read + Seek>(reader: R) -> Result<FixedOutput, ConvertError> {
    odp_to_fixed_with_options(reader, &Options::default())
}

/// 与 [`odp_to_fixed`] 相同，但使用调用方传入的字体配置，与 docx/odt 对齐。
pub(crate) fn odp_to_fixed_with_options<R: Read + Seek>(
    reader: R,
    options: &Options,
) -> Result<FixedOutput, ConvertError> {
    let package = Package::open(reader)?;
    let manifest = Manifest::parse(package.read("META-INF/manifest.xml")?)?;
    if manifest.media_type("content.xml") != Some("text/xml") && !package.contains("content.xml") {
        return Err(ConvertError::InvalidInput(
            "ODP content.xml not found".into(),
        ));
    }
    let mut document = FixedDocument::new();
    let mut warnings = Vec::new();
    let pages = parse_odp(
        package.read("content.xml")?,
        &mut warnings,
        &package,
        options,
    )?;
    for (list, bounds) in pages {
        let mut page = FixedPage::new(bounds);
        page.display_list = Some(list);
        document.pages.push(page);
    }
    if document.pages.is_empty() {
        return Err(ConvertError::InvalidInput(
            "ODP contains no presentation pages".into(),
        ));
    }
    Ok(FixedOutput { document, warnings })
}

fn presentation_info(input: &[u8]) -> Result<(f64, f64, Vec<(String, String)>), ConvertError> {
    let mut reader = Reader::from_reader(input);
    let mut buffer = Vec::new();
    let mut width = 720.0;
    let mut height = 540.0;
    let mut slides = Vec::new();
    loop {
        match reader.read_event_into(&mut buffer) {
            Ok(Event::Start(element)) | Ok(Event::Empty(element)) => {
                if local(element.name().as_ref()) == b"sldSz" {
                    width = attr(&element, b"cx")
                        .and_then(|v| v.parse::<f64>().ok())
                        .map(|v| v * 72.0 / 914400.0)
                        .unwrap_or(width);
                    height = attr(&element, b"cy")
                        .and_then(|v| v.parse::<f64>().ok())
                        .map(|v| v * 72.0 / 914400.0)
                        .unwrap_or(height);
                }
                if local(element.name().as_ref()) == b"sldId" {
                    if let (Some(id), Some(relation)) =
                        (attr(&element, b"id"), attr(&element, b"r:id"))
                    {
                        slides.push((id, relation));
                    }
                }
            }
            Ok(Event::Eof) => break,
            Err(error) => {
                return Err(ConvertError::InvalidInput(format!(
                    "invalid PPTX XML: {error}"
                )))
            }
            _ => {}
        }
        buffer.clear();
    }
    Ok((width, height, slides))
}

/// Office theme: scheme colors plus the theme-owned major/minor Latin faces.
#[derive(Debug, Clone, Default)]
struct Theme {
    colors: HashMap<String, Color>,
    major_font: Option<String>,
    minor_font: Option<String>,
}

impl Theme {
    fn color(&self, scheme: &str) -> Option<Color> {
        self.colors.get(scheme).copied()
    }
}

fn parse_theme(package: &Package) -> Theme {
    let mut theme = Theme::default();
    let name = package
        .names()
        .find(|name| name.ends_with("theme1.xml"))
        .or_else(|| {
            package
                .names()
                .find(|name| name.ends_with(".xml") && name.contains("theme"))
        });
    let Some(name) = name else {
        return theme;
    };
    let Ok(bytes) = package.read(name) else {
        return theme;
    };
    let mut reader = Reader::from_reader(bytes);
    let mut buffer = Vec::new();
    let mut colors: HashMap<String, Color> = HashMap::new();
    let mut major = None;
    let mut minor = None;
    let mut in_clr_scheme = false;
    let mut scheme_key: Option<String> = None;
    let mut in_font_scheme = false;
    let mut in_major = false;
    let mut in_minor = false;
    loop {
        let event = reader.read_event_into(&mut buffer);
        let mut empty = false;
        if let Ok(Event::Empty(_)) = &event {
            empty = true;
        }
        match event {
            Ok(Event::Start(element)) | Ok(Event::Empty(element)) => {
                let local_name = local(element.name().as_ref()).to_vec();
                match local_name.as_slice() {
                    b"clrScheme" => in_clr_scheme = true,
                    b"fontScheme" => in_font_scheme = true,
                    b"majorFont" => in_major = true,
                    b"minorFont" => in_minor = true,
                    b"dk1" | b"lt1" | b"dk2" | b"lt2" | b"accent1" | b"accent2" | b"accent3"
                    | b"accent4" | b"accent5" | b"accent6" | b"hlink" | b"folHlink" => {
                        if !empty {
                            scheme_key = Some(String::from_utf8_lossy(&local_name).into_owned());
                        }
                    }
                    b"srgbClr" => {
                        if let (Some(key), true) = (scheme_key.as_ref(), in_clr_scheme) {
                            if let Some(value) = attr(&element, b"val") {
                                if let Some(color) = parse_hex_color(&value) {
                                    colors.insert(key.clone(), color);
                                }
                            }
                        }
                    }
                    b"sysClr" => {
                        if let (Some(key), true) = (scheme_key.as_ref(), in_clr_scheme) {
                            if let Some(value) = attr(&element, b"lastClr") {
                                if let Some(color) = parse_hex_color(&value) {
                                    colors.insert(key.clone(), color);
                                }
                            }
                        }
                    }
                    b"latin" => {
                        if let Some(typeface) = attr(&element, b"typeface") {
                            if in_font_scheme && in_major && major.is_none() {
                                major = Some(typeface);
                            } else if in_font_scheme && in_minor && minor.is_none() {
                                minor = Some(typeface);
                            }
                        }
                    }
                    _ => {}
                }
            }
            Ok(Event::End(element)) => {
                let local_name = local(element.name().as_ref()).to_vec();
                match local_name.as_slice() {
                    b"clrScheme" => in_clr_scheme = false,
                    b"fontScheme" => in_font_scheme = false,
                    b"majorFont" => in_major = false,
                    b"minorFont" => in_minor = false,
                    b"dk1" | b"lt1" | b"dk2" | b"lt2" | b"accent1" | b"accent2" | b"accent3"
                    | b"accent4" | b"accent5" | b"accent6" | b"hlink" | b"folHlink" => {
                        scheme_key = None
                    }
                    _ => {}
                }
            }
            Ok(Event::Eof) => break,
            _ => {}
        }
        buffer.clear();
    }
    for (alias, source) in [
        ("tx1", "dk1"),
        ("bg1", "lt1"),
        ("tx2", "dk2"),
        ("bg2", "lt2"),
    ] {
        if let Some(color) = colors.get(source).copied() {
            colors.entry(alias.to_owned()).or_insert(color);
        }
    }
    theme.colors = colors;
    theme.major_font = major;
    theme.minor_font = minor;
    theme
}

fn resolve_theme_font(typeface: &str, theme: &Theme) -> String {
    if typeface.starts_with("+mj") {
        theme
            .major_font
            .clone()
            .unwrap_or_else(|| typeface.to_owned())
    } else if typeface.starts_with("+mn") {
        theme
            .minor_font
            .clone()
            .unwrap_or_else(|| typeface.to_owned())
    } else {
        typeface.to_owned()
    }
}

#[derive(Debug, Clone)]
struct PptxImage {
    target: String,
    data: Vec<u8>,
}

#[derive(Debug, Clone)]
struct PptxBackground {
    fill: Option<Color>,
    image: Option<PptxImage>,
}

#[derive(Debug, Clone)]
struct PptxCell {
    text: String,
    color: Color,
    size: f64,
    bold: bool,
    fill: Option<Color>,
    border: Option<Color>,
    grid_span: usize,
    row_span: usize,
}

impl PptxCell {
    fn new() -> Self {
        Self {
            text: String::new(),
            color: Color::BLACK,
            size: 12.0,
            bold: false,
            fill: None,
            border: None,
            grid_span: 1,
            row_span: 1,
        }
    }
}

#[derive(Debug, Clone)]
struct PptxRow {
    height: f64,
    cells: Vec<PptxCell>,
}

impl PptxRow {
    fn new(height: f64) -> Self {
        Self {
            height,
            cells: Vec::new(),
        }
    }
}

#[derive(Debug, Clone, Default)]
struct PptxTable {
    columns: Vec<f64>,
    rows: Vec<PptxRow>,
}

#[derive(Debug, Clone)]
struct PptxShape {
    rect: Option<Rect>,
    pending_x: f64,
    pending_y: f64,
    prst: Option<String>,
    fill: Option<Color>,
    stroke_color: Option<Color>,
    stroke_width: Option<f64>,
    rotation: f64,
    text: String,
    font_size: f64,
    bold: bool,
    italic: bool,
    text_color: Color,
    align: Option<String>,
    family: Option<String>,
    ph_type: Option<String>,
    ph_idx: Option<String>,
    image: Option<PptxImage>,
    table: Option<PptxTable>,
    graphic_frame: bool,
    group_transform: Transform,
    inset_left: f64,
    inset_right: f64,
    inset_top: f64,
    inset_bottom: f64,
    anchor: Option<String>,
    custom_path: Option<Path>,
    custom_path_width: f64,
    custom_path_height: f64,
    style_fill: Option<Color>,
    style_line: Option<Color>,
    style_font: Option<Color>,
}

impl PptxShape {
    fn new() -> Self {
        Self {
            rect: None,
            pending_x: 0.0,
            pending_y: 0.0,
            prst: None,
            fill: None,
            stroke_color: None,
            stroke_width: None,
            rotation: 0.0,
            text: String::new(),
            font_size: 12.0,
            bold: false,
            italic: false,
            text_color: Color::BLACK,
            align: None,
            family: None,
            ph_type: None,
            ph_idx: None,
            image: None,
            table: None,
            graphic_frame: false,
            group_transform: Transform::IDENTITY,
            inset_left: 3.6,
            inset_right: 3.6,
            inset_top: 1.8,
            inset_bottom: 1.8,
            anchor: None,
            custom_path: None,
            custom_path_width: 0.0,
            custom_path_height: 0.0,
            style_fill: None,
            style_line: None,
            style_font: None,
        }
    }
}

#[derive(Debug, Clone, Copy)]
struct PptxGroup {
    transform: Transform,
    off: Point,
    ext: Point,
    child_off: Point,
    child_ext: Point,
    in_xfrm: bool,
    shape_start: usize,
}

impl PptxGroup {
    fn new() -> Self {
        Self {
            transform: Transform::IDENTITY,
            off: Point::new(0.0, 0.0),
            ext: Point::new(0.0, 0.0),
            child_off: Point::new(0.0, 0.0),
            child_ext: Point::new(0.0, 0.0),
            in_xfrm: false,
            shape_start: 0,
        }
    }

    fn finish(&mut self) {
        let sx = if self.child_ext.x.abs() > f64::EPSILON {
            self.ext.x / self.child_ext.x
        } else {
            1.0
        };
        let sy = if self.child_ext.y.abs() > f64::EPSILON {
            self.ext.y / self.child_ext.y
        } else {
            1.0
        };
        self.transform = Transform::translation(self.off.x, self.off.y)
            .then(Transform::scale(sx, sy))
            .then(Transform::translation(-self.child_off.x, -self.child_off.y));
    }
}

struct PptxPartParser<'a> {
    part: &'a str,
    package: &'a Package,
    opc: &'a OpcPackage,
    theme: &'a Theme,
    warnings: &'a mut Vec<Warning>,
    shapes: Vec<PptxShape>,
    current: Option<PptxShape>,
    table: Option<PptxTable>,
    row: Option<PptxRow>,
    cell: Option<PptxCell>,
    in_text: bool,
    in_ln: bool,
    in_rpr: bool,
    in_solid_fill: bool,
    in_tcpr: bool,
    in_ref: bool,
    in_tx_body: bool,
    ref_kind: Option<String>,
    custom_path_width: f64,
    custom_path_height: f64,
    custom_segment: Option<CustomSegment>,
    custom_points: Vec<Point>,
    custom_path: Option<Path>,
    custom_path_active: bool,
    custom_command: Option<CustomSegment>,
    groups: Vec<PptxGroup>,
}

#[derive(Debug, Clone, Copy)]
enum CustomSegment {
    Move,
    Line,
    QuadControl,
    QuadEnd,
    CubicControl1,
    CubicControl2,
    CubicEnd,
}

impl<'a> PptxPartParser<'a> {
    fn start(&mut self, element: &BytesStart<'_>) {
        let name = local(element.name().as_ref()).to_vec();
        match name.as_slice() {
            b"grpSp" => {
                let mut group = PptxGroup::new();
                group.shape_start = self.shapes.len();
                self.groups.push(group);
            }
            b"sp" | b"pic" | b"cxnSp" => {
                let mut shape = PptxShape::new();
                shape.group_transform = self
                    .groups
                    .iter()
                    .fold(Transform::IDENTITY, |transform, group| {
                        transform.then(group.transform)
                    });
                self.current = Some(shape);
            }
            b"graphicFrame" => {
                let mut shape = PptxShape::new();
                shape.graphic_frame = true;
                shape.group_transform = self
                    .groups
                    .iter()
                    .fold(Transform::IDENTITY, |transform, group| {
                        transform.then(group.transform)
                    });
                self.current = Some(shape);
            }
            b"xfrm" => {
                if self.current.is_none() {
                    if let Some(group) = self.groups.last_mut() {
                        group.in_xfrm = true;
                    }
                }
                if let Some(current) = self.current.as_mut() {
                    current.rotation = attr(element, b"rot")
                        .and_then(|value| value.parse::<f64>().ok())
                        .map(|value| value / 60000.0)
                        .unwrap_or(0.0);
                }
            }
            b"off" => {
                let x = emu(attr(element, b"x"));
                let y = emu(attr(element, b"y"));
                if self.current.is_none() {
                    if let Some(group) = self.groups.last_mut().filter(|group| group.in_xfrm) {
                        group.off = Point::new(x, y);
                    }
                }
                if let Some(current) = self.current.as_mut() {
                    current.pending_x = x;
                    current.pending_y = y;
                    if let Some(rect) = current.rect.as_mut() {
                        rect.x = x;
                        rect.y = y;
                    }
                }
            }
            b"ext" => {
                let width = emu(attr(element, b"cx"));
                let height = emu(attr(element, b"cy"));
                if self.current.is_none() {
                    if let Some(group) = self.groups.last_mut().filter(|group| group.in_xfrm) {
                        group.ext = Point::new(width, height);
                    }
                }
                if let Some(current) = self.current.as_mut() {
                    current.rect = Some(Rect::new(
                        current.pending_x,
                        current.pending_y,
                        width,
                        height,
                    ));
                }
            }
            b"prstGeom" => {
                if let Some(current) = self.current.as_mut() {
                    current.prst = attr(element, b"prst");
                }
            }
            b"chOff" => {
                if self.current.is_none() {
                    if let Some(group) = self.groups.last_mut().filter(|group| group.in_xfrm) {
                        group.child_off =
                            Point::new(emu(attr(element, b"x")), emu(attr(element, b"y")));
                    }
                }
            }
            b"chExt" => {
                if self.current.is_none() {
                    if let Some(group) = self.groups.last_mut().filter(|group| group.in_xfrm) {
                        group.child_ext =
                            Point::new(emu(attr(element, b"cx")), emu(attr(element, b"cy")));
                    }
                }
            }
            b"bodyPr" => {
                if let Some(current) = self.current.as_mut() {
                    current.inset_left = emu(attr(element, b"lIns"));
                    current.inset_right = emu(attr(element, b"rIns"));
                    current.inset_top = emu(attr(element, b"tIns"));
                    current.inset_bottom = emu(attr(element, b"bIns"));
                    current.anchor = attr(element, b"anchor");
                }
            }
            b"txBody" => self.in_tx_body = true,
            b"ph" => {
                if let Some(current) = self.current.as_mut() {
                    current.ph_type = attr(element, b"type");
                    current.ph_idx = attr(element, b"idx");
                }
            }
            b"latin" => {
                let typeface = attr(element, b"typeface");
                if let (Some(typeface), Some(current)) = (typeface, self.current.as_mut()) {
                    current.family = Some(resolve_theme_font(&typeface, self.theme));
                }
            }
            b"pPr" => {
                if let Some(current) = self.current.as_mut() {
                    current.align = attr(element, b"algn");
                }
            }
            b"rPr" | b"defRPr" => {
                self.in_rpr = true;
                let size = attr(element, b"sz")
                    .and_then(|value| value.parse::<f64>().ok())
                    .map(|value| value / 100.0);
                let bold = attr(element, b"b").is_some_and(|value| value == "1" || value == "true");
                let italic =
                    attr(element, b"i").is_some_and(|value| value == "1" || value == "true");
                if let Some(cell) = self.cell.as_mut() {
                    if let Some(size) = size {
                        cell.size = size;
                    }
                    cell.bold = bold;
                }
                if let Some(current) = self.current.as_mut() {
                    if let Some(size) = size {
                        current.font_size = size;
                    }
                    current.bold = bold;
                    current.italic = italic;
                }
            }
            b"solidFill" => self.in_solid_fill = true,
            b"ln" | b"lnL" | b"lnR" | b"lnT" | b"lnB" => {
                self.in_ln = true;
                if let Some(value) = attr(element, b"w") {
                    if let Ok(raw) = value.parse::<f64>() {
                        if let Some(current) = self.current.as_mut() {
                            current.stroke_width = Some(raw * 72.0 / 914400.0);
                        }
                    }
                }
            }
            b"lnRef" | b"fillRef" | b"effectRef" | b"fontRef" => self.in_ref = true,
            b"noFill" => {
                if let Some(cell) = self.cell.as_mut() {
                    if self.in_ln {
                        cell.border = None;
                    } else {
                        cell.fill = None;
                    }
                } else if let Some(current) = self.current.as_mut() {
                    if self.in_ln {
                        current.stroke_color = None;
                    } else {
                        current.fill = None;
                    }
                }
            }
            b"br" => self.push_text("\n"),
            b"t" => self.in_text = true,
            b"srgbClr" => {
                if let Some(value) = attr(element, b"val") {
                    if let Some(color) = parse_hex_color(&value) {
                        self.set_color(color);
                    }
                }
            }
            b"schemeClr" => {
                if let Some(value) = attr(element, b"val") {
                    if let Some(color) = self.theme.color(&value) {
                        self.set_color(color);
                    } else {
                        self.warnings
                            .push(warning("PPTX 主题色无法解析", self.part));
                    }
                }
            }
            b"sysClr" => {
                if let Some(value) = attr(element, b"lastClr") {
                    if let Some(color) = parse_hex_color(&value) {
                        self.set_color(color);
                    }
                }
            }
            b"prstClr" => {
                if let Some(value) = attr(element, b"val") {
                    if let Some(color) = preset_color(&value) {
                        self.set_color(color);
                    }
                }
            }
            b"alpha" => {
                if let Some(value) =
                    attr(element, b"val").and_then(|value| value.parse::<u32>().ok())
                {
                    let alpha = (value.min(100000) * 255 / 100000) as u8;
                    if let Some(current) = self.current.as_mut() {
                        if self.in_rpr {
                            current.text_color.a = alpha;
                        } else if self.in_ln {
                            if let Some(color) = current.stroke_color.as_mut() {
                                color.a = alpha;
                            }
                        } else if let Some(color) = current.fill.as_mut() {
                            color.a = alpha;
                        }
                    }
                }
            }
            b"blip" => {
                if let Some(relation) = attr(element, b"embed") {
                    match self
                        .opc
                        .resolve_relationship(self.part, &relation)
                        .and_then(|target| {
                            let data = self.package.read(&target)?.to_vec();
                            Ok((target, data))
                        }) {
                        Ok((target, data)) => {
                            if let Some(current) = self.current.as_mut() {
                                current.image = Some(PptxImage { target, data });
                            }
                        }
                        Err(_) => self
                            .warnings
                            .push(warning("PPTX 图片关系无法解析", self.part)),
                    }
                }
            }
            b"tbl" => self.table = Some(PptxTable::default()),
            b"gridCol" => {
                if let Some(table) = self.table.as_mut() {
                    table.columns.push(emu(attr(element, b"w")));
                }
            }
            b"tr" => self.row = Some(PptxRow::new(emu(attr(element, b"h")))),
            b"tc" => {
                let mut cell = PptxCell::new();
                cell.grid_span = attr(element, b"gridSpan")
                    .and_then(|value| value.parse::<usize>().ok())
                    .unwrap_or(1);
                cell.row_span = attr(element, b"rowSpan")
                    .and_then(|value| value.parse::<usize>().ok())
                    .unwrap_or(1);
                self.cell = Some(cell);
            }
            b"tcPr" => self.in_tcpr = true,
            _ => {}
        }
    }

    fn end(&mut self, name: &[u8]) {
        match name {
            b"t" => self.in_text = false,
            b"p" => {
                let needs_newline =
                    self.cell
                        .as_ref()
                        .is_some_and(|cell| !cell.text.is_empty() && !cell.text.ends_with('\n'))
                        || self.current.as_ref().is_some_and(|shape| {
                            !shape.text.is_empty() && !shape.text.ends_with('\n')
                        });
                if needs_newline {
                    self.push_text("\n");
                }
            }
            b"rPr" | b"defRPr" => self.in_rpr = false,
            b"solidFill" => self.in_solid_fill = false,
            b"ln" | b"lnL" | b"lnR" | b"lnT" | b"lnB" => self.in_ln = false,
            b"lnRef" | b"fillRef" | b"effectRef" | b"fontRef" => self.in_ref = false,
            b"tcPr" => self.in_tcpr = false,
            b"txBody" => self.in_tx_body = false,
            b"tc" => {
                if let (Some(row), Some(cell)) = (self.row.as_mut(), self.cell.take()) {
                    row.cells.push(cell);
                }
            }
            b"xfrm" => {
                if self.current.is_none() {
                    if let Some(group) = self.groups.last_mut().filter(|group| group.in_xfrm) {
                        group.finish();
                        group.in_xfrm = false;
                    }
                }
            }
            b"tr" => {
                if let (Some(table), Some(row)) = (self.table.as_mut(), self.row.take()) {
                    table.rows.push(row);
                }
            }
            b"tbl" => {
                if let Some(current) = self.current.as_mut() {
                    current.table = self.table.take();
                }
            }
            b"graphicFrame" | b"sp" | b"pic" | b"cxnSp" => self.finalize_shape(),
            b"grpSp" => {
                if let Some(mut group) = self.groups.pop() {
                    group.finish();
                    for shape in self.shapes.iter_mut().skip(group.shape_start) {
                        shape.group_transform = group.transform.then(shape.group_transform);
                    }
                }
            }
            _ => {}
        }
    }

    fn text(&mut self, event: &BytesText<'_>) -> Result<(), ConvertError> {
        if self.in_text {
            let value = unescape_text(event).map_err(|error| {
                ConvertError::InvalidInput(format!("invalid PPTX text: {error}"))
            })?;
            self.push_text(&value);
        }
        Ok(())
    }

    fn push_text(&mut self, value: &str) {
        if let Some(cell) = self.cell.as_mut() {
            cell.text.push_str(value);
        } else if let Some(current) = self.current.as_mut() {
            current.text.push_str(value);
        }
    }

    fn set_color(&mut self, color: Color) {
        let in_ln = self.in_ln;
        let in_rpr = self.in_rpr;
        let in_solid_fill = self.in_solid_fill;
        let in_tcpr = self.in_tcpr;
        let in_ref = self.in_ref;
        if let Some(cell) = self.cell.as_mut() {
            if in_ln {
                cell.border = Some(color);
            } else if in_tcpr {
                cell.fill = Some(color);
            } else if !in_ref {
                cell.color = color;
            }
        } else if let Some(current) = self.current.as_mut() {
            if in_ref {
                return;
            }
            if self.in_tx_body && !in_rpr {
                return;
            }
            if in_rpr {
                current.text_color = color;
            } else if in_ln {
                current.stroke_color = Some(color);
            } else if in_solid_fill {
                current.fill = Some(color);
            }
        }
    }

    fn finalize_shape(&mut self) {
        if let Some(mut shape) = self.current.take() {
            shape.text = shape
                .text
                .trim_end_matches(|character| character == '\n' || character == '\r')
                .to_owned();
            self.shapes.push(shape);
        }
    }
}

fn parse_pptx_shapes<'a>(
    input: &[u8],
    part: &'a str,
    package: &'a Package,
    opc: &'a OpcPackage,
    theme: &'a Theme,
    warnings: &'a mut Vec<Warning>,
) -> Result<Vec<PptxShape>, ConvertError> {
    let mut parser = PptxPartParser {
        part,
        package,
        opc,
        theme,
        warnings,
        shapes: Vec::new(),
        current: None,
        table: None,
        row: None,
        cell: None,
        in_text: false,
        in_ln: false,
        in_rpr: false,
        in_solid_fill: false,
        in_tcpr: false,
        in_ref: false,
        in_tx_body: false,
        ref_kind: None,
        custom_path_width: 0.0,
        custom_path_height: 0.0,
        custom_segment: None,
        custom_points: Vec::new(),
        custom_path: None,
        custom_path_active: false,
        custom_command: None,
        groups: Vec::new(),
    };
    let mut reader = Reader::from_reader(input);
    let mut buffer = Vec::new();
    loop {
        let event = reader.read_event_into(&mut buffer);
        let mut empty = false;
        if let Ok(Event::Empty(_)) = &event {
            empty = true;
        }
        match event {
            Ok(Event::Start(element)) | Ok(Event::Empty(element)) => {
                let name = local(element.name().as_ref()).to_vec();
                parser.start(&element);
                if empty {
                    parser.end(&name);
                }
            }
            Ok(Event::Text(event)) => parser.text(&event)?,
            Ok(Event::End(element)) => {
                let name = local(element.name().as_ref()).to_vec();
                parser.end(&name);
            }
            Ok(Event::Eof) => break,
            Err(error) => {
                return Err(ConvertError::InvalidInput(format!(
                    "invalid PPTX slide XML: {error}"
                )))
            }
            _ => {}
        }
        buffer.clear();
    }
    Ok(parser.shapes)
}

fn parse_pptx_background<'a>(
    input: &[u8],
    part: &'a str,
    package: &'a Package,
    opc: &'a OpcPackage,
    theme: &'a Theme,
    warnings: &'a mut Vec<Warning>,
) -> PptxBackground {
    let mut background = PptxBackground {
        fill: None,
        image: None,
    };
    let mut reader = Reader::from_reader(input);
    let mut buffer = Vec::new();
    let mut in_bg = false;
    let mut in_solid = false;
    loop {
        match reader.read_event_into(&mut buffer) {
            Ok(Event::Start(element)) | Ok(Event::Empty(element)) => {
                let name = local(element.name().as_ref()).to_vec();
                match name.as_slice() {
                    b"bgPr" => in_bg = true,
                    b"solidFill" if in_bg => in_solid = true,
                    b"blipFill" if in_bg => {}
                    b"blip" if in_bg => {
                        if let Some(relation) = attr(&element, b"embed") {
                            match opc
                                .resolve_relationship(part, &relation)
                                .and_then(|target| {
                                    Ok((target.clone(), package.read(&target)?.to_vec()))
                                }) {
                                Ok((target, data)) => {
                                    background.image = Some(PptxImage { target, data });
                                }
                                Err(_) => warnings.push(warning("PPTX 背景图片关系无法解析", part)),
                            }
                        }
                    }
                    b"srgbClr" if in_solid => {
                        if let Some(value) =
                            attr(&element, b"val").and_then(|value| parse_hex_color(&value))
                        {
                            background.fill = Some(value);
                        }
                    }
                    b"schemeClr" if in_solid => {
                        if let Some(value) =
                            attr(&element, b"val").and_then(|value| theme.color(&value))
                        {
                            background.fill = Some(value);
                        }
                    }
                    _ => {}
                }
            }
            Ok(Event::End(element)) => match local(element.name().as_ref()) {
                b"bgPr" => in_bg = false,
                b"solidFill" => in_solid = false,
                _ => {}
            },
            Ok(Event::Eof) => break,
            Err(_) => break,
            _ => {}
        }
        buffer.clear();
    }
    background
}

fn pptx_parent(part: &str, opc: &OpcPackage, kind: &str) -> Option<String> {
    for relationship in opc.relationships(part).ok()? {
        if relationship.target.contains(kind) {
            if let Ok(target) = opc.resolve_relationship(part, &relationship.id) {
                return Some(target);
            }
        }
    }
    None
}

#[allow(clippy::too_many_arguments)]
fn parse_pptx_slide(
    list: &mut DisplayList,
    input: &[u8],
    warnings: &mut Vec<Warning>,
    part: &str,
    _id: &str,
    _index: usize,
    package: &Package,
    opc: &OpcPackage,
    registry: &FontRegistry,
    font_ids: &[FontId],
    theme: &Theme,
) -> Result<(), ConvertError> {
    let mut slide_shapes = parse_pptx_shapes(input, part, package, opc, theme, warnings)?;
    let layout_part = pptx_parent(part, opc, "slideLayout");
    let master_part = layout_part
        .as_deref()
        .and_then(|layout| pptx_parent(layout, opc, "slideMaster"));
    let mut layout_shapes = Vec::new();
    if let Some(layout) = layout_part.as_deref() {
        match package.read(layout) {
            Ok(bytes) => {
                layout_shapes = parse_pptx_shapes(bytes, layout, package, opc, theme, warnings)?
            }
            Err(_) => warnings.push(warning("PPTX 布局部件无法读取", part)),
        }
    }
    let mut master_shapes = Vec::new();
    if let Some(master) = master_part.as_deref() {
        match package.read(master) {
            Ok(bytes) => {
                master_shapes = parse_pptx_shapes(bytes, master, package, opc, theme, warnings)?
            }
            Err(_) => warnings.push(warning("PPTX 母版部件无法读取", part)),
        }
    }

    let mut backgrounds = Vec::new();
    if let Some(master) = master_part.as_deref() {
        if let Ok(bytes) = package.read(master) {
            backgrounds.push(parse_pptx_background(
                bytes, master, package, opc, theme, warnings,
            ));
        }
    }
    if let Some(layout) = layout_part.as_deref() {
        if let Ok(bytes) = package.read(layout) {
            backgrounds.push(parse_pptx_background(
                bytes, layout, package, opc, theme, warnings,
            ));
        }
    }
    backgrounds.push(parse_pptx_background(
        input, part, package, opc, theme, warnings,
    ));
    let background_fill = backgrounds
        .iter()
        .rev()
        .find_map(|background| background.fill);
    let background_image = backgrounds
        .into_iter()
        .rev()
        .find_map(|background| background.image);
    if let Some(fill) = background_fill {
        list.fill(Path::rectangle(list.page_size), fill);
    }
    if let Some(image) = background_image {
        list.image(
            Image::new(
                image.target.clone(),
                image.data,
                content_type(&image.target),
            ),
            list.page_size,
        );
    }

    let mut by_type: HashMap<String, Rect> = HashMap::new();
    let mut by_idx: HashMap<String, Rect> = HashMap::new();
    for shape in layout_shapes.iter().chain(master_shapes.iter()) {
        if let Some(rect) = shape.rect {
            if let Some(kind) = &shape.ph_type {
                by_type.entry(kind.clone()).or_insert(rect);
            }
            if let Some(index) = &shape.ph_idx {
                by_idx.entry(index.clone()).or_insert(rect);
            }
        }
    }
    for shape in slide_shapes.iter_mut() {
        if shape.rect.is_none() && (shape.ph_type.is_some() || shape.ph_idx.is_some()) {
            let inherited = shape
                .ph_idx
                .as_ref()
                .and_then(|index| by_idx.get(index).copied())
                .or_else(|| {
                    shape
                        .ph_type
                        .as_ref()
                        .and_then(|kind| by_type.get(kind).copied())
                });
            match inherited {
                Some(rect) => shape.rect = Some(rect),
                None => warnings.push(warning("PPTX 占位符没有显式位置且无法从布局继承", part)),
            }
        }
    }

    render_pptx_shapes(list, &master_shapes, registry, font_ids, warnings, part);
    render_pptx_shapes(list, &layout_shapes, registry, font_ids, warnings, part);
    render_pptx_shapes(list, &slide_shapes, registry, font_ids, warnings, part);
    Ok(())
}

fn render_pptx_shapes(
    list: &mut DisplayList,
    shapes: &[PptxShape],
    registry: &FontRegistry,
    font_ids: &[FontId],
    warnings: &mut Vec<Warning>,
    part: &str,
) {
    for shape in shapes {
        let has_group_transform = shape.group_transform != Transform::IDENTITY;
        if has_group_transform {
            list.save();
            list.transform(shape.group_transform);
        }
        if let Some(table) = &shape.table {
            if let Some(rect) = shape.rect {
                render_pptx_table(list, table, rect, registry, font_ids, warnings, part);
            }
            if has_group_transform {
                list.restore();
            }
            continue;
        }
        if let Some(image) = &shape.image {
            if let Some(rect) = shape.rect {
                list.image(
                    Image::new(
                        image.target.clone(),
                        image.data.clone(),
                        content_type(&image.target),
                    ),
                    rect,
                );
            }
            if has_group_transform {
                list.restore();
            }
            continue;
        }
        if shape.graphic_frame && shape.text.trim().is_empty() {
            continue;
        }
        let has_paint = shape.fill.is_some() || shape.stroke_color.is_some();
        let has_text = !shape.text.trim().is_empty();
        if let Some(rect) = shape.rect {
            if has_paint || !has_text {
                let path = shape_path(rect, shape.prst.as_deref(), shape.rotation);
                if let Some(fill) = shape.fill {
                    list.fill(path.clone(), fill);
                }
                if let Some(color) = shape.stroke_color {
                    list.stroke(path.clone(), color, shape.stroke_width.unwrap_or(1.0));
                }
                if !has_paint {
                    list.path(path);
                }
            }
        }
        if has_text {
            let rect = shape.rect.unwrap_or(Rect::new(0.0, 0.0, 0.0, 0.0));
            append_text(
                list,
                shape.text.trim(),
                Rect::new(
                    rect.x + shape.inset_left,
                    rect.y + shape.inset_top,
                    (rect.width - shape.inset_left - shape.inset_right).max(1.0),
                    (rect.height - shape.inset_top - shape.inset_bottom).max(1.0),
                ),
                shape.font_size,
                shape.bold,
                shape.italic,
                shape.text_color,
                shape.align.as_deref(),
                shape.family.as_deref(),
                registry,
                font_ids,
                warnings,
                part,
            );
        }
        if has_group_transform {
            list.restore();
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn render_pptx_table(
    list: &mut DisplayList,
    table: &PptxTable,
    origin: Rect,
    registry: &FontRegistry,
    font_ids: &[FontId],
    warnings: &mut Vec<Warning>,
    part: &str,
) {
    let column_total: f64 = table.columns.iter().copied().sum();
    let column_scale = if column_total > 0.0 {
        origin.width / column_total
    } else {
        1.0
    };
    let row_total: f64 = table.rows.iter().map(|row| row.height).sum();
    let row_scale = if row_total > 0.0 {
        origin.height / row_total
    } else {
        1.0
    };
    let mut y = origin.y;
    for row in &table.rows {
        let height = row.height * row_scale;
        let mut x = origin.x;
        let mut column = 0usize;
        for cell in &row.cells {
            let span = cell.grid_span.max(1);
            let mut width = 0.0;
            for offset in 0..span {
                width += table.columns.get(column + offset).copied().unwrap_or(0.0) * column_scale;
            }
            let rect = Rect::new(x, y, width.max(1.0), height.max(1.0));
            let path = Path::rectangle(rect);
            if let Some(fill) = cell.fill {
                list.fill(path.clone(), fill);
            }
            match cell.border {
                Some(color) => list.stroke(path, color, 1.0),
                None => list.path(path),
            }
            if !cell.text.trim().is_empty() {
                append_text(
                    list,
                    cell.text.trim(),
                    Rect::new(
                        rect.x + 2.0,
                        rect.y + 2.0,
                        (rect.width - 4.0).max(1.0),
                        rect.height,
                    ),
                    cell.size,
                    cell.bold,
                    false,
                    cell.color,
                    None,
                    None,
                    registry,
                    font_ids,
                    warnings,
                    part,
                );
            }
            let _ = cell.row_span;
            column += span;
            x += width;
        }
        y += height;
    }
}

fn parse_odp(
    input: &[u8],
    warnings: &mut Vec<Warning>,
    package: &Package,
    options: &Options,
) -> Result<Vec<(DisplayList, Rect)>, ConvertError> {
    let (registry, font_ids) = crate::text::discovery::registry_for_options(options, warnings);
    let mut reader = Reader::from_reader(input);
    let mut buffer = Vec::new();
    let mut pages = Vec::new();
    let mut layout_width = None;
    let mut layout_height = None;
    let mut current: Option<(DisplayList, Rect)> = None;
    let mut frame: Option<OdpFrame> = None;
    let mut text = String::new();
    let mut in_text = false;
    loop {
        let event = reader.read_event_into(&mut buffer);
        let mut empty = false;
        if let Ok(Event::Empty(_)) = &event {
            empty = true;
        }
        match event {
            Ok(Event::Start(element)) | Ok(Event::Empty(element)) => {
                let name = local(element.name().as_ref()).to_vec();
                match name.as_slice() {
                    b"page-layout" | b"page-layout-properties" => {
                        if let Some(value) = odf_length(attr(&element, b"page-width")) {
                            layout_width = Some(value);
                        }
                        if let Some(value) = odf_length(attr(&element, b"page-height")) {
                            layout_height = Some(value);
                        }
                    }
                    b"page" => {
                        let width = odf_length(attr(&element, b"width"))
                            .or(layout_width)
                            .unwrap_or(720.0);
                        let height = odf_length(attr(&element, b"height"))
                            .or(layout_height)
                            .unwrap_or(540.0);
                        let bounds = Rect::new(0.0, 0.0, width.max(1.0), height.max(1.0));
                        current = Some((DisplayList::new(bounds), bounds));
                    }
                    b"frame" | b"custom-shape" | b"rect" | b"ellipse" => {
                        let mut shape = OdpFrame::new(Rect::new(
                            odf_length(attr(&element, b"x")).unwrap_or(0.0),
                            odf_length(attr(&element, b"y")).unwrap_or(0.0),
                            odf_length(attr(&element, b"width")).unwrap_or(0.0),
                            odf_length(attr(&element, b"height")).unwrap_or(0.0),
                        ));
                        shape.prst = match name.as_slice() {
                            b"ellipse" => Some("ellipse".to_owned()),
                            _ => attr(&element, b"type"),
                        };
                        shape.fill =
                            attr(&element, b"fill-color").and_then(|value| parse_hex_color(&value));
                        if attr(&element, b"fill").as_deref() == Some("none") {
                            shape.fill = None;
                        }
                        frame = Some(shape);
                    }
                    b"image" => {
                        if let Some(target) = attr(&element, b"href") {
                            match (current.as_mut(), frame.as_ref()) {
                                (Some((list, _)), Some(shape)) => match package.read(&target) {
                                    Ok(data) => list.image(
                                        Image::new(
                                            target.clone(),
                                            data.to_vec(),
                                            content_type(&target),
                                        ),
                                        shape.rect,
                                    ),
                                    Err(_) => warnings
                                        .push(warning("ODP 图片无法从包中读取", "content.xml")),
                                },
                                _ => warnings
                                    .push(warning("ODP 图片缺少所在 frame 的尺寸", "content.xml")),
                            }
                        }
                    }
                    b"text-properties" => {
                        if let Some(shape) = frame.as_mut() {
                            if let Some(size) = odf_length(attr(&element, b"font-size")) {
                                shape.size = size;
                            }
                            if let Some(color) =
                                attr(&element, b"color").and_then(|value| parse_hex_color(&value))
                            {
                                shape.color = color;
                            }
                            if let Some(family) = attr(&element, b"font-family")
                                .or_else(|| attr(&element, b"font-name"))
                            {
                                shape.family = Some(family);
                            }
                            if let Some(weight) = attr(&element, b"font-weight") {
                                shape.bold = weight == "bold"
                                    || weight.parse::<u32>().is_ok_and(|value| value >= 600);
                            }
                        }
                    }
                    b"p" => in_text = true,
                    _ => {}
                }
            }
            Ok(Event::Text(event)) => {
                if in_text {
                    let value = unescape_text(&event).map_err(|error| {
                        ConvertError::InvalidInput(format!("invalid ODP text: {error}"))
                    })?;
                    text.push_str(&value);
                }
            }
            Ok(Event::End(element)) => {
                let name = local(element.name().as_ref()).to_vec();
                match name.as_slice() {
                    b"p" => {
                        in_text = false;
                        if !text.ends_with('\n') {
                            text.push('\n');
                        }
                    }
                    b"frame" | b"custom-shape" | b"rect" | b"ellipse" => {
                        if let (Some((list, _)), Some(shape)) = (current.as_mut(), frame.take()) {
                            render_odp_shape(
                                list,
                                &shape,
                                &text,
                                &registry,
                                &font_ids,
                                warnings,
                                "content.xml",
                            );
                        }
                        text.clear();
                    }
                    b"page" => {
                        if let Some(page) = current.take() {
                            pages.push(page);
                        }
                    }
                    _ => {}
                }
            }
            Ok(Event::Eof) => break,
            Err(error) => {
                return Err(ConvertError::InvalidInput(format!(
                    "invalid ODP XML: {error}"
                )))
            }
            _ => {}
        }
        buffer.clear();
    }
    if layout_width.is_none() && layout_height.is_none() {
        warnings.push(warning(
            "ODP 未找到 style:page-layout，页面尺寸回退为 720x540pt",
            "content.xml",
        ));
    }
    Ok(pages)
}

#[derive(Debug, Clone)]
struct OdpFrame {
    rect: Rect,
    prst: Option<String>,
    fill: Option<Color>,
    color: Color,
    size: f64,
    bold: bool,
    family: Option<String>,
}

impl OdpFrame {
    fn new(rect: Rect) -> Self {
        Self {
            rect,
            prst: None,
            fill: None,
            color: Color::BLACK,
            size: 12.0,
            bold: false,
            family: None,
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn render_odp_shape(
    list: &mut DisplayList,
    shape: &OdpFrame,
    text: &str,
    registry: &FontRegistry,
    font_ids: &[FontId],
    warnings: &mut Vec<Warning>,
    part: &str,
) {
    let path = shape_path(shape.rect, shape.prst.as_deref(), 0.0);
    match shape.fill {
        Some(fill) => list.fill(path, fill),
        None => list.path(path),
    }
    if !text.trim().is_empty() {
        append_text(
            list,
            text.trim(),
            shape.rect,
            shape.size,
            shape.bold,
            false,
            shape.color,
            None,
            shape.family.as_deref(),
            registry,
            font_ids,
            warnings,
            part,
        );
    }
}

const KAPPA: f64 = 0.552_284_749_830_793_4;

fn shape_path(rect: Rect, prst: Option<&str>, rotation: f64) -> Path {
    let mut path = match prst {
        Some("ellipse") | Some("oval") | Some("circle") => ellipse_path(rect),
        Some("roundRect") | Some("round-rectangle") => round_rect_path(rect, 16667),
        _ => Path::rectangle(rect),
    };
    if rotation != 0.0 {
        rotate_path(&mut path, rect, rotation);
    }
    path
}

fn ellipse_path(rect: Rect) -> Path {
    let cx = rect.x + rect.width / 2.0;
    let cy = rect.y + rect.height / 2.0;
    let rx = rect.width / 2.0;
    let ry = rect.height / 2.0;
    let kx = rx * KAPPA;
    let ky = ry * KAPPA;
    Path {
        commands: vec![
            PathCommand::MoveTo(Point::new(cx, cy - ry)),
            PathCommand::CubicTo {
                control1: Point::new(cx + kx, cy - ry),
                control2: Point::new(cx + rx, cy - ky),
                to: Point::new(cx + rx, cy),
            },
            PathCommand::CubicTo {
                control1: Point::new(cx + rx, cy + ky),
                control2: Point::new(cx + kx, cy + ry),
                to: Point::new(cx, cy + ry),
            },
            PathCommand::CubicTo {
                control1: Point::new(cx - kx, cy + ry),
                control2: Point::new(cx - rx, cy + ky),
                to: Point::new(cx - rx, cy),
            },
            PathCommand::CubicTo {
                control1: Point::new(cx - rx, cy - ky),
                control2: Point::new(cx - kx, cy - ry),
                to: Point::new(cx, cy - ry),
            },
            PathCommand::Close,
        ],
    }
}

fn round_rect_path(rect: Rect, adjustment: i32) -> Path {
    let radius = (rect.width.min(rect.height) * f64::from(adjustment) / 100000.0)
        .min(rect.width / 2.0)
        .min(rect.height / 2.0);
    let right = rect.x + rect.width;
    let bottom = rect.y + rect.height;
    Path {
        commands: vec![
            PathCommand::MoveTo(Point::new(rect.x + radius, rect.y)),
            PathCommand::LineTo(Point::new(right - radius, rect.y)),
            PathCommand::QuadTo {
                control: Point::new(right, rect.y),
                to: Point::new(right, rect.y + radius),
            },
            PathCommand::LineTo(Point::new(right, bottom - radius)),
            PathCommand::QuadTo {
                control: Point::new(right, bottom),
                to: Point::new(right - radius, bottom),
            },
            PathCommand::LineTo(Point::new(rect.x + radius, bottom)),
            PathCommand::QuadTo {
                control: Point::new(rect.x, bottom),
                to: Point::new(rect.x, bottom - radius),
            },
            PathCommand::LineTo(Point::new(rect.x, rect.y + radius)),
            PathCommand::QuadTo {
                control: Point::new(rect.x, rect.y),
                to: Point::new(rect.x + radius, rect.y),
            },
            PathCommand::Close,
        ],
    }
}

fn rotate_path(path: &mut Path, rect: Rect, degrees: f64) {
    let center = Point::new(rect.x + rect.width / 2.0, rect.y + rect.height / 2.0);
    let radians = degrees.to_radians();
    for command in &mut path.commands {
        let replaced = match std::mem::replace(command, PathCommand::Close) {
            PathCommand::MoveTo(point) => PathCommand::MoveTo(rotate_point(point, center, radians)),
            PathCommand::LineTo(point) => PathCommand::LineTo(rotate_point(point, center, radians)),
            PathCommand::QuadTo { control, to } => PathCommand::QuadTo {
                control: rotate_point(control, center, radians),
                to: rotate_point(to, center, radians),
            },
            PathCommand::CubicTo {
                control1,
                control2,
                to,
            } => PathCommand::CubicTo {
                control1: rotate_point(control1, center, radians),
                control2: rotate_point(control2, center, radians),
                to: rotate_point(to, center, radians),
            },
            PathCommand::Close => PathCommand::Close,
        };
        *command = replaced;
    }
}

fn rotate_point(point: Point, center: Point, radians: f64) -> Point {
    let (sin, cos) = radians.sin_cos();
    let dx = point.x - center.x;
    let dy = point.y - center.y;
    Point::new(
        center.x + dx * cos - dy * sin,
        center.y + dx * sin + dy * cos,
    )
}

#[allow(clippy::too_many_arguments)]
fn append_text(
    list: &mut DisplayList,
    text: &str,
    rect: Rect,
    size: f64,
    bold: bool,
    italic: bool,
    color: Color,
    _align: Option<&str>,
    family: Option<&str>,
    registry: &FontRegistry,
    font_ids: &[FontId],
    warnings: &mut Vec<Warning>,
    part: &str,
) {
    if text.is_empty() {
        return;
    }
    let lines = text.split('\n').collect::<Vec<_>>();
    if lines.len() > 1 {
        let line_height = size * 1.2;
        let total_height = line_height * lines.len() as f64;
        let start_y = match _align {
            Some("b") | Some("bot") => rect.y + rect.height - total_height,
            Some("ctr") | Some("mid") => rect.y + (rect.height - total_height) / 2.0,
            _ => rect.y,
        };
        for (index, line) in lines.iter().enumerate() {
            if !line.is_empty() {
                append_text(
                    list,
                    line,
                    Rect::new(
                        rect.x,
                        start_y + index as f64 * line_height,
                        rect.width,
                        line_height,
                    ),
                    size,
                    bold,
                    italic,
                    color,
                    _align,
                    family,
                    registry,
                    font_ids,
                    warnings,
                    part,
                );
            }
        }
        return;
    }
    let preferred = family
        .and_then(|name| registry.resolve_family(name, bold, italic))
        .or_else(|| font_ids.first().copied());
    let shaped = preferred.and_then(|id| {
        registry
            .shape(text, Some(id), TextDirection::LeftToRight)
            .ok()
    });
    let (family, bytes, glyphs) = if let Some(shaped) = shaped {
        warnings.extend(shaped.warnings);
        let id = preferred.unwrap();
        let metrics = registry
            .metrics(id)
            .map(|metrics| metrics.units_per_em as f64)
            .unwrap_or(1000.0);
        let glyphs = shaped
            .glyphs
            .into_iter()
            .map(|glyph| {
                Glyph::new(
                    glyph.glyph_id,
                    glyph.cluster,
                    f64::from(glyph.x_advance) * size / metrics,
                )
            })
            .collect();
        (
            registry
                .font(id)
                .map(|font| font.family)
                .unwrap_or_else(|| "sans-serif".into()),
            registry.font_bytes_shared(id),
            glyphs,
        )
    } else {
        warnings.push(warning(
            "文本未找到可用字体，使用 Unicode 字符回退 glyph",
            part,
        ));
        (
            "sans-serif".into(),
            None,
            text.chars()
                .enumerate()
                .map(|(index, character)| Glyph::new(character as u32, index as u32, size * 0.5))
                .collect(),
        )
    };
    let mut run = if let Some(bytes) = bytes {
        GlyphRun::with_shared_font_data(family, Pt(size), glyphs, bytes, text)
    } else {
        GlyphRun::new(family, Pt(size), glyphs)
    };
    run.color = color;
    run.synthetic_bold = bold;
    run.italic = italic;
    let width: f64 = run.glyphs.iter().map(|glyph| glyph.advance).sum();
    let x = match _align {
        Some("ctr") | Some("center") => rect.x + (rect.width - width) / 2.0,
        Some("r") | Some("right") => rect.x + rect.width - width,
        _ => rect.x,
    };
    list.glyph_run(run, Point::new(x.max(rect.x), rect.y + size));
}

fn preset_color(value: &str) -> Option<Color> {
    match value {
        "black" => Some(Color::BLACK),
        "white" => Some(Color::WHITE),
        "red" => Some(Color::rgb(255, 0, 0)),
        "green" => Some(Color::rgb(0, 128, 0)),
        "blue" => Some(Color::rgb(0, 0, 255)),
        "yellow" => Some(Color::rgb(255, 255, 0)),
        "gray" | "grey" => Some(Color::rgb(128, 128, 128)),
        _ => None,
    }
}

fn parse_hex_color(value: &str) -> Option<Color> {
    let value = value.trim().trim_start_matches('#');
    (value.len() == 6)
        .then(|| Color::parse(&format!("#{value}")).ok())
        .flatten()
}

fn warning(message: &str, part: &str) -> Warning {
    Warning {
        severity: Severity::Warning,
        message: message.into(),
        location: Some(WarningLocation {
            part: Some(part.into()),
            line: None,
            column: None,
        }),
    }
}

fn local(name: &[u8]) -> &[u8] {
    name.rsplit(|byte| *byte == b':').next().unwrap_or(name)
}

fn attr(element: &BytesStart<'_>, name: &[u8]) -> Option<String> {
    let attributes: Vec<_> = element
        .attributes()
        .with_checks(false)
        .filter_map(Result::ok)
        .collect();
    let chosen = attributes
        .iter()
        .find(|attribute| attribute.key.as_ref() == name)
        .or_else(|| {
            attributes
                .iter()
                .find(|attribute| local(attribute.key.as_ref()) == local(name))
        });
    chosen.and_then(|attribute| {
        attribute
            .unescape_value()
            .ok()
            .map(|value| value.into_owned())
    })
}

fn emu(value: Option<String>) -> f64 {
    value
        .and_then(|value| value.parse::<f64>().ok())
        .map(|value| value * 72.0 / 914400.0)
        .unwrap_or(0.0)
}

fn odf_length(value: Option<String>) -> Option<f64> {
    let value = value?;
    let value = value.trim();
    let parse = |text: &str| text.trim().parse::<f64>().ok();
    if let Some(rest) = value.strip_suffix("cm") {
        return parse(rest).map(|number| number * 72.0 / 2.54);
    }
    if let Some(rest) = value.strip_suffix("mm") {
        return parse(rest).map(|number| number * 72.0 / 25.4);
    }
    if let Some(rest) = value.strip_suffix("pt") {
        return parse(rest);
    }
    if let Some(rest) = value.strip_suffix("in") {
        return parse(rest).map(|number| number * 72.0);
    }
    if let Some(rest) = value.strip_suffix("px") {
        return parse(rest).map(|number| number * 0.75);
    }
    parse(value)
}

fn content_type(path: &str) -> String {
    match path
        .rsplit_once('.')
        .map(|(_, extension)| extension.to_ascii_lowercase())
        .as_deref()
    {
        Some("jpg") | Some("jpeg") => "image/jpeg".into(),
        Some("png") => "image/png".into(),
        Some("gif") => "image/gif".into(),
        Some("emf") => "image/emf".into(),
        Some("wmf") => "image/wmf".into(),
        Some("wdp") => "image/vnd.ms-photo".into(),
        _ => "application/octet-stream".into(),
    }
}
