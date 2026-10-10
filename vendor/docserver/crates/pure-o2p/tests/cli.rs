use std::fs;
use std::io::Write;
use std::path::PathBuf;
use std::process::{Command, Output, Stdio};
use std::time::{SystemTime, UNIX_EPOCH};

fn binary() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("target")
        .join("debug")
        .join("pure-o2p")
}

fn temp_path(extension: &str) -> PathBuf {
    let nonce = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_nanos();
    std::env::temp_dir().join(format!("pure-o2p-cli-{nonce}.{extension}"))
}

fn run(args: &[&str], input: Option<&[u8]>) -> Output {
    let mut command = Command::new(binary());
    command.args(args);
    if input.is_some() {
        command.stdin(Stdio::piped());
    }
    let mut child = command
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    if let Some(input) = input {
        child.stdin.take().unwrap().write_all(input).unwrap();
    }
    child.wait_with_output().unwrap()
}

#[test]
fn reports_all_six_formats_and_capabilities() {
    let output = run(&["--capabilities"], None);
    assert!(output.status.success());
    let report = String::from_utf8(output.stdout).unwrap();
    for format in ["docx", "pptx", "xlsx", "odt", "odp", "ods"] {
        assert!(report.contains(&format!("\"format\":\"{format}\"")));
    }
    assert!(report.contains("\"outputs\":[\"pdf\"]"));
    assert!(report.contains("\"outputs\":[\"html\"]"));
}

#[test]
fn converts_stdin_to_stdout_without_polluting_binary_output() {
    let output = run(
        &["--format", "odt", "--font-path", ".", "--sheet", "Main"],
        Some(&odt_package()),
    );
    assert!(output.status.success(), "stderr: {:?}", output.stderr);
    assert!(output.stdout.starts_with(b"%PDF-1.7"));
    assert!(!output
        .stdout
        .windows(b"warning:".len())
        .any(|w| w == b"warning:"));
}

#[test]
fn converts_path_input_to_path_output_and_keeps_warnings_on_stderr() {
    let input = temp_path("odt");
    let output_path = temp_path("pdf");
    fs::write(&input, odt_package()).unwrap();
    let result = run(
        &[
            "--input",
            input.to_str().unwrap(),
            "--output",
            output_path.to_str().unwrap(),
        ],
        None,
    );
    assert!(result.status.success(), "stderr: {:?}", result.stderr);
    assert!(result.stdout.is_empty());
    assert!(fs::read(&output_path).unwrap().starts_with(b"%PDF-1.7"));
    let _ = fs::remove_file(input);
    let _ = fs::remove_file(output_path);
}

#[test]
fn returns_nonzero_for_missing_input() {
    let output = run(&["--input", "/definitely/missing.docx"], None);
    assert!(!output.status.success());
    assert!(String::from_utf8_lossy(&output.stderr).contains("error:"));
}

#[test]
fn strict_mode_turns_conversion_warnings_into_failure() {
    let output = run(&["--format", "odp", "--strict"], Some(&odp_package()));
    assert!(!output.status.success());
    assert!(String::from_utf8_lossy(&output.stderr).contains("warning"));
}

fn odt_package() -> Vec<u8> {
    zip_package(&[
        ("mimetype", b"application/vnd.oasis.opendocument.text"),
        (
            "content.xml",
            br#"<office:document-content xmlns:office="urn:o" xmlns:text="urn:t"><office:body><office:text><text:p>Hello</text:p></office:text></office:body></office:document-content>"#,
        ),
        (
            "META-INF/manifest.xml",
            br#"<manifest:manifest xmlns:manifest="urn:m"><manifest:file-entry manifest:full-path="content.xml" manifest:media-type="text/xml"/></manifest:manifest>"#,
        ),
    ])
}

fn odp_package() -> Vec<u8> {
    zip_package(&[
        ("mimetype", b"application/vnd.oasis.opendocument.presentation"),
        (
            "META-INF/manifest.xml",
            br#"<manifest:manifest xmlns:manifest="urn:m"><manifest:file-entry manifest:full-path="content.xml" manifest:media-type="text/xml"/></manifest:manifest>"#,
        ),
        (
            "content.xml",
            br#"<office:document-content xmlns:office="urn:o" xmlns:draw="urn:d" xmlns:text="urn:t"><office:body><office:presentation><draw:page><draw:frame svg:x="1cm" svg:y="2cm" svg:width="3cm" svg:height="1cm"><draw:text-box><text:p>Hello</text:p></draw:text-box></draw:frame></draw:page></office:presentation></office:body></office:document-content>"#,
        ),
    ])
}

fn zip_package(parts: &[(&str, &[u8])]) -> Vec<u8> {
    let mut output = std::io::Cursor::new(Vec::new());
    let mut zip = zip::ZipWriter::new(&mut output);
    for (name, data) in parts {
        zip.start_file(*name, zip::write::SimpleFileOptions::default())
            .unwrap();
        zip.write_all(data).unwrap();
    }
    zip.finish().unwrap();
    output.into_inner()
}
