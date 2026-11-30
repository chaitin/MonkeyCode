//! [INPUT]: 接收预览会话凭据、上传文件及 HTTP Range 请求。
//! [OUTPUT]: 提供受会话保护的预览页、进度与产物，以及随包十语和 PDF.js 脚本。
//! [POS]: 本机 Office 服务的路由入口；会话保存转换结果，页面负责语言选择。
//! [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md

use crate::session::{Phase, Session, SessionStore};
use axum::body::Body;
use axum::extract::{Path, Query, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::Router;
use futures_util::TryStreamExt;
use std::sync::Arc;

pub const MAX_FILE_BYTES: usize = 200 * 1024 * 1024;

pub struct AppState {
    pub token: String,
    pub sessions: SessionStore,
    /// SSE 等待 ready/error 的最长时间；超时推 error{code:timeout}。
    pub sse_timeout: std::time::Duration,
}

impl AppState {
    pub fn new(token: String) -> Self {
        Self {
            token,
            sessions: SessionStore::new(),
            sse_timeout: std::time::Duration::from_secs(120),
        }
    }
}

#[derive(serde::Deserialize)]
pub struct TokenQuery {
    pub t: Option<String>,
}

impl TokenQuery {
    pub fn ok(&self, state: &AppState) -> bool {
        self.t.as_deref() == Some(state.token.as_str())
    }
}

pub fn build_router(state: Arc<AppState>) -> Router {
    Router::new()
        .route("/healthz", get(healthz))
        .route("/p/{id}", get(page).post(ingest).delete(delete_session))
        .route("/p/{id}/events", get(crate::events::events))
        .route("/p/{id}/doc", get(doc))
        .route("/preview.js", get(preview_js))
        .route("/preview-locale.js", get(preview_locale))
        .route("/vendor/pdf.js", get(vendor_pdf))
        .route("/vendor/pdf.worker.js", get(vendor_pdf_worker))
        .with_state(state)
}

async fn healthz(
    State(state): State<Arc<AppState>>,
    Query(q): Query<TokenQuery>,
) -> impl IntoResponse {
    if q.ok(&state) {
        (StatusCode::OK, "ok")
    } else {
        (StatusCode::FORBIDDEN, "forbidden")
    }
}

async fn delete_session(
    State(state): State<Arc<AppState>>,
    Path(id): Path<String>,
    Query(q): Query<TokenQuery>,
) -> impl IntoResponse {
    if !q.ok(&state) {
        return (StatusCode::FORBIDDEN, "forbidden");
    }
    state.sessions.delete(&id);
    (StatusCode::OK, "deleted")
}

async fn page(
    State(state): State<Arc<AppState>>,
    Path(id): Path<String>,
    Query(q): Query<TokenQuery>,
) -> Response {
    if !q.ok(&state) {
        return Response::builder()
            .status(StatusCode::FORBIDDEN)
            .body(Body::from("forbidden"))
            .unwrap();
    }
    if !Session::valid_id(&id) {
        return Response::builder()
            .status(StatusCode::BAD_REQUEST)
            .body(Body::from("bad id"))
            .unwrap();
    }
    state.sessions.ensure(&id).lock().unwrap().touch();
    Response::builder()
        .status(StatusCode::OK)
        .header(axum::http::header::CONTENT_TYPE, "text/html; charset=utf-8")
        .header("Referrer-Policy", "no-referrer")
        .body(Body::from(include_str!("../static/preview.html")))
        .unwrap()
}

async fn preview_js() -> impl IntoResponse {
    (
        [(
            axum::http::header::CONTENT_TYPE,
            "application/javascript; charset=utf-8",
        )],
        include_str!("../static/preview.js"),
    )
}

async fn preview_locale() -> impl IntoResponse {
    (
        [(axum::http::header::CONTENT_TYPE, "application/javascript; charset=utf-8")],
        include_str!("../static/preview-locale.js"),
    )
}

// pdf.js 4.10 内部直接用 Promise.withResolvers（Chrome 119+），而预览视图可能跑在更老的
// 嵌入式 Chromium 里（OHOS ArkWeb 等），一调用就抛 TypeError。主线程与 worker 是两个独立全局，
// 各自需要一份，所以在两份脚本开头统一补上。
const PROMISE_WITH_RESOLVERS_POLYFILL: &str = concat!(
    r#"if ("function" != typeof Promise.withResolvers) { Promise.withResolvers = function () {"#,
    r#" let resolve, reject; const promise = new Promise(function (res, rej) { resolve = res; reject = rej; });"#,
    r#" return { promise: promise, resolve: resolve, reject: reject }; }; }"#,
    "\n",
);

/// 把 polyfill 拼到脚本最前面；vendor 文件本身保持原样，便于整体替换升级
fn with_polyfill(source: &'static [u8]) -> Vec<u8> {
    let mut body = Vec::with_capacity(PROMISE_WITH_RESOLVERS_POLYFILL.len() + source.len());
    body.extend_from_slice(PROMISE_WITH_RESOLVERS_POLYFILL.as_bytes());
    body.extend_from_slice(source);
    body
}

async fn vendor_pdf() -> impl IntoResponse {
    (
        [(
            axum::http::header::CONTENT_TYPE,
            "application/javascript; charset=utf-8",
        )],
        with_polyfill(include_bytes!("../static/vendor/pdf.js")),
    )
}

async fn vendor_pdf_worker() -> impl IntoResponse {
    (
        [(
            axum::http::header::CONTENT_TYPE,
            "application/javascript; charset=utf-8",
        )],
        with_polyfill(include_bytes!("../static/vendor/pdf.worker.js")),
    )
}

async fn ingest(
    State(state): State<Arc<AppState>>,
    Path(id): Path<String>,
    Query(q): Query<TokenQuery>,
    headers: HeaderMap,
    body: Body,
) -> impl IntoResponse {
    if !q.ok(&state) {
        return (StatusCode::FORBIDDEN, "forbidden");
    }
    if !Session::valid_id(&id) {
        return (StatusCode::BAD_REQUEST, "bad id");
    }
    let length = headers
        .get(axum::http::header::CONTENT_LENGTH)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.parse::<usize>().ok());
    if let Some(len) = length {
        if len > MAX_FILE_BYTES {
            return (StatusCode::PAYLOAD_TOO_LARGE, "too large");
        }
    }
    // 文件名可能含非 ASCII，客户端做了百分号编码，这里解码回真实文件名的扩展名。
    let _filename = headers
        .get("x-filename")
        .and_then(|v| v.to_str().ok())
        .map(percent_decode)
        .unwrap_or_else(|| "upload.docx".to_string());
    // 被显式 DELETE 的 id 不接受上传：直接拒绝，不落临时文件、不复活会话。
    let Some(session) = state.sessions.ensure_live(&id) else {
        return (StatusCode::GONE, "session deleted");
    };
    {
        // 有 Content-Length 就能给上传百分比，SSE 据此显示读取进度
        let mut s = session.lock().unwrap();
        s.set_phase(Phase::Uploading);
        s.received = 0;
        s.total = length.map(|value| value as u64);
    }
    let temp = crate::session::temp_path(&id);
    let mut file = match tokio::fs::File::create(&temp).await {
        Ok(f) => f,
        Err(_) => return (StatusCode::INTERNAL_SERVER_ERROR, "temp create failed"),
    };
    let mut stream = body.into_data_stream();
    let mut written: usize = 0;
    while let Some(chunk) = stream.try_next().await.transpose() {
        let chunk = match chunk {
            Ok(c) => c,
            Err(_) => {
                let _ = std::fs::remove_file(&temp);
                return (StatusCode::BAD_REQUEST, "upload interrupted");
            }
        };
        if state.sessions.is_deleted(&id) {
            drop(file);
            let _ = std::fs::remove_file(&temp);
            return (StatusCode::GONE, "session deleted");
        }
        written += chunk.len();
        if written > MAX_FILE_BYTES {
            drop(file);
            let _ = std::fs::remove_file(&temp);
            return (StatusCode::PAYLOAD_TOO_LARGE, "too large");
        }
        if tokio::io::AsyncWriteExt::write_all(&mut file, &chunk)
            .await
            .is_err()
        {
            let _ = std::fs::remove_file(&temp);
            return (StatusCode::INTERNAL_SERVER_ERROR, "temp write failed");
        }
        // 每个 chunk 更新一次已收字节；SSE 每 100ms 轮询，天然限频
        session.lock().unwrap().received = written as u64;
    }
    let _ = tokio::io::AsyncWriteExt::flush(&mut file).await;
    if state.sessions.is_deleted(&id) {
        drop(file);
        let _ = std::fs::remove_file(&temp);
        return (StatusCode::GONE, "session deleted");
    }
    {
        let mut s = session.lock().unwrap();
        s.temp_path = Some(temp);
    }

    let session_clone = session.clone();
    let state_clone = state.clone();
    let id_clone = id.clone();
    let filename_clone = _filename.clone();
    tokio::task::spawn_blocking(move || {
        if state_clone.sessions.is_deleted(&id_clone) {
            let _ = std::fs::remove_file(crate::session::temp_path(&id_clone));
            return;
        }
        let s = session_clone.lock().unwrap();
        if s.phase != Phase::Uploading {
            return;
        }
        let temp = match &s.temp_path {
            Some(p) => p.clone(),
            None => return,
        };
        drop(s);
        // PDF 上传的就是最终产物：不解析、不渲染，直接作为 doc 提供，交给前端的 pdf.js 页面加载。
        if is_pdf_filename(&filename_clone) {
            let doc = crate::session::doc_path(&id_clone);
            let moved = std::fs::rename(&temp, &doc)
                .or_else(|_| std::fs::copy(&temp, &doc).map(|_| ()));
            if moved.is_err() {
                let mut s = session_clone.lock().unwrap();
                s.error = Some("persist pdf failed".to_string());
                s.set_phase(Phase::Error);
                return;
            }
            let _ = std::fs::remove_file(&temp);
            if state_clone.sessions.is_deleted(&id_clone) {
                let _ = std::fs::remove_file(&doc);
                return;
            }
            let mut s = session_clone.lock().unwrap();
            s.doc_path = Some(doc);
            s.mime = Some("application/pdf".to_string());
            s.set_phase(Phase::Ready);
            return;
        }
        {
            let mut s = session_clone.lock().unwrap();
            s.progress = 0;
            s.progress_stage = None;
            s.set_phase(Phase::Parsing);
        }
        let bytes = match std::fs::read(&temp) {
            Ok(b) => b,
            Err(e) => {
                let mut s = session_clone.lock().unwrap();
                s.error = Some(format!("read temp failed: {e}"));
                s.set_phase(Phase::Error);
                return;
            }
        };
        // pure-o2p 的解析/排版进度回报进会话，SSE 据此画解析进度
        let progress_session = session_clone.clone();
        let progress = pure_o2p::Progress::new(move |stage: &'static str, fraction: f32| {
            if let Ok(mut s) = progress_session.lock() {
                s.progress = (fraction * 100.0).round().clamp(0.0, 100.0) as u8;
                s.progress_stage = Some(stage.to_string());
            }
        });
        match crate::convert::convert_bytes(&bytes, &filename_clone, Some(progress)) {
            Ok(out) => {
                let doc = crate::session::doc_path(&id_clone);
                let _ = std::fs::write(&doc, &out.bytes);
                // 转换期间可能收到 DELETE；写盘后再确认一次，避免留下孤儿产物。
                if state_clone.sessions.is_deleted(&id_clone) {
                    let _ = std::fs::remove_file(&doc);
                    let _ = std::fs::remove_file(&temp);
                    return;
                }
                let mut s = session_clone.lock().unwrap();
                s.doc_path = Some(doc);
                s.mime = Some(out.mime);
                s.font_warnings = out.font_warnings;
                s.set_phase(Phase::Ready);
            }
            Err(e) => {
                let mut s = session_clone.lock().unwrap();
                s.error = Some(e);
                s.set_phase(Phase::Error);
            }
        }
    });

    (StatusCode::ACCEPTED, "accepted")
}

