package app

import (
	"context"
	"encoding/json"
	"strings"
	"testing"

	"github.com/chaitin/MonkeyAI/runtime/internal/store"
)

func TestReadingHistoryKeepsSearchSourcesWithoutToolDetails(t *testing.T) {
	final := "回答"
	ended := int64(10)
	output := `{"outcome":"succeeded","data":[{"searchUrl":"https://www.rareui.com/","hits":[{"title":"Web Search","url":"https://www.rareui.com/components/websearch","snippet":"不应复制"},{"title":"同一网页","url":"https://www.rareui.com/components/websearch"},{"title":"不是网页","url":"file:///tmp/demo"}]}]}`
	tool := &store.ToolCall{ID: "search", Name: "mcp__monkey_browser__browser_research", Status: "completed", Output: &output}
	page := &store.HistoryPage{Session: &store.SessionInfo{ID: "s"}, Messages: []*store.Message{{ID: "reply", Role: "assistant", EndedAt: &ended, Parts: []store.Part{{Type: "thought"}, {Type: "tool_call", ToolCallID: "search"}, {Type: "text", Text: &final}}}}, ToolCalls: map[string]*store.ToolCall{"search": tool}}
	for _, mode := range []string{"open", "page", "steps"} {
		result, err := readingHistory(context.Background(), page, mode, "reply", nil)
		if err != nil {
			t.Fatal(err)
		}
		b, err := json.Marshal(result)
		if err != nil {
			t.Fatal(err)
		}
		var projected store.HistoryPage
		if err = json.Unmarshal(b, &projected); err != nil {
			t.Fatal(err)
		}
		call := projected.ToolCalls["search"]
		if call == nil || len(call.SearchSources) != 1 || call.SearchSources[0].Title != "Web Search" || call.Output != nil || !call.DeferredDetail || strings.Contains(string(b), "不应复制") {
			t.Fatalf("%s: %s", mode, b)
		}
	}
	if tool.SearchSources != nil || tool.Output == nil {
		t.Fatal("阅读投影改写了原记录")
	}
}
