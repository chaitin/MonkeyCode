//! Font registration and Unicode text shaping primitives.

use crate::diagnostics::{ConvertError, Severity, Warning, WarningLocation};
use rustybuzz::{shape, Face as BuzzFace, Feature, UnicodeBuffer};
use std::{
    collections::HashMap,
    hash::{Hash, Hasher},
    path::PathBuf,
    str::FromStr,
    sync::{Arc, Mutex, OnceLock},
};
use ttf_parser::Face;
use unicode_bidi::BidiInfo;
use unicode_normalization::UnicodeNormalization;
use unicode_segmentation::UnicodeSegmentation;

pub(crate) mod discovery;

/// Stable handle for a font registered in a [`FontRegistry`].
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct FontId(usize);

/// TrueType metrics expressed in font units.
///
/// `ascender` / `descender` / `line_gap` keep the historical aggregate values
/// (the FreeType/LibreOffice blend of hhea and OS/2) so existing callers stay
/// unchanged. The remaining fields expose the raw hhea and OS/2 data for
/// callers that need to reason about the recommended line box themselves.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct FontMetrics {
    pub units_per_em: u16,
    pub ascender: i16,
    pub descender: i16,
    pub line_gap: i16,
    pub glyph_count: u16,
    /// OS/2 `sTypoAscender`; falls back to hhea when OS/2 is absent.
    pub typo_ascender: i16,
    /// OS/2 `sTypoDescender`; falls back to hhea when OS/2 is absent.
    pub typo_descender: i16,
    /// OS/2 `sTypoLineGap`; falls back to hhea when OS/2 is absent.
    pub typo_line_gap: i16,
    /// OS/2 `usWinAscent`; falls back to hhea when OS/2 is absent.
    pub win_ascent: i16,
    /// OS/2 `usWinDescent` (already negated); falls back to hhea.
    pub win_descent: i16,
    /// OS/2 `sCapHeight`, or 0 when the table/version lacks it.
    pub cap_height: i16,
    /// OS/2 `sxHeight`, or 0 when the table/version lacks it.
    pub x_height: i16,
    /// OS/2 `fsSelection` bit 7 (USE_TYPO_METRICS).
    pub use_typo_metrics: bool,
    pub is_bold: bool,
    pub is_italic: bool,
    /// OS/2 `usWeightClass` as a number (400 is normal).
    pub weight: u16,
    /// OS/2 `usWidthClass` as a number (5 is normal).
    pub width: u16,
}

/// Recommended line box, expressed in font units.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct LineBoxMetrics {
    pub ascender: i16,
    pub descender: i16,
    pub line_gap: i16,
}

impl FontMetrics {
    /// Read every metric from a parsed face in one place.
    pub(crate) fn from_face(face: &Face<'_>) -> Self {
        let hhea = face.tables().hhea;
        let os2 = face.tables().os2;
        // OS/2 fields are used only when the table exists; otherwise the hhea
        // values stand in so consumers never see a phantom zero.
        let typo_ascender = face.typographic_ascender().unwrap_or(hhea.ascender);
        let typo_descender = face.typographic_descender().unwrap_or(hhea.descender);
        let typo_line_gap = face.typographic_line_gap().unwrap_or(hhea.line_gap);
        let win_ascent = os2
            .map(|table| table.windows_ascender())
            .unwrap_or(hhea.ascender);
        let win_descent = os2
            .map(|table| table.windows_descender())
            .unwrap_or(hhea.descender);
        Self {
            units_per_em: face.units_per_em(),
            ascender: face.ascender(),
            descender: face.descender(),
            line_gap: face.line_gap(),
            glyph_count: face.number_of_glyphs(),
            typo_ascender,
            typo_descender,
            typo_line_gap,
            win_ascent,
            win_descent,
            cap_height: face.capital_height().unwrap_or(0),
            x_height: face.x_height().unwrap_or(0),
            use_typo_metrics: os2.is_some_and(|table| table.use_typographic_metrics()),
            is_bold: face.is_bold(),
            is_italic: face.is_italic(),
            weight: face.weight().to_number(),
            width: face.width().to_number(),
        }
    }

