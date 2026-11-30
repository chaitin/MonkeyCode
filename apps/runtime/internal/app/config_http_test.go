// [INPUT]: 依赖真实 ACP 配置入口、模型视图、本机规则与 HTTP 读取。
// [OUTPUT]: 验证大配置的小回执、远程偏好在目标设备的保存与回读、只读白名单、独立权限与执行身份的目录编辑能力。
// [POS]: 配置控制与数据分离的应用回归；本机格式保持原约定。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package app

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/access"
	"github.com/chaitin/MonkeyAI/runtime/internal/controlplane"
	"github.com/chaitin/MonkeyAI/runtime/internal/engine"
	"github.com/chaitin/MonkeyAI/runtime/internal/jsonrpc"
	"github.com/chaitin/MonkeyAI/runtime/internal/remote"
)

func configApp(t *testing.T, scopes ...string) (*App, *access.Context) {
	t.Helper()
	a, auth, _ := operationAppWithScopes(t, false, scopes...)
	// 原夹具已登记 auth；配置组合根会登记它，因此从空路由装配一次生产入口。
	a.router = jsonrpc.NewRouter()
	a.registerACP()
	a.registerConfig()
	a.registerResources()
	return a, auth
}

func configHTTP(t *testing.T, a *App, auth *access.Context, method string, input ...any) *httptest.ResponseRecorder {
	t.Helper()
	var params any = map[string]any{}
	if len(input) > 0 {
		params = input[0]
	}
	body, _ := json.Marshal(map[string]any{"method": method, "params": params})
	r := httptest.NewRequest(http.MethodPost, "/read/config", bytes.NewReader(body))
	ctx, stop := auth.Attach(r.Context())
	defer stop()
	w := httptest.NewRecorder()
	a.configReadHTTP(w, r.WithContext(ctx), auth)
	return w
}

func TestConfigHTTPSeparatesLargeViewsFromAcceptedWrites(t *testing.T) {
	a, auth := configApp(t, access.SessionRead, access.ResourcesManage)
	large := strings.Repeat("配置👋", 300_000)
	if err := a.local.SetMyRules(large); err != nil {
		t.Fatal(err)
	}
	wire := newRemoteTestTransport()
	conn, err := a.ConnectRemote(context.Background(), wire, auth)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(conn.Close)
	initialize := map[string]any{"protocolVersion": 1, "clientCapabilities": map[string]any{"_meta": map[string]any{"configHTTP": true}}}
	init, _ := fileProjectionRPC(t, wire, "initialize", initialize)
	if !bytes.Contains(init.Result, []byte(`"configReads"`)) {
		t.Fatal("config read capability missing")
	}
	first, _ := fileProjectionRPC(t, wire, "_monkeyai/config/get", map[string]any{})
	if len(first.Result) > 1024 || !bytes.Contains(first.Result, []byte(`"configRead"`)) {
		t.Fatal("config body used the control channel")
	}
	changed, _ := fileProjectionRPC(t, wire, "_monkeyai/config/display/set", map[string]any{"tool_summaries": false})
	if len(changed.Result) > 1024 || !bytes.Contains(changed.Result, []byte(`"configRead"`)) || a.local.DisplayPreferences().ToolSummaries {
		t.Fatal("write was not accepted with a small receipt")
	}
	var receipt struct {
		Meta struct {
			Read struct {
				Revision int64 `json:"viewRevision"`
			} `json:"configRead"`
		} `json:"_meta"`
	}
	if err := json.Unmarshal(changed.Result, &receipt); err != nil {
		t.Fatal(err)
	}
	w := configHTTP(t, a, auth, "_monkeyai/config/get")
	var view struct {
		Result struct {
			Revision int64  `json:"viewRevision"`
			Rules    string `json:"rules"`
			Display  struct {
				Summaries bool `json:"tool_summaries"`
			} `json:"display"`
		} `json:"result"`
	}
	if w.Code != http.StatusOK || json.Unmarshal(w.Body.Bytes(), &view) != nil || view.Result.Rules != large || view.Result.Display.Summaries || view.Result.Revision < receipt.Meta.Read.Revision {
		t.Fatalf("config read: status %d, bytes %d", w.Code, w.Body.Len())
	}
	for _, method := range []string{"_monkeyai/config/sync", "_monkeyai/config/display/set", "_monkeyai/session/messages"} {
		if w := configHTTP(t, a, auth, method); w.Code != http.StatusForbidden {
			t.Fatalf("read admitted %s: %d", method, w.Code)
		}
	}
	for i := 0; i < cap(a.readSlots); i++ {
		a.readSlots <- struct{}{}
	}
	busy := configHTTP(t, a, auth, "_monkeyai/config/get")
	for i := 0; i < cap(a.readSlots); i++ {
		<-a.readSlots
	}
	if busy.Code != http.StatusTooManyRequests {
		t.Fatal("configuration bypassed shared read budget")
	}
	local := newRemoteTestTransport()
	localConn := a.Connect(context.Background(), local, true)
	t.Cleanup(localConn.Close)
	fileProjectionRPC(t, local, "initialize", initialize)
	full, _ := fileProjectionRPC(t, local, "_monkeyai/config/get", map[string]any{}, 20*time.Second)
	if !bytes.Contains(full.Result, []byte(large)) {
		t.Fatal("local config format changed")
	}
}

