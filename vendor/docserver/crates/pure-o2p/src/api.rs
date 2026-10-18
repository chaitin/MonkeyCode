use crate::diagnostics::{ConvertError, Warning};
use std::io::Read;
use std::path::PathBuf;

/// Office and OpenDocument input formats understood by the public API.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Format {
    Docx,
    Pptx,
    Xlsx,
    Odt,
    Odp,
    Ods,
    /// A caller-provided or unrecognized format identifier.
    Unknown(String),
}

impl Format {
    /// All document formats understood by the standalone CLI.
    pub const ALL: [Self; 6] = [
        Self::Docx,
        Self::Pptx,
        Self::Xlsx,
        Self::Odt,
        Self::Odp,
        Self::Ods,
    ];

    /// Detect a format from a filename extension, without a leading dot.
    pub fn from_extension(extension: &str) -> Option<Self> {
        match extension
            .trim_start_matches('.')
            .to_ascii_lowercase()
            .as_str()
        {
            "docx" => Some(Self::Docx),
            "pptx" => Some(Self::Pptx),
            "xlsx" => Some(Self::Xlsx),
            "odt" => Some(Self::Odt),
            "odp" => Some(Self::Odp),
            "ods" => Some(Self::Ods),
            _ => None,
        }
    }

    /// 返回该格式的真实能力描述（输出类型、是否支持、已知限制）。
    ///
    /// 未知格式一律报告为不受支持，而不是让调用方自行猜测。
    pub fn capability(&self) -> Capability {
        match self {
            Self::Docx => Capability {
                format: self.clone(),
                supported: true,
                outputs: &["pdf"],
                limitations: &[
                    "smartart and charts are not rendered",
                    "embedded OLE objects and macros are not rendered",
                    "only the main document story is converted",
                ],
            },
            Self::Pptx => Capability {
                format: self.clone(),
                supported: true,
                outputs: &["pdf"],
                limitations: &[
                    "slide animations and transitions are ignored",
                    "embedded OLE objects and macros are not rendered",
                    "3d and advanced shape effects are simplified",
                ],
            },
            Self::Xlsx => Capability {
                format: self.clone(),
                supported: true,
                outputs: &["html"],
                limitations: &[
                    "formulas are shown from their cached values",
                    "charts and pivot tables are not rendered",
                    "only one sheet is exported unless a selector is provided",
                ],
            },
            Self::Odt => Capability {
                format: self.clone(),
                supported: true,
                outputs: &["pdf"],
                limitations: &[
                    "frames and embedded objects are simplified",
                    "only the main text body is converted",
                ],
            },
            Self::Odp => Capability {
                format: self.clone(),
                supported: true,
                outputs: &["pdf"],
                limitations: &[
                    "slide transitions and animations are ignored",
                    "embedded objects are not rendered",
                ],
            },
            Self::Ods => Capability {
                format: self.clone(),
                supported: true,
                outputs: &["html"],
                limitations: &[
                    "formulas are shown from their cached values",
                    "charts and pivot tables are not rendered",
                ],
            },
            Self::Unknown(_) => Capability {
                format: self.clone(),
                supported: false,
                outputs: &[],
                limitations: &["unrecognized format identifier"],
            },
        }
    }

    /// Return the stable capability report consumed by the CLI and UI layers.
    ///
    /// 结构（JSON 字符串）：
    /// `{"capabilities":[{"format","supported","outputs":[...],"limitations":[...]}],"outputs":["pdf","html"]}`
    pub fn capability_report() -> String {
        let entries = Self::ALL
            .iter()
            .map(|format| {
                let capability = format.capability();
                let outputs = join_json_strings(capability.outputs);
                let limitations = join_json_strings(capability.limitations);
                format!(
                    "{{\"format\":\"{}\",\"supported\":{},\"outputs\":[{}],\"limitations\":[{}]}}",
                    json_escape(&format.to_string()),
                    capability.supported,
                    outputs,
                    limitations,
                )
            })
            .collect::<Vec<_>>()
            .join(",");
        format!("{{\"capabilities\":[{entries}],\"outputs\":[\"pdf\",\"html\"]}}")
    }
}

/// 单个格式的能力描述。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Capability {
    /// 被描述的格式。
    pub format: Format,
    /// 当前实现是否支持该格式。
    pub supported: bool,
    /// 可用的输出类型（如 `pdf`、`html`）。
    pub outputs: &'static [&'static str],
    /// 已知限制列表。
    pub limitations: &'static [&'static str],
}

fn join_json_strings(values: &[&str]) -> String {
    values
        .iter()
        .map(|value| format!("\"{}\"", json_escape(value)))
        .collect::<Vec<_>>()
        .join(",")
}

/// 最小化 JSON 字符串转义，避免能力报告出现非法 JSON。
fn json_escape(value: &str) -> String {
    let mut escaped = String::with_capacity(value.len());
    for character in value.chars() {
        match character {
            '"' => escaped.push_str("\\\""),
            '\\' => escaped.push_str("\\\\"),
            '\n' => escaped.push_str("\\n"),
            '\r' => escaped.push_str("\\r"),
            '\t' => escaped.push_str("\\t"),
            control if (control as u32) < 0x20 => {
                escaped.push_str(&format!("\\u{:04x}", control as u32))
            }
            other => escaped.push(other),
        }
    }
    escaped
}

impl std::fmt::Display for Format {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Docx => formatter.write_str("docx"),
            Self::Pptx => formatter.write_str("pptx"),
            Self::Xlsx => formatter.write_str("xlsx"),
            Self::Odt => formatter.write_str("odt"),
            Self::Odp => formatter.write_str("odp"),
            Self::Ods => formatter.write_str("ods"),
            Self::Unknown(name) => formatter.write_str(name),
        }
    }
}

