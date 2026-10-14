pub mod model;
pub mod paint;
pub mod resolve;
pub mod scene;
pub mod theme;

use crate::api::Options;
use crate::fixed::FixedOutput;
use crate::model::color::Color;
use crate::model::geometry::{Path, PathCommand, Point, Rect};
use crate::package::xml::{unescape_text, Reader};
use crate::package::{OpcPackage, Package, RelationshipType};
use crate::ConvertError;
use model::{Paragraph, RawShape, RawShapeKind, TextBody, ThemeModel};
use quick_xml::events::Event;
use std::io::{Read, Seek};

pub fn convert_to_fixed<R: Read + Seek>(reader: R) -> Result<FixedOutput, ConvertError> {
    convert_to_fixed_with_options(reader, &Options::default())
}

/// 与 [`convert_to_fixed`] 相同，但使用调用方传入的字体配置（`font_path` /
/// `font_dirs` / `substitution`），与 docx/odt 的字体发现行为对齐。
pub(crate) fn convert_to_fixed_with_options<R: Read + Seek>(
    reader: R,
    options: &Options,
) -> Result<FixedOutput, ConvertError> {
    let mut input = reader;
    let mut bytes = Vec::new();
    input.read_to_end(&mut bytes)?;
    let package = Package::open(std::io::Cursor::new(&bytes))?;
    let model = parse_model(&package)?;
    let resolved = resolve::resolve(&model);
    let scenes = scene::build_scenes(&resolved);
    let mut warnings = Vec::new();
    let (registry, font_ids) = crate::text::discovery::registry_for_options(options, &mut warnings);
    let mut document = crate::model::fixed::FixedDocument::new();
    for scene in &scenes {
        let mut page = crate::model::fixed::FixedPage::new(scene.bounds);
        page.display_list = Some(paint::paint_scene(
            scene,
            &registry,
            &font_ids,
            &mut warnings,
        ));
        document.pages.push(page);
    }
    Ok(FixedOutput { document, warnings })
}

pub fn render_scenes<R: Read + Seek>(reader: R) -> Result<FixedOutput, ConvertError> {
    convert_to_fixed(reader)
}

/// 解析 PPTX 包并返回演示文稿模型，供结构化导出（Markdown 等）复用。
pub fn extract_presentation<R: Read + Seek>(
    reader: R,
) -> Result<model::PresentationModel, ConvertError> {
    let mut input = reader;
    let mut bytes = Vec::new();
    input.read_to_end(&mut bytes)?;
    let package = Package::open(std::io::Cursor::new(&bytes))?;
    parse_model(&package)
}

pub fn parse_model(package: &Package) -> Result<model::PresentationModel, ConvertError> {
    let opc = OpcPackage::open(package)?;
    let presentation = opc
        .relationships("/")?
        .iter()
        .find(|relation| relation.kind == RelationshipType::OfficeDocument)
        .map(|relation| relation.target.trim_start_matches('/').to_owned())
        .ok_or_else(|| ConvertError::InvalidInput("presentation relationship not found".into()))?;
    let presentation_xml = package.read(&presentation)?;
    let (page_size, slides) = parse_presentation_info(presentation_xml)?;
    let mut theme = parse_theme(package);
    let mut result = Vec::with_capacity(slides.len());
    for (id, relation_id) in slides {
        let part = opc.resolve_relationship(&presentation, &relation_id)?;
        let layout_part = opc.relationships(&part).ok().and_then(|relations| {
            relations
                .iter()
                .find(|relation| relation.target.contains("slideLayout"))
                .and_then(|relation| opc.resolve_relationship(&part, &relation.id).ok())
        });
        let master_part = layout_part.as_deref().and_then(|layout| {
            opc.relationships(layout).ok().and_then(|relations| {
                relations
                    .iter()
                    .find(|relation| relation.target.contains("slideMaster"))
                    .and_then(|relation| opc.resolve_relationship(layout, &relation.id).ok())
            })
        });
        if let Some(master) = master_part
            .as_deref()
            .and_then(|part| package.read(part).ok())
        {
            apply_color_map(&mut theme, master);
        }
        let slide_shapes = parse_shapes(package.read(&part)?, &part, &opc, package, &theme)?;
        let layout_shapes = layout_part
            .as_deref()
            .and_then(|layout| package.read(layout).ok())
            .map(|bytes| {
                parse_shapes(
                    bytes,
                    layout_part.as_deref().unwrap_or_default(),
                    &opc,
                    package,
                    &theme,
                )
            })
            .transpose()?
            .unwrap_or_default();
        let master_shapes = master_part
            .as_deref()
            .and_then(|master| package.read(master).ok())
            .map(|bytes| {
                parse_shapes(
                    bytes,
                    master_part.as_deref().unwrap_or_default(),
                    &opc,
                    package,
                    &theme,
                )
            })
            .transpose()?
            .unwrap_or_default();
        let slide_model = model::SlideModel {
            id,
            part,
            layout_part,
            master_part,
            shapes: slide_shapes,
            layout_shapes,
            master_shapes,
        };
        result.push(slide_model);
    }
    Ok(model::PresentationModel {
        page_size,
        theme,
        slides: result,
    })
}

fn apply_color_map(theme: &mut ThemeModel, input: &[u8]) {
    let Ok(document) = roxmltree::Document::parse(std::str::from_utf8(input).unwrap_or_default())
    else {
        return;
    };
    let Some(map) = document.descendants().find(|node| {
        node.is_element()
            && (local(node.tag_name().name().as_bytes()) == b"clrMap"
                || local(node.tag_name().name().as_bytes()) == b"masterClrMapping")
    }) else {
        return;
    };
    let aliases = [
        "bg1", "tx1", "bg2", "tx2", "accent1", "accent2", "accent3", "accent4", "accent5",
        "accent6", "hlink", "folHlink",
    ];
    for alias in aliases {
        if let Some(value) = map
            .attribute(alias)
            .and_then(|value| theme.colors.get(value).copied())
        {
            theme.colors.insert(alias.to_owned(), value);
        }
    }
}

