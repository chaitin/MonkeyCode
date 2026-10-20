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
async fn page_returns_html_for_unknown_id() {
    let state = Arc::new(AppState::new("t".into()));
    let base = spawn(state).await;
    let res = reqwest::get(format!("{base}/p/unknownid1?t=t")).await.unwrap();
    assert_eq!(res.status(), 200);
    assert_eq!(res.headers()["referrer-policy"], "no-referrer");
    let body = res.text().await.unwrap();
    assert!(body.contains("office-preview"));
    // xlsx 产物靠内联脚本建表，iframe 必须放行脚本，否则只剩空的公式栏
    assert!(body.contains(r#"sandbox="allow-scripts""#));
    assert!(body.contains(r#"src="/preview.js""#));
    assert!(!body.contains("preview-id"), "debug IDs must not overlap sheet tabs");
    // 外壳默认浅色，深色在媒体查询里，跟随应用主题
    assert!(body.contains("background:#fff"));
    assert!(body.contains("@media (prefers-color-scheme: dark)"));
    // PDF 文字要可选择，页面脚本必须构建 pdf.js 文本层
    let js = reqwest::get(format!("{base}/preview.js")).await.unwrap();
    assert_eq!(js.status(), 200);
    let js = js.text().await.unwrap();
    assert!(!js.contains("preview-id"), "preview script must not access a removed debug label");
    assert!(js.contains("pdfjsLib.TextLayer"));
    assert!(js.contains("formatBytes"), "preview must show human-readable sizes");
    // 并发重排会让同一 canvas 上的两次 render 交错，画面上下颠倒；排版必须串行化
    assert!(js.contains("async function layoutPass"), "preview must serialize layout passes");
    // 加载进度条：读取 + 渲染
    assert!(body.contains(r#"id="progress-bar""#));
    assert!(body.contains(r#"id="status-text""#));
    assert!(body.contains("@keyframes office-preview-slide"));
}

#[tokio::test]
async fn page_rejects_bad_id() {
    let state = Arc::new(AppState::new("t".into()));
    let base = spawn(state).await;
    let res = reqwest::get(format!("{base}/p/bad%20id?t=t")).await.unwrap();
    assert_eq!(res.status(), 400);
}

// 老 Chromium 没有 Promise.withResolvers，pdf.js 4.10 一调用就崩；主线程与 worker 都必须先补上
#[tokio::test]
async fn vendor_scripts_polyfill_promise_with_resolvers() {
    let state = Arc::new(AppState::new("t".into()));
    let base = spawn(state).await;
    for path in ["/vendor/pdf.js", "/vendor/pdf.worker.js"] {
        let res = reqwest::get(format!("{base}{path}")).await.unwrap();
        assert_eq!(res.status(), 200);
        let body = res.text().await.unwrap();
        assert!(body.starts_with("if (\"function\" != typeof Promise.withResolvers)"), "{path} must polyfill Promise.withResolvers before pdf.js runs");
    }
}
