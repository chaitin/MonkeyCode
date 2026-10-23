use crate::server::AppState;
use crate::session::Phase;
use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::response::sse::{Event, KeepAlive, Sse};
use futures_util::stream::Stream;
use std::convert::Infallible;
use std::sync::Arc;
use std::time::Duration;

pub async fn events(
    State(state): State<Arc<AppState>>,
    Path(id): Path<String>,
    Query(q): Query<super::server::TokenQuery>,
) -> Result<Sse<impl Stream<Item = Result<Event, Infallible>>>, (StatusCode, &'static str)> {
    if !q.ok(&state) {
        return Err((StatusCode::FORBIDDEN, "forbidden"));
    }
    if !crate::session::Session::valid_id(&id) {
        return Err((StatusCode::BAD_REQUEST, "bad id"));
    }
    let session = state.sessions.ensure(&id);
    session.lock().unwrap().touch();
    let token = q.t.clone().unwrap_or_default();
    let deadline = tokio::time::Instant::now() + state.sse_timeout;

    let stream = async_stream::stream! {
        // 轮询频率远高于进度变化频率；只推变化过的事件，避免同一值刷屏
        let mut last_progress: Option<String> = None;
        let mut last_state: Option<&'static str> = None;
        loop {
            let (phase, error, mime, received, total, percent, stage, font_warnings) = {
                let s = session.lock().unwrap();
                (
                    s.phase,
                    s.error.clone(),
                    s.mime.clone(),
                    s.received,
                    s.total,
                    s.progress,
                    s.progress_stage.clone(),
                    s.font_warnings.clone(),
                )
            };
            match phase {
                Phase::Ready => {
                    let mime = mime.unwrap_or_else(|| "application/octet-stream".into());
                    let doc = format!("/p/{id}/doc?t={token}");
                    let payload = serde_json::json!({ "mime": mime, "docUrl": doc, "fontWarnings": font_warnings }).to_string();
                    yield Ok(Event::default().event("ready").data(payload));
                    break;
                }
                Phase::Error => {
                    let payload =
                        serde_json::json!({ "code": "convert_failed", "message": error }).to_string();
                    yield Ok(Event::default().event("error").data(payload));
                    break;
                }
                other => {
                    if tokio::time::Instant::now() >= deadline {
                        let payload = serde_json::json!({
                            "code": "timeout",
                            "message": "conversion timed out",
                        })
                        .to_string();
                        yield Ok(Event::default().event("error").data(payload));
                        break;
                    }
                    if other == Phase::Uploading {
                        // 上传阶段给精确进度；客户端据此画进度条
                        let payload = serde_json::json!({
                            "phase": "uploading",
                            "received": received,
                            "total": total,
                        })
                        .to_string();
                        if last_progress.as_deref() != Some(payload.as_str()) {
                            last_progress = Some(payload.clone());
                            yield Ok(Event::default().event("progress").data(payload));
                        }
                    } else if other == Phase::Parsing {
                        // 解析阶段：pure-o2p 回调给的百分比 + 阶段名，另带文件总大小
                        let payload = serde_json::json!({
                            "phase": "parsing",
                            "percent": percent,
                            "stage": stage,
                            "total": total,
                        })
                        .to_string();
                        if last_progress.as_deref() != Some(payload.as_str()) {
                            last_progress = Some(payload.clone());
                            yield Ok(Event::default().event("progress").data(payload));
                        }
                    } else if last_state != Some("waiting") {
                        last_state = Some("waiting");
                        yield Ok(Event::default()
                            .event("state")
                            .data(serde_json::json!({ "phase": "waiting" }).to_string()));
                    }
                }
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
    };
    Ok(Sse::new(stream).keep_alive(KeepAlive::new().interval(Duration::from_secs(15))))
}
