# Office 文件预览集成 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** desktop 从 runtime 流式取 office 原始字节，流式喂给本地 preview-server，server 边收边转换，页面立即打开并异步展示。

**Architecture:** 新增一个 Rust bin（`crates/office-preview-server`，复用 `pure-o2p`）作为本地 HTTP 服务，由 desktop main 托管；desktop 经新增的 `_monkeyai/workspace/stat` + `/files` 流式取字节，desktop 侧缓存源字节（path+指纹，TTL 10min）；首屏加载预览页并用 SSE 等转换完成。

**Tech Stack:** Rust (axum/tokio/pure-o2p)、Go runtime、TypeScript (Electron main/preload、host-bridge、React web)。

**规格文档：** `docs/superpowers/specs/2026-10-09-office-preview-design.md`

**仓库与工作目录：**
- `monkeyai-desktop`：当前仓库（`/data/dev/projects/ct/inno/monkeyai-desktop`）
- `mso-preview-server`：`/data/dev/projects/ct/inno/mso-preview-server`（Phase A 在此）

**约定：** 两个仓库都已切到分支 `feat/office-preview`。执行 Phase A 时用 `workdir` 指向 mso-preview-server。

---

## File Structure

### mso-preview-server（Phase A）
- `crates/office-preview-server/Cargo.toml` — 新 crate。
- `crates/office-preview-server/src/lib.rs` — 导出 `server` 与 `session`。
- `crates/office-preview-server/src/session.rs` — 会话状态机 + 存储 + TTL。
- `crates/office-preview-server/src/server.rs` — axum 路由与 handler。
- `crates/office-preview-server/src/convert.rs` — 调 `pure-o2p` 的转换封装。
- `crates/office-preview-server/src/bin/office-preview-server.rs` — 入口（参数解析、监听）。
- `crates/office-preview-server/static/preview.html` — 预览页。
- `crates/office-preview-server/static/preview.js` — 页面逻辑（SSE、pdf.js 挂载）。
- `crates/office-preview-server/static/vendor/` — pdf.js 资源。

### monkeyai-desktop（Phase B–E）
- `apps/runtime/internal/workspace/workspace.go` — 新增 `Stat`。
- `apps/runtime/internal/app/workspace.go` — 注册 `_monkeyai/workspace/stat`。
- `apps/runtime/internal/app/methods_table.go` — 方法表。
- `apps/runtime/internal/httpserver/files.go` — office MIME + 上限。
- `packages/protocol/src/methods.ts` — 方法注册。
- `packages/protocol/src/errors.ts` — 错误码。
- `packages/contract/goldens/*` — 契约金标。
- `apps/desktop/src/main/office-preview-server.ts` — 子进程监督。
- `apps/desktop/src/main/office-preview-cache.ts` — 源字节缓存。
- `apps/desktop/src/main/office-preview-host.ts` — 视图 + create 流程。
- `apps/desktop/src/main/workspace-host.ts` — IPC 注册。
- `apps/desktop/src/preload/index.ts` — 暴露接口。
- `packages/host-bridge/src/workspace.ts` / `index.ts` — `OfficePreviewHost`。
- `apps/web/src/features/workspace/office-preview/*` — 前端组件。
- `apps/web/src/features/workspace/FileViewer.tsx` — office 分支。
- `apps/desktop/src/main/runtime-bin.ts` 或打包脚本 — 放置二进制。

---

# Phase A：Rust preview-server

## Task A1：新 crate 骨架 + `/healthz`

**Files:**
- Create: `crates/office-preview-server/Cargo.toml`
- Create: `crates/office-preview-server/src/lib.rs`
- Create: `crates/office-preview-server/src/server.rs`
- Create: `crates/office-preview-server/src/bin/office-preview-server.rs`
- Create: `crates/office-preview-server/tests/healthz.rs`

- [ ] **Step 1：写失败测试**

`tests/healthz.rs`：
```rust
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
```

- [ ] **Step 2：跑测试确认失败**

Run: `cargo test -p office-preview-server --test healthz`
Expected: 编译失败（crate/模块不存在）。

- [ ] **Step 3：建 crate 与最小实现**

`crates/office-preview-server/Cargo.toml`：
```toml
[package]
name = "office-preview-server"
version = "0.1.0"
edition = "2021"

[dependencies]
axum = { version = "0.8", features = ["multipart"] }
tokio = { version = "1", features = ["full"] }
tokio-stream = { version = "0.1", features = ["sync"] }
serde = { version = "1", features = ["derive"] }
serde_json = "1"
tower = "0.5"
pure-o2p = { path = "../pure-o2p" }
font-substitution = { path = "../font-substitution" }
tracing = "0.1"
tracing-subscriber = { version = "0.3", features = ["env-filter"] }

[dev-dependencies]
reqwest = { version = "0.12", features = ["json"] }
```

`src/lib.rs`：
```rust
pub mod server;
```
（后续任务再加 `session`、`convert`。）

`src/server.rs`：
```rust
use axum::{extract::Query, http::StatusCode, response::IntoResponse, routing::get, Router};
use std::collections::HashMap;
use std::sync::Arc;

pub struct AppState {
    pub token: String,
}

impl AppState {
    pub fn new(token: String) -> Self {
        Self { token }
    }
}

#[derive(serde::Deserialize)]
pub struct TokenQuery {
    t: Option<String>,
}

impl TokenQuery {
    fn ok(&self, state: &AppState) -> bool {
        self.t.as_deref() == Some(state.token.as_str())
    }
}

pub fn build_router(state: Arc<AppState>) -> Router {
    Router::new()
        .route("/healthz", get(healthz))
        .with_state(state)
}

async fn healthz(
    axum::extract::State(state): axum::extract::State<Arc<AppState>>,
    Query(q): Query<TokenQuery>,
) -> impl IntoResponse {
    if q.ok(&state) {
        (StatusCode::OK, "ok")
    } else {
        (StatusCode::FORBIDDEN, "forbidden")
    }
}
```

`src/bin/office-preview-server.rs`：
```rust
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
    let listener = tokio::net::TcpListener::bind(("127.0.0.1", port)).await.unwrap();
    let addr = listener.local_addr().unwrap();
    // main 从 stdout 读端口
    println!("{{\"event\":\"ready\",\"port\":{}}}", addr.port());
    axum::serve(listener, build_router(state)).await.unwrap();
}
```

- [ ] **Step 4：跑测试确认通过**

Run: `cargo test -p office-preview-server --test healthz`
Expected: 2 passed。

- [ ] **Step 5：提交**

```bash
cd /data/dev/projects/ct/inno/mso-preview-server
git add crates/office-preview-server
git commit -m "feat(preview-server): scaffold bin crate with healthz"
```

## Task A2：会话状态机与存储

**Files:**
- Create: `crates/office-preview-server/src/session.rs`
- Modify: `crates/office-preview-server/src/lib.rs`
- Test: `crates/office-preview-server/src/session.rs`（内联 `#[cfg(test)]`）

- [ ] **Step 1：写失败测试**

在 `session.rs` 末尾：
```rust
#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn valid_and_invalid_ids() {
        assert!(Session::valid_id("abc-DEF_123"));
        assert!(!Session::valid_id(""));
        assert!(!Session::valid_id("short"));
        assert!(!Session::valid_id("has space xxxxxxxx"));
    }

    #[test]
    fn state_transitions() {
        let mut s = Session::new("idididid1");
        assert_eq!(s.phase, Phase::Pending);
        s.set_phase(Phase::Uploading);
        s.set_phase(Phase::Parsing);
        s.set_phase(Phase::Ready);
        assert_eq!(s.phase, Phase::Ready);
    }

    #[test]
    fn store_create_get_delete() {
        let store = SessionStore::new();
        assert!(store.get("idididid1").is_none());
        store.ensure("idididid1");
        assert_eq!(store.get("idididid1").unwrap().phase, Phase::Pending);
        store.delete("idididid1");
        assert!(store.get("idididid1").is_none());
    }
}
```

- [ ] **Step 2：跑测试确认失败**

Run: `cargo test -p office-preview-server session::`
Expected: 编译失败。

- [ ] **Step 3：实现**