/// A conversion request containing an owned input stream and conversion policy.
pub struct Request {
    pub input: Box<dyn Read + Send>,
    pub format: Format,
    pub options: Options,
}

/// 转换进度回调：阶段名（稳定英文标识，如 `layout`/`render`）+ 完成比例 `0.0..=1.0`。
#[derive(Clone)]
pub struct Progress(std::sync::Arc<dyn Fn(&'static str, f32) + Send + Sync>);

impl Progress {
    pub fn new(callback: impl Fn(&'static str, f32) + Send + Sync + 'static) -> Self {
        Self(std::sync::Arc::new(callback))
    }

    /// 报告一次进度；比例会被夹到 `0.0..=1.0`。
    pub fn report(&self, stage: &'static str, fraction: f32) {
        (self.0)(stage, fraction.clamp(0.0, 1.0));
    }
}

impl std::fmt::Debug for Progress {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str("Progress(..)")
    }
}

/// Options shared by all format adapters.
#[derive(Debug, Clone, Default)]
pub struct Options {
    /// Treat recoverable diagnostics as conversion errors when enabled.
    pub strict: bool,
    /// Optional directory containing additional fonts for a caller-managed font database.
    pub font_path: Option<PathBuf>,
    /// Ordered additional font directories. Later entries only act as fallback;
    /// pass [`system_font_dirs`] to make platform system fonts available.
    pub font_dirs: Vec<PathBuf>,
    /// Optional workbook sheet selector.
    pub sheet: Option<String>,
    /// Maximum accepted input size in bytes.
    pub max_input_bytes: Option<usize>,
    /// Maximum emitted output size in bytes.
    pub max_output_bytes: Option<usize>,
    /// Font substitution mapping consulted when a requested family is not found
    /// among the discovered fonts.
    pub substitution: Option<std::sync::Arc<font_substitution::FontSubstitutionProvider>>,
    /// 转换过程中的进度回调（解析/排版/生成 PDF）；不设置则不回报。
    pub progress: Option<Progress>,
}

/// Conversion output and diagnostics.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Output {
    pub bytes: Vec<u8>,
    pub content_type: String,
    pub warnings: Vec<Warning>,
}

/// The result type returned by the conversion API.
pub type Result<T = Output> = std::result::Result<T, ConvertError>;

/// Platform system font directories in preference order. Linux and other
/// Unix systems, macOS, Windows and OpenHarmony each yield their own roots;
/// paths that do not exist are kept and left for the caller to filter, so
/// callers can log or decide what to do with missing roots.
pub fn system_font_dirs() -> Vec<PathBuf> {
    let mut dirs = Vec::new();
    #[cfg(target_os = "macos")]
    {
        dirs.push(PathBuf::from("/System/Library/Fonts"));
        dirs.push(PathBuf::from("/Library/Fonts"));
        if let Some(home) = std::env::var_os("HOME") {
            dirs.push(PathBuf::from(home).join("Library/Fonts"));
        }
    }
    #[cfg(target_os = "windows")]
    {
        if let Some(windir) = std::env::var_os("WINDIR") {
            dirs.push(PathBuf::from(windir).join("Fonts"));
        }
        if let Some(local) = std::env::var_os("LOCALAPPDATA") {
            dirs.push(PathBuf::from(local).join("Microsoft").join("Windows").join("Fonts"));
        }
    }
    // OpenHarmony/HarmonyOS：rustc 的 aarch64-unknown-linux-ohos 目标里
    // target_os 是 "linux"、target_env 是 "ohos"，所以只能用 target_env 区分。
    // 系统字体在 /system/fonts（HarmonyOS_Sans_SC.ttf、NotoSansCJK-Regular.ttc 等），
    // 上面的 Unix 目录在鸿蒙上都不存在 —— 不特判的话文档文字会全部渲染成方块。
    #[cfg(target_env = "ohos")]
    {
        dirs.push(PathBuf::from("/system/fonts"));
    }
    #[cfg(all(unix, not(target_os = "macos"), not(target_env = "ohos")))]
    {
        dirs.push(PathBuf::from("/usr/share/fonts"));
        dirs.push(PathBuf::from("/usr/local/share/fonts"));
        if let Some(home) = std::env::var_os("HOME") {
            dirs.push(PathBuf::from(&home).join(".local/share/fonts"));
            dirs.push(PathBuf::from(home).join(".fonts"));
        }
    }
    dirs
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn system_font_dirs_are_platform_specific() {
        let dirs = system_font_dirs();
        assert!(!dirs.is_empty(), "each supported platform has at least one root");
        #[cfg(target_os = "macos")]
        assert!(dirs.contains(&PathBuf::from("/System/Library/Fonts")));
        #[cfg(target_os = "windows")]
        {
            let windir = std::env::var_os("WINDIR").map(PathBuf::from);
            if let Some(windir) = windir {
                assert!(dirs.contains(&windir.join("Fonts")));
            }
        }
        #[cfg(target_env = "ohos")]
        {
            assert_eq!(dirs[0], PathBuf::from("/system/fonts"));
        }
        #[cfg(all(unix, not(target_os = "macos"), not(target_env = "ohos")))]
        {
            assert_eq!(dirs[0], PathBuf::from("/usr/share/fonts"));
            assert_eq!(dirs[1], PathBuf::from("/usr/local/share/fonts"));
        }
    }
}
