//! Filesystem discovery and standalone TrueType extraction, independent of fontconfig.
use super::{FontId, FontRegistry};
use crate::diagnostics::{Severity, Warning, WarningLocation};
use std::{
    collections::HashSet,
    fs,
    path::{Path, PathBuf},
    sync::{Arc, OnceLock},
};
use ttf_parser::{Face, RawFace, Tag};

pub(super) fn family_names(face: &Face<'_>) -> Vec<String> {
    let mut names = Vec::new();
    // English first for a stable PDF label; retain every localized family alias.
    for id in [16, 1] {
        let mut entries: Vec<_> = face
            .names()
            .into_iter()
            .filter(|n| n.name_id == id)
            .collect();
        entries.sort_by_key(|n| n.language_id != 0x409);
        for entry in entries {
            if let Some(name) = entry.to_string() {
                if !name.trim().is_empty() && !names.contains(&name) {
                    names.push(name);
                }
            }
        }
    }
    names
}

/// Compact code-point coverage for one face, as sorted disjoint ranges. This is
/// the only per-face coverage data the registry keeps: CJK faces collapse to a
/// few dozen ranges, so a large font tree costs kilobytes, not the font bytes.
pub(super) fn coverage_ranges(face: &Face<'_>) -> Vec<(u32, u32)> {
    let mut points: Vec<u32> = Vec::new();
    if let Some(cmap) = face.tables().cmap {
        for subtable in cmap.subtables.into_iter() {
            subtable.codepoints(|codepoint| {
                if subtable.glyph_index(codepoint).is_some() {
                    points.push(codepoint);
                }
            });
        }
    }
    points.sort_unstable();
    points.dedup();
    let mut ranges: Vec<(u32, u32)> = Vec::new();
    for point in points {
        match ranges.last_mut() {
            Some(last) if point == last.1 + 1 => last.1 = point,
            _ => ranges.push((point, point)),
        }
    }
    ranges
}

pub(super) fn family_matches(actual: &str, requested: &str) -> bool {
    fn key(name: &str) -> String {
        match name.trim().to_ascii_lowercase().as_str() {
            "宋体" | "simsun" | "nsimsun" | "noto serif cjk sc" | "source han serif sc" => {
                "simsun".into()
            }
            "仿宋" | "fangsong" | "仿宋_gb2312" | "stfangsong" => "fangsong".into(),
            "楷体" | "kaiti" | "stkaiti" | "kai" => "kaiti".into(),
            "黑体" | "simhei" | "wenquanyi zen hei" => "simhei".into(),
            "微软雅黑"
            | "microsoft yahei"
            | "msyh"
            | "noto sans cjk sc"
            | "source han sans sc"
            | "wenquanyi micro hei" => "microsoft yahei".into(),
            "方正小标宋" | "方正小标宋简体" | "fzxiaobiaosong-b05s" => {
                "方正小标宋".into()
            }
            "times new roman" | "liberation serif" | "tinos" => "times new roman".into(),
            "calibri" | "carlito" => "calibri".into(),
            "cambria" | "caladea" => "cambria".into(),
            "arial" | "liberation sans" | "arimo" => "arial".into(),
            other => other.into(),
        }
    }
    key(actual) == key(requested)
}

fn checksum(bytes: &[u8]) -> u32 {
    bytes.chunks(4).fold(0u32, |sum, chunk| {
        let mut word = [0; 4];
        word[..chunk.len()].copy_from_slice(chunk);
        sum.wrapping_add(u32::from_be_bytes(word))
    })
}