    /// Recommended line box. When the face asks for typographic metrics
    /// (`USE_TYPO_METRICS`) the OS/2 typo values win; otherwise the LibreOffice
    /// rule uses hhea, falling back to the historical aggregate when hhea is
    /// unusable. `ascender`/`descender`/`line_gap` already encode that fallback.
    pub fn recommended_line_box(&self) -> LineBoxMetrics {
        if self.use_typo_metrics && (self.typo_ascender != 0 || self.typo_descender != 0) {
            return LineBoxMetrics {
                ascender: self.typo_ascender,
                descender: self.typo_descender,
                line_gap: self.typo_line_gap,
            };
        }
        LineBoxMetrics {
            ascender: self.ascender,
            descender: self.descender,
            line_gap: self.line_gap,
        }
    }

    /// Recommended line box height in font units: `ascent - descent + line_gap`.
    pub fn line_box_height(&self) -> f64 {
        let metrics = self.recommended_line_box();
        f64::from(metrics.ascender) - f64::from(metrics.descender) + f64::from(metrics.line_gap)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord, Default)]
pub struct FontStyle {
    pub bold: bool,
    pub italic: bool,
}

/// A registered font and its parsed metadata.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RegisteredFont {
    pub id: FontId,
    pub family: String,
    pub metrics: FontMetrics,
    pub style: FontStyle,
}

/// Unicode analysis result used by layout adapters.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TextAnalysis {
    pub normalized: String,
    pub graphemes: Vec<String>,
    pub visual_text: String,
    pub paragraph_level: u8,
}

/// A grapheme range assigned to one fallback font.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FallbackCluster {
    pub text: String,
    pub byte_start: usize,
    pub byte_end: usize,
    pub font: Option<FontId>,
}

/// One glyph returned by the shaping engine.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ShapedGlyph {
    pub glyph_id: u32,
    pub cluster: u32,
    pub x_advance: i32,
    pub y_advance: i32,
    pub x_offset: i32,
    pub y_offset: i32,
}

/// Shaping output with diagnostics collected during fallback selection.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ShapedText {
    pub glyphs: Vec<ShapedGlyph>,
    pub clusters: Vec<FallbackCluster>,
    pub warnings: Vec<Warning>,
}

#[derive(Debug, Clone, Default)]
pub struct ShapeOptions<'a> {
    pub script: Option<&'a str>,
    pub language: Option<&'a str>,
    pub features: &'a [Feature],
}

#[derive(Clone)]
enum FontSource {
    /// Bytes handed to the registry directly (explicit or embedded fonts).
    Bytes(Arc<Vec<u8>>),
    /// A file discovered on disk; the bytes are read lazily on first use and
    /// then cached process-wide, so a large font tree never loads at once.
    File(PathBuf),
}

#[derive(Clone)]
struct FontData {
    id: FontId,
    family: String,
    source: FontSource,
    index: u32,
    metrics: FontMetrics,
    aliases: Vec<String>,
    style: FontStyle,
    /// Sorted disjoint code-point ranges the face can render.
    coverage: Vec<(u32, u32)>,
}

impl FontData {
    /// Load this face's bytes, reading from disk only for file-backed fonts.
    fn load(&self) -> Option<Arc<Vec<u8>>> {
        match &self.source {
            FontSource::Bytes(bytes) => Some(Arc::clone(bytes)),
            FontSource::File(path) => discovery::load_file(path),
        }
    }
}

/// In-memory font registry. It never reads or mutates system font state.
#[derive(Clone, Default)]
pub struct FontRegistry {
    fonts: Arc<Vec<FontData>>,
}

