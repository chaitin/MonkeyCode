// [INPUT]: 真实 ACP 设置路由、远程权限与本机偏好文件。
// [OUTPUT]: 验证目标默认预算保存、恢复 2 亿 Token 系统默认值、输入校验和资源管理权限。
// [POS]: 设置到执行设备的接线回归，不调用模型。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package app

import (
	"context"
	"encoding/json"
	"testing"

	"github.com/chaitin/MonkeyAI/runtime/internal/access"
	"github.com/chaitin/MonkeyAI/runtime/internal/jsonrpc"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
)

func goalSettingsRPC(t *testing.T, wire *remoteTestTransport, input map[string]any) jsonrpc.Message {
	t.Helper()
	data, err := json.Marshal(map[string]any{"jsonrpc": "2.0", "id": 1, "method": "_monkeyai/config/goals/set", "params": input})
	if err != nil {
		t.Fatal(err)
	}
	wire.in <- data
	return operationReply(t, wire)
}

func TestGoalBudgetSettingsPersistValidateAndClear(t *testing.T) {
	a, auth := configApp(t, access.SessionRead, access.ResourcesManage)
	wire := newRemoteTestTransport()
	conn, err := a.ConnectRemote(context.Background(), wire, auth)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(conn.Close)
	fileProjectionRPC(t, wire, "initialize", map[string]any{"protocolVersion": 1, "clientCapabilities": map[string]any{}})
	for _, budget := range []any{200_000_000, 50_000, nil, 75_000} {
		reply := goalSettingsRPC(t, wire, map[string]any{"default_token_budget": budget})
		if reply.Error != nil {
			t.Fatalf("save failed: %+v", reply.Error)
		}
		var view struct {
			Goals store.GoalPreferences `json:"goals"`
		}
		if err := json.Unmarshal(reply.Result, &view); err != nil {
			t.Fatal(err)
		}
		persisted, err := store.NewLocalConfig(a.opts.ProfileDir, nil, true).GoalPreferences()
		if err != nil {
			t.Fatal(err)
		}
		if budget == nil {
			if view.Goals.DefaultTokenBudget == nil || persisted.DefaultTokenBudget == nil || *view.Goals.DefaultTokenBudget != 200_000_000 || *persisted.DefaultTokenBudget != 200_000_000 {
				t.Fatal("system default was not restored")
			}
		} else if view.Goals.DefaultTokenBudget == nil || persisted.DefaultTokenBudget == nil || *persisted.DefaultTokenBudget != int64(budget.(int)) || *view.Goals.DefaultTokenBudget != *persisted.DefaultTokenBudget {
			t.Fatalf("saved budget missing from view or disk: %s", reply.Result)
		}
	}
	for _, input := range []map[string]any{{}, {"default_token_budget": 0}, {"default_token_budget": -1}, {"default_token_budget": 1.5}, {"default_token_budget": "50000"}, {"default_token_budget": 9_007_199_254_740_992}} {
		reply := goalSettingsRPC(t, wire, input)
		if reply.Error == nil || reply.Error.Code != -32602 {
			t.Fatalf("invalid budget accepted: %v %+v", input, reply.Error)
		}
	}
	persisted, _ := a.local.GoalPreferences()
	if persisted.DefaultTokenBudget == nil || *persisted.DefaultTokenBudget != 75_000 {
		t.Fatal("invalid input changed the saved budget")
	}
}

func TestGoalBudgetSettingsRequireResourceManagement(t *testing.T) {
	a, auth := configApp(t, access.SessionRead, access.SessionControl)
	wire := newRemoteTestTransport()
	conn, err := a.ConnectRemote(context.Background(), wire, auth)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(conn.Close)
	reply := goalSettingsRPC(t, wire, map[string]any{"default_token_budget": 50_000})
	if reply.Error == nil {
		t.Fatal("session control changed device-wide goal defaults")
	}
	persisted, err := a.local.GoalPreferences()
	if err != nil || persisted.DefaultTokenBudget == nil || *persisted.DefaultTokenBudget != 200_000_000 {
		t.Fatal("denied request changed preferences")
	}
}