/// Rebuild offsets, table checksums and head.checkSumAdjustment for one TTC face.
pub(crate) fn standalone(bytes: &[u8], index: u32) -> Result<Vec<u8>, String> {
    let face = Face::parse(bytes, index).map_err(|e| format!("invalid font face: {e:?}"))?;
    if face.tables().glyf.is_none() {
        return Err(
            "unsupported CFF/CFF2 or non-glyf outlines; cannot embed as PDF FontFile2".into(),
        );
    }
    if !bytes.starts_with(b"ttcf") {
        return Ok(bytes.to_vec());
    }
    let raw = RawFace::parse(bytes, index).map_err(|e| format!("invalid TTC: {e:?}"))?;
    let records: Vec<_> = raw
        .table_records
        .into_iter()
        .filter(|r| r.tag != Tag::from_bytes(b"DSIG"))
        .collect();
    let count = u16::try_from(records.len()).map_err(|_| "too many tables")?;
    if count == 0 || count > 4095 {
        return Err("invalid table count".into());
    }
    let power = 1u16 << count.ilog2();
    let mut out = vec![0; 12 + records.len() * 16];
    out[..4].copy_from_slice(&0x00010000u32.to_be_bytes());
    out[4..6].copy_from_slice(&count.to_be_bytes());
    out[6..8].copy_from_slice(&(power * 16).to_be_bytes());
    out[8..10].copy_from_slice(&(count.ilog2() as u16).to_be_bytes());
    out[10..12].copy_from_slice(&(count * 16 - power * 16).to_be_bytes());
    let mut head = None;
    for (i, record) in records.iter().enumerate() {
        let table = raw.table(record.tag).ok_or("invalid TTC table bounds")?;
        let start = out.len();
        let offset = u32::try_from(start).map_err(|_| "font too large")?;
        out.extend_from_slice(table);
        if record.tag == Tag::from_bytes(b"head") {
            if table.len() < 12 {
                return Err("invalid head table".into());
            }
            out[start + 8..start + 12].fill(0);
            head = Some(start);
        }
        let sum = checksum(&out[start..]);
        while out.len() % 4 != 0 {
            out.push(0);
        }
        let entry = 12 + i * 16;
        out[entry..entry + 4].copy_from_slice(&record.tag.to_bytes());
        out[entry + 4..entry + 8].copy_from_slice(&sum.to_be_bytes());
        out[entry + 8..entry + 12].copy_from_slice(&offset.to_be_bytes());
        out[entry + 12..entry + 16].copy_from_slice(&record.length.to_be_bytes());
    }
    let head = head.ok_or("missing head table")?;
    let adjustment = 0xB1B0AFBAu32.wrapping_sub(checksum(&out));
    out[head + 8..head + 12].copy_from_slice(&adjustment.to_be_bytes());
    Ok(out)
}

fn warn(warnings: &mut Vec<Warning>, path: &Path, message: String) {
    warnings.push(Warning {
        severity: Severity::Warning,
        message,
        location: Some(WarningLocation {
            part: Some(path.display().to_string()),
            line: None,
            column: None,
        }),
    });
}

fn scan(
    path: &Path,
    seen: &mut HashSet<PathBuf>,
    files: &mut Vec<PathBuf>,
    warnings: &mut Vec<Warning>,
) {
    let canonical = match fs::canonicalize(path) {
        Ok(path) => path,
        Err(e) => {
            warn(warnings, path, format!("cannot read font path: {e}"));
            return;
        }
    };
    if !seen.insert(canonical) {
        return;
    }
    if path.is_dir() {
        match fs::read_dir(path) {
            Ok(entries) => {
                let mut children = Vec::new();
                for entry in entries {
                    match entry {
                        Ok(e) => children.push(e.path()),
                        Err(e) => warn(warnings, path, format!("cannot read font entry: {e}")),
                    }
                }
                children.sort();
                for child in children {
                    scan(&child, seen, files, warnings);
                }
            }
            Err(e) => warn(warnings, path, format!("cannot scan font directory: {e}")),
        }
    } else if path
        .extension()
        .and_then(|s| s.to_str())
        .is_some_and(|s| ["ttf", "otf", "ttc"].contains(&s.to_ascii_lowercase().as_str()))
    {
        files.push(path.to_owned());
    }
}

/// 项目内置字体缓存目录（`fonts_cache`）。
pub(crate) fn default_cache_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../fonts_cache")
}

