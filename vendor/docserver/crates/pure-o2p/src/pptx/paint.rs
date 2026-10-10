use super::scene::{Scene, SceneNode};
use crate::diagnostics::{Severity, Warning, WarningLocation};
use crate::model::display_list::DisplayList;
use crate::model::geometry::Point;
use crate::model::text::{Glyph, GlyphRun};
use crate::model::units::Pt;
use crate::text::{FontId, FontRegistry, TextDirection};

pub fn paint_scene(
    scene: &Scene,
    registry: &FontRegistry,
    font_ids: &[FontId],
    warnings: &mut Vec<Warning>,
) -> DisplayList {
    let mut list = DisplayList::new(scene.bounds);
    for node in &scene.nodes {
        paint_node(
            &mut list,
            node,
            &scene.resources,
            registry,
            font_ids,
            warnings,
        );
    }
    list
}

fn paint_node(
    list: &mut DisplayList,
    node: &SceneNode,
    resources: &super::scene::SceneResources,
    registry: &FontRegistry,
    font_ids: &[FontId],
    warnings: &mut Vec<Warning>,
) {
    match node {
        SceneNode::Group(group) => {
            list.save();
            list.transform(group.transform);
            for child in &group.children {
                paint_node(list, child, resources, registry, font_ids, warnings);
            }
            list.restore();
        }
        SceneNode::Path(path) => {
            if path.fill.is_none() && path.gradient.is_none() && path.stroke.is_none() {
                return;
            }
            list.save();
            list.transform(path.transform);
            if let Some(fill) = path.fill {
                list.fill(path.path.clone(), fill);
            } else if let Some(gradient) = &path.gradient {
                if let Some(first) = gradient.stops.first() {
                    list.fill(path.path.clone(), first.color);
                }
            }
            if let Some(stroke) = path.stroke {
                list.stroke(path.path.clone(), stroke, path.stroke_width);
            }
            list.restore();
        }
        SceneNode::Image(image) => {
            if let Some(value) = resources.images.get(&image.resource) {
                if let (Some(data), Some(content_type)) =
                    (value.data.clone(), value.content_type.clone())
                {
                    let bounds = image
                        .crop
                        .map(|crop| crop_rect(image.bounds, crop))
                        .unwrap_or(image.bounds);
                    list.image(
                        crate::model::geometry::Image::new(
                            value.target.clone().unwrap_or_default(),
                            data,
                            content_type,
                        ),
                        bounds,
                    );
                } else {
                    warnings.push(warning("PPTX 图片资源没有可绘制数据", "scene"));
                    list.fill(
                        crate::model::geometry::Path::rectangle(image.bounds),
                        crate::model::color::Color::rgba(220, 225, 232, 255),
                    );
                    list.stroke(
                        crate::model::geometry::Path::rectangle(image.bounds),
                        crate::model::color::Color::rgb(100, 110, 125),
                        1.0,
                    );
                }
            }
        }
        SceneNode::Text(text) => {
            let mut cursor_y = text.bounds.y + text.body.insets[2];
            let size = text.body.font_size;
            for paragraph in &text.body.paragraphs {
                if paragraph.text.is_empty() {
                    continue;
                }
                // 优先用文本框声明的字体；找不到再退回第一个可用字体，剩下的交给回退。
                let preferred = text
                    .body
                    .family
                    .as_deref()
                    .and_then(|family| {
                        registry.resolve_family(family, text.body.bold, text.body.italic)
                    })
                    .or_else(|| font_ids.first().copied());
                let Some(preferred) = preferred else {
                    warnings.push(warning("PPTX 文本未找到字体", "scene"));
                    continue;
                };
                let Ok(shaped) =
                    registry.shape(&paragraph.text, Some(preferred), TextDirection::LeftToRight)
                else {
                    continue;
                };
                // 回退可能让同一段落用上多种字体：按实际命中的字体把连续的簇
                // 合并成片段，每个片段必须携带各自的字体字节，否则字形 id 会被
                // 按错误的字体绘制（表现为乱码/拉丁乱字）。
                let mut segments: Vec<(Option<FontId>, String)> = Vec::new();
                for cluster in &shaped.clusters {
                    match segments.last_mut() {
                        Some((font, run_text)) if *font == cluster.font => {
                            run_text.push_str(&cluster.text)
                        }
                        _ => segments.push((cluster.font, cluster.text.clone())),
                    }
                }
                let mut painted: Vec<(Option<FontId>, String, Vec<Glyph>)> = Vec::new();
                for (font, segment_text) in segments {
                    let glyphs = match font {
                        Some(font_id) => {
                            let upem = registry
                                .metrics(font_id)
                                .map(|m| m.units_per_em as f64)
                                .unwrap_or(1000.0);
                            match registry.shape(
                                &segment_text,
                                Some(font_id),
                                TextDirection::LeftToRight,
                            ) {
                                Ok(segment) => segment
                                    .glyphs
                                    .into_iter()
                                    .map(|glyph| {
                                        Glyph::new(
                                            glyph.glyph_id,
                                            glyph.cluster,
                                            f64::from(glyph.x_advance) * size / upem,
                                        )
                                    })
                                    .collect(),
                                Err(_) => Vec::new(),
                            }
                        }
                        // 无字体覆盖：留出占位宽度，PDF 侧会画可见方块。
                        None => segment_text.chars().map(|_| Glyph::new(0, 0, size)).collect(),
                    };
                    painted.push((font, segment_text, glyphs));
                }
                let line_width: f64 = painted
                    .iter()
                    .flat_map(|(_, _, glyphs)| glyphs.iter())
                    .map(|glyph| glyph.advance)
                    .sum();
                let x = match paragraph.align.as_deref().or(text.body.align.as_deref()) {
                    Some("ctr") | Some("center") => {
                        text.bounds.x + (text.bounds.width - line_width) / 2.0
                    }
                    Some("r") | Some("right") => text.bounds.x + text.bounds.width - line_width,
                    _ => text.bounds.x + text.body.insets[0],
                };
                let mut pen_x = x.max(text.bounds.x);
                for (font, segment_text, glyphs) in painted {
                    let width: f64 = glyphs.iter().map(|glyph| glyph.advance).sum();
                    let family = font
                        .and_then(|id| registry.font(id))
                        .map(|registered| registered.family)
                        .unwrap_or_else(|| "sans-serif".into());
                    let mut run = match font.and_then(|id| registry.font_bytes_shared(id)) {
                        Some(bytes) => GlyphRun::with_shared_font_data(
                            family,
                            Pt(size),
                            glyphs,
                            bytes,
                            segment_text.clone(),
                        ),
                        None => {
                            let mut run = GlyphRun::new(family, Pt(size), glyphs);
                            run.source_text = Some(segment_text.clone());
                            run
                        }
                    };
                    run.color = text.body.color.unwrap_or(crate::model::color::Color::BLACK);
                    run.synthetic_bold = text.body.bold;
                    run.italic = text.body.italic;
                    list.glyph_run(run, Point::new(pen_x, cursor_y + size));
                    pen_x += width;
                }
                cursor_y += size * 1.2;
            }
        }
        SceneNode::Table(table) => {
            let mut y = table.bounds.y;
            let total_height: f64 = table.table.rows.iter().map(|row| row.height).sum();
            let scale = if total_height > 0.0 {
                table.bounds.height / total_height
            } else {
                1.0
            };
            for row in &table.table.rows {
                let height = row.height * scale;
                let mut x = table.bounds.x;
                for cell in &row.cells {
                    let width = table.bounds.width / row.cells.len().max(1) as f64;
                    let rect = crate::model::geometry::Rect::new(x, y, width, height);
                    let path = crate::model::geometry::Path::rectangle(rect);
                    list.fill(
                        path.clone(),
                        cell.fill.unwrap_or(crate::model::color::Color::WHITE),
                    );
                    list.stroke(
                        path,
                        cell.color.unwrap_or(crate::model::color::Color::BLACK),
                        0.5,
                    );
                    x += width;
                }
                y += height;
            }
        }
        SceneNode::Unsupported(node) => warnings.push(warning(&node.message, "scene")),
    }
}

fn crop_rect(
    rect: crate::model::geometry::Rect,
    crop: super::model::CropModel,
) -> crate::model::geometry::Rect {
    let x = rect.x + rect.width * crop.left;
    let y = rect.y + rect.height * crop.top;
    let width = rect.width * (1.0 - crop.left - crop.right).max(0.0);
    let height = rect.height * (1.0 - crop.top - crop.bottom).max(0.0);
    crate::model::geometry::Rect::new(x, y, width, height)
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
