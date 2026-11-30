// [INPUT]: 依赖冻结的旧原生事件混合日志、临时会话目录和公开历史接口。
// [OUTPUT]: 验证旧格式重建、中断与插话边界、当前格式回声、工具保真和活动时间。已提交事件缺失时保留旧回放。
// [POS]: store 历史格式回归；合成样本独立于用户数据，覆盖升级和后续追加。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package store

import (
	"bytes"
	"encoding/json"
	"os"
	"path/filepath"
	"reflect"
	"testing"
)

func nativeHistoryFixture(t *testing.T) *historyFixture {
	t.Helper()
	data, err := os.ReadFile(filepath.Join("..", "..", "..", "..", "packages", "contract", "vectors", "native-history.json"))
	if err != nil {
		t.Fatal(err)
	}
	var fixture struct {
		Files map[string]string `json:"files"`
	}
	if err := json.Unmarshal(data, &fixture); err != nil {
		t.Fatal(err)
	}
	f := newHistoryFixture(t)
	f.store.Release("session")
	for name, data := range fixture.Files {
		f.write(name, []byte(data))
	}
	return f
}

func writeNativeHistoryLines(t *testing.T, f *historyFixture, lines [][]byte) []byte {
	t.Helper()
	var events []byte
	for i, line := range lines {
		var event map[string]json.RawMessage
		if err := json.Unmarshal(line, &event); err != nil {
			t.Fatal(err)
		}
		event["seq"], _ = json.Marshal(i + 1)
		encoded, err := json.Marshal(event)
		if err != nil {
			t.Fatal(err)
		}
		events = append(events, append(encoded, '\n')...)
	}
	// 这些事件组成独立的旧历史，从空检查点开始。原样本已提交的六条消息属于另一段历史。
	var m metaFile
	if err := json.Unmarshal(f.read("meta.json"), &m); err != nil {
		t.Fatal(err)
	}
	m.LastEventSeq, m.ReplayAppliedSeq, m.EventsOffset = 0, 0, 0
	m.MessageCount, m.ReplayBytes, m.ViewSeq = 0, 0, 0
	if err := writeJSON(f.path("meta.json"), m); err != nil {
		t.Fatal(err)
	}
	f.write("replay.jsonl", nil)
	f.write("events.jsonl", events)
	return events
}

func TestNativeHistoryRebuildsMixedLog(t *testing.T) {
	for _, damage := range []string{"outdated", "missing", "truncated"} {
		t.Run(damage, func(t *testing.T) {
			f := nativeHistoryFixture(t)
			events := f.read("events.jsonl")
			var want []*Message
			for _, line := range bytes.Split(bytes.TrimSpace(f.read("replay.jsonl")), []byte("\n")) {
				var record ReplayRecord
				if err := json.Unmarshal(line, &record); err != nil {
					t.Fatal(err)
				}
				want = append(want, record.Message)
			}
			if damage != "outdated" {
				var meta metaFile
				if err := json.Unmarshal(f.read("meta.json"), &meta); err != nil {
					t.Fatal(err)
				}
				meta.SchemaVersion = SchemaVersion
				if err := writeJSON(f.path("meta.json"), meta); err != nil {
					t.Fatal(err)
				}
				if damage == "missing" {
					if err := os.Remove(f.path("replay.jsonl")); err != nil {
						t.Fatal(err)
					}
				} else {
					f.write("replay.jsonl", []byte("{"))
				}
			}
			recovered := f.open()
			page := f.page(recovered, PageOptions{})
			if !reflect.DeepEqual(page.Messages, want) {
				t.Fatalf("mixed history changed messages: got %+v, want %+v", page.Messages, want)
			}
			if page.Session.Status != "idle" || page.Session.Title == nil || *page.Session.Title != "保留的会话标题" || page.Session.Context == nil || page.Session.Context.Used != 123 {
				t.Fatalf("lost session state: %+v", page.Session)
			}
			tool, err := recovered.ToolCall("session", "native-tool")
			if err != nil || tool == nil || tool.Status != "completed" || tool.Output == nil || *tool.Output != "legacy output\n完整输出" || string(tool.Input) != `{"command":"printf legacy"}` {
				t.Fatalf("lost native tool: %+v, %v", tool, err)
			}
			if title, source, ok := recovered.GeneratedTitle("session"); !ok || source != "prompt" || title != "旧格式的第一条输入" {
				t.Fatalf("native title: %q, %q, %v", title, source, ok)
			}
			recovered.Release("session")
			again := f.open()
			if got := f.page(again, PageOptions{}); !reflect.DeepEqual(got.Messages, page.Messages) || !reflect.DeepEqual(got.ToolCalls, page.ToolCalls) {
				t.Fatal("second open changed or duplicated history")
			}
			if !bytes.Equal(events, f.read("events.jsonl")) {
				t.Fatal("recovery rewrote original events")
			}
			f.store = again
			f.turn("恢复后继续对话")
			f.store.Release("session")
			continued := f.page(f.open(), PageOptions{})
			if len(continued.Messages) != 8 || continued.Messages[6].ID != "u-turn-15" || !reflect.DeepEqual(continued.Messages[:6], want) {
				t.Fatal("new turn replaced, duplicated or joined restored history")
			}
			if !bytes.HasPrefix(f.read("events.jsonl"), events) {
				t.Fatal("continuing changed existing raw events")
			}
		})
	}
}

