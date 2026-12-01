// [INPUT]: 依赖真实引擎、模拟网关、计划库和可控中断。
// [OUTPUT]: 验证结果会话隔离、复用与已确认中断后继续下一期。
// [POS]: 执行设备上的端到端调度回归。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package app

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/access"
	"github.com/chaitin/MonkeyAI/runtime/internal/engine"
	"github.com/chaitin/MonkeyAI/runtime/internal/identity"
	"github.com/chaitin/MonkeyAI/runtime/internal/models"
	"github.com/chaitin/MonkeyAI/runtime/internal/schedule"
	"github.com/google/uuid"
)

type scheduleTestCatalog struct{ cancelIntegrationCatalog }

func (c scheduleTestCatalog) Models() []models.AgentModel {
	m := c.cancelIntegrationCatalog.Models()[0]
	other := m
	other.ID, other.Model = "second", "second"
	return []models.AgentModel{m, other}
}

// 同步领取并执行，不依赖轮询；只有模型服务是替身。阻塞真实模型请求模拟用户正在追问。
func TestScheduledChatIsolationWithRealEngine(t *testing.T) {
	bin := os.Getenv("MONKEYAI_TEST_SCHEDULE_ENGINE")
	if bin == "" {
		t.Skip("requires local engine binary")
	}
	ctx, cancel := context.WithTimeout(t.Context(), 60*time.Second)
	defer cancel()
	var blockNext atomic.Bool
	var calls atomic.Int32
	blocked, release := make(chan struct{}, 1), make(chan struct{}, 1)
	model := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var req struct {
			Stream   bool
			Tools    []json.RawMessage
			Messages []struct {
				Role    string
				Content json.RawMessage
			}
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			http.Error(w, err.Error(), 400)
			return
		}
		if !req.Stream {
			w.Header().Set("Content-Type", "application/json")
			io.WriteString(w, `{"choices":[{"message":{"content":"回执"}}]}`)
			return
		}
		w.Header().Set("Content-Type", "text/event-stream")
		if len(req.Tools) > 0 {
			if last := len(req.Messages) - 1; last >= 0 && strings.Contains(string(req.Messages[last].Content), "普通追问") {
				for _, msg := range req.Messages {
					if (msg.Role == "system" || msg.Role == "developer") && strings.Contains(string(msg.Content), "已保存计划的一次执行") {
						t.Error("普通追问继承了定时执行规则")
					}
				}
			}
			calls.Add(1)
			if blockNext.Swap(false) {
				io.WriteString(w, ": waiting\n\n")
				w.(http.Flusher).Flush()
				blocked <- struct{}{}
				select {
				case <-release:
				case <-r.Context().Done():
					return
				case <-ctx.Done():
					return
				}
			}
		}
		io.WriteString(w, `data: {"choices":[{"index":0,"delta":{"content":"回执"},"finish_reason":"stop"}]}

data: [DONE]

`)
	}))
	t.Cleanup(model.Close)
	a, _ := operationAppWithEngine(t, scheduleTestCatalog{cancelIntegrationCatalog{url: model.URL}}, engine.Options{Bin: bin}, access.SessionRead)
	a.identity = identity.New(identity.Options{ServerURL: model.URL, ProfileDir: a.opts.ProfileDir, UserID: "fixture", Ephemeral: true, Log: func(s string) { t.Log(s) }})
	check := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	check(a.identity.Adopt(&identity.Credentials{Server: model.URL, UserID: "fixture", Tokens: &identity.TokenSet{AccessToken: "fixture"}}))
	db, err := schedule.Open(t.TempDir(), "fixture")
	check(err)
	t.Cleanup(func() { db.Close() })
	a.schedules = db
	check(a.local.SetDefaultModel("fixture"))
	spec := schedule.Spec{Name: "隔离回归", Prompt: "返回回执", Rule: "daily", Clock: "09:00", Zone: "UTC", Model: "second", Effort: "default", Notice: "none"}
	plan := uuid.NewString()
	now := time.Now()
	check(db.Save(plan, 0, spec, true, now))
	claim := func() schedule.Run {
		t.Helper()
		p, err := db.Plan(plan)
		check(err)
		now = time.UnixMilli(p.Next)
		check(db.Register(now))
		r, err := db.Claim(ctx, now)
		check(err)
		return r
	}
	finish := func(r schedule.Run, status, detail string) schedule.Run {
		t.Helper()
		check(db.Finish(r.ID, status, detail))
		rows, err := db.Runs(plan)
		check(err)
		if len(rows) == 0 || rows[0].ID != r.ID {
			t.Fatal("missing run", r.ID)
		}
		return rows[0]
	}
	run := func(status, detail string) schedule.Run {
		t.Helper()
		r := claim()
		got, d := a.executeSchedule(ctx, &r, a.logoutEpoch.Load(), nil)
		if got != status || d != detail {
			t.Fatalf("run: got %s/%s, want %s/%s", got, d, status, detail)
		}
		return finish(r, got, d)
	}
	first := run("completed", "")
	if a.models.DefaultID() != "fixture" {
		t.Fatal("scheduled creation changed the default model")
	}
	ordinary, err := a.sessions.NewSession(ctx, "", nil, nil)
	check(err)
	info, err := a.store.Get(ordinary["sessionId"].(string))
	check(err)
	if info.Model != "fixture" || info.Mode != "auto" {
		t.Fatal("普通聊天继承了任务配置", info.Model, info.Mode)
	}
	// 用户调低权限的历史会话不能被下一次计划偷偷提权。
	_, err = a.sessions.SetMode(ctx, first.Session, "auto", nil, nil)
	check(err)
	if got := run("completed", "").Session; got == first.Session {
		t.Fatal("复用了已调低权限的会话")
	}
	previous, err := a.store.Get(first.Session)
	check(err)
	if previous.Mode != "auto" {
		t.Fatal("旧会话被升级权限")
	}
	spec.Model = ""
	check(db.Save(plan, 1, spec, true, now))
	second := run("completed", "")
	info, err = a.store.Get(second.Session)
	check(err)
	if info.Model != "fixture" || first.Session == second.Session {
		t.Fatal("old model reused")
	}
	check(a.local.SetDefaultModel("second"))
	third := run("completed", "")
	if third.Session == second.Session {
		t.Fatal("changed account default ignored")
	}
	check(a.local.RememberThinking("second", &engine.Thinking{Enabled: true, Effort: "high"}))
	fourth := run("completed", "")
	info, err = a.store.Get(fourth.Session)
	check(err)
	if fourth.Session == third.Session || info.Model != "second" || info.Thinking == nil || !info.Thinking.Enabled || info.Thinking.Effort != "high" {
		t.Fatal("changed effort ignored", info)
	}
	if got := run("completed", "").Session; got != fourth.Session {
		t.Fatal("compatible chat not reused")
	}
	waitBlocked := func() {
		t.Helper()
		select {
		case <-blocked:
		case <-ctx.Done():
			t.Fatal("foreground model request did not start")
		}
	}
	blockNext.Store(true)
	userDone := make(chan error, 1)
	go func() {
		_, err := a.sessions.Prompt(ctx, fourth.Session, []map[string]any{{"type": "text", "text": "普通追问"}}, nil)
		userDone <- err
	}()
	waitBlocked()
	before := calls.Load()
	run("skipped", "session_busy")
	if calls.Load() != before {
		t.Fatal("another prompt reached the model while busy")
	}
	release <- struct{}{}
	select {
	case err := <-userDone:
		check(err)
	case <-ctx.Done():
		t.Fatal(ctx.Err())
	}
	if got := run("completed", "").Session; got != fourth.Session {
		t.Fatal("next run did not reuse chat after skip")
	}
	// 模型还在执行时取消等待。引擎明确停止该次执行，无需人工核查。
	r := claim()
	worker, stop := context.WithCancel(ctx)
	defer stop()
	result := make(chan [2]string, 1)
	blockNext.Store(true)
	go func() { s, d := a.executeSchedule(worker, &r, a.logoutEpoch.Load(), nil); result <- [2]string{s, d} }()
	waitBlocked()
	stop()
	select {
	case out := <-result:
		if out != [2]string{"interrupted", ""} {
			t.Fatal("confirmed stop not recorded", out)
		}
		finish(r, out[0], out[1])
	case <-ctx.Done():
		t.Fatal(ctx.Err())
	}
	p, err := db.Plan(plan)
	check(err)
	check(db.Register(time.UnixMilli(p.Next)))
	rows, err := db.Runs(plan)
	check(err)
	if len(rows) < 2 || rows[1].ID != r.ID || rows[1].Status != "interrupted" || rows[0].Status != "queued" || rows[0].Due != p.Next {
		t.Fatal("确认停止后应继续下一期，而不是重跑中断的轮次", rows)
	}
}
