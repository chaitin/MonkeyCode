// [INPUT]: 使用独立运行时进程、设备连接票据和测试中转服务。
// [OUTPUT]: 验证工作台通过远程 ACP 创建计划，进程重启后仍能从 HTTP 读到同一计划。
// [POS]: 独立安装的计划验收，从控制端连接经过中转直达执行设备。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package main

import (
	"context"
	"encoding/json"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/schedule"
	"github.com/coder/websocket"
)

func (f *standaloneFixture) checkRemoteSchedule(t *testing.T, machine, plan string, create bool) {
	t.Helper()
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	ws, ticket := f.dialWorkspace(t, ctx, machine)
	defer ws.CloseNow()
	if create {
		spec := schedule.Spec{Name: "云电脑周报", Prompt: "生成周报", Rule: "daily", Clock: "10:00", Zone: "UTC", Notice: "none", Effort: "default"}
		call, _ := json.Marshal(map[string]any{"jsonrpc": "2.0", "id": 1, "method": "_monkeyai/schedules/save", "params": map[string]any{"id": plan, "revision": 0, "enabled": false, "spec": spec}})
		if err := ws.Write(ctx, websocket.MessageText, call); err != nil {
			t.Fatal(err)
		}
		for {
			_, raw, err := ws.Read(ctx)
			if err != nil {
				t.Fatal(err)
			}
			var msg struct {
				ID     int
				Result json.RawMessage
			}
			if err = json.Unmarshal(raw, &msg); err != nil {
				t.Fatal(err)
			}
			if msg.ID != 1 {
				continue
			}
			if len(msg.Result) == 0 {
				t.Fatalf("创建云电脑计划：%s", raw)
			}
			break
		}
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, ticket.Base+"read/session", strings.NewReader(`{"method":"_monkeyai/schedules/list","params":{}}`))
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Authorization", "Bearer "+ticket.Token)
	req.Header.Set("Content-Type", "application/json")
	res, err := f.http.Client().Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	var body struct {
		Target struct{ MachineID string }
		Result []schedule.Plan
	}
	if res.StatusCode != http.StatusOK || json.NewDecoder(res.Body).Decode(&body) != nil || body.Target.MachineID != machine || len(body.Result) != 1 || body.Result[0].ID != plan || body.Result[0].Revision != 1 || body.Result[0].Enabled {
		t.Fatalf("云电脑计划未保存：HTTP %d %+v", res.StatusCode, body)
	}
}
