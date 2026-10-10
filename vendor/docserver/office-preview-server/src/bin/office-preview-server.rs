use office_preview_server::server::{build_router, AppState};
use std::sync::Arc;

#[tokio::main]
async fn main() {
    tracing_subscriber::fmt()
        .with_env_filter(std::env::var("RUST_LOG").unwrap_or_else(|_| "info".into()))
        .init();
    let token = std::env::args()
        .nth(1)
        .or_else(|| std::env::var("PREVIEW_TOKEN").ok())
        .expect("token required");
    let port: u16 = std::env::var("PREVIEW_PORT")
        .ok()
        .and_then(|v| v.parse().ok())
        .unwrap_or(0);
    let state = Arc::new(AppState::new(token));
    let listener = tokio::net::TcpListener::bind(("127.0.0.1", port))
        .await
        .unwrap();
    let addr = listener.local_addr().unwrap();
    println!("{{\"event\":\"ready\",\"port\":{}}}", addr.port());

    // 后台预热字体目录清单与元数据，让首个预览请求不用等首次扫描；
    // 预热忽略错误，失败不影响启动。
    let warm_dirs = office_preview_server::convert::font_dirs();
    std::thread::spawn(move || pure_o2p::prewarm_font_dirs(&warm_dirs));

    let sweep_state = state.clone();
    tokio::spawn(async move {
        let mut tick = tokio::time::interval(std::time::Duration::from_secs(60));
        loop {
            tick.tick().await;
            sweep_state.sessions.sweep(std::time::Instant::now());
        }
    });

    axum::serve(listener, build_router(state)).await.unwrap();
}
