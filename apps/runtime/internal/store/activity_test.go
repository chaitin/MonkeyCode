// [INPUT]: 依赖隔离会话存储 fixture、原始事件及持久化文件。
// [OUTPUT]: 验证关闭后的活动时间、列表倒读预算、旧摘要恢复和损坏时保留原时间。
// [POS]: store 活动时间回归；同时覆盖列表、检查点加载和历史重建。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package store

import (
	"bytes"
	"encoding/json"
	"os"
	"reflect"
	"strings"
	"testing"
)

const (
	activityAt        = "2026-09-08T00:00:01Z"
	destroyRequestAt  = "2026-09-08T00:00:02Z"
	destroyResponseAt = "2026-09-08T00:00:03Z"
)

func (f *historyFixture) recordDestroy() {
	f.t.Helper()
	for _, input := range []EventInput{
		{Direction: "out", At: destroyRequestAt, Message: json.RawMessage(`{"jsonrpc":"2.0","id":2,"method":"session/destroy","params":{"session_id":"session"}}`)},
		{Direction: "in", At: destroyResponseAt, RequestMethod: "session/destroy", Message: json.RawMessage(`{"jsonrpc":"2.0","id":2,"result":{}}`)},
	} {
		if _, err := f.store.Record("session", input); err != nil {
			f.t.Fatal(err)
		}
	}
}

// legacyActivityMeta 模拟旧版本：检查点与日志完好，但 updatedAt 被关闭回执覆盖。
func (f *historyFixture) legacyActivityMeta() map[string]any {
	f.t.Helper()
	f.store.Release("session")
	var meta map[string]any
	if err := json.Unmarshal(f.read("meta.json"), &meta); err != nil {
		f.t.Fatal(err)
	}
	meta["updatedAt"] = destroyResponseAt
	encoded, err := json.Marshal(meta)
	if err != nil {
		f.t.Fatal(err)
	}
	f.write("meta.json", encoded)
	return meta
}

func TestActivityTimeSurvivesDestroyAndReplay(t *testing.T) {
	for _, active := range []bool{false, true} {
		t.Run(map[bool]string{false: "empty", true: "completed"}[active], func(t *testing.T) {
			f := newHistoryFixture(t)
			want := "2026-09-08T00:00:00Z"
			if active {
				f.turn("last real activity")
				want = activityAt
			}
			f.recordDestroy()
			if got := f.store.List()[0].UpdatedAt; got != want {
				t.Fatalf("close changed activity time: %s, want %s", got, want)
			}
			f.store.Release("session")
			events := f.read("events.jsonl")
			if !bytes.Contains(events, []byte(`"requestMethod":"session/destroy"`)) {
				t.Fatal("destroy response missing from raw log")
			}
			if err := os.Remove(f.path("replay.jsonl")); err != nil {
				t.Fatal(err)
			}
			rebuilt := f.page(f.open(), PageOptions{})
			if rebuilt.Session.UpdatedAt != want {
				t.Fatalf("rebuild restored shutdown time: %s", rebuilt.Session.UpdatedAt)
			}
			if !bytes.Equal(events, f.read("events.jsonl")) {
				t.Fatal("rebuild changed raw events")
			}
		})
	}
}

func TestLegacyActivityRestoresListBeforeOpeningAndPersistsOnlyTime(t *testing.T) {
	f := newHistoryFixture(t)
	f.turn("last real activity")
	if _, err := f.store.SetState("session", StatePatch{
		"title": "用户的名字", "titleSource": "user", "pinned": true,
		"archivedAt": "2026-09-08T00:00:02Z", "mode": "plan", "projectId": "project",
	}, false); err != nil {
		t.Fatal(err)
	}
	f.recordDestroy()
	wantMeta := f.legacyActivityMeta()
	meta, events, replay := f.read("meta.json"), f.read("events.jsonl"), f.read("replay.jsonl")
	s := f.open()
	listed := s.List()
	if len(listed) != 1 || listed[0].UpdatedAt != activityAt {
		t.Fatalf("first list did not recover activity: %+v", listed)
	}
	if len(s.cache) != 0 || !bytes.Equal(meta, f.read("meta.json")) {
		t.Fatal("listing eagerly loaded or rewrote session metadata")
	}
	info, err := s.Get("session")
	if err != nil {
		t.Fatal(err)
	}
	if info.UpdatedAt != activityAt {
		t.Fatalf("checkpoint load kept shutdown time: %s", info.UpdatedAt)
	}
	var gotMeta map[string]any
	if err := json.Unmarshal(f.read("meta.json"), &gotMeta); err != nil {
		t.Fatal(err)
	}
	wantMeta["updatedAt"] = activityAt
	if !reflect.DeepEqual(gotMeta, wantMeta) {
		t.Fatalf("repair changed other metadata:\n got %v\nwant %v", gotMeta, wantMeta)
	}
	if !bytes.Equal(events, f.read("events.jsonl")) || !bytes.Equal(replay, f.read("replay.jsonl")) {
		t.Fatal("timestamp repair rewrote history")
	}
	s.Release("session")
	if got := f.open().List()[0].UpdatedAt; got != activityAt {
		t.Fatalf("second restart changed repaired time: %s", got)
	}
}

