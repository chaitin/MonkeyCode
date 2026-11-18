// [INPUT]: 可信活动工具事件、多个并发受理请求和真实设备引用投影。
// [OUTPUT]: 验证无发起端、子任务、主项失败、全失败、并发重试与大通知降级。
// [POS]: 独立边界回归，不连接真实模型或远程中转。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package session

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/delivery"
	"github.com/chaitin/MonkeyAI/runtime/internal/device"
	"github.com/chaitin/MonkeyAI/runtime/internal/jsonrpc"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
)

func TestPresentFilesBoundaries(t *testing.T) {
	for _, scenario := range []string{"none", "no-owner", "child", "primary-failed", "all-failed", "concurrent", "oversized"} {
		t.Run(scenario, func(t *testing.T) {
			disk, err := store.NewStore(t.TempDir(), nil)
			if err != nil {
				t.Fatal(err)
			}
			defer disk.FlushAll()
			cwd := t.TempDir()
			if scenario == "oversized" {
				cwd = filepath.Join(cwd, strings.Repeat("&", 90), strings.Repeat("&", 90))
				if err = os.MkdirAll(cwd, 0700); err != nil {
					t.Fatal(err)
				}
			}
			info := &store.SessionInfo{ID: "s", Cwd: cwd, Mode: "auto", Status: "running"}
			if scenario == "child" {
				info.Parent = &store.Parent{SessionID: "parent"}
			}
			if _, err = disk.Create(info); err != nil {
				t.Fatal(err)
			}
			path := filepath.Join(cwd, "report.pdf")
			if err = os.WriteFile(path, []byte("fixture"), 0600); err != nil {
				t.Fatal(err)
			}
			request := delivery.Request{Items: []delivery.Item{{Target: path}}, Display: "auto"}
			switch scenario {
			case "none":
				request.Display = "none"
			case "primary-failed":
				request.Items = append([]delivery.Item{{Target: filepath.Join(cwd, "missing.pdf")}}, request.Items...)
			case "all-failed":
				request.Items[0].Target = filepath.Join(cwd, "missing.pdf")
			case "oversized":
				request.Items = nil
				for i := 0; i < 16; i++ {
					name := filepath.Join(cwd, string(rune('a'+i))+".pdf")
					if err = os.WriteFile(name, []byte("fixture"), 0600); err != nil {
						t.Fatal(err)
					}
					request.Items = append(request.Items, delivery.Item{Target: name, Title: strings.Repeat("&", 500)})
				}
			}
			raw, _ := json.Marshal(request)
			if len(raw) > 79<<10 {
				t.Fatal("夹具超过实际 MCP 请求预算")
			}
			request, hash, err := delivery.Parse(raw)
			if err != nil {
				t.Fatal(err)
			}
			record := func(direction, method string, params map[string]any) {
				t.Helper()
				encoded, _ := json.Marshal(map[string]any{"jsonrpc": "2.0", "id": 1, "method": method, "params": params})
				if _, err := disk.Record("s", store.EventInput{Direction: direction, Message: encoded, QueueMessageID: "input"}); err != nil {
					t.Fatal(err)
				}
			}
			record("out", "session/sendMessage", map[string]any{"session_id": "s", "message": "交付"})
			record("in", "event/stream", map[string]any{"session_id": "s", "type": "tool_call", "data": map[string]any{"id": "call", "name": store.DeliveryToolName, "input": json.RawMessage(raw)}})
			registry := NewRegistry(nil)
			owner, wire := testClient(t, registry, nil)
			liveInfo, _ := disk.Live("s")
			live := newLiveSession(liveInfo, PhaseRunning)
			if scenario != "no-owner" {
				live.deliveryOwners = map[string]Client{"input": owner}
			}
			if scenario == "oversized" {
				registry.SetHistoryRefresh(owner, true)
				registry.Watch("s", owner)
			}
			m := &Manager{deps: Deps{Store: disk, Clients: registry}, sessions: map[string]*LiveSession{"s": live}, deliveryEvent: make(chan struct{})}
			invoke := func() (*store.Delivery, error) {
				result, err := m.PresentFiles(context.Background(), "s", delivery.Meta{SessionID: "s", ToolCallID: "call"}, request, hash)
				if err != nil {
					return nil, err
				}
				return result.(*store.Delivery), nil
			}
			if scenario == "concurrent" {
				var group sync.WaitGroup
				for i := 0; i < 8; i++ {
					group.Add(1)
					go func() {
						defer group.Done()
						if _, err := invoke(); err != nil {
							t.Error(err)
						}
					}()
				}
				group.Wait()
			}
			result, err := invoke()
			if err != nil {
				t.Fatal(err)
			}
			expected := "skipped"
			if scenario == "none" {
				expected = "not_requested"
			}
			if scenario == "concurrent" {
				expected = "pending"
			}
			if result.Presentation.Status != expected {
				t.Fatalf("展示状态：%+v", result.Presentation)
			}
			if scenario == "primary-failed" && (len(result.Failed) != 1 || len(result.Items) != 1 || result.Items[0].Index != 1) {
				t.Fatal(result)
			}
			if scenario == "all-failed" && (len(result.Items) != 0 || len(result.Failed) != 1) {
				t.Fatal(result)
			}
			page, err := disk.Page("s", store.PageOptions{})
			if err != nil || len(page.Deliveries) != 1 {
				t.Fatal("事实重复或丢失", err)
			}
			if scenario == "oversized" {
				select {
				case encoded := <-wire.outgoing:
					var notification jsonrpc.Message
					_ = json.Unmarshal(encoded, &notification)
					if notification.Method != "_monkeyai/session/history_changed" {
						t.Fatal("超大交付未走历史补读", notification.Method)
					}
				case <-time.After(time.Second):
					t.Fatal("缺少历史修订通知")
				}
			}
		})
	}
}

func TestDeliveryProjectionPreservesDeviceAndSource(t *testing.T) {
	cwd := t.TempDir()
	var identity device.Identity
	if err := json.Unmarshal([]byte(`{"serverId":"aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa","userId":"bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb","machineId":"cccccccc-cccc-cccc-cccc-cccccccccccc"}`), &identity); err != nil {
		t.Fatal(err)
	}
	original := store.Delivery{ID: "delivery", TurnID: "turn", Items: []store.Deliverable{{ID: "file", Kind: "file", Target: filepath.Join(cwd, "report.pdf")}, {ID: "url", Kind: "url", Target: "https://example.invalid/"}}}
	projector := fileProjection{identity: identity, sessionID: "s", cwd: cwd}
	projected := projector.delivery(original)
	ref := projected.Items[0].FileRef
	if ref == nil || ref.Identity != identity || ref.SessionID != "s" || ref.Path != "report.pdf" || projected.Items[1].FileRef != nil {
		t.Fatal(projected)
	}
	encoded, _ := json.Marshal(original)
	if strings.Contains(string(encoded), "fileRef") {
		t.Fatal("设备投影污染原始交付事实")
	}
}