`session.rs`：
```rust
use serde::Serialize;
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

pub const ID_RE_LEN: std::ops::RangeInclusive<usize> = 8..=64;
pub const SESSION_TTL: Duration = Duration::from_secs(30 * 60);

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Phase {
    Pending,
    Uploading,
    Parsing,
    Ready,
    Error,
}

#[derive(Debug)]
pub struct Session {
    pub id: String,
    pub phase: Phase,
    pub error: Option<String>,
    pub mime: Option<String>,
    pub doc_path: Option<std::path::PathBuf>,
    pub temp_path: Option<std::path::PathBuf>,
    pub last_used: Instant,
}

impl Session {
    pub fn new(id: &str) -> Self {
        Self {
            id: id.to_string(),
            phase: Phase::Pending,
            error: None,
            mime: None,
            doc_path: None,
            temp_path: None,
            last_used: Instant::now(),
        }
    }

    pub fn valid_id(id: &str) -> bool {
        ID_RE_LEN.contains(&id.len())
            && id
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
    }

    pub fn set_phase(&mut self, phase: Phase) {
        self.phase = phase;
        self.last_used = Instant::now();
    }
}

#[derive(Default)]
pub struct SessionStore {
    map: Mutex<HashMap<String, Arc<Mutex<Session>>>>,
}

impl SessionStore {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn ensure(&self, id: &str) -> Arc<Mutex<Session>> {
        let mut map = self.map.lock().unwrap();
        map.entry(id.to_string())
            .or_insert_with(|| Arc::new(Mutex::new(Session::new(id))))
            .clone()
    }

    pub fn get(&self, id: &str) -> Option<Arc<Mutex<Session>>> {
        self.map.lock().unwrap().get(id).cloned()
    }

    pub fn delete(&self, id: &str) {
        if let Some(session) = self.map.lock().unwrap().remove(id) {
            let s = session.lock().unwrap();
            if let Some(path) = &s.temp_path {
                let _ = std::fs::remove_file(path);
            }
            if let Some(path) = &s.doc_path {
                let _ = std::fs::remove_file(path);
            }
        }
    }

    /// 删除空闲超过 TTL 的会话；返回删除的 id。
    pub fn sweep(&self, now: Instant) -> Vec<String> {
        let mut expired = Vec::new();
        {
            let mut map = self.map.lock().unwrap();
            map.retain(|id, session| {
                let s = session.lock().unwrap();
                let keep = now.duration_since(s.last_used) < SESSION_TTL;
                if !keep {
                    expired.push(id.clone());
                }
                keep
            });
        }
        for id in &expired {
            // temp/doc 文件由 delete 之外的路径管理，sweep 直接清文件
            if let Some(session) = self.map.lock().unwrap().remove(id) {
                let s = session.lock().unwrap();
                if let Some(p) = &s.temp_path { let _ = std::fs::remove_file(p); }
                if let Some(p) = &s.doc_path { let _ = std::fs::remove_file(p); }
            }
        }
        expired
    }
}
```

`lib.rs` 改为：
```rust
pub mod server;
pub mod session;
```

- [ ] **Step 4：跑测试确认通过**

Run: `cargo test -p office-preview-server session::`
Expected: 3 passed。

- [ ] **Step 5：提交**

```bash
git add crates/office-preview-server && git commit -m "feat(preview-server): session state machine and store"
```

## Task A3：`POST /p/{id}` 流式接收 + 大小上限

**Files:**
- Modify: `crates/office-preview-server/src/server.rs`
- Create: `crates/office-preview-server/tests/ingest.rs`

- [ ] **Step 1：写失败测试**

`tests/ingest.rs`：
```rust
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
    let phase = s.lock().unwrap().phase;
    assert!(matches!(phase, Phase::Uploading | Phase::Parsing | Phase::Ready | Phase::Error));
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
```

- [ ] **Step 2：跑测试确认失败**

Run: `cargo test -p office-preview-server --test ingest`
Expected: 404/编译失败。

- [ ] **Step 3：实现**

`server.rs` 增加（`AppState` 加 `sessions: SessionStore` 字段，`new` 里初始化）：
```rust
use crate::session::{Phase, Session, SessionStore};
use axum::body::Bytes;
use axum::extract::{Path, State};
use axum::http::HeaderMap;

pub const MAX_FILE_BYTES: usize = 200 * 1024 * 1024;

impl AppState {
    pub fn new(token: String) -> Self {
        Self { token, sessions: SessionStore::new() }
    }
}
```

路由增加：
```rust
.route("/p/{id}", axum::routing::post(ingest))
```

handler：
```rust
async fn ingest(
    State(state): State<Arc<AppState>>,
    Path(id): Path<String>,
    Query(q): Query<TokenQuery>,
    headers: HeaderMap,
    body: Bytes,
) -> impl IntoResponse {
    if !q.ok(&state) { return (StatusCode::FORBIDDEN, "forbidden"); }
    if !Session::valid_id(&id) { return (StatusCode::BAD_REQUEST, "bad id"); }
    if body.len() > MAX_FILE_BYTES {
        return (StatusCode::PAYLOAD_TOO_LARGE, "too large");
    }
    let _filename = headers
        .get("x-filename")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("upload.docx")
        .to_string();
    let session = state.sessions.ensure(&id);
    {
        let mut s = session.lock().unwrap();
        s.set_phase(Phase::Uploading);
    }
    // 落临时文件（Step 4 接转换）
    let temp = std::env::temp_dir().join(format!("office-preview-{id}.bin"));
    if let Err(e) = std::fs::write(&temp, &body) {
        let mut s = session.lock().unwrap();
        s.error = Some(format!("write temp failed: {e}"));
        s.set_phase(Phase::Error);
        return (StatusCode::INTERNAL_SERVER_ERROR, "temp write failed");
    }
    {
        let mut s = session.lock().unwrap();
        s.temp_path = Some(temp);
    }
    (StatusCode::ACCEPTED, "accepted")
}
```

> 注：先用 `Bytes` 整体读入；真正的流式（边收边写盘）在 Task A3b 优化。功能测试通过后再改流式。

- [ ] **Step 4：跑测试确认通过**

Run: `cargo test -p office-preview-server --test ingest`
Expected: 2 passed。

- [ ] **Step 5：提交**

```bash
git add crates/office-preview-server && git commit -m "feat(preview-server): accept uploads with size limit"
```

## Task A3b：改为流式接收（边收边写盘）

**Files:**
- Modify: `crates/office-preview-server/src/server.rs`
- Test: `crates/office-preview-server/tests/ingest.rs`

- [ ] **Step 1：写失败测试（大流不爆内存）**

在 `ingest.rs` 加：
```rust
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
```

- [ ] **Step 2：跑测试确认失败或通过**

Run: `cargo test -p office-preview-server --test ingest streams_large_body_to_disk`
Expected: 通过（整体读入也能通过）——此步仅锁定行为；继续改流式实现防止大文件占用内存。

- [ ] **Step 3：改 handler 用 `Body` 流 + `tokio::io::copy`**

```rust
use axum::body::Body;
use futures_util::TryStreamExt; // 需在 Cargo.toml 加 futures-util

async fn ingest(
    State(state): State<Arc<AppState>>,
    Path(id): Path<String>,
    Query(q): Query<TokenQuery>,
    headers: HeaderMap,
    body: Body,
) -> impl IntoResponse {
    if !q.ok(&state) { return (StatusCode::FORBIDDEN, "forbidden"); }
    if !Session::valid_id(&id) { return (StatusCode::BAD_REQUEST, "bad id"); }
    if let Some(len) = headers
        .get(axum::http::header::CONTENT_LENGTH)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.parse::<usize>().ok())
    {
        if len > MAX_FILE_BYTES { return (StatusCode::PAYLOAD_TOO_LARGE, "too large"); }
    }
    let session = state.sessions.ensure(&id);
    session.lock().unwrap().set_phase(Phase::Uploading);
    let temp = std::env::temp_dir().join(format!("office-preview-{id}.bin"));
    let mut file = match tokio::fs::File::create(&temp).await {
        Ok(f) => f,
        Err(_) => return (StatusCode::INTERNAL_SERVER_ERROR, "temp create failed"),
    };
    let mut stream = body.into_data_stream();
    let mut written: usize = 0;
    while let Some(chunk) = stream.try_next().await.transpose() {
        let chunk = match chunk { Ok(c) => c, Err(_) => { let _ = std::fs::remove_file(&temp); return (StatusCode::BAD_REQUEST, "upload interrupted"); } };
        written += chunk.len();
        if written > MAX_FILE_BYTES {
            drop(file);
            let _ = std::fs::remove_file(&temp);
            return (StatusCode::PAYLOAD_TOO_LARGE, "too large");
        }
        if tokio::io::AsyncWriteExt::write_all(&mut file, &chunk).await.is_err() {
            let _ = std::fs::remove_file(&temp);
            return (StatusCode::INTERNAL_SERVER_ERROR, "temp write failed");
        }
    }
    let _ = tokio::io::AsyncWriteExt::flush(&mut file).await;
    {
        let mut s = session.lock().unwrap();
        s.temp_path = Some(temp);
    }
    (StatusCode::ACCEPTED, "accepted")
}
```

