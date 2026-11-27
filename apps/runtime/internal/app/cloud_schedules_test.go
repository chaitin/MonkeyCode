// [INPUT]: 使用独立运行时的计划库、签名租约、HTTP 查询和 ACP 写入口。
// [OUTPUT]: 验证云电脑与远程桌面设备计划的增删改查、修订冲突、附件来源与设备隔离。
// [POS]: 云电脑任务工作台的协议回归，与真实引擎的聊天调度回归共用读取入口。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package app

import (
	"bytes"
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"sync/atomic"
	"testing"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/access"
	"github.com/chaitin/MonkeyAI/runtime/internal/engine"
	"github.com/chaitin/MonkeyAI/runtime/internal/identity"
	"github.com/chaitin/MonkeyAI/runtime/internal/jsonrpc"
	"github.com/chaitin/MonkeyAI/runtime/internal/models"
	"github.com/chaitin/MonkeyAI/runtime/internal/remote"
	"github.com/chaitin/MonkeyAI/runtime/internal/schedule"
	"github.com/google/uuid"
)

// 测试组合根使用与生产一致的持久库和派发器。
func (a *App) startSchedules() {
	a.openSchedules()
	if a.schedules != nil {
		a.startScheduleDispatcher(5*time.Second, make(chan struct{}, 2))
	}
}

func adoptScheduleIdentity(t *testing.T, a *App) {
	t.Helper()
	a.identity = identity.New(identity.Options{ServerURL: a.opts.ServerURL, UserID: a.opts.UserID, ProfileDir: a.opts.ProfileDir, Ephemeral: true, Log: func(string) {}})
	if err := a.identity.Adopt(&identity.Credentials{Server: a.opts.ServerURL, UserID: a.opts.UserID, Tokens: &identity.TokenSet{AccessToken: "fixture"}}); err != nil {
		t.Fatal(err)
	}
}

func readCloudSchedule(t *testing.T, a *App, auth *access.Context, name string, params map[string]any) json.RawMessage {
	t.Helper()
	if params == nil {
		params = map[string]any{}
	}
	request, err := json.Marshal(map[string]any{"method": "_monkeyai/schedules/" + name, "params": params})
	if err != nil {
		t.Fatal(err)
	}
	w := readSessionHTTP(a, auth, string(request))
	var body struct{ Result json.RawMessage }
	if w.Code != http.StatusOK || json.Unmarshal(w.Body.Bytes(), &body) != nil || len(body.Result) == 0 {
		t.Fatalf("%s: %d %s", name, w.Code, w.Body)
	}
	return body.Result
}

