use office_preview_server::server::{build_router, AppState};
use office_preview_server::session::Phase;
use std::sync::Arc;

async fn spawn(state: Arc<AppState>) -> String {
    let app = build_router(state.clone());
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    format!("http://{addr}")
}

#[tokio::test]
async fn post_ingests_and_sets_uploading() {
    let state = Arc::new(AppState::new("t".into()));
    let base = spawn(state.clone()).await;
    let client = reqwest::Client::new();
    let res = client
        .post(format!("{base}/p/idididid1?t=t"))
        .header("x-filename", "a.docx")
        .body(vec![0u8; 1024])
        .send()
        .await
        .unwrap();
    assert_eq!(res.status(), 202);
    let s = state.sessions.get("idididid1").unwrap();
    let (phase, received, total) = {
        let s = s.lock().unwrap();
        (s.phase, s.received, s.total)
    };
    assert!(matches!(phase, Phase::Uploading | Phase::Parsing | Phase::Ready | Phase::Error));
    // Content-Length 已知，进度应记满：SSE 据此画读取进度条
    assert_eq!(received, 1024);
    assert_eq!(total, Some(1024));
}

#[tokio::test]
async fn streams_large_body_to_disk() {
    let state = Arc::new(AppState::new("t".into()));
    let base = spawn(state.clone()).await;
    let body = vec![7u8; 8 * 1024 * 1024];
    let res = reqwest::Client::new()
        .post(format!("{base}/p/streamid1?t=t"))
        .header("x-filename", "big.docx")
        .body(body.clone())
        .send()
        .await
        .unwrap();
    assert_eq!(res.status(), 202);
    let s = state.sessions.get("streamid1").unwrap();
    let path = s.lock().unwrap().temp_path.clone().unwrap();
    assert_eq!(std::fs::metadata(path).unwrap().len(), body.len() as u64);
}

#[tokio::test]
async fn rejects_bad_id() {
    let state = Arc::new(AppState::new("t".into()));
    let base = spawn(state).await;
    let res = reqwest::Client::new()
        .post(format!("{base}/p/bad%20id?t=t"))
        .body(vec![0u8; 8])
        .send()
        .await
        .unwrap();
    assert_eq!(res.status(), 400);
}