func TestLegacyActivityHandlesPendingTurnsAndUncommittedTails(t *testing.T) {
	f := newHistoryFixture(t)
	f.turn("completed")
	f.start("interrupted")
	f.event("model_delta", map[string]any{"text": "partial answer"})
	f.recordDestroy()
	meta := f.legacyActivityMeta()
	if meta["replay_applied_seq"] == meta["last_event_seq"] {
		t.Fatal("fixture must have a pending turn beyond its checkpoint")
	}
	events := f.read("events.jsonl")
	f.write("events.jsonl", append(append([]byte{}, events...), []byte(`{"partial":`)...))
	s := f.open()
	if got := s.List()[0].UpdatedAt; got != activityAt {
		t.Fatalf("pending summary kept shutdown time: %s", got)
	}
	page := f.page(s, PageOptions{})
	if page.Session.UpdatedAt != activityAt || page.Session.Status != "interrupted" || len(page.Messages) != 4 {
		t.Fatalf("pending recovery lost time, status or messages: %+v", page)
	}
	if !bytes.Equal(events, f.read("events.jsonl")) {
		t.Fatal("recovery must discard only the uncommitted tail")
	}
}

func TestLegacyActivityRepairsEmptySessions(t *testing.T) {
	f := newHistoryFixture(t)
	f.recordDestroy()
	f.legacyActivityMeta()
	s := f.open()
	if got := s.List()[0].UpdatedAt; got != "2026-09-08T00:00:00Z" {
		t.Fatalf("empty session must keep creation time: %s", got)
	}
}

func TestListBoundsUncommittedTailBeforeRestoringActivity(t *testing.T) {
	f := newHistoryFixture(t)
	f.turn("completed")
	f.start("interrupted")
	f.recordDestroy()
	f.legacyActivityMeta()
	events := f.read("events.jsonl")
	f.write("events.jsonl", append(bytes.Clone(events), bytes.Repeat([]byte{'x'}, listActivityBytes+100)...))
	s := f.open()
	if got := s.List()[0].UpdatedAt; got != destroyResponseAt {
		t.Fatalf("列表越过预算扫描未提交尾行，得到 %s", got)
	}
	page := f.page(s, PageOptions{})
	if page.Session.UpdatedAt != activityAt || !bytes.Equal(f.read("events.jsonl"), events) {
		t.Fatal("完整打开应恢复活动时间并只丢弃未提交尾行")
	}
}

func TestActivityRecoveryRejectsInvalidCreationTime(t *testing.T) {
	f := newHistoryFixture(t)
	f.recordDestroy()
	meta := f.legacyActivityMeta()
	meta["createdAt"] = "invalid"
	encoded, err := json.Marshal(meta)
	if err != nil {
		t.Fatal(err)
	}
	f.write("meta.json", encoded)
	var reported []error
	s, err := NewStore(f.root, func(_ string, err error) { reported = append(reported, err) })
	if err != nil {
		t.Fatal(err)
	}
	list := s.List()
	if len(list) != 1 || list[0].UpdatedAt != destroyResponseAt || len(reported) != 1 {
		t.Fatalf("invalid creation time used as fallback: %+v, %v", list, reported)
	}
}

func TestActivityRecoveryKeepsUncommittedEventsForNormalReplay(t *testing.T) {
	for _, pending := range []bool{false, true} {
		t.Run(map[bool]string{false: "complete checkpoint", true: "pending checkpoint"}[pending], func(t *testing.T) {
			f := newHistoryFixture(t)
			f.turn("completed")
			if pending {
				f.start("pending")
			}
			f.recordDestroy()
			meta := f.legacyActivityMeta()
			later := "2026-09-08T00:00:04Z"
			line, err := encodeLine(&Event{Version: 1, Seq: int64(meta["last_event_seq"].(float64)) + 1, At: later, Direction: "in",
				Message: json.RawMessage(`{"jsonrpc":"2.0","method":"turn/stopped","params":{"session_id":"session","stop_reason":"end_turn"}}`)})
			if err != nil {
				t.Fatal(err)
			}
			f.write("events.jsonl", append(f.read("events.jsonl"), line...))
			s := f.open()
			if got := s.List()[0].UpdatedAt; got != activityAt {
				t.Fatalf("summary crossed its committed event boundary: %s", got)
			}
			if got := f.page(s, PageOptions{}).Session.UpdatedAt; got != later {
				t.Fatalf("normal recovery lost the later activity: %s", got)
			}
		})
	}
}

func TestActivityRecoveryKeepsSummariesWithInvalidCheckpointFields(t *testing.T) {
	f := newHistoryFixture(t)
	f.turn("completed")
	f.recordDestroy()
	meta := f.legacyActivityMeta()
	meta["events_offset"] = "invalid"
	encoded, err := json.Marshal(meta)
	if err != nil {
		t.Fatal(err)
	}
	f.write("meta.json", encoded)
	list := f.open().List()
	if len(list) != 1 || list[0].UpdatedAt != destroyResponseAt {
		t.Fatalf("invalid checkpoint must not hide a readable summary: %+v", list)
	}
}