Cargo.toml 加 `futures-util = "0.3"`。

- [ ] **Step 4：跑全部 ingest 测试**

Run: `cargo test -p office-preview-server --test ingest`
Expected: 3 passed。

- [ ] **Step 5：提交**

```bash
git add crates/office-preview-server && git commit -m "feat(preview-server): stream upload to disk with bounded memory"
```

## Task A4：转换（pure-o2p）封装

**Files:**
- Create: `crates/office-preview-server/src/convert.rs`
- Modify: `crates/office-preview-server/src/lib.rs`
- Modify: `crates/office-preview-server/src/server.rs`（ingest 后触发转换）
- Test: `crates/office-preview-server/src/convert.rs`（内联）

- [ ] **Step 1：写失败测试**

`convert.rs` 末尾：
```rust
#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn maps_extensions_to_output() {
        assert_eq!(output_kind("a.docx"), Some("pdf"));
        assert_eq!(output_kind("a.PPTX"), Some("pdf"));
        assert_eq!(output_kind("a.xlsx"), Some("html"));
        assert_eq!(output_kind("a.pdf"), None);
    }

    #[test]
    fn converts_docx_fixture() {
        let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("tests/fixtures/minimal.docx");
        let bytes = std::fs::read(&path).expect("fixture");
        let out = convert_bytes(&bytes, "minimal.docx").expect("convert");
        assert_eq!(out.mime, "application/pdf");
        assert!(out.bytes.starts_with(b"%PDF"));
    }
}
```

- [ ] **Step 2：准备 fixture 并跑测试确认失败**

Run: `mkdir -p crates/office-preview-server/tests/fixtures && cp ../pure-o2p/tests/.../minimal.docx crates/office-preview-server/tests/fixtures/minimal.docx` —— 若找不到 minimal.docx，用 mso-preview-server `tests/documents/` 里取一个最小 docx 复制过来。
Run: `cargo test -p office-preview-server convert::`
Expected: 编译失败。

- [ ] **Step 3：实现**

`convert.rs`：
```rust
use std::io::Cursor;

pub struct Converted {
    pub bytes: Vec<u8>,
    pub mime: String,
}

pub fn output_kind(filename: &str) -> Option<&'static str> {
    let ext = std::path::Path::new(filename)
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_ascii_lowercase())?;
    match ext.as_str() {
        "docx" | "pptx" => Some("pdf"),
        "xlsx" => Some("html"),
        _ => None,
    }
}

pub fn convert_bytes(bytes: &[u8], filename: &str) -> Result<Converted, String> {
    let ext = std::path::Path::new(filename)
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_ascii_lowercase())
        .unwrap_or_default();
    let format = pure_o2p::Format::from_extension(&ext)
        .ok_or_else(|| format!("unsupported extension .{ext}"))?;
    let font_path = std::env::var("FONT_DIR")
        .map(std::path::PathBuf::from)
        .unwrap_or_else(|_| default_font_dir());
    let substitution = build_substitution(&font_path);
    let output = pure_o2p::convert(pure_o2p::Request {
        input: Box::new(Cursor::new(bytes.to_vec())),
        format,
        options: pure_o2p::Options {
            font_path: Some(font_path),
            substitution: Some(substitution),
            ..pure_o2p::Options::default()
        },
    })
    .map_err(|e| format!("convert failed: {e}"))?;
    Ok(Converted { bytes: output.bytes, mime: output.content_type })
}

fn default_font_dir() -> std::path::PathBuf {
    // 平台系统字体目录；DISABLE_REMOTE_FONTS 由 main 设置
    if cfg!(target_os = "macos") {
        std::path::PathBuf::from("/System/Library/Fonts")
    } else if cfg!(target_os = "windows") {
        std::env::var_os("WINDIR")
            .map(|w| std::path::PathBuf::from(w).join("Fonts"))
            .unwrap_or_else(|| std::path::PathBuf::from("C:/Windows/Fonts"))
    } else {
        std::path::PathBuf::from("/usr/share/fonts")
    }
}

fn build_substitution(font_dir: &std::path::Path) -> std::sync::Arc<font_substitution::FontSubstitutionProvider> {
    let mut provider =
        font_substitution::FontSubstitutionProvider::from_env_or_default().unwrap_or_default();
    provider.add_search_dir(font_dir.to_path_buf());
    std::sync::Arc::new(provider)
}
```

`lib.rs` 加 `pub mod convert;`。

- [ ] **Step 4：在 ingest 后触发转换**

`server.rs` ingest 末尾（`s.temp_path = Some(temp)` 后）：
```rust
let session_clone = session.clone();
let filename_clone = _filename.clone();
tokio::task::spawn_blocking(move || {
    let s = session_clone.lock().unwrap();
    if s.phase != Phase::Uploading { return; }
    let temp = match &s.temp_path { Some(p) => p.clone(), None => return };
    drop(s);
    session_clone.lock().unwrap().set_phase(Phase::Parsing);
    let bytes = match std::fs::read(&temp) {
        Ok(b) => b,
        Err(e) => {
            let mut s = session_clone.lock().unwrap();
            s.error = Some(format!("read temp failed: {e}"));
            s.set_phase(Phase::Error);
            return;
        }
    };
    match crate::convert::convert_bytes(&bytes, &filename_clone) {
        Ok(out) => {
            let doc = std::env::temp_dir().join(format!("office-preview-doc-{}.bin", session_clone.lock().unwrap().id));
            let _ = std::fs::write(&doc, &out.bytes);
            let mut s = session_clone.lock().unwrap();
            s.doc_path = Some(doc);
            s.mime = Some(out.mime);
            s.set_phase(Phase::Ready);
        }
        Err(e) => {
            let mut s = session_clone.lock().unwrap();
            s.error = Some(e);
            s.set_phase(Phase::Error);
        }
    }
});
```

- [ ] **Step 5：跑测试**

Run: `cargo test -p office-preview-server convert::`
Expected: 2 passed。

- [ ] **Step 6：提交**

```bash
git add crates/office-preview-server && git commit -m "feat(preview-server): convert docx/pptx to pdf and xlsx to html"
```

## Task A5：SSE `/p/{id}/events`

**Files:**
- Create: `crates/office-preview-server/src/events.rs`
- Modify: `crates/office-preview-server/src/server.rs`、`lib.rs`
- Test: `crates/office-preview-server/tests/events.rs`

- [ ] **Step 1：写失败测试**

`tests/events.rs`：
```rust
use office_preview_server::server::{build_router, AppState};
use std::sync::Arc;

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
        s.doc_path = Some(std::path::PathBuf::from("/dev/null"));
        s.set_phase(office_preview_server::session::Phase::Ready);
    }

    let res = reqwest::get(format!("http://{addr}/p/readyid1/events?t=t")).await.unwrap();
    assert_eq!(res.status(), 200);
    let text = res.text().await.unwrap();
    assert!(text.contains("ready"));
    assert!(text.contains("application/pdf"));
}
```

- [ ] **Step 2：跑测试确认失败**

Run: `cargo test -p office-preview-server --test events`
Expected: 404。

- [ ] **Step 3：实现**