fn parse_theme(package: &Package) -> ThemeModel {
    let Some(name) = package.names().find(|name| name.ends_with("theme1.xml")) else {
        return ThemeModel::default();
    };
    let Ok(input) = package.read(name) else {
        return ThemeModel::default();
    };
    let mut reader = Reader::from_reader(input);
    let mut buffer = Vec::new();
    let mut theme = ThemeModel::default();
    let mut scheme = None::<String>;
    let mut in_major = false;
    let mut in_minor = false;
    loop {
        match reader.read_event_into(&mut buffer) {
            Ok(Event::Start(element)) | Ok(Event::Empty(element)) => {
                let element_name = element.name();
                let name = local(element_name.as_ref());
                match name {
                    b"dk1" | b"lt1" | b"dk2" | b"lt2" | b"accent1" | b"accent2" | b"accent3"
                    | b"accent4" | b"accent5" | b"accent6" | b"hlink" | b"folHlink" => {
                        scheme = Some(String::from_utf8_lossy(name).into_owned());
                    }
                    b"majorFont" => in_major = true,
                    b"minorFont" => in_minor = true,
                    b"srgbClr" => {
                        if let (Some(key), Some(value)) = (scheme.as_ref(), attr(&element, b"val"))
                        {
                            if let Some(color) = parse_hex_color(&value) {
                                theme.colors.insert(key.clone(), color);
                            }
                        }
                    }
                    b"sysClr" => {
                        if let (Some(key), Some(value)) =
                            (scheme.as_ref(), attr(&element, b"lastClr"))
                        {
                            if let Some(color) = parse_hex_color(&value) {
                                theme.colors.insert(key.clone(), color);
                            }
                        }
                    }
                    b"latin" => {
                        if let Some(value) = attr(&element, b"typeface") {
                            if in_major && theme.major_font.is_none() {
                                theme.major_font = Some(value.clone());
                            }
                            if in_minor && theme.minor_font.is_none() {
                                theme.minor_font = Some(value);
                            }
                        }
                    }
                    _ => {}
                }
            }
            Ok(Event::End(element)) => match local(element.name().as_ref()) {
                b"majorFont" => in_major = false,
                b"minorFont" => in_minor = false,
                b"dk1" | b"lt1" | b"dk2" | b"lt2" | b"accent1" | b"accent2" | b"accent3"
                | b"accent4" | b"accent5" | b"accent6" | b"hlink" | b"folHlink" => scheme = None,
                _ => {}
            },
            Ok(Event::Eof) | Err(_) => break,
            _ => {}
        }
        buffer.clear();
    }
    theme
}