func TestCloudScheduleManagement(t *testing.T) {
	for _, mode := range []string{remote.DesktopManaged, remote.Standalone} {
		t.Run(mode, func(t *testing.T) { testRemoteSchedules(t, mode) })
	}
}
func testRemoteSchedules(t *testing.T, mode string) {
	a, auth, _ := operationAppWithScopes(t, false, access.SessionRead, access.SessionControl, access.FilesRead)
	a.opts.DeploymentMode = mode
	adoptScheduleIdentity(t, a)
	bound := make(chan struct{})
	if mode == remote.Standalone {
		a.scheduleDeviceReady = bound
	}
	a.startSchedules()
	if mode == remote.Standalone && a.schedulesReady() {
		t.Fatal("设备身份尚未绑定")
	}
	close(bound)
	a.AttachHTTP("http://127.0.0.1:1", nil)
	a.registerSchedules()
	a.registerSessionReads()
	wire := newRemoteTestTransport()
	conn, err := a.ConnectRemote(t.Context(), wire, auth)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	reply := wire.call(t, "initialize", map[string]any{})
	var init struct {
		AgentCapabilities struct {
			Meta struct {
				Schedules struct {
					Version   int
					HTTPReads bool
				}
			} `json:"_meta"`
		}
	}
	if json.Unmarshal(reply.Result, &init) != nil || init.AgentCapabilities.Meta.Schedules.Version != 1 || !init.AgentCapabilities.Meta.Schedules.HTTPReads {
		t.Fatal(string(reply.Result))
	}
	if wire.call(t, "_monkeyai/schedules/list", map[string]any{}).Error == nil {
		t.Fatal("控制通道允许读取计划正文")
	}
	id := uuid.NewString()
	spec := schedule.Spec{Name: "云端周报", Prompt: "汇总本周进展", Rule: "daily", Clock: "09:15", Zone: "UTC", Model: "fixture", Effort: "high", Notice: "none"}
	write := func(rev int, enabled, success bool) {
		t.Helper()
		reply := wire.call(t, "_monkeyai/schedules/save", map[string]any{"id": id, "revision": rev, "enabled": enabled, "spec": spec})
		if (reply.Error == nil) != success {
			t.Fatal(rev, reply.Error)
		}
	}
	spec.Attachments = []schedule.Attachment{{Name: "入职首日清单.md", URI: "schedule-sample:zh/checklist"}}
	write(0, true, true)
	write(0, true, false)
	spec.Name = "已改名"
	write(1, false, true)
	spec.Attachments = []schedule.Attachment{{Name: "本机文件", URI: "file:///etc/hosts"}}
	write(2, true, false)
	spec.Attachments = nil
	var plans []schedule.Plan
	if json.Unmarshal(readCloudSchedule(t, a, auth, "list", nil), &plans) != nil || len(plans) != 1 || plans[0].ID != id || plans[0].Revision != 2 || plans[0].Enabled || plans[0].Name != spec.Name || plans[0].Effort != "high" {
		t.Fatal(plans)
	}
	if len(plans[0].Attachments) != 1 {
		t.Fatal("云电脑未保存样例快照", plans[0])
	}
	spec.Attachments = plans[0].Attachments
	copyID := uuid.NewString()
	copyReq := map[string]any{"id": copyID, "revision": 0, "enabled": false, "spec": spec, "copyFrom": map[string]any{"id": id, "revision": 2}}
	if r := wire.call(t, "_monkeyai/schedules/save", copyReq); r.Error != nil {
		t.Fatal(r.Error)
	}
	copyPlan, err := a.schedules.Plan(copyID)
	if err != nil || len(copyPlan.Attachments) != 1 || copyPlan.Attachments[0].URI == spec.Attachments[0].URI {
		t.Fatal(copyPlan, err)
	}
	if r := wire.call(t, "_monkeyai/schedules/remove", map[string]any{"id": copyID, "revision": 1}); r.Error != nil {
		t.Fatal(r.Error)
	}
	write(2, true, true)
	start := time.Now().UnixMilli()
	var slots []map[string]any
	if json.Unmarshal(readCloudSchedule(t, a, auth, "calendar", map[string]any{"start": start, "end": start + 48*60*60*1000}), &slots) != nil || len(slots) == 0 {
		t.Fatal(slots)
	}
	_ = readCloudSchedule(t, a, auth, "runs", map[string]any{"id": id})
	_, other, _ := remoteAppFixture(t, access.SessionRead, access.SessionControl, access.FilesRead)
	const request = `{"method":"_monkeyai/schedules/list","params":{}}`
	if w := readSessionHTTP(a, other, request); w.Code != http.StatusForbidden {
		t.Fatal("跨设备读取计划", w.Body)
	}
	_, limited, _ := remoteAppWithIdentity(t, auth.Authority().Identity(), access.SessionRead)
	limitedWire := newRemoteTestTransport()
	limitedConn, err := a.ConnectRemote(t.Context(), limitedWire, limited)
	if err != nil {
		t.Fatal(err)
	}
	defer limitedConn.Close()
	if limitedWire.call(t, "_monkeyai/schedules/remove", map[string]any{"id": id, "revision": 3}).Error == nil {
		t.Fatal("只读连接删除了计划")
	}
	if w := readSessionHTTP(a, limited, request); w.Code == http.StatusOK {
		t.Fatal("只读连接读取了计划正文", w.Body)
	}
	observer := newRemoteTestTransport()
	otherPage := a.Connect(t.Context(), observer, true)
	defer otherPage.Close()
	if reply := observer.call(t, "initialize", map[string]any{}); reply.Error != nil {
		t.Fatal(reply.Error)
	}
	_, changes := fileProjectionRPC(t, wire, "_monkeyai/schedules/remove", map[string]any{"id": id, "revision": 3})
	checkChange := func(message jsonrpc.Message, writer bool) {
		t.Helper()
		var payload struct{ SessionListChanged, FromWriter bool }
		if message.Method != "_monkeyai/schedules/changed" || json.Unmarshal(message.Params, &payload) != nil || !payload.SessionListChanged || payload.FromWriter != writer {
			t.Fatal(message, payload)
		}
	}
	if len(changes) != 1 {
		t.Fatal(changes)
	}
	checkChange(changes[0], true)
	select {
	case data := <-observer.out:
		var event jsonrpc.Message
		if err := json.Unmarshal(data, &event); err != nil {
			t.Fatal(err)
		}
		checkChange(event, false)
	case <-time.After(time.Second):
		t.Fatal("另一个窗口未收到变更")
	}
	if err := json.Unmarshal(readCloudSchedule(t, a, auth, "list", nil), &plans); err != nil || len(plans) != 0 {
		t.Fatal(plans, err)
	}
}

