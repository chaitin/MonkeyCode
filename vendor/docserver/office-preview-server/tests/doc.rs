use office_preview_server::server::{build_router, AppState};
use office_preview_server::session::Phase;
use std::sync::Arc;

async fn spawn_ready(state: Arc<AppState>, id: &str, body: &[u8], path: std::path::PathBuf) -> String {
    std::fs::write(&path, body).unwrap();
    let session = state.sessions.ensure(id);
    {
        let mut s = session.lock().unwrap();
        s.mime = Some("application/pdf".into());
        s.doc_path = Some(path);
        s.set_phase(Phase::Ready);
    }
    let app = build_router(state);
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    format!("http://{addr}")
}

#[tokio::test]
async fn serves_pdf_bytes_with_mime() {
    let state = Arc::new(AppState::new("t".into()));
    let path = std::env::temp_dir().join("op-doc-test.bin");
    let base = spawn_ready(state, "docidid1", b"%PDF-1.4 test", path).await;
    let res = reqwest::get(format!("{base}/p/docidid1/doc?t=t")).await.unwrap();
    assert_eq!(res.status(), 200);
    assert_eq!(res.headers()["content-type"], "application/pdf");
    assert_eq!(res.headers()["referrer-policy"], "no-referrer");
    assert_eq!(res.bytes().await.unwrap().as_ref(), b"%PDF-1.4 test".as_slice());
}

#[tokio::test]
async fn range_request_returns_partial_content() {
    let state = Arc::new(AppState::new("t".into()));
    let path = std::env::temp_dir().join("op-doc-range.bin");
    let body = b"%PDF-1.4 test".as_slice();
    let base = spawn_ready(state, "rangeid1", body, path).await;
    let res = reqwest::Client::new()
        .get(format!("{base}/p/rangeid1/doc?t=t"))
        .header("range", "bytes=5-9")
        .send()
        .await
        .unwrap();
    assert_eq!(res.status(), 206);
    assert_eq!(res.headers()["content-range"], "bytes 5-9/13");
    assert_eq!(res.headers()["accept-ranges"], "bytes");
    assert_eq!(res.headers()["content-length"], "5");
    assert_eq!(res.bytes().await.unwrap().as_ref(), &body[5..=9]);
}

#[tokio::test]
async fn unsatisfiable_range_returns_416() {
    let state = Arc::new(AppState::new("t".into()));
    let path = std::env::temp_dir().join("op-doc-range416.bin");
    let base = spawn_ready(state, "range416", b"%PDF-1.4 test", path).await;
    let res = reqwest::Client::new()
        .get(format!("{base}/p/range416/doc?t=t"))
        .header("range", "bytes=100-200")
        .send()
        .await
        .unwrap();
    assert_eq!(res.status(), 416);
    assert_eq!(res.headers()["content-range"], "bytes */13");
}
