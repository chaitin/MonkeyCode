use office_preview_server::server::{build_router, AppState};
use std::sync::Arc;
use std::time::Duration;

#[tokio::test]
async fn docx_becomes_pdf() {
    let state = Arc::new(AppState::new("t".into()));
    let app = build_router(state.clone());
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });

    let bytes = std::fs::read(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/tests/fixtures/minimal.docx"
    ))
    .unwrap();
    let client = reqwest::Client::new();
    let res = client
        .post(format!("http://{addr}/p/e2eid123?t=t"))
        .header("x-filename", "minimal.docx")
        .body(bytes)
        .send()
        .await
        .unwrap();
    assert_eq!(res.status(), 202);

    for _ in 0..300 {
        let res = client
            .get(format!("http://{addr}/p/e2eid123/doc?t=t"))
            .send()
            .await
            .unwrap();
        if res.status() == 200 {
            assert_eq!(res.headers()["content-type"], "application/pdf");
            assert!(res.bytes().await.unwrap().starts_with(b"%PDF"));
            return;
        }
        tokio::time::sleep(Duration::from_millis(500)).await;
    }
    panic!("conversion did not finish in time");
}