type startingScheduleCatalog struct {
	operationCatalog
	directoryReady, keyReady atomic.Bool
}

func (c *startingScheduleCatalog) Models() []models.AgentModel {
	if !c.directoryReady.Load() {
		return nil
	}
	return c.operationCatalog.Models()
}
func (c *startingScheduleCatalog) Key() *identity.GatewayKey {
	if !c.keyReady.Load() {
		return nil
	}
	return c.operationCatalog.Key()
}

func TestScheduleColdStartWaitsForDirectoryAndKey(t *testing.T) {
	bin, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	journal := filepath.Join(t.TempDir(), "received")
	catalog := new(startingScheduleCatalog)
	a, _ := operationAppWithEngine(t, catalog, engine.Options{Bin: bin, Args: []string{"-test.run=^TestScheduleReceiptProcess$", "--"}, Env: map[string]string{"MONKEYAI_TEST_SCHEDULE_RECEIPTS": journal}}, access.SessionRead)
	adoptScheduleIdentity(t, a)
	a.startSchedules()
	now, id := time.Now(), uuid.NewString()
	spec := schedule.Spec{Name: "冷启动", Prompt: "报告已发出", Rule: "once", At: now.Add(-time.Second).UnixMilli(), Zone: "UTC", Clock: "09:00", NewChat: true, Effort: "default", Notice: "none"}
	if err := a.schedules.Save(id, 0, spec, true, now.Add(-time.Minute)); err != nil {
		t.Fatal(err)
	}
	for _, directoryReady := range []bool{false, true} {
		catalog.directoryReady.Store(directoryReady)
		if err := a.dispatchSchedules(); err != nil {
			t.Fatal(err)
		}
		rows, err := a.schedules.Runs(id)
		if err != nil || len(rows) != 1 || rows[0].Status != "queued" || rows[0].Started != 0 {
			t.Fatal(rows, err)
		}
	}
	catalog.keyReady.Store(true)
	if err := a.dispatchSchedules(); err != nil {
		t.Fatal(err)
	}
	deadline := time.Now().Add(12 * time.Second)
	for {
		rows, err := a.schedules.Runs(id)
		if err != nil || len(rows) != 1 {
			t.Fatal(rows, err)
		}
		if rows[0].Status == "completed" {
			break
		}
		if rows[0].Status != "running" || time.Now().After(deadline) {
			t.Fatal(rows)
		}
		time.Sleep(10 * time.Millisecond)
	}
	data, err := os.ReadFile(journal)
	if err != nil || string(data) != spec.Prompt+"\n" {
		t.Fatal(string(data), err)
	}
}

func TestUnavailablePlanStoreKeepsNativeChatTools(t *testing.T) {
	a, auth, _ := operationAppWithScopes(t, false, access.SessionRead, access.SessionControl, access.FilesRead)
	a.opts.DeploymentMode = remote.Standalone
	adoptScheduleIdentity(t, a)
	// 使用真实归属校验拒绝打开已有的异主计划库。
	dir := filepath.Join(a.opts.ProfileDir, "runtime")
	foreign, err := schedule.Open(dir, "different-owner")
	if err != nil {
		t.Fatal(err)
	}
	if err = foreign.Close(); err != nil {
		t.Fatal(err)
	}
	a.openSchedules()
	if a.schedules != nil {
		t.Fatal("打开了异主计划库")
	}
	a.scheduleKey = newScheduleKey()
	a.AttachHTTP("http://127.0.0.1:1", nil)
	if a.sessionScheduleTools("chat", false, true) != nil {
		t.Fatal("不可用的计划库替换了原生工具")
	}
	wire := newRemoteTestTransport()
	conn, err := a.ConnectRemote(t.Context(), wire, auth)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	init := wire.call(t, "initialize", map[string]any{})
	if init.Error != nil || bytes.Contains(init.Result, []byte(`"schedules":`)) {
		t.Fatal(init)
	}
}
