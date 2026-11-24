package app

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/access"
	"github.com/chaitin/MonkeyAI/runtime/internal/engine"
	"github.com/chaitin/MonkeyAI/runtime/internal/identity"
	"github.com/chaitin/MonkeyAI/runtime/internal/remote"
	"github.com/chaitin/MonkeyAI/runtime/internal/schedule"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
	"github.com/google/uuid"
)

// 两个账号共用设备和计划 ID，但不共享执行环境、模型端点、会话或数据库。
func TestScheduledAccountsKeepSeparateRunHistory(t *testing.T) {
	bin := os.Getenv("MONKEYAI_TEST_SCHEDULE_ENGINE")
	if bin == "" {
		t.Skip("requires local engine binary")
	}
	id := uuid.NewString()
	due := time.Now().UTC().Truncate(time.Minute)
	sessions := map[string]string{}
	for _, owner := range []string{"甲", "乙"} {
		t.Run(owner, func(t *testing.T) { // 子测试结束会关停原账号，再启动下一个账号。
			answer := "专属回执" + owner
			model := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				var p struct {
					Stream   bool
					Messages json.RawMessage
				}
				if err := json.NewDecoder(r.Body).Decode(&p); err != nil {
					t.Error(err)
					return
				}
				if !p.Stream {
					w.Header().Set("Content-Type", "application/json")
					fmt.Fprint(w, `{"choices":[{"message":{"content":"标题"}}]}`)
					return
				}
				w.Header().Set("Content-Type", "text/event-stream")
				if fixtureTextReview(w, p.Messages, answer) {
					return
				}
				fmt.Fprintf(w, `data: {"choices":[{"index":0,"delta":{"content":%q},"finish_reason":"stop"}]}`+"\n\ndata: [DONE]\n\n", answer)
			}))
			t.Cleanup(model.Close)
			a, _ := operationAppWithEngine(t, cancelIntegrationCatalog{url: model.URL}, engine.Options{Bin: bin}, access.SessionRead)
			a.opts.DeploymentMode = remote.DesktopManaged
			a.opts.UserID = owner
			a.opts.MachineID = "same-device"
			a.opts.ServerURL = model.URL
			a.identity = identity.New(identity.Options{ServerURL: model.URL, ProfileDir: a.opts.ProfileDir, UserID: owner, Ephemeral: true, Log: func(string) {}})
			if err := a.identity.Adopt(&identity.Credentials{Server: model.URL, UserID: owner, Tokens: &identity.TokenSet{AccessToken: "fixture-" + owner}}); err != nil {
				t.Fatal(err)
			}
			a.startSchedules()
			a.registerSchedules()
			spec := schedule.Spec{Name: owner, Prompt: "请返回" + answer, Rule: "daily", Clock: due.Format("15:04"), Zone: "UTC", Notice: "none", Effort: "default", Model: "fixture"}
			if err := a.schedules.Save(id, 0, spec, true, due.Add(-time.Minute)); err != nil {
				t.Fatal(err)
			}
			deadline := time.After(45 * time.Second)
			tick := time.NewTicker(50 * time.Millisecond)
			defer tick.Stop()
			for sessions[owner] == "" {
				select {
				case <-deadline:
					t.Fatalf("任务未完成：%v", sessions)
				case <-tick.C:
				}
				runs, err := a.schedules.Runs(id)
				if err != nil {
					t.Fatal(err)
				}
				if len(runs) == 0 {
					continue
				}
				if len(runs) != 1 {
					t.Fatal(owner, runs)
				}
				r := runs[0]
				if r.Status == "running" || r.Status == "queued" {
					continue
				}
				if r.Manual || r.Status != "completed" || r.Due != due.UnixMilli() || r.Session == "" {
					t.Fatal(owner, r)
				}
				sessions[owner] = r.Session
			}
			wire := newRemoteTestTransport()
			conn := a.Connect(context.Background(), wire, true)
			if reply := wire.call(t, "_monkeyai/schedules/list", map[string]any{}); reply.Error != nil {
				t.Fatal(reply.Error)
			}
			conn.Close()
			if err := a.dispatchSchedules(); err != nil {
				t.Fatal(err)
			}
			runs, err := a.schedules.Runs(id)
			if err != nil || len(runs) != 1 || runs[0].Session != sessions[owner] {
				t.Fatal(owner, runs, err)
			}
			history, err := a.store.Page(sessions[owner], store.PageOptions{})
			b, _ := json.Marshal(history)
			if err != nil || !strings.Contains(string(b), "专属回执"+owner) {
				t.Fatal(owner, err)
			}
			for other, sid := range sessions {
				if other != owner {
					entry, err := a.store.Get(sid)
					if err != nil || entry != nil || strings.Contains(string(b), "专属回执"+other) {
						t.Fatal("会话串号", owner, err)
					}
				}
			}
		})
	}
}
