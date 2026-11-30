// [INPUT]: 真实写入的多轮会话、旧元数据、损坏的原始事件与完整或不可信的回放。
// [OUTPUT]: 验证自动与离线恢复、跨平台文件目标、尾部只追加一次和已提交日志缺失时的文件完整性。
// [POS]: 会话检查点恢复回归。使用临时目录和公开存储入口，不依赖现场编号或文件大小。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package store

import (
	"bytes"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"maps"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"

	"github.com/chaitin/MonkeyAI/runtime/internal/profilelock"
)

func legacyRecoveryFixture(t *testing.T, schema int) (*historyFixture, map[string]any) {
	t.Helper()
	f := newHistoryFixture(t)
	f.turn("first saved turn")
	f.start("scheduled task")
	f.event("model_delta", map[string]any{"text": "damaged delta"})
	f.event("tool_call", map[string]any{"id": "call", "name": "CronCreate", "input": map[string]any{"prompt": "9:30 查进度"}})
	f.event("tool_result", map[string]any{"id": "call", "content": map[string]any{"id": "job"}})
	f.finish()
	f.record("out", "session/destroy", map[string]any{})
	f.store.Release("session")
	var m map[string]any
	if err := json.Unmarshal(f.read("meta.json"), &m); err != nil {
		t.Fatal(err)
	}
	m["schema_version"] = schema
	m["taskSubjects"] = map[string]string{"manual": "原名称", "cron:job": "9"}
	return f, m
}

func putRecoveryMeta(f *historyFixture, m map[string]any) []byte {
	f.t.Helper()
	b, err := json.Marshal(m)
	if err != nil {
		f.t.Fatal(err)
	}
	f.write("meta.json", b)
	return b
}

func damageHistoryDelta(f *historyFixture) []byte {
	f.t.Helper()
	events := f.read("events.jsonl")
	target := []byte("damaged delta")
	if bytes.Count(events, target) != 1 {
		f.t.Fatal("fixture must contain exactly one target")
	}
	events = bytes.Replace(events, target, make([]byte, len(target)), 1)
	f.write("events.jsonl", events)
	return events
}

func TestLegacyCheckpointRecoversThroughNormalOpen(t *testing.T) {
	for _, schema := range []int{10, 11} {
		f, meta := legacyRecoveryFixture(t, schema)
		prefix := f.read("replay.jsonl")
		f.turn("after checkpoint")
		want := f.page(f.store, PageOptions{})
		withTail := f.read("replay.jsonl")
		f.store.Release("session")
		if schema == 11 {
			// 崩溃发生在新一轮第一条回放记录写到一半。
			prefix = withTail[:len(prefix)+15]
		}
		f.write("replay.jsonl", prefix)
		old := putRecoveryMeta(f, meta)
		events := damageHistoryDelta(f)
		reopened := f.open()
		for range 2 {
			page := f.page(reopened, PageOptions{})
			if !reflect.DeepEqual(page.Messages, want.Messages) || !reflect.DeepEqual(page.ToolCalls, want.ToolCalls) ||
				!maps.Equal(page.Session.TaskSubjects, map[string]string{"manual": "原名称", "cron:job": "9:30 查进度"}) {
				t.Fatal("恢复的消息、工具或名称不符")
			}
			reopened.Release("session")
			reopened = f.open()
		}
		if !bytes.Equal(events, f.read("events.jsonl")) || !bytes.Equal(withTail, f.read("replay.jsonl")) {
			t.Fatal("日志改变或尾部投影重复")
		}
		var updated savedMeta
		if err := json.Unmarshal(f.read("meta.json"), &updated); err != nil || *updated.SchemaVersion != SchemaVersion ||
			*updated.ReplayGeneration != meta["replay_generation"] || *updated.EventsOffset != int64(len(events)) {
			t.Fatal("持久检查点错误", err)
		}
		backups, err := filepath.Glob(f.path("meta.before-recovery-*.json"))
		if err != nil || len(backups) != 1 || !bytes.Equal(f.read(filepath.Base(backups[0])), old) {
			t.Fatal("原检查点备份错误", err)
		}
		f.store = reopened
		f.turn("continue")
		f.store.Release("session")
		if got := f.page(f.open(), PageOptions{}); len(got.Messages) != len(want.Messages)+2 {
			t.Fatal("恢复后无法继续追加并重开")
		}
	}
}