async fn doc(
    State(state): State<Arc<AppState>>,
    Path(id): Path<String>,
    Query(q): Query<TokenQuery>,
    headers: HeaderMap,
) -> Response {
    if !q.ok(&state) {
        return Response::builder()
            .status(StatusCode::FORBIDDEN)
            .body(Body::from("forbidden"))
            .unwrap();
    }
    let session = match state.sessions.get(&id) {
        Some(s) => s,
        None => return Response::builder().status(StatusCode::NOT_FOUND).body(Body::empty()).unwrap(),
    };
    let (path, mime, ready) = {
        let mut s = session.lock().unwrap();
        let path = s.doc_path.clone();
        let mime = s.mime.clone();
        let ready = s.phase == Phase::Ready;
        if ready {
            s.touch();
        }
        (path, mime, ready)
    };
    if !ready {
        return Response::builder()
            .status(StatusCode::CONFLICT)
            .body(Body::from("not ready"))
            .unwrap();
    }
    let (Some(path), Some(mime)) = (path, mime) else {
        return Response::builder().status(StatusCode::NOT_FOUND).body(Body::empty()).unwrap();
    };
    let bytes = match tokio::fs::read(&path).await {
        Ok(b) => b,
        Err(_) => return Response::builder().status(StatusCode::NOT_FOUND).body(Body::empty()).unwrap(),
    };
    let total = bytes.len() as u64;
    let range_header = headers
        .get(axum::http::header::RANGE)
        .and_then(|v| v.to_str().ok());
    let builder = Response::builder()
        .header(axum::http::header::CONTENT_TYPE, mime)
        .header(axum::http::header::ACCEPT_RANGES, "bytes")
        .header("X-Content-Type-Options", "nosniff")
        .header("Referrer-Policy", "no-referrer");
    match parse_range(range_header, total) {
        RangeSpec::Full => builder
            .status(StatusCode::OK)
            .header(axum::http::header::CONTENT_LENGTH, total)
            .body(Body::from(bytes))
            .unwrap(),
        RangeSpec::Partial(start, end) => {
            let slice = bytes[start as usize..=end as usize].to_vec();
            builder
                .status(StatusCode::PARTIAL_CONTENT)
                .header(
                    axum::http::header::CONTENT_RANGE,
                    format!("bytes {start}-{end}/{total}"),
                )
                .header(axum::http::header::CONTENT_LENGTH, slice.len())
                .body(Body::from(slice))
                .unwrap()
        }
        RangeSpec::Unsatisfiable => builder
            .status(StatusCode::RANGE_NOT_SATISFIABLE)
            .header(
                axum::http::header::CONTENT_RANGE,
                format!("bytes */{total}"),
            )
            .body(Body::empty())
            .unwrap(),
    }
}