fn parse_shapes_legacy(
    input: &[u8],
    part: &str,
    opc: &OpcPackage,
    package: &Package,
    theme: &ThemeModel,
) -> Result<Vec<RawShape>, ConvertError> {
    let mut reader = Reader::from_reader(input);
    let mut buffer = Vec::new();
    let mut shapes = Vec::new();
    let mut current: Option<RawShape> = None;
    let mut groups: Vec<RawShape> = Vec::new();
    let mut pending_x = 0.0;
    let mut pending_y = 0.0;
    let mut in_text = false;
    let mut in_rpr = false;
    let mut in_fill = false;
    let mut in_line = false;
    let mut in_body = false;
    let mut custom_path: Option<Path> = None;
    let mut text = String::new();
    let mut text_props = TextBody {
        paragraphs: Vec::new(),
        font_size: 12.0,
        bold: false,
        italic: false,
        color: theme.colors.get("tx1").copied(),
        family: theme.minor_font.clone(),
        align: None,
        anchor: None,
        insets: [3.6, 3.6, 1.8, 1.8],
    };
    loop {
        let event = reader.read_event_into(&mut buffer);
        let empty = matches!(&event, Ok(Event::Empty(_)));
        match event {
            Ok(Event::Start(element)) | Ok(Event::Empty(element)) => {
                let element_name = element.name();
                let name = local(element_name.as_ref()).to_vec();
                match name.as_slice() {
                    b"sp" | b"pic" | b"cxnSp" | b"graphicFrame" => {
                        if let Some(shape) = current.take() {
                            if let Some(group) = groups.last_mut() {
                                group.children.push(shape);
                            } else {
                                shapes.push(shape);
                            }
                        }
                        let kind = match name.as_slice() {
                            b"pic" => RawShapeKind::Picture,
                            b"cxnSp" => RawShapeKind::Connector,
                            b"graphicFrame" => RawShapeKind::Table,
                            _ => RawShapeKind::AutoShape,
                        };
                        current = Some(RawShape::new(kind));
                        text_props = TextBody {
                            paragraphs: Vec::new(),
                            font_size: 12.0,
                            bold: false,
                            italic: false,
                            color: None,
                            family: None,
                            align: None,
                            anchor: None,
                            insets: [3.6, 3.6, 1.8, 1.8],
                        };
                        text.clear();
                    }
                    b"grpSp" => groups.push(RawShape::new(RawShapeKind::Group)),
                    b"chart" => {
                        if let Some(shape) = current.as_mut() {
                            shape.kind = RawShapeKind::Chart;
                        }
                    }
                    b"relIds" | b"dgm" | b"dataModel" => {
                        if let Some(shape) = current.as_mut() {
                            shape.kind = RawShapeKind::Diagram;
                        }
                    }
                    b"xfrm" => {
                        if let Some(shape) = current.as_mut() {
                            shape.rotation = attr(&element, b"rot")
                                .and_then(|v| v.parse::<f64>().ok())
                                .unwrap_or(0.0)
                                / 60000.0;
                        }
                    }
                    b"off" => {
                        pending_x = emu(attr(&element, b"x"));
                        pending_y = emu(attr(&element, b"y"));
                    }
                    b"ext" => {
                        if let Some(shape) = current.as_mut() {
                            shape.bounds = Some(Rect::new(
                                pending_x,
                                pending_y,
                                emu(attr(&element, b"cx")),
                                emu(attr(&element, b"cy")),
                            ));
                        }
                    }
                    b"prstGeom" => {
                        if let Some(shape) = current.as_mut() {
                            shape.preset_geometry = attr(&element, b"prst");
                        }
                    }
                    b"custGeom" => custom_path = Some(Path::default()),
                    b"pt" if custom_path.is_some() => {
                        let point = Point::new(
                            attr(&element, b"x")
                                .and_then(|v| v.parse().ok())
                                .unwrap_or(0.0),
                            attr(&element, b"y")
                                .and_then(|v| v.parse().ok())
                                .unwrap_or(0.0),
                        );
                        if let Some(path) = custom_path.as_mut() {
                            if path.commands.is_empty() {
                                path.commands.push(PathCommand::MoveTo(point));
                            } else {
                                path.commands.push(PathCommand::LineTo(point));
                            }
                        }
                    }
                    b"close" if custom_path.is_some() => {
                        if let Some(path) = custom_path.as_mut() {
                            path.commands.push(PathCommand::Close);
                        }
                    }
                    b"ph" => {
                        if let Some(shape) = current.as_mut() {
                            shape.placeholder = Some(model::PlaceholderRef {
                                kind: attr(&element, b"type"),
                                index: attr(&element, b"idx"),
                            });
                        }
                    }
                    b"bodyPr" => {
                        in_body = true;
                        text_props.anchor = attr(&element, b"anchor");
                        text_props.insets = [
                            emu(attr(&element, b"lIns")),
                            emu(attr(&element, b"rIns")),
                            emu(attr(&element, b"tIns")),
                            emu(attr(&element, b"bIns")),
                        ];
                    }
                    b"rPr" | b"defRPr" => {
                        in_rpr = true;
                        if let Some(v) = attr(&element, b"sz").and_then(|v| v.parse::<f64>().ok()) {
                            text_props.font_size = v / 100.0;
                        }
                        text_props.bold =
                            attr(&element, b"b").is_some_and(|v| v == "1" || v == "true");
                        text_props.italic =
                            attr(&element, b"i").is_some_and(|v| v == "1" || v == "true");
                        text_props.family =
                            attr(&element, b"typeface").map(|v| resolve_font(&v, theme));
                    }
                    b"pPr" => text_props.align = attr(&element, b"algn"),
                    b"solidFill" => {
                        in_fill = true;
                    }
                    b"ln" | b"lnL" | b"lnR" | b"lnT" | b"lnB" => {
                        in_line = true;
                        if let Some(shape) = current.as_mut() {
                            shape.stroke_width = attr(&element, b"w")
                                .map(|v| v.parse::<f64>().unwrap_or(0.0) * 72.0 / 914400.0);
                        }
                    }
                    b"schemeClr" | b"srgbClr" | b"sysClr" | b"prstClr" => {
                        let value = attr(
                            &element,
                            if name.as_slice() == b"srgbClr" {
                                b"val"
                            } else {
                                b"val"
                            },
                        )
                        .or_else(|| attr(&element, b"lastClr"));
                        let color = value.and_then(|v| {
                            if name.as_slice() == b"schemeClr" {
                                theme_color(theme, &v)
                            } else {
                                parse_hex_color(&v).or_else(|| preset_color(&v))
                            }
                        });
                        if let Some(color) = color {
                            if in_rpr {
                                text_props.color = Some(color);
                            } else if in_line {
                                if let Some(shape) = current.as_mut() {
                                    shape.stroke = Some(color);
                                }
                            } else if in_fill {
                                if let Some(shape) = current.as_mut() {
                                    shape.fill = Some(color);
                                }
                            }
                        }
                    }
                    b"blip" => {
                        if let Some(relation) = attr(&element, b"embed") {
                            if let Some(shape) = current.as_mut() {
                                let target = opc.resolve_relationship(part, &relation).ok();
                                let data = target
                                    .as_deref()
                                    .and_then(|t| package.read(t).ok())
                                    .map(|d| d.to_vec());
                                shape.image = Some(model::ImageRef {
                                    relationship: relation,
                                    content_type: target.as_deref().map(content_type),
                                    target,
                                    data,
                                });
                            }
                        }
                    }
                    b"t" => {
                        in_text = true;
                    }
                    b"br" => text.push('\n'),
                    b"p" if in_body => text_props.paragraphs.push(Paragraph {
                        text: std::mem::take(&mut text),
                        align: text_props.align.clone(),
                        list_level: None,
                        bullet: None,
                    }),
                    _ => {}
                }
                if empty {
                    end_shape_tag(
                        &name,
                        &mut current,
                        &mut groups,
                        &mut shapes,
                        &mut text_props,
                        &mut text,
                    );
                }
            }
            Ok(Event::Text(event)) => {
                if in_text {
                    let value = unescape_text(&event).map_err(|error| {
                        ConvertError::InvalidInput(format!("invalid PPTX text: {error}"))
                    })?;
                    text.push_str(&value);
                }
            }
            Ok(Event::End(element)) => {
                let name = local(element.name().as_ref()).to_vec();
                match name.as_slice() {
                    b"t" => in_text = false,
                    b"rPr" | b"defRPr" => in_rpr = false,
                    b"solidFill" => in_fill = false,
                    b"ln" | b"lnL" | b"lnR" | b"lnT" | b"lnB" => in_line = false,
                    b"bodyPr" => in_body = false,
                    b"custGeom" => {
                        if let Some(shape) = current.as_mut() {
                            shape.custom_path = custom_path.take();
                        }
                    }
                    b"p" if in_body => text_props.paragraphs.push(Paragraph {
                        text: std::mem::take(&mut text),
                        align: text_props.align.clone(),
                        list_level: None,
                        bullet: None,
                    }),
                    b"sp" | b"pic" | b"cxnSp" | b"graphicFrame" => {
                        if let Some(mut shape) = current.take() {
                            if !text.is_empty() {
                                text_props.paragraphs.push(Paragraph {
                                    text: std::mem::take(&mut text),
                                    align: text_props.align.clone(),
                                    list_level: None,
                                    bullet: None,
                                });
                            }
                            if !text_props.paragraphs.is_empty() {
                                shape.text = Some(text_props.clone());
                            }
                            if let Some(group) = groups.last_mut() {
                                group.children.push(shape);
                            } else {
                                shapes.push(shape);
                            }
                        }
                    }
                    b"grpSp" => {
                        if let Some(group) = groups.pop() {
                            if let Some(parent) = groups.last_mut() {
                                parent.children.push(group);
                            } else {
                                shapes.push(group);
                            }
                        }
                    }
                    _ => {}
                }
            }
            Ok(Event::Eof) => break,
            Err(error) => {
                return Err(ConvertError::InvalidInput(format!(
                    "invalid PPTX shape XML: {error}"
                )))
            }
            _ => {}
        }
        buffer.clear();
    }
    Ok(shapes)
}