impl FontRegistry {
    pub fn new() -> Self {
        Self::default()
    }

    /// Register one TrueType/OpenType face and return its stable handle.
    pub fn register_font(
        &mut self,
        family: impl Into<String>,
        bytes: Vec<u8>,
    ) -> Result<FontId, ConvertError> {
        self.register_font_with_style(family, bytes, FontStyle::default())
    }

    pub fn register_font_with_style(
        &mut self,
        family: impl Into<String>,
        bytes: Vec<u8>,
        style: FontStyle,
    ) -> Result<FontId, ConvertError> {
        let family = family.into();
        let face = Face::parse(bytes.as_slice(), 0)
            .map_err(|error| ConvertError::InvalidInput(format!("invalid font: {error:?}")))?;
        // PDF 需要可嵌入的 glyf（FontFile2）或 CFF（FontFile3）轮廓；未提取的
        // TTC 需要先用 standalone() 拆分。
        if (face.tables().glyf.is_none() && face.tables().cff.is_none())
            || bytes.starts_with(b"ttcf")
        {
            return Err(ConvertError::InvalidInput("PDF embedding requires a standalone glyf or CFF font; CFF2 and unextracted TTC are unsupported".into()));
        }
        let aliases = discovery::family_names(&face);
        let coverage = discovery::coverage_ranges(&face);
        let metrics = FontMetrics::from_face(&face);
        Ok(self.push_font(FontData {
            id: FontId(self.fonts.len()),
            family,
            source: FontSource::Bytes(Arc::new(bytes)),
            index: 0,
            metrics,
            aliases,
            style,
            coverage,
        }))
    }

    /// Register a face that stays on disk until it is actually used.
    pub(crate) fn register_font_file(
        &mut self,
        family: String,
        path: PathBuf,
        index: u32,
        style: FontStyle,
        metrics: FontMetrics,
        aliases: Vec<String>,
        coverage: Vec<(u32, u32)>,
    ) -> FontId {
        self.push_font(FontData {
            id: FontId(self.fonts.len()),
            family,
            source: FontSource::File(path),
            index,
            metrics,
            aliases,
            style,
            coverage,
        })
    }

    fn push_font(&mut self, font: FontData) -> FontId {
        let id = font.id;
        Arc::make_mut(&mut self.fonts).push(font);
        id
    }

    pub fn len(&self) -> usize {
        self.fonts.len()
    }

    pub fn matches_family(&self, id: FontId, family: &str) -> bool {
        self.fonts.get(id.0).is_some_and(|font| {
            font.aliases
                .iter()
                .chain(std::iter::once(&font.family))
                .any(|name| discovery::family_matches(name, family))
        })
    }

    pub fn resolve_family(&self, family: &str, bold: bool, italic: bool) -> Option<FontId> {
        let requested = FontStyle { bold, italic };
        self.fonts
            .iter()
            .filter(|font| {
                font.aliases
                    .iter()
                    .chain(std::iter::once(&font.family))
                    .any(|name| discovery::family_matches(name, family))
            })
            .min_by_key(|font| {
                let exact = font.aliases.iter().chain(std::iter::once(&font.family))
                    .any(|name| name.trim().eq_ignore_ascii_case(family.trim()));
                (!exact, style_distance(font.style, requested))
            })
            .map(|font| font.id)
    }

    /// Resolve the requested family first, then an ordered, category-preserving substitute.
    pub fn resolve_family_with_fallback(&self, family: &str, bold: bool, italic: bool) -> Option<FontId> {
        self.resolve_family(family, bold, italic).or_else(|| {
            discovery::family_fallbacks(family).iter()
                .find_map(|name| self.resolve_family(name, bold, italic))
        })
    }

    pub fn is_empty(&self) -> bool {
        self.fonts.is_empty()
    }

