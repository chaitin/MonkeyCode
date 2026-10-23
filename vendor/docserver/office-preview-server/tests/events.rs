use office_preview_server::server::{build_router, AppState};
use office_preview_server::session::Phase;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

#[tokio::test]
async fn events_reports_ready() {
    let state = Arc::new(AppState::new("t".into()));
    let app = build_router(state.clone());
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });

    // 直接构造一个 ready 会话
    let session = state.sessions.ensure("readyid1");
    {
        let mut s = session.lock().unwrap();
        s.mime = Some("application/pdf".into());
        s.font_warnings = vec!["requested font family missing; using registered fallback fonts".into()];
        s.doc_path = Some(std::path::PathBuf::from("/dev/null"));
        s.set_phase(office_preview_server::session::Phase::Ready);
    }

    let res = reqwest::get(format!("http://{addr}/p/readyid1/events?t=t"))
        .await
        .unwrap();
    assert_eq!(res.status(), 200);
    let text = res.text().await.unwrap();
    assert!(text.contains("ready"));
    assert!(text.contains("application/pdf"));
    assert!(text.contains("\"fontWarnings\":[\"requested font family missing; using registered fallback fonts\"]"));
}

#[tokio::test]
async fn events_reports_upload_progress() {
    let state = Arc::new(AppState::new("t".into()));
    let app = build_router(state.clone());
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });

    let session = state.sessions.ensure("progressid1");
    {
        let mut s = session.lock().unwrap();
        s.set_phase(Phase::Uploading);
        s.received = 50;
        s.total = Some(100);
    }
    // 稍后转 ready，SSE 结束，便于一次性读完整段事件
    let later = session.clone();
    tokio::spawn(async move {
        tokio::time::sleep(Duration::from_millis(300)).await;
        let mut s = later.lock().unwrap();
        s.mime = Some("application/pdf".into());
        s.doc_path = Some(PathBuf::from("/dev/null"));
        s.set_phase(Phase::Ready);
    });

    let text = reqwest::get(format!("http://{addr}/p/progressid1/events?t=t"))
        .await
        .unwrap()
        .text()
        .await
        .unwrap();
    assert!(text.contains("event: progress"), "unexpected SSE body: {text}");
    assert!(text.contains("\"received\":50"));
    assert!(text.contains("\"total\":100"));
}

#[tokio::test]
async fn events_reports_parsing_progress() {
    let state = Arc::new(AppState::new("t".into()));
    let app = build_router(state.clone());
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });

    let session = state.sessions.ensure("parseprog1");
    {
        let mut s = session.lock().unwrap();
        s.set_phase(Phase::Parsing);
        s.progress = 42;
        s.progress_stage = Some("layout".into());
        s.total = Some(2048);
    }
    let later = session.clone();
    tokio::spawn(async move {
        tokio::time::sleep(Duration::from_millis(300)).await;
        let mut s = later.lock().unwrap();
        s.mime = Some("application/pdf".into());
        s.doc_path = Some(PathBuf::from("/dev/null"));
        s.set_phase(Phase::Ready);
    });

    let text = reqwest::get(format!("http://{addr}/p/parseprog1/events?t=t"))
        .await
        .unwrap()
        .text()
        .await
        .unwrap();
    assert!(text.contains("\"phase\":\"parsing\""), "unexpected SSE body: {text}");
    assert!(text.contains("\"percent\":42"));
    assert!(text.contains("\"stage\":\"layout\""));
    assert!(text.contains("\"total\":2048"));
}

#[tokio::test]
async fn events_times_out_when_not_ready() {
    let mut app_state = AppState::new("t".into());
    app_state.sse_timeout = std::time::Duration::from_millis(250);
    let state = Arc::new(app_state);
    let app = build_router(state.clone());
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });

    // Pending 会话永远不会进入 ready
    state.sessions.ensure("timeoutid1");

    let res = reqwest::get(format!("http://{addr}/p/timeoutid1/events?t=t"))
        .await
        .unwrap();
    assert_eq!(res.status(), 200);
    let text = res.text().await.unwrap();
    assert!(text.contains("timeout"), "unexpected SSE body: {text}");
}
