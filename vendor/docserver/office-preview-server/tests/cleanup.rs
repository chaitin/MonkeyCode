use office_preview_server::server::{build_router, AppState};
use std::sync::Arc;

#[tokio::test]
async fn delete_removes_session() {
    let state = Arc::new(AppState::new("t".into()));
    state.sessions.ensure("deleteid1");
    let app = build_router(state.clone());
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    let res = reqwest::Client::new()
        .delete(format!("http://{addr}/p/deleteid1?t=t"))
        .send()
        .await
        .unwrap();
    assert_eq!(res.status(), 200);
    assert!(state.sessions.get("deleteid1").is_none());
}
