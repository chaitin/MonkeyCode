package session

import (
	"strings"
	"testing"

	"github.com/chaitin/MonkeyAI/runtime/internal/store"
)

func TestSearchSourcesSurviveToolOutputTruncation(t *testing.T) {
	output := `{"data":[{"summary":"` + strings.Repeat("s", ToolOutputPreviewChars) + `","hits":[{"title":"Web Search","url":"https://www.rareui.com/components/websearch"}]}]}`
	tool := &store.ToolCall{ID: "search", ParentToolCallID: "batch", Name: "browser_research", Status: "completed", Output: &output}
	u := toolCallUpdate(tool, true)
	meta := u["_meta"].(map[string]any)
	if sources, ok := meta["searchSources"].([]store.SearchSource); !ok || len(sources) != 1 || sources[0].Title != "Web Search" || meta["parentToolCallId"] != "batch" || strings.Contains(u["rawOutput"].(string), "rareui") {
		t.Fatal("截断预览丢失来源或父调用")
	}
	tool.Status = "failed"
	if store.SearchSourcePreview(tool) != nil {
		t.Fatal("失败结果不应生成来源")
	}
	tool.Status = "completed"
	tool.Name = "ExecuteCode"
	if store.SearchSourcePreview(tool) != nil {
		t.Fatal("脚本输出不应生成来源")
	}
}
