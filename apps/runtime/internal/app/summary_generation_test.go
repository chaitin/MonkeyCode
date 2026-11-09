// [INPUT]: 真实 ACP 设置路由和隔离的本机偏好。
// [OUTPUT]: 验证摘要生成开关经参数校验保存、独立展示偏好及错误请求不产生部分修改。
// [POS]: 摘要生成设置的应用回归。
// [PROTOCOL]: 变更时检查 guidelines.md。
package app

import (
	"context"
	"testing"

	"github.com/chaitin/MonkeyAI/runtime/internal/access"
)

func TestSummaryGenerationConfigurationRPC(t *testing.T) {
	a, auth := configApp(t, access.SessionRead, access.ResourcesManage)
	wire := newRemoteTestTransport()
	conn, err := a.ConnectRemote(context.Background(), wire, auth)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(conn.Close)
	for _, enabled := range []bool{false, true} {
		reply, _ := fileProjectionRPC(t, wire, "_monkeyai/config/display/set", map[string]any{"tool_use_summaries": enabled})
		if reply.Error != nil {
			t.Fatalf("generation setting rejected: %+v", reply.Error)
		}
		got := a.local.DisplayPreferences()
		if got.ToolUseSummaries != enabled || !got.ToolSummaries {
			t.Fatalf("generation save changed display or lost value: %+v", got)
		}
	}
	reply := wire.call(t, "_monkeyai/config/display/set", map[string]any{"tool_summaries": false, "tool_use_summaries": "false"})
	if reply.Error == nil {
		t.Fatal("invalid boolean accepted")
	}
	if got := a.local.DisplayPreferences(); !got.ToolSummaries || !got.ToolUseSummaries {
		t.Fatalf("invalid request partially changed settings: %+v", got)
	}
}