func TestLegacyCheckpointRecoveryRequiresConsistentEvidence(t *testing.T) {
	for _, tc := range []struct {
		name string
		edit func(*historyFixture, map[string]any)
	}{
		{"older_schema", func(_ *historyFixture, m map[string]any) { m["schema_version"] = 7 }},
		{"future_schema", func(_ *historyFixture, m map[string]any) { m["schema_version"] = SchemaVersion + 1 }},
		{"wrong_session", func(_ *historyFixture, m map[string]any) { m["engine_session_id"] = "another" }},
		{"wrong_generation", func(_ *historyFixture, m map[string]any) { m["replay_generation"] = "" }},
		{"unsettled", func(_ *historyFixture, m map[string]any) { m["last_event_seq"] = m["last_event_seq"].(float64) + 1 }},
		{"message_count", func(_ *historyFixture, m map[string]any) { m["message_count"] = 5 }},
		{"event_boundary", func(_ *historyFixture, m map[string]any) { m["events_offset"] = m["events_offset"].(float64) - 1 }},
		{"uncommitted_replay", func(f *historyFixture, _ map[string]any) {
			f.write("replay.jsonl", append(f.read("replay.jsonl"), 'x'))
		}},
		{"different_message", func(f *historyFixture, _ map[string]any) {
			f.write("replay.jsonl", bytes.ReplaceAll(f.read("replay.jsonl"), []byte("first saved turn"), []byte("other saved turn")))
		}},
		{"broken_tool_reference", func(f *historyFixture, _ map[string]any) {
			f.write("replay.jsonl", bytes.ReplaceAll(f.read("replay.jsonl"), []byte(`"toolCallId":"call"`), []byte(`"toolCallId":"void"`)))
		}},
		{"tail_corrupt", func(f *historyFixture, _ map[string]any) {
			f.write("events.jsonl", append(f.read("events.jsonl"), []byte("{broken}\n")...))
		}},
		{"tail_partial", func(f *historyFixture, _ map[string]any) {
			f.write("events.jsonl", append(f.read("events.jsonl"), '{'))
		}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			f, m := legacyRecoveryFixture(t, 10)
			f.create("healthy")
			damageHistoryDelta(f)
			tc.edit(f, m)
			meta := putRecoveryMeta(f, m)
			events, replay := f.read("events.jsonl"), f.read("replay.jsonl")
			s := f.open()
			for range 2 {
				if err := s.Prepare("session"); err == nil || !strings.Contains(err.Error(), "Invalid session event sequence") {
					t.Fatal("证据不足仍恢复会话", err)
				}
			}
			if _, err := s.Page("healthy", PageOptions{}); err != nil {
				t.Fatal("无关会话无法打开", err)
			}
			if !bytes.Equal(events, f.read("events.jsonl")) || !bytes.Equal(replay, f.read("replay.jsonl")) || !bytes.Equal(meta, f.read("meta.json")) {
				t.Fatal("校验失败改动了源数据")
			}
			if b, _ := filepath.Glob(f.path("meta.before-recovery-*.json")); len(b) != 0 {
				t.Fatal("未通过校验却备份或发布了元数据")
			}
		})
	}
}

func TestHealthyLegacyHistoryStillRebuildsFromEvents(t *testing.T) {
	f, m := legacyRecoveryFixture(t, 10)
	events := f.read("events.jsonl")
	f.write("events.jsonl", append(bytes.Clone(events), '{'))
	before := f.read("replay.jsonl")
	f.write("replay.jsonl", bytes.ReplaceAll(before, []byte("first saved turn"), []byte("other saved turn")))
	putRecoveryMeta(f, m)
	if err := f.open().Prepare("session"); err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(before, f.read("replay.jsonl")) || !bytes.Equal(events, f.read("events.jsonl")) {
		t.Fatal("健康原始事件应纠正错误回放并只截去未提交的尾行")
	}
	if matches, _ := filepath.Glob(f.path("meta.before-recovery-*.json")); len(matches) != 0 {
		t.Fatal("正常重建执行了故障恢复")
	}
}

func TestRebuildPreservesMissingCommittedTail(t *testing.T) {
	for _, damage := range []string{"zeroed", "truncated"} {
		t.Run(damage, func(t *testing.T) {
			f, m := legacyRecoveryFixture(t, 11)
			meta := putRecoveryMeta(f, m)
			events, replay := f.read("events.jsonl"), f.read("replay.jsonl")
			target := bytes.Index(events, []byte("damaged delta"))
			if target < 0 {
				t.Fatal("缺少测试事件")
			}
			start := bytes.LastIndexByte(events[:target], '\n') + 1
			damaged := bytes.Clone(events[:start])
			if damage == "zeroed" {
				damaged = append(damaged, make([]byte, len(events)-start)...)
			}
			f.write("events.jsonl", damaged)
			stamp, err := os.Stat(f.path("events.jsonl"))
			if err != nil {
				t.Fatal(err)
			}
			if ok, err := RecoverCheckpointOffline(f.root, "session"); ok || err == nil {
				t.Error("离线工具接受了缺失的已提交事件", err)
			}
			s := f.open()
			for range 2 {
				if err := s.Prepare("session"); err == nil {
					t.Fatal("重建接受了缺失的已提交事件")
				}
			}
			if failure, ok := s.failures["session"]; !ok || !failure.err.matches(f.path("events.jsonl")) {
				t.Fatal("重复打开会重新扫描同一份残缺日志")
			}
			if !bytes.Equal(damaged, f.read("events.jsonl")) || !bytes.Equal(replay, f.read("replay.jsonl")) || !bytes.Equal(meta, f.read("meta.json")) {
				t.Fatal("缺失已提交事件时改写了会话文件")
			}
			f.write("events.jsonl", events)
			if err := os.Chtimes(f.path("events.jsonl"), stamp.ModTime(), stamp.ModTime()); err != nil {
				t.Fatal(err)
			}
			if page := f.page(s, PageOptions{}); len(page.Messages) != 4 {
				t.Fatal("恢复原日志后仍无法读取完整历史")
			}
		})
	}
}

