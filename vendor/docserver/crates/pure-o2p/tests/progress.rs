use pure_o2p::{convert, Format, Options, Progress, Request};
use std::sync::{Arc, Mutex};

#[test]
fn reports_monotonic_progress_for_docx() {
    let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../tests/documents/校园网注意事项.docx");
    // 精简的 vendored/打包源码树不带文档 fixture，跳过即可。
    let Ok(bytes) = std::fs::read(path) else {
        return;
    };
    let seen = Arc::new(Mutex::new(Vec::<(String, f32)>::new()));
    let sink = seen.clone();
    let options = Options {
        progress: Some(Progress::new(move |stage, fraction| {
            sink.lock().unwrap().push((stage.to_string(), fraction));
        })),
        ..Options::default()
    };
    let request = Request {
        input: Box::new(std::io::Cursor::new(bytes)),
        format: Format::Docx,
        options,
    };
    convert(request).unwrap();

    let events = seen.lock().unwrap().clone();
    assert!(
        events.len() >= 3,
        "expected several progress events, got {events:?}"
    );
    let mut last = 0.0f32;
    for (stage, fraction) in &events {
        assert!(
            *fraction >= last - 1e-6,
            "progress went backwards at {stage}: {events:?}"
        );
        last = *fraction;
    }
    assert!(
        (events.last().unwrap().1 - 1.0).abs() < 1e-6,
        "progress must finish at 1.0: {events:?}"
    );
    assert!(
        events
            .iter()
            .any(|(stage, fraction)| stage == "layout" && *fraction > 0.2),
        "layout stage must report during pagination: {events:?}"
    );
}

#[test]
fn reports_progress_for_xlsx() {
    let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../tests/documents/市平台2021-07-08告警处理结果.xlsx");
    // 精简的 vendored/打包源码树不带文档 fixture，跳过即可。
    let Ok(bytes) = std::fs::read(path) else {
        return;
    };
    let seen = Arc::new(Mutex::new(Vec::<(String, f32)>::new()));
    let sink = seen.clone();
    let options = Options {
        progress: Some(Progress::new(move |stage, fraction| {
            sink.lock().unwrap().push((stage.to_string(), fraction));
        })),
        ..Options::default()
    };
    let request = Request {
        input: Box::new(std::io::Cursor::new(bytes)),
        format: Format::Xlsx,
        options,
    };
    convert(request).unwrap();
    let events = seen.lock().unwrap().clone();
    assert!(!events.is_empty(), "xlsx must report progress");
    assert!((events.last().unwrap().1 - 1.0).abs() < 1e-6);
}
