// [INPUT]: 使用隔离的引擎进程生成终态、确认回执与中断。
// [OUTPUT]: 验证计划结果、人工核查和手动重试的幂等性。
// [POS]: 调度执行与计划库之间的回执回归。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package app

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/access"
	"github.com/chaitin/MonkeyAI/runtime/internal/engine"
	"github.com/chaitin/MonkeyAI/runtime/internal/identity"
	"github.com/chaitin/MonkeyAI/runtime/internal/schedule"
	"github.com/google/uuid"
)

// 独立测试进程：先确认已接收输入，再返回明确终态或退出，不接入实际账号和模型。
func TestScheduleReceiptProcess(t *testing.T) {
	journal := os.Getenv("MONKEYAI_TEST_SCHEDULE_RECEIPTS")
	if journal == "" {
		return
	}
	in, out := json.NewDecoder(os.Stdin), json.NewEncoder(os.Stdout)
	emit := func(method string, p any) {
		_ = out.Encode(map[string]any{"jsonrpc": "2.0", "method": method, "params": p})
	}
	emit("system/ready", map[string]any{"capabilities": []string{"sessionResources", "session/generate_id", "scheduleVerificationV1"}})
	for {
		var req struct {
			ID     json.RawMessage
			Method string
			Params struct {
				Session     string `json:"session_id"`
				Message     string
				ReviewToken string `json:"schedule_verification_token"`
			}
		}
		if in.Decode(&req) != nil {
			return
		}
		result := map[string]any{}
		switch req.Method {
		case "session/generate_id":
			result["session_id"] = uuid.NewString()
		case "session/create":
			result["session_id"] = req.Params.Session
		}
		if req.Method != "session/sendMessage" || req.Params.Message != "crash-before-ack" {
			_ = out.Encode(map[string]any{"jsonrpc": "2.0", "id": req.ID, "result": result})
		}
		if req.Method != "session/sendMessage" {
			continue
		}
		f, err := os.OpenFile(journal, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0600)
		if err != nil {
			os.Exit(2)
		}
		_, _ = f.WriteString(req.Params.Message + "\n")
		_ = f.Close()
		if req.Params.Message == "crash" || req.Params.Message == "crash-before-ack" {
			os.Exit(17)
		}
		if req.Params.ReviewToken != "" {
			os.Exit(18)
		}
		if stop := map[string]string{"报告已发出": "complete", "手动停止": "interrupted", "达到轮数上限": "max_turns"}[req.Params.Message]; stop != "" {
			emit("turn/stopped", map[string]string{"session_id": req.Params.Session, "stop_reason": stop, "text": req.Params.Message})
			continue
		}
		emit("turn/stopped", map[string]string{"session_id": req.Params.Session, "stop_reason": "error", "error": req.Params.Message})
	}
}

func TestScheduleTerminalReceiptsAndRetry(t *testing.T) {
	for _, tc := range []struct{ prompt, status, detail string }{{"报告已发出", "completed", ""}, {"手动停止", "interrupted", ""}, {"达到轮数上限", "completed", "max_turn_requests"}, {"crash", "unknown", "turn_unconfirmed"}, {"crash-before-ack", "unknown", "turn_unconfirmed"}, {"API error 429: fixture", "failed", "upstream_rate_limited"}, {"private upstream body", "failed", "engine_reported_failure"}} {
		t.Run(tc.detail, func(t *testing.T) {
			ctx, cancel := context.WithTimeout(t.Context(), 12*time.Second)
			defer cancel()
			bin, err := os.Executable()
			if err != nil {
				t.Fatal(err)
			}
			path := filepath.Join(t.TempDir(), "received")
			a, _ := operationAppWithEngine(t, operationCatalog{}, engine.Options{Bin: bin, Args: []string{"-test.run=^TestScheduleReceiptProcess$", "--"}, Env: map[string]string{"MONKEYAI_TEST_SCHEDULE_RECEIPTS": path}}, access.SessionRead)
			a.identity = identity.New(identity.Options{ServerURL: "https://fixture.invalid", ProfileDir: a.opts.ProfileDir, UserID: "fixture", Ephemeral: true, Log: func(string) {}})
			check := func(e error) {
				t.Helper()
				if e != nil {
					t.Fatal(e)
				}
			}
			check(a.identity.Adopt(&identity.Credentials{Server: "https://fixture.invalid", UserID: "fixture", Tokens: &identity.TokenSet{AccessToken: "fixture"}}))
			db, e := schedule.Open(t.TempDir(), "fixture")
			check(e)
			a.schedules = db
			defer db.Close()
			now := time.Date(2026, 11, 20, 8, 59, 0, 0, time.UTC)
			id := uuid.NewString()
			spec := schedule.Spec{Name: "测试", Prompt: tc.prompt, Rule: "daily", Zone: "UTC", Clock: "09:00", Model: "fixture", NewChat: true, Effort: "default", Notice: "important"}
			check(db.Save(id, 0, spec, true, now))
			check(db.Manual(id, uuid.NewString(), now))
			r, e := db.Claim(ctx, now)
			check(e)
			status, detail := a.executeSchedule(ctx, &r, 0, nil)
			if status != tc.status || detail != tc.detail {
				t.Fatalf("got %s/%s", status, detail)
			}
			check(db.Finish(r.ID, status, detail))
			if status == "failed" || status == "interrupted" {
				receipt, err := db.RunReceipt(id, r.ID)
				check(err)
				if r.Session == "" || r.Session != receipt.Session {
					t.Fatal("异常终态缺少本轮聊天入口")
				}
			}
			data, e := os.ReadFile(path)
			check(e)
			if string(data) != tc.prompt+"\n" {
				t.Fatalf("input count: %q", data)
			}
			if status == "unknown" {
				anchor, err := db.MessageAnchor(r.ID)
				check(err)
				confirmed := tc.prompt == "crash"
				if (anchor != "") != confirmed || (r.Session != "") != confirmed {
					t.Fatal("进程退出后仅已确认的本轮输入应能打开聊天", tc.prompt)
				}
				check(db.Manual(id, r.ID, now))
				old, err := db.RunByID(id, r.ID)
				check(err)
				if old.Status != "unknown" {
					t.Fatalf("duplicate request changed unconfirmed run to %s", old.Status)
				}
			}
			due := now.Add(time.Minute)
			check(db.Register(due))
			runs, e := db.Runs(id)
			check(e)
			want := "queued"
			if status == "unknown" {
				want = "skipped"
			}
			for _, v := range runs {
				if !v.Manual && v.Due == due.UnixMilli() && v.Status == want {
					if status == "unknown" {
						key := uuid.NewString()
						if err := db.Manual(id, key, due); err != schedule.ReviewRequired {
							t.Fatal(err)
						}
						check(db.Review(r.ID))
						check(db.Manual(id, key, due))
						next, err := db.Claim(ctx, due)
						check(err)
						if next.ID != key {
							t.Fatalf("claimed %s instead of new manual request %s", next.ID, key)
						}
					}
					return
				}
			}
			t.Fatalf("missing %s: %+v", want, runs)
		})
	}
}