fn parse_shapes(
    input: &[u8],
    part: &str,
    opc: &OpcPackage,
    package: &Package,
    theme: &ThemeModel,
) -> Result<Vec<RawShape>, ConvertError> {
    let text = std::str::from_utf8(input)
        .map_err(|error| ConvertError::InvalidInput(format!("invalid PPTX UTF-8: {error}")))?;
    let document = roxmltree::Document::parse(text)
        .map_err(|error| ConvertError::InvalidInput(format!("invalid PPTX shape XML: {error}")))?;
    let root = document.root_element();
    let tree = root
        .children()
        .find(|node| node.is_element() && local(node.tag_name().name().as_bytes()) == b"cSld")
        .and_then(|node| {
            node.children().find(|child| {
                child.is_element() && local(child.tag_name().name().as_bytes()) == b"spTree"
            })
        });
    let Some(tree) = tree else {
        return Ok(Vec::new());
    };
    tree.children()
        .filter(|node| node.is_element())
        .filter_map(|node| parse_shape_node(node, part, opc, package, theme).transpose())
        .collect()
}

fn parse_shape_node(
    node: roxmltree::Node<'_, '_>,
    part: &str,
    opc: &OpcPackage,
    package: &Package,
    theme: &ThemeModel,
) -> Result<Option<RawShape>, ConvertError> {
    let kind = match local(node.tag_name().name().as_bytes()) {
        b"grpSp" => RawShapeKind::Group,
        b"sp" => RawShapeKind::AutoShape,
        b"cxnSp" => RawShapeKind::Connector,
        b"pic" => RawShapeKind::Picture,
        b"graphicFrame" => {
            let xml = node
                .descendants()
                .find(|n| n.is_element() && local(n.tag_name().name().as_bytes()) == b"chart");
            if xml.is_some() {
                RawShapeKind::Chart
            } else {
                RawShapeKind::Table
            }
        }
        _ => return Ok(None),
    };
    let mut shape = RawShape::new(kind);
    if shape.kind == RawShapeKind::Table {
        if let Some(tbl) = node
            .descendants()
            .find(|n| n.is_element() && local(n.tag_name().name().as_bytes()) == b"tbl")
        {
            shape.table = Some(parse_table_model(tbl));
        }
    }
    if let Some(xfrm) = node
        .descendants()
        .find(|n| n.is_element() && local(n.tag_name().name().as_bytes()) == b"xfrm")
    {
        let off = xfrm
            .children()
            .find(|n| n.is_element() && local(n.tag_name().name().as_bytes()) == b"off");
        let ext = xfrm
            .children()
            .find(|n| n.is_element() && local(n.tag_name().name().as_bytes()) == b"ext");
        let x = off
            .and_then(|n| n.attribute("x"))
            .and_then(|v| v.parse().ok())
            .unwrap_or(0.0);
        let y = off
            .and_then(|n| n.attribute("y"))
            .and_then(|v| v.parse().ok())
            .unwrap_or(0.0);
        let w = ext
            .and_then(|n| n.attribute("cx"))
            .and_then(|v| v.parse().ok())
            .unwrap_or(0.0);
        let h = ext
            .and_then(|n| n.attribute("cy"))
            .and_then(|v| v.parse().ok())
            .unwrap_or(0.0);
        shape.bounds = Some(Rect::new(
            x * 72.0 / 914400.0,
            y * 72.0 / 914400.0,
            w * 72.0 / 914400.0,
            h * 72.0 / 914400.0,
        ));
        shape.rotation = xfrm
            .attribute("rot")
            .and_then(|v| v.parse::<f64>().ok())
            .unwrap_or(0.0)
            / 60000.0;
    }
    if let Some(geom) = node
        .descendants()
        .find(|n| n.is_element() && local(n.tag_name().name().as_bytes()) == b"prstGeom")
    {
        shape.preset_geometry = geom.attribute("prst").map(str::to_owned);
    }
    if let (Some(geometry), Some(bounds)) = (
        node.descendants()
            .find(|n| n.is_element() && local(n.tag_name().name().as_bytes()) == b"custGeom"),
        shape.bounds,
    ) {
        shape.custom_path = parse_custom_path(geometry, bounds);
    }
    if let Some(sppr) = node
        .children()
        .find(|n| n.is_element() && local(n.tag_name().name().as_bytes()) == b"spPr")
    {
        shape.no_fill = sppr
            .children()
            .any(|n| n.is_element() && local(n.tag_name().name().as_bytes()) == b"noFill");
        if let Some(fill) = sppr
            .descendants()
            .find(|n| n.is_element() && local(n.tag_name().name().as_bytes()) == b"solidFill")
        {
            shape.fill = solid_color(fill, theme);
        }
        if let Some(gradient) = sppr
            .children()
            .find(|n| n.is_element() && local(n.tag_name().name().as_bytes()) == b"gradFill")
        {
            shape.gradient = parse_gradient(gradient, theme);
        }
        if let Some(line) = sppr
            .children()
            .find(|n| n.is_element() && local(n.tag_name().name().as_bytes()) == b"ln")
        {
            shape.no_line = line
                .children()
                .any(|n| n.is_element() && local(n.tag_name().name().as_bytes()) == b"noFill");
            shape.stroke_width = line
                .attribute("w")
                .and_then(|value| value.parse::<f64>().ok())
                .map(|value| value * 72.0 / 914400.0);
            shape.stroke = line
                .descendants()
                .find(|n| {
                    n.is_element()
                        && (local(n.tag_name().name().as_bytes()) == b"srgbClr"
                            || local(n.tag_name().name().as_bytes()) == b"schemeClr")
                })
                .and_then(|color| color_value(color, theme));
        }
    }
    if shape.fill.is_none() && shape.gradient.is_none() {
        if let Some(style) = node
            .children()
            .find(|n| n.is_element() && local(n.tag_name().name().as_bytes()) == b"style")
        {
            if !shape.no_fill {
                shape.fill = style
                    .children()
                    .find(|n| n.is_element() && local(n.tag_name().name().as_bytes()) == b"fillRef")
                    .and_then(|reference| reference.children().find(|n| n.is_element()))
                    .and_then(|color| color_value(color, theme));
            }
            if !shape.no_line {
                shape.stroke = style
                    .children()
                    .find(|n| n.is_element() && local(n.tag_name().name().as_bytes()) == b"lnRef")
                    .and_then(|reference| reference.children().find(|n| n.is_element()))
                    .and_then(|color| color_value(color, theme));
            }
        }
    }
    if let Some(ph) = node
        .descendants()
        .find(|n| n.is_element() && local(n.tag_name().name().as_bytes()) == b"ph")
    {
        shape.placeholder = Some(model::PlaceholderRef {
            kind: ph.attribute("type").map(str::to_owned),
            index: ph.attribute("idx").map(str::to_owned),
        });
    }
    if let Some(tx) = node
        .children()
        .find(|n| n.is_element() && local(n.tag_name().name().as_bytes()) == b"txBody")
    {
        shape.text = Some(parse_text_body(tx, theme));
    }
    if let Some(blip) = node
        .descendants()
        .find(|n| n.is_element() && local(n.tag_name().name().as_bytes()) == b"blip")
    {
        if let Some(relation) = xml_attr(blip, "embed") {
            let target = opc.resolve_relationship(part, relation).ok();
            let data = target
                .as_deref()
                .and_then(|target| package.read(target).ok())
                .map(|data| data.to_vec());
            shape.image = Some(model::ImageRef {
                relationship: relation.into(),
                content_type: target.as_deref().map(content_type),
                target,
                data,
            });
        }
    }
    if let Some(group) = node
        .children()
        .find(|n| n.is_element() && local(n.tag_name().name().as_bytes()) == b"grpSp")
    {
        shape.children = group
            .children()
            .filter(|child| child.is_element())
            .filter_map(|child| parse_shape_node(child, part, opc, package, theme).transpose())
            .collect::<Result<_, _>>()?;
    } else if shape.kind == RawShapeKind::Group {
        shape.children = node
            .children()
            .filter(|child| child.is_element())
            .filter_map(|child| parse_shape_node(child, part, opc, package, theme).transpose())
            .collect::<Result<_, _>>()?;
    }
    Ok(Some(shape))
}

