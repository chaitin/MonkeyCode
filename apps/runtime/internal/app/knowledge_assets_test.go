// [INPUT]: 依赖真实 ACP 连接、账号身份与知识库内容图片 HTTP 替身。
// [OUTPUT]: 验证图片账号方法、响应路径和跨账号拒绝，执行设备通道不能代取账号图片。
// [POS]: 正文图片从客户端到控制面传输的接入回归，不创建会话或上传资源。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package app

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/chaitin/MonkeyAI/runtime/internal/controlplane"
	"github.com/chaitin/MonkeyAI/runtime/internal/jsonrpc"
	"github.com/chaitin/MonkeyAI/runtime/internal/session"
	"github.com/google/uuid"
)

func TestKnowledgeAssetThroughAccountACP(t *testing.T) {
	id, user, name := uuid.NewString(), uuid.NewString(), strings.Repeat("a", 64)+".png"
	path := "/api/kb/" + id + "/assets/" + name
	var requests atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		requests.Add(1)
		if r.Header.Get("Authorization") != "Bearer oauth" || r.URL.Path != path {
			t.Error("unexpected image account or path", r.URL)
		}
		_, _ = w.Write([]byte("\x89PNG\r\n\x1a\n"))
	}))
	defer server.Close()
	api := controlplane.New(server.URL, func(context.Context) (string, error) { return "oauth", nil })
	defer api.Stop()
	a := &App{opts: Options{UserID: user}, api: api, router: jsonrpc.NewRouter(), clients: session.NewRegistry(nil)}
	a.resourceClient = controlplane.NewResourceClient(api, user)
	a.registerKnowledge()
	wire := newRemoteTestTransport()
	conn := a.Connect(t.Context(), wire, false)
	defer conn.Close()
	p := map[string]any{"serverUrl": server.URL, "userId": user, "id": id, "name": name}
	for _, key := range []string{"serverUrl", "userId", "id", "name"} {
		original := p[key]
		p[key] = "../invalid"
		if reply := wire.call(t, "_monkeyai/kb/assets/get", p); reply.Error == nil {
			t.Fatal("invalid image scope accepted", key)
		}
		p[key] = original
	}
	if requests.Load() != 0 {
		t.Fatal("invalid image request reached server")
	}
	reply := wire.call(t, "_monkeyai/kb/assets/get", p)
	var image map[string]any
	if reply.Error != nil || json.Unmarshal(reply.Result, &image) != nil || image["path"] != path || requests.Load() != 1 {
		t.Fatal("image account request failed", reply.Error, string(reply.Result))
	}
	if _, allowed := remoteScope("_monkeyai/kb/assets/get", nil); allowed {
		t.Fatal("execution connection can access account image")
	}
}