enum RangeSpec {
    Full,
    Partial(u64, u64),
    Unsatisfiable,
}

/// 解析单段 `Range: bytes=...` 请求。语法无法识别时按完整响应处理（RFC 9110）。
fn parse_range(header: Option<&str>, total: u64) -> RangeSpec {
    let Some(header) = header else {
        return RangeSpec::Full;
    };
    let Some(spec) = header.strip_prefix("bytes=") else {
        return RangeSpec::Full;
    };
    let Some((raw_start, raw_end)) = spec.split(',').next().unwrap_or("").trim().split_once('-')
    else {
        return RangeSpec::Full;
    };
    let (raw_start, raw_end) = (raw_start.trim(), raw_end.trim());
    let (start, end) = if raw_start.is_empty() {
        match raw_end.parse::<u64>() {
            Ok(0) => return RangeSpec::Unsatisfiable,
            Ok(n) => {
                if total == 0 {
                    return RangeSpec::Unsatisfiable;
                }
                let n = n.min(total);
                (total - n, total - 1)
            }
            Err(_) => return RangeSpec::Full,
        }
    } else {
        let start = match raw_start.parse::<u64>() {
            Ok(v) => v,
            Err(_) => return RangeSpec::Full,
        };
        let end = if raw_end.is_empty() {
            total.saturating_sub(1)
        } else {
            match raw_end.parse::<u64>() {
                Ok(v) => v,
                Err(_) => return RangeSpec::Full,
            }
        };
        (start, end)
    };
    if total == 0 || start >= total || start > end {
        RangeSpec::Unsatisfiable
    } else {
        RangeSpec::Partial(start, end.min(total - 1))
    }
}

