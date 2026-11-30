// [INPUT]: 使用磁盘会话、不同版本检查点与首屏读取入口。
// [OUTPUT]: 验证旧回放预览、其他会话可读，以及证据不符时舍弃预览。
// [POS]: 会话首屏的读取边界回归。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package store

import (
	"bytes"
	"encoding/json"
	"slices"
	"strings"
	"testing"
	"time"
)

func openingFixture(t *testing.T) (*historyFixture, map[string]any) {
	f := newHistoryFixture(t)
	for _, text := range []string{"第一问", "第二问", "第三问"} {
		f.turn(text)
	}
	f.store.Release("session")
	var m map[string]any
	if err := json.Unmarshal(f.read("meta.json"), &m); err != nil {
		t.Fatal(err)
	}
	m["schema_version"] = 8
	writeOpeningMeta(f, m)
	return f, m
}
func writeOpeningMeta(f *historyFixture, m map[string]any) {
	f.t.Helper()
	b, err := json.Marshal(m)
	if err != nil {
		f.t.Fatal(err)
	}
	f.write("meta.json", b)
}

func TestOpeningBeforeRebuild(t *testing.T) {
	f, _ := openingFixture(t)
	before := f.read("meta.json")
	events := f.read("events.jsonl")
	replay := f.read("replay.jsonl")
	opts := PageOptions{RecentTurns: 2}
	p, preview, err := f.store.OpeningPage("session", opts)
	if err != nil || !preview || p == nil {
		t.Fatalf("预览 %v %v", preview, err)
	}
	var texts, ids []string
	for _, m := range p.Messages {
		texts = append(texts, *m.Parts[0].Text)
		ids = append(ids, m.ID)
	}
	if !slices.Equal(texts, []string{"第二问", "reply: 第二问", "第三问", "reply: 第三问"}) || p.EventSeq != 0 || p.ToolCalls != nil || !bytes.Equal(before, f.read("meta.json")) || !bytes.Equal(events, f.read("events.jsonl")) || !bytes.Equal(replay, f.read("replay.jsonl")) {
		t.Fatal("预览改变了历史或轮次", texts)
	}
	full := f.page(f.store, opts)
	if full.EventSeq == 0 || len(full.Messages) != len(ids) || bytes.Equal(before, f.read("meta.json")) {
		t.Fatal("完整页未恢复")
	}
	for i, m := range full.Messages {
		if m.ID != ids[i] {
			t.Fatal("恢复改变了消息定位")
		}
	}
	first := f.page(f.store, PageOptions{MessageID: f.page(f.store, PageOptions{}).Messages[0].ID})
	if first.Messages[0].Role != "user" {
		t.Fatal("无法定位旧问答")
	}
}

func TestOpeningDoesNotWaitForAnotherSession(t *testing.T) {
	f, m := openingFixture(t)
	m["schema_version"] = SchemaVersion
	writeOpeningMeta(f, m)
	f.store.mu.Lock()
	defer f.store.mu.Unlock()
	done := make(chan bool, 1)
	go func() {
		p, preview, err := f.store.OpeningPage("session", PageOptions{RecentTurns: 2})
		done <- err == nil && preview && p != nil && len(p.Messages) == 4
	}()
	select {
	case ok := <-done:
		if !ok {
			t.Fatal("新格式会话在重建锁占用期间也应可读")
		}
	case <-time.After(time.Second):
		t.Fatal("首屏被另一会话的锁阻塞")
	}
}

func TestOpeningRejectsUnverifiedText(t *testing.T) {
	for _, damage := range []string{"身份", "来源", "版本", "代次", "区间", "尾行", "角色", "超限", "事件"} {
		t.Run(damage, func(t *testing.T) {
			f, m := openingFixture(t)
			switch damage {
			case "身份":
				m["id"] = "another"
			case "来源":
				m["engine_session_id"] = "another"
			case "版本":
				m["replay_version"] = 1
			case "代次":
				m["replay_generation"] = "invalid"
			case "事件":
				m["events_offset"] = 1
			default:
				b := f.read("replay.jsonl")
				lines := bytes.Split(bytes.TrimSuffix(b, []byte{'\n'}), []byte{'\n'})
				var r ReplayRecord
				if err := json.Unmarshal(lines[len(lines)-1], &r); err != nil {
					t.Fatal(err)
				}
				switch damage {
				case "区间":
					r.ToSeq = 1 << 30
				case "角色":
					r.Message.Role = "other"
				case "超限":
					v := strings.Repeat("x", openingReplayBytes)
					r.Message.Parts = []Part{{Type: "text", Text: &v}}
				}
				last, err := json.Marshal(r)
				if err != nil {
					t.Fatal(err)
				}
				lines[len(lines)-1] = last
				b = bytes.Join(lines, []byte{'\n'})
				if damage != "尾行" {
					b = append(b, '\n')
				}
				f.write("replay.jsonl", b)
				m["replay_bytes"] = len(b)
			}
			writeOpeningMeta(f, m)
			p, preview, err := f.store.OpeningPage("session", PageOptions{RecentTurns: 2})
			if err != nil || !preview || len(p.Messages) != 0 {
				t.Fatal("不应展示无法核实的旧记录", err)
			}
		})
	}
}