func TestNativeHistoryActivityAtCheckpoint(t *testing.T) {
	f := nativeHistoryFixture(t)
	lines := bytes.Split(f.read("events.jsonl"), []byte("\n"))
	writeNativeHistoryLines(t, f, lines[:11])
	f.store = f.open()
	page := f.page(f.store, PageOptions{})
	if len(page.Messages) != 4 || page.Session.Status != "idle" {
		t.Fatalf("native-only recovery: %+v", page)
	}
	f.recordDestroy()
	f.legacyActivityMeta()
	events, replay := f.read("events.jsonl"), f.read("replay.jsonl")
	reopened := f.open()
	const want = "2026-09-08T00:00:01.010Z"
	list := reopened.List()
	if len(list) != 1 || list[0].UpdatedAt != want {
		t.Fatalf("native activity was rejected: %+v", list)
	}
	if got := f.page(reopened, PageOptions{}); got.Session.UpdatedAt != want || !reflect.DeepEqual(got.Messages, page.Messages) {
		t.Fatalf("checkpoint lost native history or activity: %+v", got)
	}
	if !bytes.Equal(events, f.read("events.jsonl")) || !bytes.Equal(replay, f.read("replay.jsonl")) {
		t.Fatal("activity recovery changed raw events or replay")
	}
}

func TestNativeHistoryKeepsCommittedReplayWhenEventsAreMissing(t *testing.T) {
	f := nativeHistoryFixture(t)
	meta, replay := f.read("meta.json"), f.read("replay.jsonl")
	lines := bytes.SplitAfter(f.read("events.jsonl"), []byte("\n"))
	short := bytes.Join(lines[:11], nil)
	f.write("events.jsonl", short)
	if err := f.open().Prepare("session"); err == nil {
		t.Fatal("缺失已提交事件时接受了较短的旧历史")
	}
	if !bytes.Equal(short, f.read("events.jsonl")) || !bytes.Equal(replay, f.read("replay.jsonl")) || !bytes.Equal(meta, f.read("meta.json")) {
		t.Fatal("旧历史的原始日志、回放或检查点被覆盖")
	}
}

func TestNativeHistorySeparatesInputsWithoutTurnDone(t *testing.T) {
	for _, failed := range []bool{false, true} {
		name := "interrupted"
		if failed {
			name = "error"
		}
		t.Run(name, func(t *testing.T) {
			f := nativeHistoryFixture(t)
			lines := bytes.Split(f.read("events.jsonl"), []byte("\n"))
			// 中断和报错可能没有 turn_done；下一次输入仍然是独立轮次。
			selected := append([][]byte{}, lines[:4]...)
			if failed {
				selected = append(selected, []byte(`{"type":"error","session_id":"session","timestamp":1788825601004,"data":{"error":"legacy failure"}}`))
			}
			selected = append(selected, lines[8:11]...)
			events := writeNativeHistoryLines(t, f, selected)
			recovered := f.open()
			page := f.page(recovered, PageOptions{})
			if len(page.Messages) != 4 || page.Messages[2].Role != "user" || page.Messages[2].Parts[0].Text == nil || *page.Messages[2].Parts[0].Text != "旧格式的第二条输入" {
				t.Fatalf("input was lost or merged after %s: %+v", name, page.Messages)
			}
			if tool := page.ToolCalls["native-tool"]; tool == nil || tool.Status != "failed" || tool.EndedAt == nil {
				t.Fatalf("unfinished tool crossed the input boundary: %+v", tool)
			}
			if page.Session.Status != "idle" || page.Session.LastError != "" {
				t.Fatalf("previous failure leaked into the completed turn: %+v", page.Session)
			}
			if failed {
				found := false
				for _, part := range page.Messages[1].Parts {
					found = found || part.Type == "error" && part.RawError == "legacy failure"
				}
				if !found {
					t.Fatal("previous turn lost its error detail")
				}
			}
			recovered.Release("session")
			if again := f.page(f.open(), PageOptions{}); !reflect.DeepEqual(page.Messages, again.Messages) || !reflect.DeepEqual(page.ToolCalls, again.ToolCalls) {
				t.Fatal("reopening changed native input boundaries")
			}
			if !bytes.Equal(events, f.read("events.jsonl")) {
				t.Fatal("recovery changed original events")
			}
		})
	}
}