`events.rs`：一个 `tokio::sync::broadcast` 每会话，或轮询会话状态（简单）。用轮询 100ms + SSE keep-alive：
```rust
use crate::server::AppState;
use crate::session::Phase;
use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::response::sse::{Event, KeepAlive, Sse};
use futures_util::stream::Stream;
use std::sync::Arc;
use std::time::Duration;

pub async fn events(
    State(state): State<Arc<AppState>>,
    Path(id): Path<String>,
    Query(q): Query<super::server::TokenQuery>,
) -> Result<Sse<impl Stream<Item = Result<Event, std::convert::Infallible>>>, (StatusCode, &'static str)> {
    if !q.ok(&state) { return Err((StatusCode::FORBIDDEN, "forbidden")); }
    if !crate::session::Session::valid_id(&id) { return Err((StatusCode::BAD_REQUEST, "bad id")); }
    let session = state.sessions.ensure(&id);

    let stream = async_stream::stream! {
        loop {
            let (phase, error, mime) = {
                let s = session.lock().unwrap();
                (s.phase, s.error.clone(), s.mime.clone())
            };
            match phase {
                Phase::Ready => {
                    let mime = mime.unwrap_or_else(|| "application/octet-stream".into());
                    let doc = format!("/p/{id}/doc?t={}", q.t.clone().unwrap_or_default());
                    let payload = serde_json::json!({ "mime": mime, "docUrl": doc }).to_string();
                    yield Ok(Event::default().event("ready").data(payload));
                    break;
                }
                Phase::Error => {
                    let payload = serde_json::json!({ "code": "convert_failed", "message": error }).to_string();
                    yield Ok(Event::default().event("error").data(payload));
                    break;
                }
                other => {
                    let phase = match other { Phase::Pending => "waiting", Phase::Uploading => "uploading", Phase::Parsing => "parsing", _ => "unknown" };
                    yield Ok(Event::default().event("state").data(serde_json::json!({ "phase": phase }).to_string()));
                }
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
    };
    Ok(Sse::new(stream).keep_alive(KeepAlive::new().interval(Duration::from_secs(15))))
}
```

Cargo.toml 加 `async-stream = "0.3"`。`server.rs` 路由加 `.route("/p/{id}/events", get(crate::events::events))`。`lib.rs` 加 `pub mod events;`。

- [ ] **Step 4：跑测试**

Run: `cargo test -p office-preview-server --test events`
Expected: 1 passed。

- [ ] **Step 5：提交**

```bash
git add crates/office-preview-server && git commit -m "feat(preview-server): SSE status events"
```

## Task A6：`GET /p/{id}/doc`

**Files:**
- Modify: `crates/office-preview-server/src/server.rs`
- Test: `crates/office-preview-server/tests/doc.rs`

- [ ] **Step 1：写失败测试**

`tests/doc.rs`：
```rust
use office_preview_server::server::{build_router, AppState};
use office_preview_server::session::{Phase, SessionStore};
use std::sync::Arc;

#[tokio::test]
async fn serves_pdf_bytes_with_mime() {
    let state = Arc::new(AppState::new("t".into()));
    let path = std::env::temp_dir().join("op-doc-test.bin");
    std::fs::write(&path, b"%PDF-1.4 test").unwrap();
    let session = state.sessions.ensure("docidid1");
    {
        let mut s = session.lock().unwrap();
        s.mime = Some("application/pdf".into());
        s.doc_path = Some(path.clone());
        s.set_phase(Phase::Ready);
    }
    let app = build_router(state.clone());
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });

    let res = reqwest::get(format!("http://{addr}/p/docidid1/doc?t=t")).await.unwrap();
    assert_eq!(res.status(), 200);
    assert_eq!(res.headers()["content-type"], "application/pdf");
    assert_eq!(res.bytes().await.unwrap(), b"%PDF-1.4 test");
}
```

- [ ] **Step 2：跑测试确认失败**

Run: `cargo test -p office-preview-server --test doc`
Expected: 404。

- [ ] **Step 3：实现（支持 Range）**

```rust
use axum::body::Body;
use axum::response::Response;

async fn doc(
    State(state): State<Arc<AppState>>,
    Path(id): Path<String>,
    Query(q): Query<TokenQuery>,
    headers: HeaderMap,
) -> Response {
    if !q.ok(&state) { return Response::builder().status(StatusCode::FORBIDDEN).body(Body::from("forbidden")).unwrap(); }
    let session = match state.sessions.get(&id) { Some(s) => s, None => return Response::builder().status(StatusCode::NOT_FOUND).body(Body::empty()).unwrap() };
    let (path, mime, ready) = { let s = session.lock().unwrap(); (s.doc_path.clone(), s.mime.clone(), s.phase == Phase::Ready) };
    if !ready { return Response::builder().status(StatusCode::CONFLICT).body(Body::from("not ready")).unwrap(); }
    let (Some(path), Some(mime)) = (path, mime) else {
        return Response::builder().status(StatusCode::NOT_FOUND).body(Body::empty()).unwrap();
    };
    let bytes = match tokio::fs::read(&path).await { Ok(b) => b, Err(_) => return Response::builder().status(StatusCode::NOT_FOUND).body(Body::empty()).unwrap() };
    // 简化：整体返回；PDF 的 Range 由后续优化补齐
    Response::builder()
        .status(StatusCode::OK)
        .header(axum::http::header::CONTENT_TYPE, mime)
        .header("Accept-Ranges", "bytes")
        .header("X-Content-Type-Options", "nosniff")
        .body(Body::from(bytes))
        .unwrap()
}
```

`server.rs` 路由加 `.route("/p/{id}/doc", get(doc))`。

- [ ] **Step 4：跑测试**

Run: `cargo test -p office-preview-server --test doc`
Expected: 1 passed。

- [ ] **Step 5：提交**

```bash
git add crates/office-preview-server && git commit -m "feat(preview-server): serve converted document"
```

## Task A7：预览页与静态资源

**Files:**
- Create: `crates/office-preview-server/static/preview.html`
- Create: `crates/office-preview-server/static/preview.js`
- Modify: `crates/office-preview-server/src/server.rs`
- Test: `crates/office-preview-server/tests/page.rs`

- [ ] **Step 1：写失败测试**

`tests/page.rs`：
```rust
use office_preview_server::server::{build_router, AppState};
use std::sync::Arc;

#[tokio::test]
async fn page_returns_html_for_unknown_id() {
    let state = Arc::new(AppState::new("t".into()));
    let app = build_router(state.clone());
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    let res = reqwest::get(format!("http://{addr}/p/unknownid1?t=t")).await.unwrap();
    assert_eq!(res.status(), 200);
    let body = res.text().await.unwrap();
    assert!(body.contains("office-preview"));
}
```

- [ ] **Step 2：跑测试确认失败**

Run: `cargo test -p office-preview-server --test page`
Expected: 404。

- [ ] **Step 3：实现页面与路由**

`static/preview.html`：
```html
<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>文档预览</title>
<style>
  html,body{margin:0;height:100%;font:14px/1.5 system-ui,"PingFang SC","Microsoft YaHei",sans-serif;background:#0f1115;color:#e6e8ec}
  #status{display:flex;align-items:center;justify-content:center;height:100%;color:#9aa3b2}
  #pdf{width:100%;height:100%;border:0;display:none}
  #html{width:100%;height:100%;border:0;display:none}
  .err{color:#f85149;padding:24px;text-align:center}
</style>
</head>
<body data-office-preview>
  <div id="status">正在解析文档…</div>
  <iframe id="pdf" title="PDF"></iframe>
  <iframe id="html" title="文档" sandbox="allow-same-origin"></iframe>
  <script src="/vendor/pdf.js"></script>
  <script src="/preview.js"></script>
</body>
</html>
```

`static/preview.js`：
```js
(function () {
  const id = location.pathname.split('/').filter(Boolean).pop();
  const token = new URLSearchParams(location.search).get('t') || '';
  const status = document.getElementById('status');
  const pdf = document.getElementById('pdf');
  const html = document.getElementById('html');
  const base = `/p/${id}`;
  const es = new EventSource(`${base}/events?t=${encodeURIComponent(token)}`);
  es.addEventListener('state', (e) => {
    const { phase } = JSON.parse(e.data);
    status.textContent = phase === 'parsing' ? '正在解析文档…' : '等待上传…';
  });
  es.addEventListener('ready', (e) => {
    const { mime, docUrl } = JSON.parse(e.data);
    es.close();
    status.style.display = 'none';
    if (mime === 'application/pdf') {
      pdf.src = docUrl;
      pdf.style.display = 'block';
    } else {
      html.src = docUrl;
      html.style.display = 'block';
    }
  });
  es.addEventListener('error', (e) => {
    if (e.data) { try { const { message } = JSON.parse(e.data); status.className = 'err'; status.textContent = '解析失败：' + message; } catch {} }
  });
})();
```

