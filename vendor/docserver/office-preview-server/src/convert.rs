//! [INPUT]: 接收 Office 源文件、字体目录、替代字体配置与进度回调。
//! [OUTPUT]: 生成 PDF 或只读工作簿，并为工作簿接入预览外壳的控件名称。
//! [POS]: 本机预览服务调用 pure-o2p 的边界；桌面语言只影响界面，文档内容沿用源文件。
//! [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md

use std::io::Cursor;
use std::path::{Path, PathBuf};

pub struct Converted {
    pub bytes: Vec<u8>,
    pub mime: String,
    pub font_warnings: Vec<String>,
}

/// 预览服务使用的字体目录，按优先级：
/// 1. `FONT_DIRS`（平台分隔符分隔的显式目录列表；`FONT_DIR` 旧变量作为单目录兼容）
/// 2. 平台系统字体目录（只保留存在的）
/// 3. `FONT_BUNDLED_DIR`（存在的随包字体目录，最后 fallback）
///
/// `bin/office-preview-server.rs` 启动预热时使用同一份目录列表，保证预热与
/// 转换看到相同的字体集合。
pub fn font_dirs() -> Vec<PathBuf> {
    let system = pure_o2p::system_font_dirs();
    font_dirs_from(
        std::env::var("FONT_DIRS").ok().as_deref(),
        std::env::var("FONT_DIR").ok().as_deref(),
        std::env::var("FONT_BUNDLED_DIR").ok().as_deref(),
        &system,
    )
}

/// 路径列表的分隔符：Windows 用 `;`，其余平台用 `:`。
fn font_list_separator() -> char {
    if cfg!(windows) {
        ';'
    } else {
        ':'
    }
}

fn split_font_dirs(value: &str, separator: char) -> Vec<PathBuf> {
    value
        .split(separator)
        .map(str::trim)
        .filter(|part| !part.is_empty())
        .map(PathBuf::from)
        .collect()
}

/// 组装并去重字体目录，过滤掉不存在（或不是目录）的项。
fn font_dirs_from(
    font_dirs: Option<&str>,
    font_dir: Option<&str>,
    bundled: Option<&str>,
    system: &[PathBuf],
) -> Vec<PathBuf> {
    let separator = font_list_separator();
    let mut dirs = Vec::new();
    if let Some(value) = font_dirs {
        dirs.extend(split_font_dirs(value, separator));
    }
    // `FONT_DIR` 是旧版单目录变量，按列表继续兼容。
    if let Some(value) = font_dir {
        dirs.extend(split_font_dirs(value, separator));
    }
    dirs.extend(system.iter().cloned());
    if let Some(value) = bundled {
        dirs.push(PathBuf::from(value));
    }
    let mut seen = std::collections::HashSet::new();
    dirs.retain(|dir| dir.is_dir() && seen.insert(dir.clone()));
    dirs
}

pub fn convert_bytes(
    bytes: &[u8],
    filename: &str,
    progress: Option<pure_o2p::Progress>,
) -> Result<Converted, String> {
    let ext = Path::new(filename)
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_ascii_lowercase())
        .unwrap_or_default();
    let format = pure_o2p::Format::from_extension(&ext)
        .ok_or_else(|| format!("unsupported extension .{ext}"))?;
    let dirs = font_dirs();
    let substitution = build_substitution(&dirs);
    let mut output = pure_o2p::convert(pure_o2p::Request {
        input: Box::new(Cursor::new(bytes.to_vec())),
        format,
        options: pure_o2p::Options {
            font_path: None,
            font_dirs: dirs,
            substitution: Some(substitution),
            progress,
            ..pure_o2p::Options::default()
        },
    })
    .map_err(|e| format!("convert failed: {e}"))?;
    if output.content_type.starts_with("text/html") {
        output.bytes.extend_from_slice(include_bytes!("../static/workbook-locale.html"));
    }
    Ok(Converted {
        bytes: output.bytes,
        mime: output.content_type,
        font_warnings: output
            .warnings
            .into_iter()
            .filter(|warning| warning.kind() == pure_o2p::WarningKind::FontFallback)
            .map(|warning| warning.message)
            .collect(),
    })
}

fn build_substitution(
    font_dirs: &[PathBuf],
) -> std::sync::Arc<font_substitution::FontSubstitutionProvider> {
    let mut provider =
        font_substitution::FontSubstitutionProvider::from_env_or_default().unwrap_or_default();
    for dir in font_dirs {
        provider.add_search_dir(dir.clone());
    }
    std::sync::Arc::new(provider)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn splits_lists_on_colon_and_semicolon() {
        assert_eq!(
            split_font_dirs("/a:/b", ':'),
            vec![PathBuf::from("/a"), PathBuf::from("/b")]
        );
        assert_eq!(
            split_font_dirs("/a;/b", ';'),
            vec![PathBuf::from("/a"), PathBuf::from("/b")]
        );
        assert_eq!(
            split_font_dirs("/a::/b:", ':'),
            vec![PathBuf::from("/a"), PathBuf::from("/b")],
            "empty entries are ignored"
        );
    }

    #[test]
    fn merges_explicit_system_and_bundled_dirs_in_order() {
        let manifest = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
        let temp = std::env::temp_dir();
        let missing = manifest.join("fonts-does-not-exist");
        let explicit = format!("{}:{}", manifest.display(), missing.display());
        let legacy = missing.display().to_string();
        let dirs = font_dirs_from(Some(&explicit), Some(&legacy), Some(temp.to_str().unwrap()), &[
            manifest.clone(),
            missing.clone(),
        ]);
        assert_eq!(
            dirs,
            vec![manifest, temp],
            "explicit dirs first, system next, bundled last; duplicates and missing dirs are dropped"
        );
    }

    #[test]
    fn accepts_legacy_font_dir_single_directory() {
        let manifest = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
        let dirs = font_dirs_from(None, Some(manifest.to_str().unwrap()), None, &[]);
        assert_eq!(dirs, vec![manifest], "FONT_DIR 旧变量按单目录继续生效");
    }

    #[test]
    fn missing_dirs_are_filtered_out() {
        let manifest = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
        let missing = manifest.join("fonts-does-not-exist");
        let value = missing.to_str().unwrap().to_string();
        let dirs = font_dirs_from(
            Some(&value),
            None,
            Some(&value),
            std::slice::from_ref(&missing),
        );
        assert!(dirs.is_empty());
    }

    #[test]
    fn converts_docx_fixture() {
        let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/minimal.docx");
        let bytes = std::fs::read(&path).expect("fixture");
        let out = convert_bytes(&bytes, "minimal.docx", None).expect("convert");
        assert_eq!(out.mime, "application/pdf");
        assert!(out.bytes.starts_with(b"%PDF"));
    }
}