fn parse_table_model(tbl: roxmltree::Node<'_, '_>) -> model::TableModel {
    let columns = tbl
        .children()
        .find(|n| n.is_element() && local(n.tag_name().name().as_bytes()) == b"tblGrid")
        .map(|grid| {
            grid.children()
                .filter(|n| n.is_element() && local(n.tag_name().name().as_bytes()) == b"gridCol")
                .filter_map(|col| col.attribute("w"))
                .filter_map(|w| w.parse::<f64>().ok())
                .map(|w| w * 72.0 / 914400.0)
                .collect()
        })
        .unwrap_or_default();
    let rows = tbl
        .children()
        .filter(|n| n.is_element() && local(n.tag_name().name().as_bytes()) == b"tr")
        .map(|tr| {
            let height = tr
                .attribute("h")
                .and_then(|v| v.parse::<f64>().ok())
                .map(|v| v * 72.0 / 914400.0)
                .unwrap_or(0.0);
            let cells = tr
                .children()
                .filter(|n| n.is_element() && local(n.tag_name().name().as_bytes()) == b"tc")
                .map(parse_table_cell)
                .collect();
            model::TableRow { height, cells }
        })
        .collect();
    model::TableModel { columns, rows }
}

fn parse_table_cell(tc: roxmltree::Node<'_, '_>) -> model::TableCell {
    let text = tc
        .children()
        .find(|n| n.is_element() && local(n.tag_name().name().as_bytes()) == b"txBody")
        .map(|body| {
            body.descendants()
                .filter(|n| n.is_element() && local(n.tag_name().name().as_bytes()) == b"t")
                .filter_map(|n| n.text())
                .collect()
        })
        .unwrap_or_default();
    let tcpr = tc
        .children()
        .find(|n| n.is_element() && local(n.tag_name().name().as_bytes()) == b"tcPr");
    let grid_span = tcpr
        .and_then(|n| n.attribute("gridSpan"))
        .and_then(|v| v.parse::<usize>().ok())
        .unwrap_or(1);
    let row_span = tcpr
        .and_then(|n| n.attribute("rowSpan"))
        .and_then(|v| v.parse::<usize>().ok())
        .unwrap_or(1);
    model::TableCell {
        text,
        fill: None,
        color: None,
        size: None,
        grid_span,
        row_span,
    }
}

fn xml_attr<'a>(node: roxmltree::Node<'a, 'a>, local_name: &str) -> Option<&'a str> {
    node.attributes()
        .find(|attribute| {
            attribute.name() == local_name
                || attribute.name().rsplit(':').next() == Some(local_name)
        })
        .map(|attribute| attribute.value())
}

fn solid_color(node: roxmltree::Node<'_, '_>, theme: &ThemeModel) -> Option<Color> {
    node.descendants()
        .find(|child| {
            child.is_element()
                && (local(child.tag_name().name().as_bytes()) == b"srgbClr"
                    || local(child.tag_name().name().as_bytes()) == b"schemeClr")
        })
        .and_then(|child| color_value(child, theme))
}