`server.rs` 加静态路由（内嵌 `include_str!` + vendor 目录）：
```rust
use axum::response::Html;

async fn page(Query(q): Query<TokenQuery>) -> impl IntoResponse {
    // 页面本身也要 token 校验；页面内再用同一 token 请求 events/doc
    if q.t.is_none() { return (StatusCode::FORBIDDEN, Html(String::new())); }
    (StatusCode::OK, Html(include_str!("../static/preview.html").to_string()))
}
async fn preview_js() -> impl IntoResponse {
    ([(axum::http::header::CONTENT_TYPE, "application/javascript; charset=utf-8")], include_str!("../static/preview.js"))
}
```
路由：
```rust
.route("/p/{id}", get(page))
.route("/preview.js", get(preview_js))
```
> 注：`/p/{id}` 同时有 GET(page) 与 POST(ingest)，用 `get(page).post(ingest)` 合并到一条路由。

- [ ] **Step 4：跑测试**

Run: `cargo test -p office-preview-server --test page`
Expected: 1 passed。

- [ ] **Step 5：提交**

```bash
git add crates/office-preview-server && git commit -m "feat(preview-server): preview page and page script"
```

## Task A8：`DELETE /p/{id}` 与 TTL 清理

**Files:**
- Modify: `crates/office-preview-server/src/server.rs`
- Modify: `crates/office-preview-server/src/bin/office-preview-server.rs`（后台清扫任务）
- Test: `crates/office-preview-server/tests/cleanup.rs`

- [ ] **Step 1：写失败测试**

`tests/cleanup.rs`：
```rust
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
        .send().await.unwrap();
    assert_eq!(res.status(), 200);
    assert!(state.sessions.get("deleteid1").is_none());
}
```

- [ ] **Step 2：跑测试确认失败**

Run: `cargo test -p office-preview-server --test cleanup`
Expected: 405。

- [ ] **Step 3：实现**

`server.rs` 加：
```rust
async fn delete_session(
    State(state): State<Arc<AppState>>,
    Path(id): Path<String>,
    Query(q): Query<TokenQuery>,
) -> impl IntoResponse {
    if !q.ok(&state) { return (StatusCode::FORBIDDEN, "forbidden"); }
    state.sessions.delete(&id);
    (StatusCode::OK, "deleted")
}
```
路由：`/p/{id}` 用 `get(page).post(ingest).delete(delete_session)`。

`bin/office-preview-server.rs` 加后台清扫：
```rust
let sweep_state = state.clone();
tokio::spawn(async move {
    let mut tick = tokio::time::interval(std::time::Duration::from_secs(60));
    loop {
        tick.tick().await;
        sweep_state.sessions.sweep(std::time::Instant::now());
    }
});
```

- [ ] **Step 4：跑测试**

Run: `cargo test -p office-preview-server --test cleanup`
Expected: 1 passed。

- [ ] **Step 5：提交**

```bash
git add crates/office-preview-server && git commit -m "feat(preview-server): explicit release and ttl sweep"
```

## Task A9：端到端（真 docx → ready）

**Files:**
- Create: `crates/office-preview-server/tests/e2e.rs`

- [ ] **Step 1：写 e2e 测试**

`tests/e2e.rs`：
```rust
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

    let bytes = std::fs::read(concat!(env!("CARGO_MANIFEST_DIR"), "/tests/fixtures/minimal.docx")).unwrap();
    let client = reqwest::Client::new();
    let res = client.post(format!("http://{addr}/p/e2eid123?t=t"))
        .header("x-filename", "minimal.docx")
        .body(bytes)
        .send().await.unwrap();
    assert_eq!(res.status(), 202);

    for _ in 0..100 {
        let res = client.get(format!("http://{addr}/p/e2eid123/doc?t=t")).send().await.unwrap();
        if res.status() == 200 {
            assert_eq!(res.headers()["content-type"], "application/pdf");
            assert!(res.bytes().await.unwrap().starts_with(b"%PDF"));
            return;
        }
        tokio::time::sleep(Duration::from_millis(200)).await;
    }
    panic!("conversion did not finish in time");
}
```

- [ ] **Step 2：跑测试**

Run: `cargo test -p office-preview-server --test e2e`
Expected: 1 passed（转换可在数秒内完成）。

- [ ] **Step 3：跑全量并提交**

Run: `cargo test -p office-preview-server`
Expected: 全部 passed。
```bash
git add crates/office-preview-server && git commit -m "test(preview-server): end-to-end docx to pdf"
```

## Task A10：pdf.js 静态资源

**Files:**
- Create: `crates/office-preview-server/static/vendor/pdf.js`（从 pdfjs-dist 复制）
- Modify: `crates/office-preview-server/src/server.rs`（`/vendor/pdf.js` 路由）

- [ ] **Step 1：放置 pdf.js**

下载 pdfjs-dist 的 `pdf.min.mjs` + `pdf.worker.min.mjs`，或使用内嵌 viewer。为简化，`static/vendor/pdf.js` 存一个极简封装，在页面 ready 后用 PDF.js viewer 打开 `/doc`：直接 `iframe.src = docUrl` 交给浏览器 PDF 能力亦可，但设计选定 pdf.js。
Run: `pnpm dlx --package pdfjs-dist@4 node -e "console.log(require.resolve('pdfjs-dist/build/pdf.min.mjs'))"` 定位文件后 `cp` 两文件到 `static/vendor/`，并把 `pdf.min.mjs` 重命名/引用为 `pdf.js` 且在 `preview.js` 里以 module 方式加载。

- [ ] **Step 2：路由 + 页面引用**

`server.rs` 加：
```rust
async fn vendor_pdf() -> impl IntoResponse {
    ([(axum::http::header::CONTENT_TYPE, "application/javascript; charset=utf-8")], include_str!("../static/vendor/pdf.js"))
}
```
路由 `.route("/vendor/pdf.js", get(vendor_pdf))`。

- [ ] **Step 3：手动验证**

Run: `cargo run -p office-preview-server --bin office-preview-server -- testtoken`
然后用浏览器打开 `http://127.0.0.1:<port>/p/manualid12?t=testtoken`；另开终端 `curl -F`（或脚本）POST 一个 docx 到 `/p/manualid12?t=testtoken`，确认页面从骨架切到 PDF。
Expected: 页面自动展示 PDF。

- [ ] **Step 4：提交**

```bash
git add crates/office-preview-server && git commit -m "feat(preview-server): bundle pdf.js viewer"
```

---

# Phase B：runtime（Go）

## Task B1：`_monkeyai/workspace/stat`

**Files:**
- Modify: `apps/runtime/internal/workspace/workspace.go`
- Modify: `apps/runtime/internal/workspace/workspace_test.go`（若无则创建）
- Modify: `apps/runtime/internal/app/workspace.go`
- Modify: `apps/runtime/internal/app/methods_table.go`
- Modify: `packages/protocol/src/methods.ts`
- Modify: `packages/contract/goldens/*`（按测试输出更新）

- [ ] **Step 1：写 Go 失败测试**

在 `apps/runtime/internal/workspace/workspace_test.go` 加：
```go
func TestStatReturnsFingerprint(t *testing.T) {
    root := t.TempDir()
    target := filepath.Join(root, "a.txt")
    if err := os.WriteFile(target, []byte("hello"), 0o600); err != nil { t.Fatal(err) }
    info, err := Stat(root, root, "a.txt")
    if err != nil { t.Fatal(err) }
    if !info.Exists || info.Size != 5 || info.MtimeMs <= 0 {
        t.Fatalf("unexpected stat: %+v", info)
    }
}

func TestStatMissing(t *testing.T) {
    root := t.TempDir()
    info, err := Stat(root, root, "nope.txt")
    if err != nil { t.Fatal(err) }
    if info.Exists { t.Fatalf("expected missing, got %+v", info) }
}
```

- [ ] **Step 2：跑测试确认失败**

