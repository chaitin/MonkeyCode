// [INPUT]: 使用独立设备的会话索引、两个引擎存储版本与签名访问租约。
// [OUTPUT]: 验证握手、只读查询、来源归属、失效提醒过滤和部分读取失败。
// [POS]: 云电脑任务页的服务端回归，读取时引擎保持关闭。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package app

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/access"
	"github.com/chaitin/MonkeyAI/runtime/internal/remote"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
)

func TestStandaloneSessionReminders(t *testing.T) {
	a, auth, _ := operationAppWithScopes(t, false, access.SessionRead)
	a.opts.DeploymentMode = remote.Standalone
	a.registerSessionReads()
	wire := newRemoteTestTransport()
	conn, err := a.ConnectRemote(t.Context(), wire, auth)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	reply := wire.call(t, "initialize", map[string]any{})
	if reply.Error != nil || !bytes.Contains(reply.Result, []byte(`"sessionReminders":{"version":1}`)) || bytes.Contains(reply.Result, []byte(`"schedules":`)) {
		t.Fatal(string(reply.Result), reply.Error)
	}

	const request = `{"method":"_monkeyai/session/reminders","params":{}}`
	if w := readSessionHTTP(a, nil, request); w.Code != http.StatusForbidden {
		t.Fatal(w.Code)
	}
	if w := readSessionHTTP(a, auth, request); w.Code != http.StatusOK || !bytes.Contains(w.Body.Bytes(), []byte(`"items":[]`)) {
		t.Fatal(w.Body)
	}
	next := time.Now().UTC().Add(time.Hour).Format(time.RFC3339)
	one := fmt.Sprintf(`{"version":1,"jobs":[{"id":"1234abcd","prompt":"提醒我查看日报","next_run_at":%q},{"id":"00000001","prompt":"过期的单次提醒","next_run_at":"2000-01-01T00:00:00Z"}]}`, next)
	for sid, raw := range map[string]string{
		"chat": one, "unindexed": one, "empty": `{"version":2,"jobs":[]}`,
		"other": `{"version":2,"jobs":[{"id":"1234abcd","kind":"adaptive","state":"stopped","prompt":"检查流水线"}]}`,
		"bad":   `{"version":999,"jobs":[]}`,
	} {
		if sid != "unindexed" {
			_, err := a.store.Create(&store.SessionInfo{ID: sid, Cwd: t.TempDir(), Mode: "auto", Status: "idle"})
			if err != nil {
				t.Fatal(err)
			}
		}
		dir := filepath.Join(a.engine.EngineDir, "sessions", sid)
		if err := os.MkdirAll(dir, 0700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(dir, "cron.json"), []byte(raw), 0600); err != nil {
			t.Fatal(err)
		}
	}
	w := readSessionHTTP(a, auth, request)
	var response struct{ Result sessionReminders }
	if w.Code != http.StatusOK || json.Unmarshal(w.Body.Bytes(), &response) != nil {
		t.Fatal(w.Body)
	}
	items := response.Result.Items
	if len(items) != 2 || items[0].SessionID != "chat" || items[0].Prompt != "提醒我查看日报" || items[1].SessionID != "other" || !items[1].Stopped || response.Result.Unreadable != 1 {
		t.Fatal(response.Result)
	}
	a.scheduleKey = newScheduleKey()
	a.AttachHTTP("http://127.0.0.1:1", nil)
	if a.sessionScheduleTools("new", false, false) != nil {
		t.Fatal("计划库未打开时挂载了替代工具")
	}
	adoptScheduleIdentity(t, a)
	a.openSchedules()
	if a.schedules == nil {
		t.Fatal("测试计划库未打开")
	}
	t.Cleanup(func() { a.schedules.Close() })
	for _, sid := range []string{"chat", "other", "bad"} {
		if a.sessionScheduleTools(sid, false, false) != nil {
			t.Fatal("仍有旧提醒或读取异常时更换了工具", sid)
		}
	}
	for _, sid := range []string{"new", "empty"} {
		if a.sessionScheduleTools(sid, false, false) == nil {
			t.Fatal("空聊天没有使用设备计划库", sid)
		}
	}
	if a.engine.Info() != nil {
		t.Fatal("读取列表启动了引擎")
	}
}

func TestDueLegacyRemindersFollowEngineLifetime(t *testing.T) {
	dir := t.TempDir()
	if err := os.Mkdir(filepath.Join(dir, "chat"), 0700); err != nil {
		t.Fatal(err)
	}
	root, err := os.OpenRoot(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer root.Close()
	now := time.Now().UTC()
	for _, state := range []string{"waiting", "pending", "running"} {
		raw := fmt.Sprintf(`{"version":2,"jobs":[{"id":"1234abcd","kind":"fixed","state":%q,"prompt":"待完成","next_run_at":%q}]}`, state, now.Add(-time.Second).Format(time.RFC3339))
		if err := os.WriteFile(filepath.Join(dir, "chat", "cron.json"), []byte(raw), 0600); err != nil {
			t.Fatal(err)
		}
		for _, active := range []bool{false, true} {
			items, err := readSessionReminderFile(root, "chat", now, active)
			if err != nil || active && (len(items) != 1 || items[0].ID != "1234abcd" || items[0].SessionID != "chat") || !active && len(items) != 0 {
				t.Fatal(state, active, items, err)
			}
		}
	}
}