fn parse_gradient(
    node: roxmltree::Node<'_, '_>,
    theme: &ThemeModel,
) -> Option<model::GradientModel> {
    let stops = node
        .descendants()
        .filter(|child| child.is_element() && local(child.tag_name().name().as_bytes()) == b"gs")
        .filter_map(|stop| {
            let position = xml_attr(stop, "pos")?.parse().ok()?;
            let color = stop
                .children()
                .find(|child| child.is_element())
                .and_then(|child| color_value(child, theme))?;
            Some(model::GradientStop { position, color })
        })
        .collect::<Vec<_>>();
    if stops.is_empty() {
        return None;
    }
    let angle = node
        .descendants()
        .find(|child| child.is_element() && local(child.tag_name().name().as_bytes()) == b"lin")
        .and_then(|line| xml_attr(line, "ang"))
        .and_then(|value| value.parse::<f64>().ok())
        .map(|value| value / 60000.0)
        .unwrap_or(0.0);
    Some(model::GradientModel { angle, stops })
}

fn parse_custom_path(
    node: roxmltree::Node<'_, '_>,
    bounds: Rect,
) -> Option<crate::model::geometry::Path> {
    let path = node
        .descendants()
        .find(|child| child.is_element() && local(child.tag_name().name().as_bytes()) == b"path")?;
    let width = path
        .attribute("w")
        .and_then(|v| v.parse::<f64>().ok())
        .unwrap_or(1.0);
    let height = path
        .attribute("h")
        .and_then(|v| v.parse::<f64>().ok())
        .unwrap_or(1.0);
    let scale = |point: roxmltree::Node<'_, '_>| {
        let x = point
            .attribute("x")
            .and_then(|v| v.parse::<f64>().ok())
            .unwrap_or(0.0);
        let y = point
            .attribute("y")
            .and_then(|v| v.parse::<f64>().ok())
            .unwrap_or(0.0);
        crate::model::geometry::Point::new(
            bounds.x + bounds.width * x / width,
            bounds.y + bounds.height * y / height,
        )
    };
    let mut commands = Vec::new();
    for child in path.children().filter(|child| child.is_element()) {
        match local(child.tag_name().name().as_bytes()) {
            b"moveTo" => {
                if let Some(point) = child.children().find(|n| n.is_element()) {
                    commands.push(crate::model::geometry::PathCommand::MoveTo(scale(point)));
                }
            }
            b"lnTo" => {
                if let Some(point) = child.children().find(|n| n.is_element()) {
                    commands.push(crate::model::geometry::PathCommand::LineTo(scale(point)));
                }
            }
            b"close" => commands.push(crate::model::geometry::PathCommand::Close),
            _ => {}
        }
    }
    (!commands.is_empty()).then_some(crate::model::geometry::Path { commands })
}

fn color_value(node: roxmltree::Node<'_, '_>, theme: &ThemeModel) -> Option<Color> {
    let name = local(node.tag_name().name().as_bytes());
    let mut color = if name == b"schemeClr" {
        xml_attr(node, "val").and_then(|value| crate::pptx::theme::resolve_color(theme, value))
    } else {
        xml_attr(node, "val").and_then(parse_hex_color)
    }?;
    if let Some(alpha) = node
        .children()
        .find(|child| child.is_element() && local(child.tag_name().name().as_bytes()) == b"alpha")
        .and_then(|child| xml_attr(child, "val"))
        .and_then(|value| value.parse::<u32>().ok())
    {
        color.a = (alpha.min(100000) * 255 / 100000) as u8;
    }
    Some(color)
}

fn child_element<'a, 'input>(
    node: roxmltree::Node<'a, 'input>,
    name: &[u8],
) -> Option<roxmltree::Node<'a, 'input>> {
    node.children()
        .find(|n| n.is_element() && local(n.tag_name().name().as_bytes()) == name)
}

fn bullet_from_ppr(ppr: roxmltree::Node<'_, '_>) -> Option<model::BulletKind> {
    if ppr
        .children()
        .any(|n| n.is_element() && local(n.tag_name().name().as_bytes()) == b"buAutoNum")
    {
        Some(model::BulletKind::Ordered)
    } else {
        ppr.children()
            .find(|n| n.is_element() && local(n.tag_name().name().as_bytes()) == b"buChar")
            .and_then(|n| n.attribute("char"))
            .map(|c| model::BulletKind::Char(c.to_string()))
    }
}

// 项目符号仅解析段落级 `a:pPr` 与同一 `a:txBody` 内的 `a:lstStyle/a:lvlNpPr`；
// 母版 `p:txStyles/bodyStyle` 继承尚未实现，待后续补充。
fn parse_paragraph_props(
    node: roxmltree::Node<'_, '_>,
    lst_style: Option<roxmltree::Node<'_, '_>>,
) -> (Option<usize>, Option<model::BulletKind>) {
    let ppr = child_element(node, b"pPr");
    let level = ppr
        .and_then(|ppr| ppr.attribute("lvl"))
        .and_then(|v| v.parse::<usize>().ok());
    let mut bullet = ppr.and_then(bullet_from_ppr);
    if bullet.is_none() {
        if let Some(lst_style) = lst_style {
            let index = level.unwrap_or(0) + 1;
            let name = format!("lvl{index}pPr");
            bullet = child_element(lst_style, name.as_bytes()).and_then(bullet_from_ppr);
        }
    }
    (level, bullet)
}