Run: `go -C apps/runtime test ./internal/workspace/ -run TestStat`
Expected: 编译失败（Stat 未定义）。

- [ ] **Step 3：实现**

`workspace.go` 加：
```go
// StatInfo 是一个工作区文件的轻量指纹。
type StatInfo struct {
    Path    string `json:"path"`
    Exists  bool   `json:"exists"`
    Size    int64  `json:"size,omitempty"`
    MtimeMs int64  `json:"mtimeMs,omitempty"`
}

// Stat 复用 Read 的路径校验，只回大小与修改时间。
func Stat(originalCwd, root, input string) (*StatInfo, error) {
    mapped := InputPath(originalCwd, root, input)
    path, err := Path(root, mapped)
    if err != nil {
        return &StatInfo{Path: mapped, Exists: false}, nil
    }
    info, err := os.Lstat(path)
    if err != nil || !info.Mode().IsRegular() {
        return &StatInfo{Path: mapped, Exists: false}, nil
    }
    real, err := filepath.EvalSymlinks(path)
    if err != nil {
        return &StatInfo{Path: mapped, Exists: false}, nil
    }
    realInfo, err := os.Stat(real)
    if err != nil {
        return &StatInfo{Path: mapped, Exists: false}, nil
    }
    return &StatInfo{Path: input, Exists: true, Size: realInfo.Size(), MtimeMs: realInfo.ModTime().UnixMilli()}, nil
}
```
（实现时对照 `Read` 里 `InputPath`/`Path` 的真实签名，保持一致。）

- [ ] **Step 4：注册方法**

`apps/runtime/internal/app/workspace.go` 在 `workspace/read` 附近加：
```go
a.withParams("_monkeyai/workspace/stat", func(ctx context.Context, conn *jsonrpc.Conn, p params) (any, error) {
    stored, root, err := a.workspaceRoot(p["sessionId"].(string))
    if err != nil { return nil, err }
    return workspace.Stat(stored.Cwd, root, p["path"].(string))
})
```
`methods_table.go` 加：
```go
"_monkeyai/workspace/stat": {
    {Key: "sessionId", Type: "string"},
    {Key: "path", Type: "string"},
},
```

- [ ] **Step 5：跑 Go 测试**

Run: `go -C apps/runtime test ./internal/workspace/ ./internal/app/`
Expected: passed。

- [ ] **Step 6：protocol 注册**

`packages/protocol/src/methods.ts` 在 `workspaceRead` 附近加：
```ts
workspaceStat: request<{ sessionId: string; path: string }>('_monkeyai/workspace/stat', '读取工作区文件指纹', shape({ sessionId: 'string', path: 'string' })),
```

- [ ] **Step 7：更新契约金标**

Run: `pnpm runtime:go && pnpm --filter @monkeyai/contract test`
Expected: 出现新方法相关失败；按输出更新 `packages/contract/goldens/*.json`（把新方法条目加上）。

- [ ] **Step 8：提交**

```bash
git add apps/runtime packages/protocol packages/contract && git commit -m "feat(runtime): add workspace/stat fingerprint method"
```

## Task B2：`/files` 支持 office + 200 MiB

**Files:**
- Modify: `apps/runtime/internal/httpserver/files.go`
- Modify: `apps/runtime/internal/httpserver/files_test.go`

- [ ] **Step 1：写失败测试**

`files_test.go` 加：以现有测试为模板，请求一个 `.docx` 文件，断言 `Content-Type` 为 `application/vnd.openxmlformats-officedocument.wordprocessingml.document` 且 200。

- [ ] **Step 2：跑测试确认失败**

Run: `go -C apps/runtime test ./internal/httpserver/ -run TestFilesDocx`
Expected: 404。

- [ ] **Step 3：实现**

`files.go` 的 `fileTypes` 加：
```go
".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
```
`maxFileBytes` 改：
```go
maxFileBytes = 200 * 1024 * 1024
```

- [ ] **Step 4：跑测试**

Run: `go -C apps/runtime test ./internal/httpserver/`
Expected: passed。

- [ ] **Step 5：提交**

```bash
git add apps/runtime && git commit -m "feat(runtime): serve office files with 200MiB limit"
```

---

# Phase C：desktop main

## Task C1：子进程监督 `office-preview-server.ts`

**Files:**
- Create: `apps/desktop/src/main/office-preview-server.ts`
- Create: `apps/desktop/scripts/office-preview-server.test.mjs`

- [ ] **Step 1：写测试**

照 `apps/desktop/scripts/workspace-host.test.mjs` 的 `loadModule` 模式，mock `node:child_process` 与 `./runtime-bin`，断言：spawn 参数含 `--token`；读到 stdout 的 `{"event":"ready","port":...}` 后 `baseUrl` 正确；exit 后按退避重启。

- [ ] **Step 2：跑测试确认失败**

Run: `pnpm --filter @monkeyai/desktop test` （或仓库既有的单测命令，见 `apps/desktop/package.json`）
Expected: 新测试失败。

- [ ] **Step 3：实现**

`office-preview-server.ts`（结构照 `design-provider.ts` + `runtime.ts` 的 stdout ready 解析）：
```ts
import { spawn, type ChildProcess } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { app } from 'electron'
import { officePreviewBin } from './runtime-bin' // 新增导出，见 Task C1 备注

interface Endpoint { baseUrl: string; token: string }
let child: ChildProcess | null = null
let endpoint: Endpoint | null = null
let stopping = false
let readyWaiters: { resolve: (e: Endpoint) => void; reject: (e: Error) => void }[] = []

export function officePreviewEndpoint(): Endpoint | null { return endpoint }

export function ensureOfficePreview(): Promise<Endpoint> {
  if (endpoint) return Promise.resolve(endpoint)
  start()
  return new Promise((resolve, reject) => readyWaiters.push({ resolve, reject }))
}

function start(): void {
  if (child || stopping) return
  const token = randomBytes(24).toString('hex')
  const bin = officePreviewBin()
  const proc = spawn(bin, [token], { stdio: ['ignore', 'pipe', 'pipe'] })
  child = proc
  proc.stdout?.setEncoding('utf8')
  let buffer = ''
  proc.stdout?.on('data', (chunk: string) => {
    buffer += chunk
    let idx: number
    while ((idx = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, idx).trim()
      buffer = buffer.slice(idx + 1)
      if (!line.startsWith('{')) continue
      try {
        const event = JSON.parse(line) as { event?: string; port?: number }
        if (event.event === 'ready' && typeof event.port === 'number') {
          endpoint = { baseUrl: `http://127.0.0.1:${event.port}`, token }
          for (const w of readyWaiters.splice(0)) w.resolve(endpoint)
        }
      } catch { /* ignore */ }
    }
  })
  proc.stderr?.on('data', (d) => console.warn('[office-preview] ' + String(d).trim()))
  proc.on('exit', () => {
    if (child !== proc) return
    child = null
    endpoint = null
    for (const w of readyWaiters.splice(0)) w.reject(new Error('office_preview_unavailable'))
    if (!stopping) setTimeout(start, 1000)
  })
}

export function stopOfficePreview(): void {
  stopping = true
  child?.kill()
  child = null
  endpoint = null
}
app.on('before-quit', stopOfficePreview)
```

**备注**：在 `apps/desktop/src/main/runtime-bin.ts` 加 `officePreviewBin()`，复用其 `bundled`/`override` 逻辑（二进制名 `office-preview-server`，可用 `MONKEYAI_OFFICE_PREVIEW_BIN` 覆盖）。

- [ ] **Step 4：跑测试**

Run: `pnpm --filter @monkeyai/desktop test`
Expected: 通过。

- [ ] **Step 5：提交**

```bash
git add apps/desktop && git commit -m "feat(desktop): supervise office preview server process"
```

## Task C2：源字节缓存 `office-preview-cache.ts`

**Files:**
- Create: `apps/desktop/src/main/office-preview-cache.ts`
- Create: `apps/desktop/scripts/office-preview-cache.test.mjs`

- [ ] **Step 1：写测试**

断言：`put(path, fingerprint, tempFile)` 后 `get(path, fingerprint)` 返回 tempFile；指纹不同返回 null；`sweep(now)` 删除超过 10 分钟的项并删文件；`touch` 更新 lastUsed。

- [ ] **Step 2：跑测试确认失败**

Run: `pnpm --filter @monkeyai/desktop test`
Expected: 失败。

- [ ] **Step 3：实现**

```ts
interface Entry { fingerprint: string; tempFile: string; lastUsed: number }
const TTL_MS = 10 * 60 * 1000
const MAX_ENTRIES = 16
const entries = new Map<string, Entry>()

