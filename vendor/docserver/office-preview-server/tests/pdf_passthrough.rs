use office_preview_server::server::{build_router, AppState};
use std::sync::Arc;
use std::time::Duration;

// PDF 不走 pure-o2p：上传的字节应原样作为 doc 产物返回，mime 为 application/pdf。
#[tokio::test]
async fn pdf_is_served_verbatim() {
    let state = Arc::new(AppState::new("t".into()));
    let app = build_router(state.clone());
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });

    let body = b"%PDF-1.4\n% office preview pdf passthrough test\n".to_vec();
    let client = reqwest::Client::new();
    let res = client
        .post(format!("http://{addr}/p/pdfid12345?t=t"))
        .header("x-filename", "sample.pdf")
        .body(body.clone())
        .send()
        .await
        .unwrap();
    assert_eq!(res.status(), 202);

    for _ in 0..100 {
        let d = client
            .get(format!("http://{addr}/p/pdfid12345/doc?t=t"))
            .send()
            .await
            .unwrap();
        if d.status() == 200 {
            assert_eq!(d.headers()["content-type"], "application/pdf");
            assert_eq!(d.bytes().await.unwrap().to_vec(), body);
            return;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    panic!("pdf passthrough did not become ready");
}