    pub fn font(&self, id: FontId) -> Option<RegisteredFont> {
        self.fonts.get(id.0).map(|font| RegisteredFont {
            id: font.id,
            family: font.family.clone(),
            metrics: font.metrics,
            style: font.style,
        })
    }

    pub fn metrics(&self, id: FontId) -> Option<FontMetrics> {
        self.fonts.get(id.0).map(|font| font.metrics)
    }

    /// Embeddable TrueType bytes for this face, or `None` for CFF/unextracted
    /// TTC faces that cannot be written as a PDF `FontFile2`.
    pub fn font_bytes(&self, id: FontId) -> Option<Vec<u8>> {
        self.font_bytes_shared(id)
            .map(|bytes| bytes.as_ref().clone())
    }

    /// Shared embeddable TrueType program for this face. File-backed faces are
    /// read and (for TTC) extracted at most once process-wide.
    pub fn font_bytes_shared(&self, id: FontId) -> Option<Arc<Vec<u8>>> {
        let font = self.fonts.get(id.0)?;
        match &font.source {
            FontSource::Bytes(bytes) => Some(Arc::clone(bytes)),
            FontSource::File(path) => discovery::extracted_face(path, font.index),
        }
    }

    /// Analyze normalization, grapheme boundaries, and paragraph bidi order.
    pub fn analyze(&self, text: &str) -> TextAnalysis {
        analyze_text(text)
    }

    /// Assign each extended grapheme cluster to the first font covering it.
    pub fn fallback_clusters(&self, text: &str, preferred: Option<FontId>) -> Vec<FallbackCluster> {
        let mut fonts = Vec::with_capacity(self.fonts.len());
        if let Some(id) = preferred {
            if let Some(font) = self.fonts.get(id.0) {
                fonts.push(font);
            }
        }
        fonts.extend(self.fonts.iter().filter(|font| Some(font.id) != preferred));

        text.grapheme_indices(true)
            .map(|(start, grapheme)| {
                let end = start + grapheme.len();
                let font = fonts
                    .iter()
                    .find(|font| covers(font, grapheme))
                    .map(|font| font.id);
                FallbackCluster {
                    text: grapheme.to_owned(),
                    byte_start: start,
                    byte_end: end,
                    font,
                }
            })
            .collect()
    }

    /// Shape text using the preferred font and registered fallback faces.
    pub fn shape(
        &self,
        text: &str,
        preferred: Option<FontId>,
        direction: TextDirection,
    ) -> Result<ShapedText, ConvertError> {
        self.shape_with_options(text, preferred, direction, ShapeOptions::default())
    }

