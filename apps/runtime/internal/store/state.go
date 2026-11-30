// [INPUT]: 依赖会话元信息、JSON 字段合并及既有落盘接口。
// [OUTPUT]: 应用补丁并递增配置版本；专家身份及能力负载纳入版本，落盘失败保留诊断。
// [POS]: Store 的状态写入边界。管理器持锁时只写已发布的会话，缺失时由调用方锁外加载。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package store

import (
	"encoding/json"
	"errors"
	"maps"
	"path/filepath"
	"reflect"
)

// Delete 是 SetState 补丁里"去掉这个键"的哨兵。
var Delete = &struct{ deleted bool }{true}

// ErrSessionNotLoaded 表示调用方须先在管理器锁外加载会话。
var ErrSessionNotLoaded = errors.New("Session is not loaded")

// StatePatch 是对会话 meta 的一次修改：键是 SessionInfo 的 JSON 字段名，值为 Delete 时去掉该键。
type StatePatch map[string]any

func ConfigurationChanged(patch StatePatch) bool {
	for _, key := range []string{"mode", "expertId", "capabilities", "model", "thinking", "mediaImageModelId", "mediaVideoModelId", "resourcePreferences"} {
		if _, changed := patch[key]; changed {
			return true
		}
	}
	return false
}

// SetState 修改 meta/投影，不伪造引擎事件；finish 为真时把进行中的轮次收尾进 replay。返回新的视图修订号。
func (s *Store) SetState(id string, patch StatePatch, finish bool) (int64, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	st, err := s.state(id)
	if err != nil {
		return 0, err
	}
	if st == nil {
		return 0, errors.New("Session not found")
	}
	return s.setStateLocked(id, st, patch, finish)
}

// SetCachedState 避免在管理器锁内等待冷加载或重新打开已释放的会话。
func (s *Store) SetCachedState(id string, patch StatePatch, finish bool) (int64, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	st := s.cache[id]
	if st == nil {
		return 0, ErrSessionNotLoaded
	}
	return s.setStateLocked(id, st, patch, finish)
}

func (s *Store) setStateLocked(id string, st *state, patch StatePatch, finish bool) (int64, error) {
	if ConfigurationChanged(patch) {
		if st.info.ConfigurationRevision >= 1<<53-1 {
			return 0, errors.New("configuration_revision_exhausted")
		}
		patch = maps.Clone(patch)
		patch["configurationRevision"] = st.info.ConfigurationRevision + 1
	}
	if err := applyPatch(st.info, patch); err != nil {
		return 0, err
	}
	st.dirty = true
	if status, ok := patch["status"]; ok && status == "running" {
		st.info.LastError = ""
		st.info.LastErrorInTranscript = nil
	}
	if finish {
		if err := s.appendReplay(st, finishProjection(&st.projection, st.lastSeq, st.lastAt), filepath.Join(st.path, "replay.jsonl")); err != nil {
			return 0, err
		}
	}
	s.checkpoint(st)
	st.viewSeq++
	return st.viewSeq, s.flushLocked(id)
}

// applyPatch 与 Object.assign(info, patch) 一致：经 JSON 合并，Delete 去键，其余覆盖。
func applyPatch(info *SessionInfo, patch StatePatch) error {
	if len(patch) == 0 {
		return nil
	}
	data, err := json.Marshal(info)
	if err != nil {
		return err
	}
	var merged map[string]any
	if err := json.Unmarshal(data, &merged); err != nil {
		return err
	}
	for key, value := range patch {
		if value == Delete || value == nil {
			delete(merged, key)
			continue
		}
		merged[key] = value
	}
	encoded, err := json.Marshal(merged)
	if err != nil {
		return err
	}
	var next SessionInfo
	if err := json.Unmarshal(encoded, &next); err != nil {
		return err
	}
	next.normalize()
	// 只写真正变了的字段：会话记录和管理器里的实例是同一个对象，整体覆盖会把 ID、cwd 这些不变的字段也重写一遍，
	// 锁外读它们的地方（引擎调用前后取会话 id）就和任何一次状态写入构成数据竞争
	current := reflect.ValueOf(info).Elem()
	updated := reflect.ValueOf(&next).Elem()
	for i := 0; i < current.NumField(); i++ {
		if !current.Field(i).CanSet() {
			continue
		}
		if !reflect.DeepEqual(current.Field(i).Interface(), updated.Field(i).Interface()) {
			current.Field(i).Set(updated.Field(i))
		}
	}
	return nil
}