/// 文件名是否为 PDF：PDF 已是最终产物，不需要 pure-o2p 转换。
fn is_pdf_filename(name: &str) -> bool {
    std::path::Path::new(name)
        .extension()
        .map(|e| e.eq_ignore_ascii_case("pdf"))
        .unwrap_or(false)
}

fn hex_value(byte: u8) -> Option<u8> {
    match byte {
        b'0'..=b'9' => Some(byte - b'0'),
        b'a'..=b'f' => Some(byte - b'a' + 10),
        b'A'..=b'F' => Some(byte - b'A' + 10),
        _ => None,
    }
}

/// 解码 `x-filename` 的百分号编码（客户端用 `encodeURIComponent`）；非法序列按原样保留。
fn percent_decode(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let (Some(high), Some(low)) = (hex_value(bytes[i + 1]), hex_value(bytes[i + 2])) {
                out.push(high * 16 + low);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

#[cfg(test)]
mod tests {
    use super::percent_decode;

    #[test]
    fn decodes_utf8_filename() {
        assert_eq!(percent_decode("H3C%E7%9A%84SSH%E9%85%8D%E7%BD%AE.docx"), "H3C的SSH配置.docx");
    }

    #[test]
    fn keeps_plain_and_invalid_sequences() {
        assert_eq!(percent_decode("plain.docx"), "plain.docx");
        assert_eq!(percent_decode("a%zz.docx"), "a%zz.docx");
    }
}