    pub fn shape_with_options(
        &self,
        text: &str,
        preferred: Option<FontId>,
        direction: TextDirection,
        options: ShapeOptions<'_>,
    ) -> Result<ShapedText, ConvertError> {
        let clusters = self.fallback_clusters(text, preferred);
        let mut glyphs = Vec::new();
        let mut warnings = Vec::new();
        // Load only the faces the clusters actually need, then keep their bytes
        // alive for the borrowed shaping faces.
        let mut loaded: Vec<Option<Arc<Vec<u8>>>> = (0..self.fonts.len()).map(|_| None).collect();
        let mut needed: Vec<usize> = clusters
            .iter()
            .filter_map(|cluster| cluster.font)
            .map(|id| id.0)
            .collect();
        needed.sort_unstable();
        needed.dedup();
        for index in needed {
            loaded[index] = self.fonts[index].load();
        }
        let mut buzz_faces: Vec<Option<BuzzFace<'_>>> =
            (0..self.fonts.len()).map(|_| None).collect();
        for cluster in &clusters {
            let Some(font_id) = cluster.font else {
                warnings.push(Warning {
                    severity: Severity::Warning,
                    message: format!("no registered font covers {:?}", cluster.text),
                    location: Some(WarningLocation {
                        part: Some("text".into()),
                        line: None,
                        column: Some(cluster.byte_start),
                    }),
                });
                continue;
            };
            let font = &self.fonts[font_id.0];
            if buzz_faces[font_id.0].is_none() {
                let bytes = loaded[font_id.0]
                    .as_ref()
                    .ok_or_else(|| ConvertError::InvalidInput("font could not be shaped".into()))?;
                buzz_faces[font_id.0] = Some(
                    BuzzFace::from_slice(bytes.as_slice(), font.index).ok_or_else(|| {
                        ConvertError::InvalidInput("font could not be shaped".into())
                    })?,
                );
            }
            let buzz_face = buzz_faces[font_id.0]
                .as_ref()
                .ok_or_else(|| ConvertError::InvalidInput("font could not be shaped".into()))?;
            let mut buffer = UnicodeBuffer::new();
            buffer.push_str(&cluster.text);
            buffer.set_direction(direction.into());
            if let Some(script) = options
                .script
                .and_then(|value| rustybuzz::Script::from_str(value).ok())
            {
                buffer.set_script(script);
            }
            if let Some(language) = options
                .language
                .and_then(|value| rustybuzz::Language::from_str(value).ok())
            {
                buffer.set_language(language);
            }
            let shaped = shape(&buzz_face, options.features, buffer);
            glyphs.extend(
                shaped
                    .glyph_infos()
                    .iter()
                    .zip(shaped.glyph_positions())
                    .map(|(info, position)| ShapedGlyph {
                        glyph_id: info.glyph_id,
                        cluster: cluster.byte_start as u32 + info.cluster,
                        x_advance: position.x_advance,
                        y_advance: position.y_advance,
                        x_offset: position.x_offset,
                        y_offset: position.y_offset,
                    }),
            );
        }
        Ok(ShapedText {
            glyphs,
            clusters,
            warnings,
        })
    }
}

/// Text direction passed to the shaping engine.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TextDirection {
    LeftToRight,
    RightToLeft,
    TopToBottom,
    BottomToTop,
}

impl From<TextDirection> for rustybuzz::Direction {
    fn from(direction: TextDirection) -> Self {
        match direction {
            TextDirection::LeftToRight => Self::LeftToRight,
            TextDirection::RightToLeft => Self::RightToLeft,
            TextDirection::TopToBottom => Self::TopToBottom,
            TextDirection::BottomToTop => Self::BottomToTop,
        }
    }
}

/// Analyze normalization, grapheme boundaries, and paragraph bidi order.
///
/// Results are memoized process-wide so repeated text (running headers, shared
/// fields, table templates) pays the NFC + bidi cost only once. The cache is
/// keyed by text hash with the source string kept for collision checks and is
/// bounded so long-lived processes cannot grow it without limit.
pub fn analyze_text(text: &str) -> TextAnalysis {
    let key = analysis_cache_key(text);
    let cache = ANALYSIS_CACHE.get_or_init(|| {
        Mutex::new(AnalysisCache {
            entries: HashMap::new(),
            clock: 0,
        })
    });
    // A poisoned lock only loses the cache, never correctness: recompute.
    let Ok(mut cache) = cache.lock() else {
        return compute_analysis(text);
    };
    cache.clock = cache.clock.wrapping_add(1);
    let stamp = cache.clock;
    if let Some(entry) = cache.entries.get_mut(&key) {
        if entry.text == text {
            entry.stamp = stamp;
            return entry.analysis.as_ref().clone();
        }
    }
    let analysis = Arc::new(compute_analysis(text));
    if cache.entries.len() >= ANALYSIS_CACHE_CAPACITY {
        evict_oldest_analysis(&mut cache.entries);
    }
    cache.entries.insert(
        key,
        AnalysisCacheEntry {
            text: text.to_owned(),
            analysis: Arc::clone(&analysis),
            stamp,
        },
    );
    analysis.as_ref().clone()
}

/// Upper bound on memoized analyses. A few thousand entries cover typical
/// documents while keeping worst-case memory in the low megabytes.
const ANALYSIS_CACHE_CAPACITY: usize = 4096;