func TestActivityRecoveryPreservesNewerActivityAndExplicitMetadata(t *testing.T) {
	for _, newer := range []bool{false, true} {
		t.Run(map[bool]string{false: "explicit metadata", true: "new activity"}[newer], func(t *testing.T) {
			f := newHistoryFixture(t)
			f.turn("first activity")
			f.recordDestroy()
			want := "2026-09-08T00:00:04Z"
			if newer {
				_, err := f.store.Record("session", EventInput{Direction: "in", At: want,
					Message: json.RawMessage(`{"jsonrpc":"2.0","method":"turn/stopped","params":{"session_id":"session","stop_reason":"interrupted"}}`)})
				if err != nil {
					t.Fatal(err)
				}
			} else if _, err := f.store.SetState("session", StatePatch{"updatedAt": want}, false); err != nil {
				t.Fatal(err)
			}
			f.store.Release("session")
			if got := f.open().List()[0].UpdatedAt; got != want {
				t.Fatalf("recovery overwrote activity time: %s, want %s", got, want)
			}
		})
	}
}

func TestActivityRecoveryLeavesUnreadableEvidenceUntouched(t *testing.T) {
	for _, damage := range []string{"missing", "invalid json", "sequence gap", "invalid timestamp", "missing method"} {
		t.Run(damage, func(t *testing.T) {
			f := newHistoryFixture(t)
			f.turn("last real activity")
			f.recordDestroy()
			f.legacyActivityMeta()
			meta := f.read("meta.json")
			events := f.read("events.jsonl")
			switch damage {
			case "missing":
				if err := os.Remove(f.path("events.jsonl")); err != nil {
					t.Fatal(err)
				}
			case "invalid json":
				events = bytes.Replace(events, []byte(`"seq":4`), []byte(`"seq":?`), 1)
				f.write("events.jsonl", events)
			case "sequence gap":
				events = bytes.Replace(events, []byte(`"seq":4`), []byte(`"seq":9`), 1)
				f.write("events.jsonl", events)
			case "invalid timestamp":
				events = bytes.ReplaceAll(events, []byte(activityAt), []byte(strings.Repeat("x", len(activityAt))))
				f.write("events.jsonl", events)
			case "missing method":
				events = bytes.Replace(events, []byte(`"method":"turn/stopped"`), []byte(`"unused":"turn/stopped"`), 1)
				f.write("events.jsonl", events)
			}
			var reported []error
			s, err := NewStore(f.root, func(_ string, err error) { reported = append(reported, err) })
			if err != nil {
				t.Fatal(err)
			}
			list := s.List()
			if len(list) != 1 || list[0].UpdatedAt != destroyResponseAt || len(reported) != 1 {
				t.Fatalf("missing evidence must preserve metadata and report error: %+v, %v", list, reported)
			}
			if damage == "invalid timestamp" || damage == "missing method" {
				info, err := s.Get("session")
				if err != nil || info.UpdatedAt != destroyResponseAt || len(reported) != 2 {
					t.Fatalf("opening must preserve metadata when repair fails: %+v, %v, %v", info, err, reported)
				}
			}
			if !bytes.Equal(meta, f.read("meta.json")) {
				t.Fatal("failed repair changed metadata")
			}
			if damage != "missing" && !bytes.Equal(events, f.read("events.jsonl")) {
				t.Fatal("failed repair changed raw events")
			}
		})
	}
}

func TestInvalidActivityMetadataCannotBypassValidationThroughReplay(t *testing.T) {
	for _, recovery := range []string{"pending", "rebuild"} {
		for _, damage := range []string{"invalid timestamp", "missing method"} {
			t.Run(recovery+"/"+damage, func(t *testing.T) {
				f := newHistoryFixture(t)
				f.start("partial activity")
				f.event("model_delta", map[string]any{"text": "partial answer"})
				if recovery == "rebuild" {
					f.finish()
				}
				f.recordDestroy()
				f.legacyActivityMeta()
				meta, events := f.read("meta.json"), f.read("events.jsonl")
				if damage == "invalid timestamp" {
					events = bytes.ReplaceAll(events, []byte(activityAt), []byte(strings.Repeat("x", len(activityAt))))
				} else {
					events = bytes.Replace(events, []byte(`"method":"event/stream"`), []byte(`"unused":"event/stream"`), 1)
				}
				f.write("events.jsonl", events)
				if recovery == "rebuild" {
					if err := os.Remove(f.path("replay.jsonl")); err != nil {
						t.Fatal(err)
					}
				}
				s, err := NewStore(f.root, nil)
				if err != nil {
					t.Fatal(err)
				}
				if _, err := s.Get("session"); err == nil {
					t.Fatal("replay accepted invalid activity metadata")
				}
				if !bytes.Equal(meta, f.read("meta.json")) || !bytes.Equal(events, f.read("events.jsonl")) {
					t.Fatal("failed replay changed metadata or raw events")
				}
			})
		}
	}
}