func TestConfigAdvertisesAccountCatalogWritesOnlyForDesktopIdentity(t *testing.T) {
	a, auth := configApp(t, access.SessionRead, access.ResourcesManage)
	a.resourceClient = controlplane.NewResourceClient(a.api, a.opts.UserID)
	for _, mode := range []string{remote.DesktopManaged, remote.Standalone} {
		a.opts.DeploymentMode = mode
		response := configHTTP(t, a, auth, "_monkeyai/config/get")
		var view struct {
			Result struct {
				AccountResourceWrites *bool `json:"accountResourceWrites"`
			} `json:"result"`
		}
		if response.Code != http.StatusOK || json.Unmarshal(response.Body.Bytes(), &view) != nil || view.Result.AccountResourceWrites == nil || *view.Result.AccountResourceWrites != (mode == remote.DesktopManaged) {
			t.Fatalf("unexpected account catalog write support for %s: %s", mode, response.Body)
		}
	}
}

func TestRemoteModelThinkingPreference(t *testing.T) {
	for _, mode := range []string{remote.DesktopManaged, remote.Standalone} {
		t.Run(mode, func(t *testing.T) {
			a, auth := configApp(t, access.SessionRead, access.SessionControl, access.ResourcesManage)
			a.opts.DeploymentMode = mode
			wire := newRemoteTestTransport()
			conn, err := a.ConnectRemote(context.Background(), wire, auth)
			if err != nil {
				t.Fatal(err)
			}
			t.Cleanup(conn.Close)
			fileProjectionRPC(t, wire, "initialize", map[string]any{"protocolVersion": 1, "clientCapabilities": map[string]any{}})
			reply, _ := fileProjectionRPC(t, wire, "_monkeyai/preferences/model-thinking/set", map[string]any{
				"model": "fixture", "thinking": map[string]any{"enabled": true, "effort": "medium"},
			})
			if reply.Error != nil {
				t.Fatal(reply.Error)
			}
			w := configHTTP(t, a, auth, "_monkeyai/config/get")
			var view struct {
				Result struct {
					Models struct {
						Thinking map[string]engine.Thinking `json:"thinking"`
					} `json:"models"`
				} `json:"result"`
			}
			if w.Code != http.StatusOK || json.Unmarshal(w.Body.Bytes(), &view) != nil {
				t.Fatalf("远程读取偏好失败，HTTP %d", w.Code)
			}
			if got := view.Result.Models.Thinking["fixture"]; !got.Enabled || got.Effort != "medium" {
				t.Fatalf("执行设备返回的模型偏好为 %+v", got)
			}
		})
	}
}

func TestSessionReadPermissionCannotReadConfiguration(t *testing.T) {
	a, auth := configApp(t, access.SessionRead)
	if w := configHTTP(t, a, auth, "_monkeyai/config/get"); w.Code != http.StatusForbidden {
		t.Fatalf("configuration permission was not required: %d", w.Code)
	}
}
