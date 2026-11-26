// [INPUT]: 本机 ACP、可阻塞的资源目录和带版本的个人专家删除回执。
// [OUTPUT]: 验证删除只发送带确认版本的 DELETE，已观察的后台刷新完成后更新状态，旧目录晚到时已删除的专家保持隐藏。
// [POS]: 设置资源删除的端到端回归；服务端和数据目录使用测试替身。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package app

import (
	"encoding/json"
	"net/http"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/access"
	configsync "github.com/chaitin/MonkeyAI/runtime/internal/sync"
	"github.com/google/uuid"
)

func TestResourceDeleteReturnsBeforeDirectoryRefresh(t *testing.T) {
	a, _ := configApp(t, access.ResourcesManage, access.SessionRead)
	id := uuid.NewString()
	row := map[string]any{"id": id, "name": "test expert", "available": true, "revision": 1, "ownership_type": "user", "user": map[string]any{"id": a.opts.UserID}}
	var deletes atomic.Int32
	started := make(chan struct{}, 1)
	release := make(chan struct{})
	api := expertImportRPCBackend(t, a, func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.Method == "GET" && r.URL.Path == "/api/v1/experts":
			if deletes.Load() > 0 {
				started <- struct{}{}
				select {
				case <-release:
				case <-r.Context().Done():
					return
				}
			}
			// 第一次和删除后都返回旧目录，模拟迟到的副本。
			_ = json.NewEncoder(w).Encode(map[string]any{"version": "v1", "experts": []any{row}})
		case r.Method == "DELETE" && r.URL.Path == "/api/v1/experts/"+id:
			if r.Header.Get("If-Match") != `"1"` {
				t.Error("缺少用户确认的版本")
			}
			deletes.Add(1)
			w.WriteHeader(204)
		default:
			t.Errorf("意外请求 %s %s", r.Method, r.URL)
			w.WriteHeader(500)
		}
	})
	a.resources = configsync.NewResourceSync(configsync.ResourceOptions{API: api, ProfileDir: a.opts.ProfileDir, UserID: a.opts.UserID})
	t.Cleanup(a.resources.Stop)
	unblock := sync.OnceFunc(func() { close(release) })
	defer unblock()
	published := make(chan struct{}, 2)
	a.resources.OnStatus = func() { published <- struct{}{} }
	a.resources.Refresh(t.Context(), "experts")
	<-published
	if len(a.resources.ServerExperts()) != 1 {
		t.Fatal("缺少待删除专家")
	}
	wire := expertImportLocalRPC(t, a)
	reply, _ := fileProjectionRPC(t, wire, "_monkeyai/resources/delete", map[string]any{"kind": "expert", "id": id, "etag": `"1"`})
	var result struct {
		Config struct {
			Server struct {
				Experts []any `json:"experts"`
			} `json:"server"`
		} `json:"config"`
	}
	if err := json.Unmarshal(reply.Result, &result); err != nil || result.Config.Server.Experts == nil || len(result.Config.Server.Experts) != 0 || deletes.Load() != 1 {
		t.Fatalf("目录仍被阻塞时的删除回执：%v %s", err, reply.Result)
	}
	// 读取同步中的状态，界面应收到这次刷新的最终状态。
	select {
	case <-started:
	case <-time.After(3 * time.Second):
		t.Fatal("删除后未启动后台刷新")
	}
	if a.resources.Status()["experts"]["state"] != "syncing" {
		t.Fatal("目录请求阻塞时应显示同步中")
	}
	// 测试结束时停止热更新，允许后台刷新正常退出。
	a.mu.Lock()
	a.closing = true
	a.mu.Unlock()
	unblock()
	select {
	case <-published:
	case <-time.After(3 * time.Second):
		t.Fatal("删除后的目录刷新未完成")
	}
	if len(a.resources.ServerExperts()) != 0 {
		t.Fatal("旧目录恢复了已删除的专家")
	}
}