export function cacheGet(path: string, fingerprint: string): string | null {
  const entry = entries.get(path)
  if (!entry || entry.fingerprint !== fingerprint) return null
  entry.lastUsed = Date.now()
  return entry.tempFile
}

export function cachePut(path: string, fingerprint: string, tempFile: string): void {
  const existing = entries.get(path)
  if (existing) { try { require('node:fs').rmSync(existing.tempFile, { force: true }) } catch {} }
  entries.set(path, { fingerprint, tempFile, lastUsed: Date.now() })
  if (entries.size > MAX_ENTRIES) evictOldest()
}

export function cacheSweep(now = Date.now()): void {
  const fs = require('node:fs')
  for (const [path, entry] of entries) {
    if (now - entry.lastUsed >= TTL_MS) {
      try { fs.rmSync(entry.tempFile, { force: true }) } catch {}
      entries.delete(path)
    }
  }
}

function evictOldest(): void {
  const fs = require('node:fs')
  let oldest: [string, Entry] | null = null
  for (const pair of entries) if (!oldest || pair[1].lastUsed < oldest[1].lastUsed) oldest = pair
  if (oldest) { try { fs.rmSync(oldest[1].tempFile, { force: true }) } catch {}; entries.delete(oldest[0]) }
}

export function startCacheSweep(): void {
  setInterval(() => cacheSweep(), 60 * 1000).unref?.()
}
```
（测试与实现统一用 `node:fs` import 而非 require；执行时按桌面端 ESM/CJS 约定调整。）

- [ ] **Step 4：跑测试 + 提交**

Run: `pnpm --filter @monkeyai/desktop test`
```bash
git add apps/desktop && git commit -m "feat(desktop): office preview source byte cache"
```

## Task C3：`office-preview-host.ts`（视图 + create）

**Files:**
- Create: `apps/desktop/src/main/office-preview-host.ts`
- Modify: `apps/desktop/src/main/html-preview-host.ts`（抽出可复用的视图基类，若代价高则复制视图逻辑）
- Create: `apps/desktop/scripts/office-preview-host.test.mjs`

- [ ] **Step 1：写测试**

mock electron + runtime，断言：
- `create()` 调 `_monkeyai/workspace/stat`；size>200MiB 时 reject。
- stat 命中缓存时不再发 `/files` 请求。
- 最终调用 `ensureOfficePreview()` 得到 baseUrl，并后台 POST 文件。
- 返回 `{ id, url }` 且 url 含 `/p/<id>?t=`。

- [ ] **Step 2：跑测试确认失败**

Run: `pnpm --filter @monkeyai/desktop test`
Expected: 失败。

- [ ] **Step 3：实现（要点）**

- `create(owner, scope, path)`：
  1. `runtimeRequest(M.workspaceStat.name, { sessionId, path })`。
  2. 若 `!exists` → throw；若 `size > 200*1024*1024` → throw `preview_too_large`。
  3. `fingerprint = size + ':' + mtimeMs`；`cacheGet(path, fingerprint)`。
  4. 未命中：`runtimeRequest(M.workspaceLink.name, { sessionId, path })` 得 URL → 流式 `http.get` 到临时文件（`cachePut`）。
  5. `const { baseUrl, token } = await ensureOfficePreview()`。
  6. `const id = randomUUID().replace(/-/g,'')`；`url = `${baseUrl}/p/${id}?t=${token}``。
  7. 后台 `streamPostToPreview(baseUrl, token, id, tempFile, basename)`（不 await）。
  8. 视图登记进 previews Map（与 HtmlPreviewHost 同款），返回 `{ id, url }`。
- `show/hide/capture/revoke`：直接复制 `html-preview-host.ts` 的 WebContentsView 逻辑（隔离分区 `persist:monkeyai-office-<accountId>`、权限拒绝、导航拦截、bounds、截图轮询），只把 `create` 换成返回 server URL。`revoke` 时并发 `DELETE /p/{id}`（best-effort）。
- `streamPostToPreview`：用 `http.request({ method:'POST', headers:{ 'x-filename': name } })`，`createReadStream(tempFile).pipe(req)`。

- [ ] **Step 4：跑测试 + 提交**

Run: `pnpm --filter @monkeyai/desktop test`
```bash
git add apps/desktop && git commit -m "feat(desktop): office preview host and create flow"
```

## Task C4：IPC + preload

**Files:**
- Modify: `apps/desktop/src/main/workspace-host.ts`
- Modify: `apps/desktop/src/preload/index.ts`
- Modify: `apps/desktop/scripts/workspace-host.test.mjs`

- [ ] **Step 1：加 IPC**

`workspace-host.ts`：实例化 `OfficePreviewHost`，注册：
```ts
handle('workspace:office-preview:create', (args): [unknown, string] => [scope(args[0]), text(args[1], ErrorCode.invalidPath, 8192)], async (event, value, path) => {
  const workspace = await sessionWorkspace(value)
  return office.create(ownerOf(event), workspace, path)
})
handle('workspace:office-preview:show', ..., (event, url, area) => office.show(ownerOf(event), url, area))
handle('workspace:office-preview:hide', ..., ...)
handle('workspace:office-preview:capture', ..., ...)
handle('workspace:office-preview:revoke', ..., (event, url) => office.revoke(ownerOf(event), url))
```
并把 `office.release(...)` 接入 `cleanup`、会话删除、账号切换、`before-quit`。

- [ ] **Step 2：preload**

`preload/index.ts` 加：
```ts
officePreview: {
  create: (scope, path) => ipcRenderer.invoke('workspace:office-preview:create', scope, path),
  show: (url, bounds) => ipcRenderer.invoke('workspace:office-preview:show', url, bounds),
  hide: url => ipcRenderer.invoke('workspace:office-preview:hide', url),
  capture: url => ipcRenderer.invoke('workspace:office-preview:capture', url),
  revoke: url => ipcRenderer.invoke('workspace:office-preview:revoke', url),
},
```

- [ ] **Step 3：协议错误码**

`packages/protocol/src/errors.ts` 加 `officePreviewUnavailable: 'office_preview_unavailable'`、`previewTooLarge: 'preview_too_large'`。

- [ ] **Step 4：跑测试 + 提交**

Run: `pnpm --filter @monkeyai/desktop test`
```bash
git add apps/desktop packages/protocol && git commit -m "feat(desktop): office preview ipc and preload"
```

---

# Phase D：host-bridge + web

## Task D1：`OfficePreviewHost` 接口

**Files:**
- Modify: `packages/host-bridge/src/workspace.ts`
- Modify: `packages/host-bridge/src/index.ts`

- [ ] **Step 1：加接口**

`workspace.ts`：
```ts
export interface OfficePreviewHost {
  create(scope: WorkspaceScope, path: string): Promise<{ id: string; url: string }>
  show(url: string, bounds: BrowserBounds): Promise<void>
  hide(url: string): Promise<void>
  capture(url: string): Promise<string>
  revoke(url: string): Promise<void>
}
```
`index.ts`：`HostApi` 加 `officePreview: OfficePreviewHost`；浏览器降级对象加：
```ts
officePreview: { create: unsupported, show: unsupported, hide: async () => {}, capture: unsupported, revoke: async () => {} },
```
导出类型。

- [ ] **Step 2：类型检查**

Run: `pnpm typecheck`
Expected: 通过。

- [ ] **Step 3：提交**

```bash
git add packages/host-bridge && git commit -m "feat(host-bridge): office preview host interface"
```

## Task D2：web 组件

**Files:**
- Create: `apps/web/src/features/workspace/OfficePreview.tsx`
- Create: `apps/web/src/features/workspace/OfficePreviewViewport.tsx`
- Create: `apps/web/src/features/workspace/office-preview.css`
- Create: `apps/web/test/office-preview.test.ts`

- [ ] **Step 1：写测试**

`apps/web/test/office-preview.test.ts`（照 `apps/web/test/design-artifact-preview.test.ts` 的 loader 模式）：mock `@/services/host` 的 `officePreview.create` 返回 `{ id, url }`；mount `OfficePreview`，断言渲染 `OfficePreviewViewport` 且传 url；非 electron 时渲染降级提示。

- [ ] **Step 2：跑测试确认失败**

Run: `pnpm --filter @monkeyai/web test -- office-preview`
Expected: 失败。

- [ ] **Step 3：实现**

`OfficePreview.tsx`：
```tsx
import { useEffect, useState } from 'react'
import type { WorkspaceScope } from '@monkeyai/host-bridge'
import { Spinner } from '@monkeyai/ui/components/spinner'
import { host } from '@/services/host'
import { OfficePreviewViewport } from './OfficePreviewViewport'
import './office-preview.css'