fn parse_text_body(node: roxmltree::Node<'_, '_>, theme: &ThemeModel) -> TextBody {
    let body = node
        .children()
        .find(|n| n.is_element() && local(n.tag_name().name().as_bytes()) == b"bodyPr");
    let insets = ["lIns", "rIns", "tIns", "bIns"].map(|name| {
        body.and_then(|n| n.attribute(name))
            .and_then(|v| v.parse::<f64>().ok())
            .map(|v| v * 72.0 / 914400.0)
            .unwrap_or(3.6)
    });
    let mut result = TextBody {
        paragraphs: Vec::new(),
        font_size: 12.0,
        bold: false,
        italic: false,
        color: theme.colors.get("tx1").copied(),
        family: theme.minor_font.clone(),
        align: None,
        anchor: body.and_then(|n| n.attribute("anchor")).map(str::to_owned),
        insets,
    };
    let lst_style = child_element(node, b"lstStyle");
    for paragraph in node
        .children()
        .filter(|n| n.is_element() && local(n.tag_name().name().as_bytes()) == b"p")
    {
        let text: String = paragraph
            .descendants()
            .filter(|n| n.is_element() && local(n.tag_name().name().as_bytes()) == b"t")
            .filter_map(|n| n.text())
            .collect();
        let ppr = child_element(paragraph, b"pPr");
        let align = ppr.and_then(|n| n.attribute("algn")).map(str::to_owned);
        if !text.is_empty() {
            let (list_level, bullet) = parse_paragraph_props(paragraph, lst_style);
            result.paragraphs.push(Paragraph {
                text,
                align,
                list_level,
                bullet,
            });
        }
        if let Some(run) = paragraph
            .descendants()
            .find(|n| n.is_element() && local(n.tag_name().name().as_bytes()) == b"rPr")
            .or_else(|| {
                paragraph.descendants().find(|n| {
                    n.is_element() && local(n.tag_name().name().as_bytes()) == b"endParaRPr"
                })
            })
        {
            result.font_size = run
                .attribute("sz")
                .and_then(|v| v.parse::<f64>().ok())
                .map(|v| v / 100.0)
                .unwrap_or(result.font_size);
            result.bold = run.attribute("b").is_some_and(|v| v == "1" || v == "true");
            result.italic = run.attribute("i").is_some_and(|v| v == "1" || v == "true");
            result.family = run
                .children()
                .find(|n| n.is_element() && local(n.tag_name().name().as_bytes()) == b"latin")
                .and_then(|n| n.attribute("typeface"))
                .map(|v| resolve_font(v, theme));
            result.color = run
                .descendants()
                .find(|n| {
                    n.is_element()
                        && (local(n.tag_name().name().as_bytes()) == b"srgbClr"
                            || local(n.tag_name().name().as_bytes()) == b"schemeClr")
                })
                .and_then(|n| color_value(n, theme));
        }
    }
    result
}

fn end_shape_tag(
    _: &[u8],
    _: &mut Option<RawShape>,
    _: &mut Vec<RawShape>,
    _: &mut Vec<RawShape>,
    _: &mut TextBody,
    _: &mut String,
) {
}

fn emu(value: Option<String>) -> f64 {
    value
        .and_then(|v| v.parse::<f64>().ok())
        .map(|v| v * 72.0 / 914400.0)
        .unwrap_or(0.0)
}
fn parse_hex_color(value: &str) -> Option<Color> {
    let v = value.trim().trim_start_matches('#');
    (v.len() == 6)
        .then(|| Color::parse(&format!("#{v}")).ok())
        .flatten()
}
fn preset_color(value: &str) -> Option<Color> {
    match value {
        "black" => Some(Color::BLACK),
        "white" => Some(Color::WHITE),
        "red" => Some(Color::rgb(255, 0, 0)),
        "green" => Some(Color::rgb(0, 128, 0)),
        "blue" => Some(Color::rgb(0, 0, 255)),
        "yellow" => Some(Color::rgb(255, 255, 0)),
        _ => None,
    }
}
fn theme_color(theme: &ThemeModel, value: &str) -> Option<Color> {
    crate::pptx::theme::resolve_color(theme, value)
}
fn resolve_font(value: &str, theme: &ThemeModel) -> String {
    if value.starts_with("+mj") {
        theme.major_font.clone().unwrap_or_else(|| value.into())
    } else if value.starts_with("+mn") {
        theme.minor_font.clone().unwrap_or_else(|| value.into())
    } else {
        value.into()
    }
}
fn content_type(path: &str) -> String {
    match path
        .rsplit_once('.')
        .map(|(_, e)| e.to_ascii_lowercase())
        .as_deref()
    {
        Some("png") => "image/png",
        Some("jpg") | Some("jpeg") => "image/jpeg",
        Some("gif") => "image/gif",
        Some("emf") => "image/emf",
        Some("wdp") => "image/vnd.ms-photo",
        _ => "application/octet-stream",
    }
    .into()
}

