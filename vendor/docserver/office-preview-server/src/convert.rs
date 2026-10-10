use std::io::Cursor;

pub struct Converted {
    pub bytes: Vec<u8>,
    pub mime: String,
}

pub fn convert_bytes(
    bytes: &[u8],
    filename: &str,
    progress: Option<pure_o2p::Progress>,
) -> Result<Converted, String> {
    let ext = std::path::Path::new(filename)
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_ascii_lowercase())
        .unwrap_or_default();
    let format = pure_o2p::Format::from_extension(&ext)
        .ok_or_else(|| format!("unsupported extension .{ext}"))?;
    let font_path = std::env::var("FONT_DIR")
        .map(std::path::PathBuf::from)
        .unwrap_or_else(|_| default_font_dir());
    let substitution = build_substitution(&font_path);
    let output = pure_o2p::convert(pure_o2p::Request {
        input: Box::new(Cursor::new(bytes.to_vec())),
        format,
        options: pure_o2p::Options {
            font_path: Some(font_path),
            substitution: Some(substitution),
            progress,
            ..pure_o2p::Options::default()
        },
    })
    .map_err(|e| format!("convert failed: {e}"))?;
    Ok(Converted {
        bytes: output.bytes,
        mime: output.content_type,
    })
}

fn default_font_dir() -> std::path::PathBuf {
    // 平台系统字体目录；不抓取远程字体（DISABLE_REMOTE_FONTS 语义）。
    if cfg!(target_os = "macos") {
        std::path::PathBuf::from("/System/Library/Fonts")
    } else if cfg!(target_os = "windows") {
        std::env::var_os("WINDIR")
            .map(|w| std::path::PathBuf::from(w).join("Fonts"))
            .unwrap_or_else(|| std::path::PathBuf::from("C:/Windows/Fonts"))
    } else {
        std::path::PathBuf::from("/usr/share/fonts")
    }
}

fn build_substitution(
    font_dir: &std::path::Path,
) -> std::sync::Arc<font_substitution::FontSubstitutionProvider> {
    let mut provider =
        font_substitution::FontSubstitutionProvider::from_env_or_default().unwrap_or_default();
    provider.add_search_dir(font_dir.to_path_buf());
    std::sync::Arc::new(provider)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn converts_docx_fixture() {
        let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("tests/fixtures/minimal.docx");
        let bytes = std::fs::read(&path).expect("fixture");
        let out = convert_bytes(&bytes, "minimal.docx", None).expect("convert");
        assert_eq!(out.mime, "application/pdf");
        assert!(out.bytes.starts_with(b"%PDF"));
    }
}
