//! Filesystem discovery and standalone TrueType extraction, independent of fontconfig.
use super::FontMetrics;
use super::{FontId, FontRegistry};
use crate::diagnostics::{Severity, Warning, WarningLocation};
use std::{
    collections::{HashMap, HashSet},
    fs,
    path::{Path, PathBuf},
    sync::{Arc, Mutex, OnceLock},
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

/// 替代字体不是原字体的别名：保留缺字体诊断，并优先寻找相同字形类别。
pub(super) fn family_fallbacks(requested: &str) -> &'static [&'static str] {
    match requested.trim().to_ascii_lowercase().as_str() {
        "宋体" | "宋體" | "simsun" | "新宋体" | "nsimsun" | "songti sc" | "stsong"
        | "华文宋体" | "noto serif cjk sc" | "noto serif sc" | "source han serif sc" => &[
            "Songti SC", "STSong", "Noto Serif CJK SC", "Noto Serif SC", "Source Han Serif SC", "SimSun",
        ],
        "仿宋" | "仿宋_gb2312" | "fangsong" | "fangsong_gb2312" | "stfangsong" | "华文仿宋" => &[
            "STFangsong", "FZFangS-SC", "Songti SC", "STSong", "Noto Serif CJK SC", "Noto Serif SC", "Source Han Serif SC", "SimSun",
        ],
        "楷体" | "楷体_gb2312" | "kaiti" | "kaiti_gb2312" | "stkaiti" | "华文楷体" => &[
            "Kaiti SC", "STKaiti", "FZKaiT-SC", "Kai", "Songti SC", "Noto Serif CJK SC", "Noto Serif SC", "SimSun",
        ],
        "方正小标宋" | "方正小标宋简体" | "小标宋" | "fzxiaobiaosong-b05s" | "fzxiaobiaosong-z02s" => &[
            "FZXiaoBiaoSong-B05S", "FZXiaoBiaoSong-Z02S", "FZXiaoBS-SC", "Songti SC", "STSong", "Noto Serif CJK SC", "Noto Serif SC", "Source Han Serif SC", "SimSun",
        ],
        "黑体" | "simhei" | "heiti" | "heiti sc" | "stheiti" => &[
            "Heiti SC", "PingFang SC", "Noto Sans CJK SC", "Noto Sans SC", "Source Han Sans SC", "Microsoft YaHei", "SimHei",
        ],
        "微软雅黑" | "微软雅黑ui" | "microsoft yahei" | "microsoft yahei ui" | "msyh" | "msyhui"
        | "等线" | "等线 light" | "dengxian" | "pingfang sc" | "noto sans cjk sc" | "noto sans sc" | "source han sans sc" => &[
            "PingFang SC", "Heiti SC", "Noto Sans CJK SC", "Noto Sans SC", "Source Han Sans SC", "Microsoft YaHei", "SimHei",
        ],
        "calibri" | "carlito" => &["Carlito", "Arial", "Liberation Sans", "Helvetica", "DejaVu Sans"],
        "cambria" | "caladea" => &["Caladea", "Times New Roman", "Liberation Serif", "DejaVu Serif"],
        "times new roman" | "times" | "liberation serif" => &["Times New Roman", "Liberation Serif", "Times", "DejaVu Serif"],
        "consolas" | "courier new" | "courier" | "liberation mono" => &["Consolas", "Courier New", "Liberation Mono", "Menlo", "DejaVu Sans Mono"],
        _ => &[],
    }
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
    // PDF 需要可嵌入的字体程序：glyf（FontFile2）或 CFF（FontFile3）。CFF2 等
    // 其它轮廓暂不支持，直接拒绝。
    if face.tables().glyf.is_none() && face.tables().cff.is_none() {
        return Err("unsupported CFF2 or non-outline font; cannot embed".into());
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

/// 项目内置字体缓存目录（`fonts_cache`）。打包/裁剪场景可能不存在，
/// 调用方需按存在性处理。
pub(crate) fn default_cache_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../fonts_cache")
}

/// 保底字体来源：内置缓存目录与各平台固定系统字体文件，保持既有默认度量稳定。
/// 不存在的路径由 [`registry`] 在扫描时静默跳过。
pub(crate) fn default_roots() -> Vec<PathBuf> {
    let cache = default_cache_dir();
    let mut roots = vec![cache.join("simfang.ttf"), cache];
    roots.extend(
        [
            "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
            "/usr/share/fonts/truetype/liberation2/LiberationSans-Regular.ttf",
            "/usr/share/fonts/truetype/liberation2/LiberationSerif-Regular.ttf",
            "/usr/share/fonts/opentype/noto/NotoSans-Regular.ttf",
        ]
        .map(PathBuf::from),
    );
    #[cfg(target_os = "macos")]
    roots.extend(
        [
            "/System/Library/Fonts/Supplemental/Arial.ttf",
            "/System/Library/Fonts/Supplemental/Times New Roman.ttf",
            "/System/Library/Fonts/PingFang.ttc",
        ]
        .map(PathBuf::from),
    );
    #[cfg(target_os = "windows")]
    if let Some(windir) = std::env::var_os("WINDIR") {
        let fonts = PathBuf::from(windir).join("Fonts");
        roots.extend(["arial.ttf", "times.ttf", "simsun.ttc"].map(|name| fonts.join(name)));
    }
    roots
}

/// 一次转换的字体目录：显式目录（font_path）最优先，其后是调用方目录
/// （font_dirs，如平台系统字体与随包字体），保底来源最后。
pub(crate) fn font_roots(explicit: Option<&Path>, dirs: &[PathBuf]) -> Vec<PathBuf> {
    let mut roots = Vec::new();
    if let Some(path) = explicit {
        roots.push(path.to_owned());
    }
    roots.extend(dirs.iter().cloned());
    roots.extend(default_roots());
    roots
}

/// 按转换 [`Options`](crate::api::Options) 的字体配置构建注册表：显式
/// 目录（`font_path`）与附加目录（`font_dirs`）优先，保底来源最后；同时
/// 把可访问目录补进替换提供者，使 YAML 里声明的文件名能解析成真实路径。
///
/// docx/odt 的 flow 路径与 pptx/odp 的 fixed 路径共用这份逻辑，保证两边的
/// 字体发现与替换行为一致。
pub(crate) fn registry_for_options(
    options: &crate::api::Options,
    warnings: &mut Vec<Warning>,
) -> (FontRegistry, Vec<FontId>) {
    let roots = font_roots(options.font_path.as_deref(), &options.font_dirs);
    let mut substitution = options.substitution.as_deref().cloned();
    if let Some(provider) = substitution.as_mut() {
        if let Some(dir) = options.font_path.as_deref() {
            provider.add_search_dir(dir.to_path_buf());
        }
        for dir in &options.font_dirs {
            provider.add_search_dir(dir.clone());
        }
        provider.add_search_dir(default_cache_dir());
    }
    registry(&roots, substitution.as_ref(), warnings)
}

/// 平台系统目录下的告警（几千个不可嵌入的 CFF 面）默认静默。
fn is_system_root(root: &Path) -> bool {
    crate::api::system_font_dirs()
        .iter()
        .any(|dir| root == dir || root.starts_with(dir))
}

/// 一个面解析后的元数据；进程内只解析一次。
#[derive(Clone)]
pub(crate) struct CachedFace {
    pub family: String,
    pub aliases: Vec<String>,
    pub bold: bool,
    pub italic: bool,
    pub metrics: FontMetrics,
    pub coverage: Vec<(u32, u32)>,
}

/// 一个 `(文件, 面序号)` 的解析结果；不可用的面也会缓存，
/// 后续转换不再重复读文件。
#[derive(Clone)]
enum CachedMeta {
    Ready(Arc<CachedFace>),
    Invalid,
    Unsupported,
    NoFamily,
}

enum FaceMeta {
    Ready(Arc<CachedFace>),
    Invalid,
    Unsupported,
    NoFamily,
    /// `(路径, 序号)` 已越过文件的最后一个面；结束哨兵让缓存命中时无需触碰文件系统。
    End,
    Unreadable(std::io::Error),
}

impl CachedMeta {
    fn into_meta(self) -> FaceMeta {
        match self {
            Self::Ready(face) => FaceMeta::Ready(face),
            Self::Invalid => FaceMeta::Invalid,
            Self::Unsupported => FaceMeta::Unsupported,
            Self::NoFamily => FaceMeta::NoFamily,
        }
    }
}

/// `(路径, 面序号)` -> 元数据；`None` 是越过最后一个面的结束哨兵。
type MetadataCache = Mutex<HashMap<(PathBuf, u32), Option<CachedMeta>>>;
static METADATA_CACHE: OnceLock<MetadataCache> = OnceLock::new();

fn metadata_cache() -> &'static MetadataCache {
    METADATA_CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

fn lookup_face(path: &Path, index: u32) -> Option<FaceMeta> {
    let cache = METADATA_CACHE.get()?;
    let cache = cache.lock().ok()?;
    match cache.get(&(path.to_owned(), index))? {
        Some(meta) => Some(meta.clone().into_meta()),
        None => Some(FaceMeta::End),
    }
}

fn parse_face(bytes: &[u8], index: u32) -> CachedMeta {
    let Ok(face) = Face::parse(bytes, index) else {
        return CachedMeta::Invalid;
    };
    // 只有 glyf（FontFile2）与 CFF（FontFile3）能被嵌入 PDF；CFF2 等其它
    // 轮廓直接跳过，把回退机会留给后面能覆盖同一区间的可嵌入字体。
    if face.tables().glyf.is_none() && face.tables().cff.is_none() {
        return CachedMeta::Unsupported;
    }
    let aliases = family_names(&face);
    let Some(family) = aliases.first().cloned() else {
        return CachedMeta::NoFamily;
    };
    CachedMeta::Ready(Arc::new(CachedFace {
        family,
        aliases,
        bold: face.is_bold(),
        italic: face.is_italic(),
        metrics: FontMetrics::from_face(&face),
        coverage: coverage_ranges(&face),
    }))
}

/// 取一个面的元数据；命中进程级缓存时不读文件。未命中时一次解析并缓存
/// 文件的全部面（含结束哨兵），之后同一进程内的转换不再读该文件。
fn face_meta(path: &Path, index: u32) -> FaceMeta {
    if let Some(meta) = lookup_face(path, index) {
        return meta;
    }
    let bytes = match fs::read(path) {
        Ok(bytes) => bytes,
        Err(error) => return FaceMeta::Unreadable(error),
    };
    let count = ttf_parser::fonts_in_collection(&bytes).unwrap_or(1);
    let parsed: Vec<Option<CachedMeta>> = (0..count)
        .map(|face_index| Some(parse_face(&bytes, face_index)))
        .collect();
    if let Ok(mut cache) = metadata_cache().lock() {
        for (face_index, meta) in parsed.iter().enumerate() {
            cache.insert((path.to_owned(), face_index as u32), meta.clone());
        }
        cache.insert((path.to_owned(), count), None);
    }
    parsed
        .get(index as usize)
        .and_then(|meta| meta.clone())
        .map(CachedMeta::into_meta)
        .unwrap_or(FaceMeta::End)
}

pub(crate) fn registry(
    dirs: &[PathBuf],
    substitution: Option<&font_substitution::FontSubstitutionProvider>,
    warnings: &mut Vec<Warning>,
) -> (FontRegistry, Vec<FontId>) {
    // 目录按传入顺序注册：先注册的面在回退选择时优先。元数据走进程级缓存，
    // 系统字体树只读一次。
    let mut seen = HashSet::new();
    let mut registry = FontRegistry::new();
    let mut ids = Vec::new();
    for root in dirs {
        if !root.exists() {
            continue;
        }
        let quiet = is_system_root(root);
        let files = match cached_files(root) {
            Some(files) => files,
            None => {
                let mut files = Vec::new();
                scan(root, &mut seen, &mut files, warnings);
                cache_files(root.clone(), files.clone());
                files
            }
        };
        let mut faces = Vec::new();
        for path in files {
            let mut index = 0u32;
            loop {
                match face_meta(&path, index) {
                    FaceMeta::End => break,
                    FaceMeta::Ready(face) => {
                        faces.push((
                            super::FontStyle {
                                bold: face.bold,
                                italic: face.italic,
                            },
                            face,
                            index,
                            path.clone(),
                        ));
                        index += 1;
                    }
                    FaceMeta::Invalid => {
                        if !quiet {
                            warn(
                                warnings,
                                &path,
                                format!("font {} face {index}: invalid face", path.display()),
                            );
                        }
                        index += 1;
                    }
                    FaceMeta::Unsupported => index += 1,
                    FaceMeta::NoFamily => {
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
                        index += 1;
                    }
                    FaceMeta::Unreadable(error) => {
                        warn(warnings, &path, format!("cannot read font: {error}"));
                        break;
                    }
                }
            }
        }
        // Register every face as a lazily-loaded file reference. The bytes are
        // read once to cache metadata, then dropped; they are read again on
        // demand only if the face is actually used for shaping or embedding.
        faces.sort_by_key(|f| f.0);
        for (style, face, index, path) in faces {
            let id = registry.register_font_file(
                face.family.clone(),
                path,
                index,
                style,
                face.metrics,
                face.aliases.clone(),
                face.coverage.clone(),
            );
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

/// 进程启动时预热字体目录：填充目录清单与元数据缓存，供后续转换直接复用。
/// 忽略一切错误、不产生告警，适合服务端在后台线程调用。
pub fn prewarm_font_dirs(dirs: &[PathBuf]) {
    for root in dirs {
        if !root.exists() {
            continue;
        }
        let files = match cached_files(root) {
            Some(files) => files,
            None => {
                let mut files = Vec::new();
                let mut seen = HashSet::new();
                let mut ignored = Vec::new();
                scan(root, &mut seen, &mut files, &mut ignored);
                cache_files(root.clone(), files.clone());
                files
            }
        };
        for path in files {
            let mut index = 0u32;
            loop {
                match face_meta(&path, index) {
                    FaceMeta::End | FaceMeta::Unreadable(_) => break,
                    _ => index += 1,
                }
            }
        }
    }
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
            // 同 registry 的发现路径：只保留可嵌入的 glyf/CFF 面。
            if face.tables().glyf.is_none() && face.tables().cff.is_none() {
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

/// Standalone font bytes for one face, extracted from a TTC once and then
/// shared. Covers both glyf (`FontFile2`) and CFF (`FontFile3`) faces; `None`
/// only when the face cannot be embedded at all.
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

    /// 本机的一份 CFF/OTF 字体（无 glyf 表），用于验证 CFF 现在也能嵌入。
    fn a_cff_font() -> Option<PathBuf> {
        [
            "/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc",
            "/usr/share/fonts/opentype/noto/NotoSerifCJK-Regular.ttc",
        ]
        .iter()
        .map(PathBuf::from)
        .find(|path| path.exists())
    }

    /// 本机能找到的一份可嵌入（glyf 轮廓）字体；找不到时调用方跳过测试。
    fn a_usable_font() -> Option<PathBuf> {
        let mut roots = vec![default_cache_dir()];
        roots.extend(crate::api::system_font_dirs());
        let mut seen = HashSet::new();
        for root in roots {
            if !root.exists() {
                continue;
            }
            let mut files = Vec::new();
            let mut ignored = Vec::new();
            scan(&root, &mut seen, &mut files, &mut ignored);
            for path in files {
                let Ok(bytes) = fs::read(&path) else { continue };
                if Face::parse(&bytes, 0).is_ok_and(|face| face.tables().glyf.is_some()) {
                    return Some(path);
                }
            }
        }
        None
    }

    #[test]
    fn default_roots_include_native_fallback_fonts() {
        let roots = default_roots();
        assert_eq!(roots[0], default_cache_dir().join("simfang.ttf"));
        assert!(roots.contains(&PathBuf::from(
            "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf"
        )));
        #[cfg(target_os = "macos")]
        assert!(roots.contains(&PathBuf::from(
            "/System/Library/Fonts/Supplemental/Arial.ttf"
        )));
        #[cfg(target_os = "windows")]
        if let Some(windir) = std::env::var_os("WINDIR") {
            assert!(roots.contains(&PathBuf::from(windir).join("Fonts/arial.ttf")));
        }
    }

    #[test]
    fn cff_faces_can_be_extracted_for_embedding() {
        let Some(path) = a_cff_font() else { return };
        let bytes = fs::read(&path).expect("read cff font");
        let face = Face::parse(&bytes, 0).expect("parse cff font");
        assert!(
            face.tables().glyf.is_none() && face.tables().cff.is_some(),
            "fixture must be CFF"
        );
        // CFF/TTC 也能拆成独立字体程序，交给 FontFile3 嵌入。
        let standalone_bytes = standalone(&bytes, 0).expect("CFF must be standalone-able");
        assert!(
            Face::parse(&standalone_bytes, 0).is_ok(),
            "extracted CFF face must parse"
        );
        assert!(
            extracted_face(&path, 0).is_some(),
            "CFF faces must now be embeddable"
        );
    }

    #[test]
    fn metadata_cache_reuses_the_parsed_face() {
        let Some(path) = a_usable_font() else { return };
        let first = match face_meta(&path, 0) {
            FaceMeta::Ready(face) => face,
            _ => panic!("{} must parse as a usable face", path.display()),
        };
        let second = match face_meta(&path, 0) {
            FaceMeta::Ready(face) => face,
            _ => panic!("cached face must stay usable"),
        };
        assert!(
            Arc::ptr_eq(&first, &second),
            "the second lookup must reuse the parsed metadata instead of re-reading the file"
        );
    }

    /// 缓存命中等价于"第二次不再读文件"：把文件删掉，registry 仍要用缓存里的
    /// 目录清单与元数据完成注册。
    #[test]
    fn registry_reuses_cached_metadata_after_the_file_disappears() {
        let Some(source) = a_usable_font() else { return };
        let dir = std::env::temp_dir().join(format!(
            "pure-o2p-font-cache-{}-{:?}",
            std::process::id(),
            std::thread::current().id()
        ));
        fs::create_dir_all(&dir).expect("create temp font dir");
        let probe = dir.join("probe.ttf");
        fs::copy(&source, &probe).expect("copy probe font");

        let mut first_warnings = Vec::new();
        let (first, first_ids) = registry(std::slice::from_ref(&dir), None, &mut first_warnings);
        assert!(!first_ids.is_empty(), "probe font must register");

        fs::remove_file(&probe).expect("remove probe font");
        let mut second_warnings = Vec::new();
        let (second, second_ids) = registry(std::slice::from_ref(&dir), None, &mut second_warnings);
        assert_eq!(
            second_ids.len(),
            first_ids.len(),
            "the second pass must register the same faces from cache"
        );
        assert_eq!(second.len(), first.len());
        assert!(second_warnings.is_empty(), "no new warnings from cached data");

        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn prewarm_font_dirs_fills_the_metadata_cache() {
        let Some(source) = a_usable_font() else { return };
        let dir = std::env::temp_dir().join(format!(
            "pure-o2p-font-prewarm-{}-{:?}",
            std::process::id(),
            std::thread::current().id()
        ));
        fs::create_dir_all(&dir).expect("create temp font dir");
        let probe = dir.join("probe.ttf");
        fs::copy(&source, &probe).expect("copy probe font");

        prewarm_font_dirs(std::slice::from_ref(&dir));
        fs::remove_file(&probe).expect("remove probe font");

        let mut warnings = Vec::new();
        let (_registry, ids) = registry(std::slice::from_ref(&dir), None, &mut warnings);
        assert!(!ids.is_empty(), "prewarmed metadata must survive the file disappearing");
        assert!(warnings.is_empty());
        fs::remove_dir_all(&dir).ok();
    }
}