fn parse_presentation_info(
    input: &[u8],
) -> Result<(crate::model::geometry::Rect, Vec<(String, String)>), ConvertError> {
    let mut reader = Reader::from_reader(input);
    let mut buffer = Vec::new();
    let mut width = 720.0;
    let mut height = 540.0;
    let mut slides = Vec::new();
    loop {
        match reader.read_event_into(&mut buffer) {
            Ok(Event::Start(element)) | Ok(Event::Empty(element)) => {
                let element_name = element.name();
                let name = local(element_name.as_ref());
                if name == b"sldSz" {
                    width = attr(&element, b"cx")
                        .and_then(|value| value.parse::<f64>().ok())
                        .map(|value| value * 72.0 / 914_400.0)
                        .unwrap_or(width);
                    height = attr(&element, b"cy")
                        .and_then(|value| value.parse::<f64>().ok())
                        .map(|value| value * 72.0 / 914_400.0)
                        .unwrap_or(height);
                } else if name == b"sldId" {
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
    Ok((
        crate::model::geometry::Rect::new(0.0, 0.0, width, height),
        slides,
    ))
}

fn local(name: &[u8]) -> &[u8] {
    name.rsplit(|byte| *byte == b':').next().unwrap_or(name)
}

fn attr(element: &quick_xml::events::BytesStart<'_>, name: &[u8]) -> Option<String> {
    let attributes = element
        .attributes()
        .with_checks(false)
        .filter_map(Result::ok)
        .collect::<Vec<_>>();
    let attribute = attributes
        .iter()
        .find(|attribute| attribute.key.as_ref() == name)
        .or_else(|| {
            attributes
                .iter()
                .find(|attribute| local(attribute.key.as_ref()) == local(name))
        })?;
    attribute
        .unescape_value()
        .ok()
        .map(|value| value.into_owned())
}

#[cfg(test)]
mod md_tests {
    use super::*;

    fn element<'a, 'input>(
        document: &'a roxmltree::Document<'input>,
        name: &str,
    ) -> roxmltree::Node<'a, 'input> {
        document
            .descendants()
            .find(|node| node.is_element() && node.tag_name().name() == name)
            .unwrap()
    }

    #[test]
    fn legacy_shape_text_preserves_entities_and_spaces() {
        use std::io::{Cursor, Write};
        let mut zip = zip::ZipWriter::new(Cursor::new(Vec::new()));
        zip.start_file(
            "[Content_Types].xml",
            zip::write::SimpleFileOptions::default(),
        )
        .unwrap();
        zip.write_all(b"<Types/>").unwrap();
        let package = Package::open(Cursor::new(zip.finish().unwrap().into_inner())).unwrap();
        let opc = OpcPackage::open(&package).unwrap();
        let shapes = parse_shapes_legacy(
            br#"<sp><txBody><p><r><t>A &amp; B &#67; &amp;lt;</t></r></p></txBody></sp>"#,
            "ppt/slides/slide1.xml",
            &opc,
            &package,
            &ThemeModel::default(),
        )
        .unwrap();
        assert_eq!(shapes.len(), 1);
        let text: String = shapes[0]
            .text
            .as_ref()
            .unwrap()
            .paragraphs
            .iter()
            .map(|p| p.text.as_str())
            .collect();
        assert_eq!(text, "A & B C &lt;");
        for reference in ["&unknown;", "&#0;", "&#x110000;"] {
            let input = format!("<sp><txBody><p><r><t>A {reference} B</t></r></p></txBody></sp>");
            assert!(
                parse_shapes_legacy(
                    input.as_bytes(),
                    "ppt/slides/slide1.xml",
                    &opc,
                    &package,
                    &ThemeModel::default(),
                )
                .is_err(),
                "{reference}"
            );
        }
    }

    #[test]
    fn extract_presentation_returns_model() {
        let bytes = std::fs::read(
            std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
                .join("../../tests/documents/技术支持培训 - 牧云架构简介.pptx"),
        );
        let Ok(bytes) = bytes else { return };
        let model = extract_presentation(std::io::Cursor::new(bytes)).unwrap();
        assert!(!model.slides.is_empty());
    }

    #[test]
    fn extract_presentation_parses_tables() {
        let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join(
            "../../tests/documents/32-网神SecWAF 3600 Web应用防火墙系统主打胶片[V20.4.1].pptx",
        );
        let Ok(bytes) = std::fs::read(&path) else {
            return;
        };
        let model = extract_presentation(std::io::Cursor::new(bytes)).unwrap();
        let has_table = model
            .slides
            .iter()
            .flat_map(|s| &s.shapes)
            .any(|shape| shape.table.is_some());
        assert!(has_table, "至少应解析出一个表格");
    }

    #[test]
    fn parse_paragraph_props_reads_auto_num_bullet() {
        let document = roxmltree::Document::parse(
            r#"<a:txBody xmlns:a="a"><a:p><a:pPr lvl="1"><a:buAutoNum type="arabicPeriod"/></a:pPr></a:p></a:txBody>"#,
        )
        .unwrap();
        let (level, bullet) = parse_paragraph_props(element(&document, "p"), None);
        assert_eq!(level, Some(1));
        assert_eq!(bullet, Some(model::BulletKind::Ordered));
    }

    #[test]
    fn parse_paragraph_props_reads_char_bullet() {
        let document = roxmltree::Document::parse(
            r#"<a:txBody xmlns:a="a"><a:p><a:pPr><a:buChar char="•"/></a:pPr></a:p></a:txBody>"#,
        )
        .unwrap();
        let (level, bullet) = parse_paragraph_props(element(&document, "p"), None);
        assert_eq!(level, None);
        assert_eq!(bullet, Some(model::BulletKind::Char("•".to_string())));
    }

    #[test]
    fn parse_paragraph_props_without_ppr_has_no_bullet() {
        let document = roxmltree::Document::parse(
            r#"<a:txBody xmlns:a="a"><a:p><a:r><a:t>hi</a:t></a:r></a:p></a:txBody>"#,
        )
        .unwrap();
        let (level, bullet) = parse_paragraph_props(element(&document, "p"), None);
        assert_eq!((level, bullet), (None, None));
    }

    #[test]
    fn parse_paragraph_props_falls_back_to_lst_style() {
        let document = roxmltree::Document::parse(
            r#"<a:txBody xmlns:a="a"><a:lstStyle><a:lvl1pPr><a:buChar char="–"/></a:lvl1pPr></a:lstStyle><a:p/></a:txBody>"#,
        )
        .unwrap();
        let (level, bullet) = parse_paragraph_props(
            element(&document, "p"),
            Some(element(&document, "lstStyle")),
        );
        assert_eq!(level, None);
        assert_eq!(bullet, Some(model::BulletKind::Char("–".to_string())));
    }

    #[test]
    fn parse_paragraph_props_lst_style_uses_paragraph_level() {
        let document = roxmltree::Document::parse(
            r#"<a:txBody xmlns:a="a"><a:lstStyle><a:lvl1pPr><a:buChar char="1"/></a:lvl1pPr><a:lvl2pPr><a:buAutoNum type="arabicPeriod"/></a:lvl2pPr></a:lstStyle><a:p><a:pPr lvl="1"/></a:p></a:txBody>"#,
        )
        .unwrap();
        let (level, bullet) = parse_paragraph_props(
            element(&document, "p"),
            Some(element(&document, "lstStyle")),
        );
        assert_eq!(level, Some(1));
        assert_eq!(bullet, Some(model::BulletKind::Ordered));
    }
}
