use serde::Serialize;
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

pub const ID_RE_LEN: std::ops::RangeInclusive<usize> = 8..=64;
pub const SESSION_TTL: Duration = Duration::from_secs(30 * 60);

/// 上传临时文件的确定路径；DELETE 时据此清掉还没登记到会话上的在途文件。
pub fn temp_path(id: &str) -> PathBuf {
    std::env::temp_dir().join(format!("office-preview-{id}.bin"))
}

/// 转换产物文件的确定路径。
pub fn doc_path(id: &str) -> PathBuf {
    std::env::temp_dir().join(format!("office-preview-doc-{id}.bin"))
}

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
    pub font_warnings: Vec<String>,
    pub doc_path: Option<std::path::PathBuf>,
    pub temp_path: Option<std::path::PathBuf>,
    /// 上传进度：已收字节数与总字节数（总数为 None 时进度不可知）。
    pub received: u64,
    pub total: Option<u64>,
    /// 解析进度：百分比与该阶段的英文标识（由 pure-o2p 进度回调写入）。
    pub progress: u8,
    pub progress_stage: Option<String>,
    pub last_used: Instant,
}

impl Session {
    pub fn new(id: &str) -> Self {
        Self {
            id: id.to_string(),
            phase: Phase::Pending,
            error: None,
            mime: None,
            font_warnings: Vec::new(),
            doc_path: None,
            temp_path: None,
            received: 0,
            total: None,
            progress: 0,
            progress_stage: None,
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

    /// 标记会话刚被访问，刷新 TTL，避免正在查看的预览被清扫。
    pub fn touch(&mut self) {
        self.last_used = Instant::now();
    }
}

#[derive(Default)]
pub struct SessionStore {
    map: Mutex<HashMap<String, Arc<Mutex<Session>>>>,
    /// 被显式 DELETE 掉的 id。上传可以晚于 DELETE 到达，这里留痕是为了让
    /// 在途上传丢掉结果而不是把会话重新造出来（否则 sweep 永远看不到它）。
    deleted: Mutex<HashMap<String, Instant>>,
}

impl SessionStore {
    pub fn new() -> Self {
        Self::default()
    }

    /// 按需创建（页面/SSE 用）：未注册的合法 id 会得到 `pending` 会话。
    pub fn ensure(&self, id: &str) -> Arc<Mutex<Session>> {
        let mut map = self.map.lock().unwrap();
        map.entry(id.to_string())
            .or_insert_with(|| Arc::new(Mutex::new(Session::new(id))))
            .clone()
    }

    /// 只在会话未被显式删除时按需创建；已删除返回 `None`，供上传拒绝复活。
    pub fn ensure_live(&self, id: &str) -> Option<Arc<Mutex<Session>>> {
        if self.is_deleted(id) {
            return None;
        }
        Some(self.ensure(id))
    }

    pub fn get(&self, id: &str) -> Option<Arc<Mutex<Session>>> {
        self.map.lock().unwrap().get(id).cloned()
    }

    /// 会话是否已被显式 DELETE。
    pub fn is_deleted(&self, id: &str) -> bool {
        self.deleted.lock().unwrap().contains_key(id)
    }

    pub fn delete(&self, id: &str) {
        self.deleted
            .lock()
            .unwrap()
            .insert(id.to_string(), Instant::now());
        if let Some(session) = self.map.lock().unwrap().remove(id) {
            remove_session_files(&session);
        }
        // 在途上传可能还没把 temp_path 登记到会话上；这两个路径是确定的，直接清。
        let _ = std::fs::remove_file(temp_path(id));
        let _ = std::fs::remove_file(doc_path(id));
    }

    /// 删除空闲超过 TTL 的会话；返回删除的 id。
    pub fn sweep(&self, now: Instant) -> Vec<String> {
        self.deleted
            .lock()
            .unwrap()
            .retain(|_, at| now.duration_since(*at) < SESSION_TTL);
        let expired: Vec<(String, Arc<Mutex<Session>>)> = {
            let mut map = self.map.lock().unwrap();
            let mut expired = Vec::new();
            map.retain(|id, session| {
                let last_used = session.lock().unwrap().last_used;
                let keep = now.duration_since(last_used) < SESSION_TTL;
                if !keep {
                    expired.push((id.clone(), session.clone()));
                }
                keep
            });
            expired
        };
        for (_, session) in &expired {
            remove_session_files(session);
        }
        expired.into_iter().map(|(id, _)| id).collect()
    }
}

fn remove_session_files(session: &Arc<Mutex<Session>>) {
    let s = session.lock().unwrap();
    if let Some(path) = &s.temp_path {
        let _ = std::fs::remove_file(path);
    }
    if let Some(path) = &s.doc_path {
        let _ = std::fs::remove_file(path);
    }
}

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
        assert_eq!(store.get("idididid1").unwrap().lock().unwrap().phase, Phase::Pending);
        store.delete("idididid1");
        assert!(store.get("idididid1").is_none());
    }

    #[test]
    fn deleted_session_is_not_resurrected() {
        let store = SessionStore::new();
        store.ensure("tombstone1");
        store.delete("tombstone1");
        assert!(store.is_deleted("tombstone1"));
        assert!(store.get("tombstone1").is_none());
        assert!(store.ensure_live("tombstone1").is_none());
        // 未删除的 id 仍按需创建
        assert!(store.ensure_live("freshid123").is_some());
    }

    #[test]
    fn sweep_removes_idle_sessions_and_files() {
        let store = SessionStore::new();
        let path = std::env::temp_dir().join(format!("office-preview-sweep-{}.bin", std::process::id()));
        std::fs::write(&path, b"x").unwrap();
        let session = store.ensure("sweepid123");
        session.lock().unwrap().temp_path = Some(path.clone());
        // 空闲超过 TTL
        session.lock().unwrap().last_used = Instant::now() - SESSION_TTL - Duration::from_secs(1);
        let removed = store.sweep(Instant::now());
        assert_eq!(removed, vec!["sweepid123".to_string()]);
        assert!(store.get("sweepid123").is_none());
        assert!(!path.exists());
    }
}
