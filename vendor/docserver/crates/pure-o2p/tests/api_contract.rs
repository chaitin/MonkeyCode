use pure_o2p::diagnostics::{Severity, Warning, WarningKind, WarningLocation};
use pure_o2p::{convert, Format, Options, Request};
use std::io::Cursor;

#[test]
fn rejects_unknown_format_before_parsing() {
    let request = Request {
        input: Box::new(Cursor::new(Vec::<u8>::new())),
        format: Format::Unknown("bad".into()),
        options: Options::default(),
    };
    let error = convert(request).unwrap_err();
    assert!(error.to_string().contains("unsupported format"));
}

#[test]
fn capability_report_describes_every_known_format() {
    let report = Format::capability_report();
    for format in ["docx", "pptx", "xlsx", "odt", "odp", "ods"] {
        assert!(
            report.contains(&format!("\"format\":\"{format}\"")),
            "missing {format}: {report}"
        );
    }
    assert!(report.contains("\"supported\":true"), "report: {report}");
    assert!(report.contains("\"outputs\":[\"pdf\"]"), "report: {report}");
    assert!(
        report.contains("\"outputs\":[\"html\"]"),
        "report: {report}"
    );
    assert!(report.contains("\"limitations\":["), "report: {report}");
    assert!(
        report.contains("\"outputs\":[\"pdf\",\"html\"]"),
        "report: {report}"
    );
    assert!(
        report.starts_with('{') && report.ends_with('}'),
        "report: {report}"
    );
}

#[test]
fn unknown_format_is_reported_unsupported() {
    let capability = Format::Unknown("mystery".into()).capability();
    assert!(!capability.supported);
    assert!(capability.outputs.is_empty());
    assert!(!capability.limitations.is_empty());
}

#[test]
fn warning_kind_is_inferred_and_literals_still_compile() {
    let literal = Warning {
        severity: Severity::Warning,
        message: "unsupported image format image/png".into(),
        location: Some(WarningLocation {
            part: Some("word/media".into()),
            line: None,
            column: None,
        }),
    };
    assert_eq!(literal.kind(), WarningKind::ImageFormat);

    let built = Warning::new(Severity::Warning, "deleted revision is hidden", None);
    assert_eq!(built.kind(), WarningKind::Revision);
    assert_eq!(WarningKind::FontFallback.as_str(), "font_fallback");
}