pub(crate) fn registry(
    explicit: Option<&Path>,
    substitution: Option<&font_substitution::FontSubstitutionProvider>,
    warnings: &mut Vec<Warning>,
) -> (FontRegistry, Vec<FontId>) {
    // Fonts come from the caller directory (e.g. the remote-font cache) and the
    // project cache. System directories are cached process-wide after the first scan.
    let mut roots = Vec::new();
    if let Some(path) = explicit {
        roots.push(path.to_owned());
    }
    let cache = default_cache_dir();
    // Keep the established default metrics stable as the cache grows. Explicit
    // font paths still win, and named families can select any discovered face.
    roots.push(cache.join("simfang.ttf"));
    roots.push(cache);
    roots.extend(
        [
            "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
            "/usr/share/fonts/truetype/liberation2/LiberationSans-Regular.ttf",
            "/usr/share/fonts/truetype/liberation2/LiberationSerif-Regular.ttf",
            "/usr/share/fonts/opentype/noto/NotoSans-Regular.ttf",
        ]
        .map(PathBuf::from),
    );
    // Scanning the whole system font tree is expensive (thousands of files,
    // ~1 GB, many CFF faces we cannot embed) and a fresh registry is built per
    // conversion, so it stays opt-in. Explicit font paths still always load.
    let system_roots = std::env::var("PURE_O2P_SYSTEM_FONTS")
        .map(|value| matches!(value.as_str(), "1" | "true" | "yes"))
        .unwrap_or(false);
    if system_roots {
        roots.extend([
            PathBuf::from("/usr/share/fonts"),
            PathBuf::from("/usr/local/share/fonts"),
        ]);
        if let Some(home) = std::env::var_os("HOME") {
            roots.push(PathBuf::from(&home).join(".local/share/fonts"));
            roots.push(PathBuf::from(home).join(".fonts"));
        }
    }
    let mut seen = HashSet::new();
    let mut registry = FontRegistry::new();
    let mut ids = Vec::new();
    for root in roots {
        if !root.exists() && explicit != Some(root.as_path()) {
            continue;
        }
        let quiet = matches!(
            root.to_str(),
            Some("/usr/share/fonts" | "/usr/local/share/fonts")
        );
        let mut files = cached_files(&root).unwrap_or_default();
        if files.is_empty() {
            scan(&root, &mut seen, &mut files, warnings);
            cache_files(root.clone(), files.clone());
        }
        // Register every face as a lazily-loaded file reference. The bytes are
        // read once here to read metadata, then dropped; they are read again on
        // demand only if the face is actually used for shaping or embedding.
        let mut faces = Vec::new();
        for path in files {
            let bytes = match fs::read(&path) {
                Ok(bytes) => bytes,
                Err(e) => {
                    warn(warnings, &path, format!("cannot read font: {e}"));
                    continue;
                }
            };
            for index in 0..ttf_parser::fonts_in_collection(&bytes).unwrap_or(1) {
                let Some(face) = Face::parse(&bytes, index).ok() else {
                    if !quiet {
                        warn(
                            warnings,
                            &path,
                            format!("font {} face {index}: invalid face", path.display()),
                        );
                    }
                    continue;
                };
                // PDF FontFile2 只能嵌入 glyf 轮廓。CFF/CFF2（如 Noto Sans CJK 的
                // OTF/TTC）嵌不进去，选中它只会得到占位方框，还会挡住后面能覆盖同一
                // 区间的 TrueType 字体；直接跳过，把回退机会留给可嵌入的字体。
                if face.tables().glyf.is_none() {
                    continue;
                }
                let Some(family) = family_names(&face).into_iter().next() else {
                    if !quiet {
                        warn(
                            warnings,
                            &path,
                            format!(
                                "font {} face {index}: no readable family name",
                                path.display()
                            ),
                        );
                    }
                    continue;
                };
                let style = super::FontStyle {
                    bold: face.is_bold(),
                    italic: face.is_italic(),
                };
                let metrics = super::FontMetrics::from_face(&face);
                let aliases = family_names(&face);
                let coverage = coverage_ranges(&face);
                faces.push((
                    style,
                    family,
                    index,
                    metrics,
                    aliases,
                    coverage,
                    path.clone(),
                ));
            }
        }
        faces.sort_by_key(|f| f.0);
        for (style, family, index, metrics, aliases, coverage, path) in faces {
            let id =
                registry.register_font_file(family, path, index, style, metrics, aliases, coverage);
            ids.push(id);
        }
    }
    if let Some(substitution) = substitution {
        register_substitutions(&mut registry, &mut ids, substitution, warnings);
    }
    if ids.is_empty() {
        warn(
            warnings,
            Path::new("flow"),
            "no usable fonts; using no-font PDF fallback".into(),
        );
    }
    (registry, ids)
}

/// 把字体替换提供者解析出的文件注册进 registry：每个映射到的文档字体名都会
/// 成为对应字体的别名，从而在常规字体发现缺失时命中 YAML 映射。
fn register_substitutions(
    registry: &mut FontRegistry,
    ids: &mut Vec<FontId>,
    substitution: &font_substitution::FontSubstitutionProvider,
    warnings: &mut Vec<Warning>,
) {
    use std::collections::HashMap;
    // 同一文件可能被多个文档字体名引用，合并别名后只注册一次。
    let mut by_path: HashMap<PathBuf, Vec<String>> = HashMap::new();
    for (name, path) in substitution.resolved() {
        by_path
            .entry(path.to_path_buf())
            .or_default()
            .push(name.to_string());
    }
    for (path, names) in by_path {
        let bytes = match fs::read(&path) {
            Ok(bytes) => bytes,
            Err(e) => {
                warn(
                    warnings,
                    &path,
                    format!("cannot read substitution font: {e}"),
                );
                continue;
            }
        };
        for index in 0..ttf_parser::fonts_in_collection(&bytes).unwrap_or(1) {
            let Some(face) = Face::parse(&bytes, index).ok() else {
                continue;
            };
            // 同 registry 的发现路径：CFF/CFF2 无法嵌入 PDF FontFile2，跳过。
            if face.tables().glyf.is_none() {
                continue;
            }
            let Some(family) = family_names(&face).into_iter().next() else {
                continue;
            };
            let mut aliases = family_names(&face);
            for name in &names {
                if !aliases.iter().any(|a| a.eq_ignore_ascii_case(name)) {
                    aliases.push(name.clone());
                }
            }
            let style = super::FontStyle {
                bold: face.is_bold(),
                italic: face.is_italic(),
            };
            let metrics = super::FontMetrics::from_face(&face);
            let coverage = coverage_ranges(&face);
            let id = registry.register_font_file(
                family,
                path.clone(),
                index,
                style,
                metrics,
                aliases,
                coverage,
            );
            ids.push(id);
        }
    }
}