func TestNativeHistorySteerKeepsToolInOriginalTurn(t *testing.T) {
	f := nativeHistoryFixture(t)
	lines := bytes.Split(f.read("events.jsonl"), []byte("\n"))
	selected := append([][]byte{}, lines[:4]...)
	selected = append(selected, []byte(`{"type":"user_message","session_id":"session","timestamp":1788825601003,"data":{"source":"steer","message":"旧格式插话"}}`))
	selected = append(selected, lines[4:8]...)
	events := writeNativeHistoryLines(t, f, selected)
	recovered := f.open()
	page := f.page(recovered, PageOptions{})
	if len(page.Messages) != 4 || page.Messages[2].ID != "u-steer-5" || page.Messages[2].Origin == nil || page.Messages[2].Origin.Type != "steer" {
		t.Fatalf("native steer became a new turn: %+v", page.Messages)
	}
	if tool := page.ToolCalls["native-tool"]; tool == nil || tool.Status != "completed" || tool.Output == nil || *tool.Output != "legacy output\n完整输出" {
		t.Fatalf("steer interrupted the original tool: %+v", tool)
	}
	recovered.Release("session")
	for _, line := range bytes.Split(bytes.TrimSpace(f.read("replay.jsonl")), []byte("\n")) {
		var record ReplayRecord
		if err := json.Unmarshal(line, &record); err != nil {
			t.Fatal(err)
		}
		if record.FromSeq != 1 || record.ToSeq != 9 {
			t.Fatalf("steer split the original turn: %d..%d", record.FromSeq, record.ToSeq)
		}
	}
	if again := f.page(f.open(), PageOptions{}); !reflect.DeepEqual(page.Messages, again.Messages) || !reflect.DeepEqual(page.ToolCalls, again.ToolCalls) {
		t.Fatal("reopening changed native steer")
	}
	if !bytes.Equal(events, f.read("events.jsonl")) {
		t.Fatal("steer recovery changed original events")
	}
}

func TestCurrentHistoryEchoRemainsInOriginalTurn(t *testing.T) {
	f := newHistoryFixture(t)
	f.start("当前格式输入")
	f.event("user_message", map[string]any{"message": "当前格式输入"})
	f.event("model_delta", map[string]any{"text": "当前格式回复"})
	f.finish()
	want := f.page(f.store, PageOptions{}).Messages
	if len(want) != 2 {
		t.Fatalf("unexpected live message count: %d", len(want))
	}
	f.store.Release("session")
	if err := os.Remove(f.path("replay.jsonl")); err != nil {
		t.Fatal(err)
	}
	if got := f.page(f.open(), PageOptions{}).Messages; !reflect.DeepEqual(got, want) {
		t.Fatalf("current input echo was split during recovery: %+v", got)
	}
}

func TestNativeHistoryRejectsCorruptionWithoutRewriting(t *testing.T) {
	for _, damage := range []string{"gap", "timestamp missing", "timestamp string", "timestamp negative", "timestamp overflow", "type missing", "session missing", "data invalid", "version null", "version zero", "message null"} {
		t.Run(damage, func(t *testing.T) {
			f := nativeHistoryFixture(t)
			lines := bytes.Split(f.read("events.jsonl"), []byte("\n"))
			var first map[string]any
			if err := json.Unmarshal(lines[0], &first); err != nil {
				t.Fatal(err)
			}
			switch damage {
			case "gap":
				first["seq"] = 2
			case "timestamp missing":
				delete(first, "timestamp")
			case "timestamp string":
				first["timestamp"] = "1788825601000"
			case "timestamp negative":
				first["timestamp"] = -1
			case "timestamp overflow":
				first["timestamp"] = int64(253402300800000)
			case "type missing":
				delete(first, "type")
			case "session missing":
				delete(first, "session_id")
			case "data invalid":
				first["data"] = "not an object"
			case "version null":
				first["version"] = nil
			case "version zero":
				first["version"] = 0
			case "message null":
				first["message"] = nil
			}
			encoded, err := json.Marshal(first)
			if err != nil {
				t.Fatal(err)
			}
			lines[0] = encoded
			f.write("events.jsonl", bytes.Join(lines, []byte("\n")))
			before := map[string][]byte{}
			for _, name := range []string{"meta.json", "events.jsonl", "replay.jsonl"} {
				before[name] = f.read(name)
			}
			if _, err := f.open().Page("session", PageOptions{}); err == nil {
				t.Fatal("corrupt record was accepted as native history")
			}
			for name, original := range before {
				if !bytes.Equal(original, f.read(name)) {
					t.Fatalf("failed recovery changed %s", name)
				}
			}
		})
	}
}
