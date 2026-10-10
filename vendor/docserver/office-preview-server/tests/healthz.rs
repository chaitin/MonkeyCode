use office_preview_server::server::{build_router, AppState};
use std::sync::Arc;

async fn spawn(state: Arc<AppState>) -> String {
    let app = build_router(state);
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    format!("http://{addr}")
}

#[tokio::test]
async fn healthz_ok_with_token() {
    let state = Arc::new(AppState::new("secret".into()));
    let base = spawn(state).await;
    let res = reqwest::get(format!("{base}/healthz?t=secret")).await.unwrap();
    assert_eq!(res.status(), 200);
}

#[tokio::test]
async fn healthz_rejects_bad_token() {
    let state = Arc::new(AppState::new("secret".into()));
    let base = spawn(state).await;
    let res = reqwest::get(format!("{base}/healthz?t=wrong")).await.unwrap();
    assert_eq!(res.status(), 403);
}