func TestOfflineRecoveryUsesSameCheckpointAndRequiresExclusiveProfile(t *testing.T) {
	f, m := legacyRecoveryFixture(t, 10)
	meta := putRecoveryMeta(f, m)
	if ok, err := RecoverCheckpointOffline(f.root, "session"); ok || err != nil || !bytes.Equal(meta, f.read("meta.json")) {
		t.Fatal("健康旧会话被修改", err)
	}
	events := damageHistoryDelta(f)
	replay := f.read("replay.jsonl")
	lock, err := profilelock.Acquire(f.root)
	if err != nil {
		t.Fatal(err)
	}
	ok, err := RecoverCheckpointOffline(f.root, "session")
	lock.Release()
	if err == nil || ok || !bytes.Equal(meta, f.read("meta.json")) {
		t.Fatal("未隔离正在使用的账号")
	}
	if ok, err = RecoverCheckpointOffline(f.root, "session"); !ok || err != nil {
		t.Fatal("离线恢复失败", err)
	}
	if ok, err = RecoverCheckpointOffline(f.root, "session"); ok || err != nil {
		t.Fatal("重复恢复", err)
	}
	page := f.page(f.open(), PageOptions{})
	if len(page.Messages) != 4 || page.Session.TaskSubjects["cron:job"] != "9:30 查进度" ||
		!bytes.Equal(events, f.read("events.jsonl")) || !bytes.Equal(replay, f.read("replay.jsonl")) {
		t.Fatal("离线恢复改写历史或丢失任务")
	}
}

func TestCheckpointBackupCanBeFixedWithoutRestart(t *testing.T) {
	f, m := legacyRecoveryFixture(t, 10)
	old := putRecoveryMeta(f, m)
	damageHistoryDelta(f)
	name := fmt.Sprintf("meta.before-recovery-%x.json", sha256.Sum256(old))
	f.write(name, []byte("different backup"))
	s := f.open()
	if err := s.Prepare("session"); err == nil || !bytes.Equal(old, f.read("meta.json")) || string(f.read(name)) != "different backup" {
		t.Fatal("备份冲突未停止发布", err)
	}
	if err := os.Remove(f.path(name)); err != nil {
		t.Fatal(err)
	}
	if err := s.Prepare("session"); err != nil || !bytes.Equal(old, f.read(name)) {
		t.Fatal("备份冲突解除后未恢复", err)
	}
}

func TestRebuiltToolInputUsesExactJSONValues(t *testing.T) {
	record := func(input string) *ReplayRecord {
		return &ReplayRecord{Message: &Message{}, ToolCalls: map[string]*ToolCall{"t": {Input: json.RawMessage(input)}}}
	}
	want := record(`{"a":true,"z":9007199254740993}`)
	if !sameRebuiltRecord(want, record(`{"z":9007199254740993, "a":true}`), t.TempDir()) {
		t.Fatal("对象键顺序改变了核对结果")
	}
	if sameRebuiltRecord(want, record(`{"z":9007199254740992,"a":true}`), t.TempDir()) {
		t.Fatal("核对时丢失了工具输入数字精度")
	}
}

func TestRebuiltRecordChecksWindowsFileTargetsOnOtherPlatforms(t *testing.T) {
	const cwd = `C:\work`
	if filepath.IsAbs(cwd) {
		t.Skip("在非 Windows 平台核对 Windows 回放")
	}
	record := func(path, uri string) *ReplayRecord {
		return &ReplayRecord{Message: &Message{
			Files: []FileChange{{Path: path}},
			Parts: []Part{{Type: "file", URI: uri}},
		}}
	}
	rebuilt := func() *ReplayRecord {
		return record(`C:\work/D:\dir\old\..\saved.txt`, "file:///C:%5Cwork%5Ca.png")
	}
	if !sameRebuiltRecord(record(`D:\dir\saved.txt`, "file:///C:/work/a.png"), rebuilt(), cwd) {
		t.Fatal("跨平台路径写法应能定位到同一文件")
	}
	if sameRebuiltRecord(record(`D:\dir\other.txt`, "file:///C:/work/a.png"), rebuilt(), cwd) {
		t.Fatal("接受了指向其他文件的改动记录")
	}
	if sameRebuiltRecord(record(`D:\dir\saved.txt`, "file:///C:/work/b.png"), rebuilt(), cwd) {
		t.Fatal("接受了指向其他文件的附件")
	}
	share := func() *ReplayRecord { return record(`C:\work/\\server\share\dir\..\saved.txt`, "") }
	if !sameRebuiltRecord(record(`\\server\share\saved.txt`, ""), share(), cwd) ||
		sameRebuiltRecord(record(`\\server\other\saved.txt`, ""), share(), cwd) {
		t.Fatal("跨平台核对未保留共享目录")
	}
}