export function OfficePreview({ scope, path }: { scope: WorkspaceScope; path: string }) {
  const [state, setState] = useState<{ url?: string; error?: boolean } | null>(null)
  useEffect(() => {
    if (host.kind !== 'electron') { setState({ error: true }); return }
    let current = true, url: string | undefined
    void host.officePreview.create(scope, path).then(value => {
      if (!current) { void host.officePreview.revoke(value.url).catch(() => {}); return }
      url = value.url
      setState({ url: value.url })
    }).catch(() => { if (current) setState({ error: true }) })
    return () => { current = false; if (url) void host.officePreview.revoke(url).catch(() => {}) }
  }, [scope.accountId, scope.sessionId, path])
  if (state?.error) return <div className="file-panel-empty" role="alert">预览不可用</div>
  if (!state?.url) return <div className="file-panel-empty" role="status"><Spinner className="size-4" /></div>
  return <OfficePreviewViewport url={state.url} />
}
```

`OfficePreviewViewport.tsx`：
```tsx
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { host } from '@/services/host'
import { NativeViewport } from './NativeViewport'

export function OfficePreviewViewport({ url }: { url: string }) {
  const [error, setError] = useState(false)
  const { t } = useTranslation()
  return (
    <NativeViewport identity={url} snapshotKey={url} className="office-preview-viewport"
      show={bounds => host.officePreview.show(url, bounds)} hide={() => host.officePreview.hide(url)}
      capture={() => host.officePreview.capture(url)} onError={() => setError(true)}>
      {error && <div className="file-panel-empty" role="alert">{t('files.loadError')}</div>}
    </NativeViewport>
  )
}
```

`office-preview.css`：`@import './file-panel.css';` 类似 `.html-preview-viewport` 的样式（对齐现有 `native-viewport.css` 用法，view 占满容器）。

- [ ] **Step 4：跑测试 + 提交**

Run: `pnpm --filter @monkeyai/web test -- office-preview`
```bash
git add apps/web && git commit -m "feat(web): office preview components"
```

## Task D3：FileViewer office 分支

**Files:**
- Modify: `apps/web/src/features/workspace/FileViewer.tsx`
- Modify: `apps/web/test/workspace-files.test.ts`

- [ ] **Step 1：写测试**

在 `workspace-files.test.ts` 加：mock runtime 返回 `kind: 'unavailable', reason: 'binary'` 且 path 为 `.docx`；断言渲染 `OfficePreview`。

- [ ] **Step 2：跑测试确认失败**

Run: `pnpm --filter @monkeyai/web test -- workspace-files`
Expected: 失败。

- [ ] **Step 3：实现**

`FileViewer.tsx`：
```tsx
const OFFICE = /\.(docx|pptx|xlsx)$/i
// ...
const isOffice = OFFICE.test(file.path)
const hasPreview = data && (['html', 'markdown', 'image'].includes(data.kind) || isOffice)
// ...
) : mode === 'preview' && isOffice && active ? (
  <OfficePreview scope={scope} path={file.path} />
) : mode === 'preview' && data.kind === 'html' && htmlRequiresServer(data.content ?? '') ? (
  // ...原有分支
```
并在导入处加 `import { OfficePreview } from './OfficePreview'`。

- [ ] **Step 4：跑测试 + 提交**

Run: `pnpm --filter @monkeyai/web test -- workspace-files`
```bash
git add apps/web && git commit -m "feat(web): office file preview branch"
```

---

# Phase E：打包与验收

## Task E1：把 Rust bin 放进打包产物

**Files:**
- Modify: `scripts/package.mjs` / `scripts/runtime-go.mjs`（新增编译并复制 office-preview-server）
- Modify: `apps/desktop/src/main/runtime-bin.ts`（`officePreviewBin`）
- Modify: `scripts/package.test.mjs`（产物校验）

- [ ] **Step 1：编译脚本**

新增 `scripts/office-preview-server.mjs`：调 `cargo build --release -p office-preview-server`（`workdir` 指向 `../mso-preview-server`），把产物复制到 `apps/desktop/resources/bin/<os>-<arch>/office-preview-server[.exe]`。

- [ ] **Step 2：`runtime-bin.ts` 加导出**

```ts
export function officePreviewBin(): string {
  return override('MONKEYAI_OFFICE_PREVIEW_BIN') ?? bundled('office-preview-server')
}
```

- [ ] **Step 3：接入 `dev` 与 `package`**

`package.json` 的 `dev`/`package` 流程先跑编译脚本；`scripts/package.test.mjs` 增加“产物里含 office-preview-server”。

- [ ] **Step 4：验证**

Run: `pnpm package:linux`
Expected: 产物含 `Resources/bin/linux-x64/office-preview-server`；启动桌面应用能预览一个 `.docx`。

- [ ] **Step 5：提交**

```bash
git add scripts apps/desktop
git commit -m "build: bundle office preview server binary"
```

## Task E2：类型检查、Lint、全量契约

- [ ] **Step 1：跑仓库检查**

Run: `pnpm typecheck && pnpm check:layers && pnpm lint`
Expected: 通过（如有分层/命名问题按提示修复）。

- [ ] **Step 2：跑契约与相关测试**

Run: `pnpm runtime:go && pnpm --filter @monkeyai/contract test && pnpm --filter @monkeyai/web test && pnpm --filter @monkeyai/desktop test`
Expected: 通过。

- [ ] **Step 3：提交（若有修改）**

```bash
git add -A && git commit -m "chore: pass typecheck, lint and contract"
```

---

## Self-Review

**Spec coverage：**
- §3 进程模型 → C1、E1 ✓
- §4 数据流 → C3、C4、D2、D3 ✓
- §5.1–5.5 server 接口/状态/鉴权/字体/引擎 → A1–A10 ✓
- §6 预览页 → A7、A10 ✓
- §7 desktop main → C1–C4 ✓
- §8 缓存 → C2、C3 ✓
- §9 runtime → B1、B2 ✓
- §10 host-bridge/web → D1–D3 ✓
- §11 错误/超时/取消 → C1（退避）、C3（abort/revoke）、A3b/§11 ✓
- §12 打包 → E1 ✓
- §13 remote-runtime → B1/B2 的 URL 通道天然兼容（无需额外任务）✓
- §14 测试 → 各任务内测试 + E2 ✓
- §15 决策回执 → 全部覆盖 ✓

**Placeholder scan：** 无 TBD；A10 的资源获取给了具体获取路径与手动验证方式。

**Type consistency：** `OfficePreviewHost.create` 返回 `{ id, url }`（D1）与 C3/C4、D2 一致；`_monkeyai/workspace/stat` 返回 `{ path, exists, size, mtimeMs }`（B1）与 C3 指纹计算 `size:mtimeMs` 一致；`/p/{id}` 方法集合在 A3/A7/A8 合并为 `get(page).post(ingest).delete(delete_session)`。

**已知需要在执行中确认的点：**
- `pure-o2p` 的 `Format::from_extension` / `Options` 字段名以实际 crate 为准（Phase A 实现时对照 `crates/pure-o2p/src/api.rs`）。
- `font_substitution::FontSubstitutionProvider` API 以 `crates/font-substitution/src/lib.rs` 为准。
- `workspace.Stat` 中 `InputPath`/`Path` 的签名以 `apps/runtime/internal/workspace/workspace.go` 实际实现为准。
- pdf.js 的引入方式（普通 script vs module）以选择的发行版为准，A10 给了操作步骤。