struct AnalysisCacheEntry {
    /// Original text, retained to detect the (vanishingly rare) hash collision.
    text: String,
    analysis: Arc<TextAnalysis>,
    /// Logical timestamp of the last use, for approximate LRU eviction.
    stamp: u64,
}

struct AnalysisCache {
    entries: HashMap<u64, AnalysisCacheEntry>,
    clock: u64,
}

static ANALYSIS_CACHE: OnceLock<Mutex<AnalysisCache>> = OnceLock::new();

fn analysis_cache_key(text: &str) -> u64 {
    let mut hasher = std::collections::hash_map::DefaultHasher::new();
    text.hash(&mut hasher);
    hasher.finish()
}

fn evict_oldest_analysis(entries: &mut HashMap<u64, AnalysisCacheEntry>) {
    if let Some(oldest) = entries
        .iter()
        .min_by_key(|(_, entry)| entry.stamp)
        .map(|(key, _)| *key)
    {
        entries.remove(&oldest);
    }
}

fn compute_analysis(text: &str) -> TextAnalysis {
    let normalized: String = text.nfc().collect();
    let bidi = BidiInfo::new(&normalized, None);
    let (visual_text, paragraph_level) = bidi
        .paragraphs
        .first()
        .map(|paragraph| {
            (
                bidi.reorder_line(paragraph, 0..normalized.len())
                    .into_owned(),
                paragraph.level.number(),
            )
        })
        .unwrap_or_else(|| (String::new(), 0));
    TextAnalysis {
        normalized: normalized.clone(),
        graphemes: normalized.graphemes(true).map(str::to_owned).collect(),
        visual_text,
        paragraph_level,
    }
}

/// Whether a face can render every scalar in `grapheme`, using only the
/// registry's compact coverage ranges. No `Face::parse` / font bytes are
/// touched here, so fallback selection stays cheap across a large font tree.
fn covers(font: &FontData, grapheme: &str) -> bool {
    grapheme.chars().all(|character| {
        let codepoint = u32::from(character);
        let index = font
            .coverage
            .partition_point(|(start, _)| *start <= codepoint);
        index > 0 && font.coverage[index - 1].1 >= codepoint
    })
}

fn style_distance(actual: FontStyle, requested: FontStyle) -> u8 {
    u8::from(actual.bold != requested.bold) + u8::from(actual.italic != requested.italic)
}

/// `Face::glyph_index` ignores non-Unicode cmaps, so symbol fonts such as
/// Wingdings (platform 3 / symbol encoding) look empty. Fall back to a raw
/// subtable lookup, which is how Word addresses those private-use codepoints.
#[cfg(test)]
fn face_has_glyph(face: &Face<'_>, character: char) -> bool {
    if face.glyph_index(character).is_some() {
        return true;
    }
    let Some(cmap) = face.tables().cmap else {
        return false;
    };
    let raw = u32::from(character);
    if !(0xF000..=0xF0FF).contains(&raw) {
        return false;
    }
    cmap.subtables.into_iter().any(|subtable| {
        if subtable.platform_id != ttf_parser::PlatformId::Windows || subtable.encoding_id != 0 {
            return false;
        }
        subtable
            .glyph_index(raw)
            .or_else(|| {
                // Symbol cmaps live at 0xF020..=0xF0FF; also probe the low byte.
                (raw & 0xFF00 == 0xF000)
                    .then(|| subtable.glyph_index(raw & 0x00FF))
                    .flatten()
            })
            .is_some()
    })
}

#[cfg(test)]
pub(crate) mod font_tests {
    use super::*;

