use office_preview_server::server::{build_router, AppState};
use office_preview_server::session::Phase;
use std::sync::Arc;
use std::time::{Duration, Instant};

async fn spawn(state: Arc<AppState>) -> String {
    let app = build_router(state);
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    format!("http://{addr}")
}

#[tokio::test]
async fn doc_access_refreshes_last_used() {
    let state = Arc::new(AppState::new("t".into()));
    let path = std::env::temp_dir().join("op-ttl-doc.bin");
    std::fs::write(&path, b"%PDF-1.4 test").unwrap();
    let session = state.sessions.ensure("ttldocid12");
    {
        let mut s = session.lock().unwrap();
        s.mime = Some("application/pdf".into());
        s.doc_path = Some(path);
        s.set_phase(Phase::Ready);
        s.last_used = Instant::now() - Duration::from_secs(100);
    }
    let base = spawn(state).await;
    let res = reqwest::get(format!("{base}/p/ttldocid12/doc?t=t")).await.unwrap();
    assert_eq!(res.status(), 200);
    assert!(session.lock().unwrap().last_used.elapsed() < Duration::from_secs(5));
}

#[tokio::test]
async fn page_access_refreshes_last_used() {
    let state = Arc::new(AppState::new("t".into()));
    let session = state.sessions.ensure("ttlpageid1");
    session.lock().unwrap().last_used = Instant::now() - Duration::from_secs(100);
    let base = spawn(state).await;
    let res = reqwest::get(format!("{base}/p/ttlpageid1?t=t")).await.unwrap();
    assert_eq!(res.status(), 200);
    assert!(session.lock().unwrap().last_used.elapsed() < Duration::from_secs(5));
}
