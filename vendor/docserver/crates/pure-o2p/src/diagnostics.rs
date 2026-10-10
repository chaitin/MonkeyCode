use crate::Format;

/// Diagnostic severity for non-fatal conversion issues.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Severity {
    Info,
    Warning,
}

/// Optional source location associated with a warning.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WarningLocation {
    pub part: Option<String>,
    pub line: Option<usize>,
    pub column: Option<usize>,
}

impl WarningLocation {
    /// 构造一个位置信息；等价于结构体字面量，便于调用方逐步迁移。
    pub fn new(part: Option<String>, line: Option<usize>, column: Option<usize>) -> Self {
        Self { part, line, column }
    }
}

/// 非致命诊断的分类。
///
/// 该枚举**不会**成为 [`Warning`] 的字段：`Warning::kind()` 依据 `message`
/// 关键字推断分类。这样既提供结构化能力，又保持既有
/// `Warning { severity, message, location }` 结构体字面量继续编译，
/// 对下游零破坏。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
#[non_exhaustive]
pub enum WarningKind {
    /// 字体缺失或字形回退。
    FontFallback,
    /// 文档结构或特性不受支持而被忽略。
    UnsupportedFeature,
    /// 部件内容畸形，无法按预期解析。
    MalformedPart,
    /// 图片格式或图片对象不受支持。
    ImageFormat,
    /// 域字段缺少计算结果，退回到缓存值或占位文本。
    FieldFallback,
    /// 修订内容被隐藏或降级处理。
    Revision,
    /// 未归类的其它告警。
    Other,
}

impl WarningKind {
    /// 稳定的字符串标识，可用于日志或序列化。
    pub fn as_str(self) -> &'static str {
        match self {
            Self::FontFallback => "font_fallback",
            Self::UnsupportedFeature => "unsupported_feature",
            Self::MalformedPart => "malformed_part",
            Self::ImageFormat => "image_format",
            Self::FieldFallback => "field_fallback",
            Self::Revision => "revision",
            Self::Other => "other",
        }
    }
}

impl std::fmt::Display for WarningKind {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(self.as_str())
    }
}

/// A non-fatal conversion diagnostic.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Warning {
    pub severity: Severity,
    pub message: String,
    pub location: Option<WarningLocation>,
}

impl Warning {
    /// 构造一条诊断，等价于结构体字面量，便于调用方逐步迁移。
    pub fn new(
        severity: Severity,
        message: impl Into<String>,
        location: Option<WarningLocation>,
    ) -> Self {
        Self {
            severity,
            message: message.into(),
            location,
        }
    }

    /// 依据消息关键字推断诊断分类。
    ///
    /// 由于 `Warning` 未新增字段，分类只能从既有的 `message` 文本推断。
    /// 判断顺序刻意把“图片/域”放在“不受支持”之前，避免
    /// `unsupported image format`、`unsupported field` 被误归为
    /// [`WarningKind::UnsupportedFeature`]。
    pub fn kind(&self) -> WarningKind {
        let message = self.message.as_str();
        let lower = message.to_ascii_lowercase();
        // 英文走小写匹配，中文直接匹配原文。
        let matches =
            |english: &str, chinese: &str| lower.contains(english) || message.contains(chinese);
        if matches("image", "图片") || matches("media", "媒体") {
            WarningKind::ImageFormat
        } else if matches("field", "域") {
            WarningKind::FieldFallback
        } else if matches("revision", "修订") {
            WarningKind::Revision
        } else if matches("font", "字体") || matches("glyph", "字形") {
            WarningKind::FontFallback
        } else if lower.contains("malformed")
            || lower.contains("invalid")
            || message.contains("畸形")
        {
            WarningKind::MalformedPart
        } else if matches("unsupported", "不支持") || matches("omitted", "忽略") {
            WarningKind::UnsupportedFeature
        } else {
            WarningKind::Other
        }
    }
}

/// Errors returned by the conversion dispatcher and adapters.
#[derive(Debug)]
pub enum ConvertError {
    UnsupportedFormat { format: Format },
    Io(std::io::Error),
    InvalidInput(String),
    Conversion(String),
}

impl ConvertError {
    pub(crate) fn unsupported(format: Format) -> Self {
        Self::UnsupportedFormat { format }
    }
}

impl std::fmt::Display for ConvertError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::UnsupportedFormat { format } => write!(formatter, "unsupported format: {format}"),
            Self::Io(error) => write!(formatter, "I/O error: {error}"),
            Self::InvalidInput(message) => write!(formatter, "invalid input: {message}"),
            Self::Conversion(message) => write!(formatter, "conversion error: {message}"),
        }
    }
}

impl std::error::Error for ConvertError {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        match self {
            Self::Io(error) => Some(error),
            _ => None,
        }
    }
}

impl From<std::io::Error> for ConvertError {
    fn from(error: std::io::Error) -> Self {
        Self::Io(error)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn kind_is_inferred_from_message() {
        let cases = [
            (
                "unsupported image format image/png",
                WarningKind::ImageFormat,
            ),
            (
                "unsupported field is rendered from cached result: PAGE",
                WarningKind::FieldFallback,
            ),
            (
                "deleted revision is hidden by default",
                WarningKind::Revision,
            ),
            (
                "no registered font covers the run",
                WarningKind::FontFallback,
            ),
            (
                "unsupported DOCX structure is omitted: sdt",
                WarningKind::UnsupportedFeature,
            ),
            (
                "invalid relationships part name",
                WarningKind::MalformedPart,
            ),
            (
                "comments are rendered in the notes area",
                WarningKind::Other,
            ),
        ];
        for (message, expected) in cases {
            let warning = Warning::new(Severity::Warning, message, None);
            assert_eq!(warning.kind(), expected, "message: {message}");
        }
    }

    #[test]
    fn struct_literal_still_constructs_a_warning() {
        let warning = Warning {
            severity: Severity::Info,
            message: "kept for backward compatibility".into(),
            location: Some(WarningLocation {
                part: Some("word/document.xml".into()),
                line: None,
                column: None,
            }),
        };
        assert_eq!(warning.kind(), WarningKind::Other);
    }
}
