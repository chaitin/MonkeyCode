//! Glyph-level text primitives. Clusters are source-text offsets.

use super::geometry::Point;
use super::units::Pt;
use std::sync::Arc;

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Glyph {
    pub glyph_id: u32,
    pub cluster: u32,
    pub advance: f64,
    pub offset: Point,
}

impl Glyph {
    pub const fn new(glyph_id: u32, cluster: u32, advance: f64) -> Self {
        Self {
            glyph_id,
            cluster,
            advance,
            offset: Point::new(0.0, 0.0),
        }
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct GlyphRun {
    pub color: super::color::Color,
    pub synthetic_bold: bool,
    pub italic: bool,
    pub underline: bool,
    pub strike: bool,
    pub font_family: String,
    pub font_size: Pt,
    pub glyphs: Vec<Glyph>,
    /// Shared font program, so repeated runs of the same face do not each copy
    /// the (potentially tens of megabytes) font file.
    pub font_bytes: Option<Arc<Vec<u8>>>,
    pub source_text: Option<String>,
}

impl GlyphRun {
    pub fn new(font_family: impl Into<String>, font_size: Pt, glyphs: Vec<Glyph>) -> Self {
        Self {
            color: super::color::Color::BLACK,
            synthetic_bold: false,
            italic: false,
            underline: false,
            strike: false,
            font_family: font_family.into(),
            font_size,
            glyphs,
            font_bytes: None,
            source_text: None,
        }
    }

    pub fn with_font_data(
        font_family: impl Into<String>,
        font_size: Pt,
        glyphs: Vec<Glyph>,
        font_bytes: Vec<u8>,
        source_text: impl Into<String>,
    ) -> Self {
        Self::with_shared_font_data(
            font_family,
            font_size,
            glyphs,
            Arc::new(font_bytes),
            source_text,
        )
    }

    pub fn with_shared_font_data(
        font_family: impl Into<String>,
        font_size: Pt,
        glyphs: Vec<Glyph>,
        font_bytes: Arc<Vec<u8>>,
        source_text: impl Into<String>,
    ) -> Self {
        Self {
            color: super::color::Color::BLACK,
            synthetic_bold: false,
            italic: false,
            underline: false,
            strike: false,
            font_family: font_family.into(),
            font_size,
            glyphs,
            font_bytes: Some(font_bytes),
            source_text: Some(source_text.into()),
        }
    }
}