    pub(crate) fn registry(families: &[(&str, FontStyle)]) -> (FontRegistry, Vec<FontId>) {
        let mut registry = FontRegistry::new();
        let ids = families.iter().map(|(family, style)| {
            registry.register_font_file(
                family.to_string(), PathBuf::from("unused-test-font.ttf"), 0, *style,
                FontMetrics {
                    units_per_em: 1000, ascender: 1800, descender: -500, line_gap: 100,
                    glyph_count: 1, typo_ascender: 1800, typo_descender: -500, typo_line_gap: 100,
                    win_ascent: 1800, win_descent: -500, cap_height: 700, x_height: 500,
                    use_typo_metrics: false, is_bold: style.bold, is_italic: style.italic,
                    weight: if style.bold { 700 } else { 400 }, width: 5,
                }, Vec::new(), vec![(0, 0x10ffff)],
            )
        }).collect();
        (registry, ids)
    }

    #[test]
    fn cjk_substitutes_preserve_serif_and_sans_categories() {
        let regular = FontStyle::default();
        let (registry, ids) = registry(&[("Apple Symbols", regular), ("Heiti SC", regular), ("Songti SC", regular)]);
        for family in ["宋体", "仿宋_GB2312", "方正小标宋简体", "楷体_GB2312"] {
            assert_eq!(registry.resolve_family_with_fallback(family, false, false), Some(ids[2]), "{family}");
            assert!(!registry.matches_family(ids[2], family), "a replacement must not hide a missing-font warning");
        }
        for family in ["黑体", "微软雅黑", "等线"] {
            assert_eq!(registry.resolve_family_with_fallback(family, false, false), Some(ids[1]), "{family}");
        }
    }

    #[test]
    fn exact_font_wins_over_compatible_or_cross_platform_substitutes() {
        let regular = FontStyle::default();
        let (registry, ids) = registry(&[("Noto Serif CJK SC", regular), ("Songti SC", regular), ("SimSun", regular)]);
        assert_eq!(registry.resolve_family_with_fallback("SimSun", false, false), Some(ids[2]));
        let (registry, ids) = self::registry(&[("Songti SC", regular), ("仿宋_GB2312", regular)]);
        assert_eq!(registry.resolve_family_with_fallback("仿宋_GB2312", false, false), Some(ids[1]));
    }

    #[test]
    fn unavailable_office_latin_fonts_use_readable_latin_substitutes() {
        let regular = FontStyle::default();
        let (registry, ids) = registry(&[("Apple Symbols", regular), ("Arial", regular)]);
        assert_eq!(registry.resolve_family_with_fallback("Calibri", false, false), Some(ids[1]));
    }
}

#[cfg(test)]
mod symbol_tests {
    use super::*;

    #[test]
    fn non_unicode_cmap_only_covers_windows_symbol_private_use() {
        let path =
            std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../fonts_cache/simfang.ttf");
        // 精简的 vendored/打包环境可能不带字体缓存 fixture，跳过即可。
        let Ok(original) = std::fs::read(path) else {
            return;
        };
        let count = u16::from_be_bytes(original[4..6].try_into().unwrap()) as usize;
        let entry = original[12..12 + count * 16]
            .chunks_exact(16)
            .find(|entry| &entry[..4] == b"cmap")
            .unwrap();
        let offset = u32::from_be_bytes(entry[8..12].try_into().unwrap()) as usize;
        for platform in [1u16, 3] {
            let mut bytes = original.clone();
            let count =
                u16::from_be_bytes(bytes[offset + 2..offset + 4].try_into().unwrap()) as usize;
            for record in bytes[offset + 4..offset + 4 + count * 8].chunks_exact_mut(8) {
                record[..2].copy_from_slice(&platform.to_be_bytes());
                record[2..4].copy_from_slice(&0u16.to_be_bytes());
            }
            let face = Face::parse(&bytes, 0).unwrap();
            assert!(!face_has_glyph(&face, 'A'));
            assert_eq!(face_has_glyph(&face, '\u{f041}'), platform == 3);
            assert!(!face_has_glyph(&face, '\u{e041}'));
        }
    }
}