type DiscoveryCache = std::sync::Mutex<std::collections::HashMap<PathBuf, Vec<PathBuf>>>;
static DISCOVERY_CACHE: OnceLock<DiscoveryCache> = OnceLock::new();
type FontBytesCache = std::sync::Mutex<std::collections::HashMap<PathBuf, Arc<Vec<u8>>>>;
static FONT_BYTES_CACHE: OnceLock<FontBytesCache> = OnceLock::new();

fn cached_files(root: &Path) -> Option<Vec<PathBuf>> {
    DISCOVERY_CACHE
        .get()
        .and_then(|cache| cache.lock().ok()?.get(root).cloned())
}

fn cache_files(root: PathBuf, files: Vec<PathBuf>) {
    let cache =
        DISCOVERY_CACHE.get_or_init(|| std::sync::Mutex::new(std::collections::HashMap::new()));
    if let Ok(mut cache) = cache.lock() {
        cache.insert(root, files);
    }
}

/// Read a font file on demand and cache its bytes process-wide. Only faces that
/// are actually used for shaping or embedding reach this path, so a large
/// system font tree stays on disk instead of loading into memory.
pub(crate) fn load_file(path: &Path) -> Option<Arc<Vec<u8>>> {
    let cache =
        FONT_BYTES_CACHE.get_or_init(|| std::sync::Mutex::new(std::collections::HashMap::new()));
    if let Ok(cache) = cache.lock() {
        if let Some(bytes) = cache.get(path) {
            return Some(Arc::clone(bytes));
        }
    }
    let bytes = Arc::new(fs::read(path).ok()?);
    if let Ok(mut cache) = cache.lock() {
        cache.insert(path.to_owned(), Arc::clone(&bytes));
    }
    Some(bytes)
}

type ExtractedCache = std::sync::Mutex<std::collections::HashMap<(PathBuf, u32), Arc<Vec<u8>>>>;
static EXTRACTED_CACHE: OnceLock<ExtractedCache> = OnceLock::new();

/// Standalone TrueType bytes for one face, extracted from a TTC once and then
/// shared. `None` when the face cannot be embedded as a PDF `FontFile2`.
pub(crate) fn extracted_face(path: &Path, index: u32) -> Option<Arc<Vec<u8>>> {
    let key = (path.to_owned(), index);
    let cache =
        EXTRACTED_CACHE.get_or_init(|| std::sync::Mutex::new(std::collections::HashMap::new()));
    if let Ok(cache) = cache.lock() {
        if let Some(bytes) = cache.get(&key) {
            return Some(Arc::clone(bytes));
        }
    }
    let file = load_file(path)?;
    let extracted = Arc::new(standalone(&file, index).ok()?);
    if let Ok(mut cache) = cache.lock() {
        cache.insert(key, Arc::clone(&extracted));
    }
    Some(extracted)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 本机的一份 CFF/OTF 字体（无 glyf 表），用来固定"CFF 不可嵌入"这一前提。
    fn a_cff_font() -> Option<PathBuf> {
        [
            "/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc",
            "/usr/share/fonts/opentype/noto/NotoSerifCJK-Regular.ttc",
        ]
        .iter()
        .map(PathBuf::from)
        .find(|path| path.exists())
    }

    #[test]
    fn cff_faces_cannot_be_embedded() {
        let Some(path) = a_cff_font() else { return };
        let bytes = fs::read(&path).expect("read cff font");
        assert!(standalone(&bytes, 0).is_err(), "CFF must not be standalone-able");
        assert!(extracted_face(&path, 0).is_none(), "CFF must not be embeddable");
    }
}
