package store

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"image"
	"image/png"
	"reflect"
	"testing"
)

func TestFinalAnswerOwnsSearchSourcesAcrossPagesAndRebuild(t *testing.T) {
	f := newHistoryFixture(t)
	f.start("联网搜索")
	one := SearchSource{Title: "Web Search", URL: "https://www.rareui.com/components/websearch"}
	two := SearchSource{Title: "Rare UI", URL: "https://www.rareui.com/"}
	want := []SearchSource{one, two}
	search := func(id string, hits []SearchSource, failed bool) {
		f.event("tool_call", map[string]any{"id": id, "name": "mcp__monkey_browser__browser_research"})
		f.event("tool_result", map[string]any{"id": id, "content": map[string]any{"data": []any{map[string]any{"hits": hits}}}, "is_error": failed})
	}
	search("first", []SearchSource{one}, false)
	search("second", want, false)
	search("failed", []SearchSource{{Title: "失败的查询", URL: "https://www.rareui.com/components"}}, true)
	var buf bytes.Buffer
	if err := png.Encode(&buf, image.NewRGBA(image.Rect(0, 0, 20, 20))); err != nil {
		t.Fatal(err)
	}
	icon := "data:image/png;base64," + base64.StdEncoding.EncodeToString(buf.Bytes())
	f.event("tool_call", map[string]any{"id": "read-page", "name": "mcp__monkey_browser__browser_builtin_open"})
	f.event("tool_result", map[string]any{"id": "read-page", "content": map[string]any{"outcome": "succeeded", "data": map[string]any{"url": one.URL, "favicon": icon}}})
	want[0].Favicon, want[1].Favicon = icon, icon
	f.event("user_message", map[string]any{"source": "steer", "message": "继续"})
	f.event("model_delta", map[string]any{"text": "最终回答"})
	stop := f.recordAt("in", "turn/stopped", map[string]any{"stop_reason": "end_turn"}, "2026-09-08T00:00:02Z")
	if len(stop.MessageTimings) != 2 || len(stop.MessageTimings[0].SearchSources) != 0 || !reflect.DeepEqual(stop.MessageTimings[1].SearchSources, want) {
		t.Fatalf("实时收尾：%+v", stop.MessageTimings)
	}
	id := stop.MessageTimings[1].ID
	check := func(s *Store, options PageOptions) {
		t.Helper()
		p := f.page(s, options)
		found := false
		for _, m := range p.Messages {
			if m.ID == id {
				found = true
				if !reflect.DeepEqual(m.SearchSources, want) {
					t.Fatalf("最终回答缺少来源：%+v", m.SearchSources)
				}
			} else if len(m.SearchSources) > 0 {
				t.Fatalf("来源挂到了其他消息：%s", m.ID)
			}
		}
		if !found {
			t.Fatal("没有读到最终回答")
		}
	}
	twoMessages := 2.0
	check(f.store, PageOptions{Limit: &twoMessages}) // 仅含插话与最终回答，没有搜索步骤。
	f.turn("这一轮不搜索")
	jump := PageOptions{MessageID: id, Limit: &twoMessages}
	if p := f.page(f.store, jump); len(p.ToolCalls) != 0 || p.Messages[0].ID != id {
		t.Fatal("跳转应从最终回答开始，不带上一页的工具")
	}
	check(f.store, jump)
	check(f.store, PageOptions{})

	// 模拟旧版本的检查点与没有来源字段的派生记录，再从原始事件迁移。
	f.store.Release("session")
	original := f.read("events.jsonl")
	old := bytes.Split(bytes.TrimSpace(f.read("replay.jsonl")), []byte{'\n'})
	for i, line := range old {
		var rec ReplayRecord
		if err := json.Unmarshal(line, &rec); err != nil {
			t.Fatal(err)
		}
		rec.Message.SearchSources = nil
		b, err := json.Marshal(rec)
		if err != nil {
			t.Fatal(err)
		}
		old[i] = b
	}
	replay := append(bytes.Join(old, []byte{'\n'}), '\n')
	f.write("replay.jsonl", replay)
	var meta metaFile
	if err := json.Unmarshal(f.read("meta.json"), &meta); err != nil {
		t.Fatal(err)
	}
	meta.SchemaVersion = 12
	meta.ReplayBytes = int64(len(replay))
	b, err := json.Marshal(meta)
	if err != nil {
		t.Fatal(err)
	}
	f.write("meta.json", b)
	check(f.open(), jump)
	if !bytes.Equal(original, f.read("events.jsonl")) {
		t.Fatal("迁移不应改写对话原始记录")
	}
}
