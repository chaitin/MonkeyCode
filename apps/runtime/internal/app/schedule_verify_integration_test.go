package app

import (
	"context"
	"encoding/json"
	"fmt"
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
	"github.com/chaitin/MonkeyAI/runtime/internal/schedule"
	"github.com/google/uuid"
)

// 旧联调夹具的任务只要求输出一段文字。验收需引用实际输出，而不是直接重复原回答。
func writeFixtureTextVerification(w http.ResponseWriter, quote string) {
	decision, _ := json.Marshal(map[string]any{"outcome": "passed", "textOnly": true, "checks": []any{map[string]string{"ref": "answer", "quote": quote}}})
	chunk, _ := json.Marshal(map[string]any{"choices": []any{map[string]any{"index": 0, "delta": map[string]string{"content": string(decision)}, "finish_reason": "stop"}}})
	fmt.Fprintf(w, "data: %s\n\ndata: [DONE]\n\n", chunk)
}

// 只有模型响应由夹具提供。三个本机来源、执行工具、引擎、验收接口和调度数据库均实际运行。
func TestScheduleVerifySourceCoverage(t *testing.T) {
	bin := os.Getenv("MONKEYAI_TEST_SCHEDULE_ENGINE")
	if bin == "" {
		t.Skip("需要本机引擎二进制")
	}
	for _, tc := range []struct {
		name, visits              string
		wantOK, claimText, oneURL bool
	}{
		{"查全且无新增", "ABC", true, false, false}, {"描述含全部地址但只读一个", "AAA", false, false, false},
		{"未读取却声称检查完毕", "", false, true, true},
		{"纯文字写作", "", true, true, false},
		{"第51次才读到最后来源", "A" + strings.Repeat("B", 49) + "C", true, false, false},
		{"51次操作仍漏查来源", "A" + strings.Repeat("B", 50), false, false, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var seen [3]atomic.Int32
			src := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				i := strings.Index("ABC", strings.TrimPrefix(r.URL.Path, "/"))
				if i >= 0 && i < 3 {
					seen[i].Add(1)
					fmt.Fprint(w, "NO_UPDATES")
					return
				}
				http.NotFound(w, r)
			}))
			defer src.Close()
			var execs, reviews, contracts atomic.Int32
			model := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				b, _ := io.ReadAll(r.Body)
				var req struct {
					Stream   bool
					Tools    []struct{ Function struct{ Name string } }
					Messages []struct {
						Role    string
						Content json.RawMessage
					}
				}
				if err := json.Unmarshal(b, &req); err != nil {
					http.Error(w, "bad request", 400)
					return
				}
				if !req.Stream {
					fmt.Fprint(w, `{"choices":[{"message":{"content":"测试"}}]}`)
					return
				}
				answer := "没有更新"
				if tc.name == "纯文字写作" {
					answer = "窗外的雨停了。"
				}
				delta := map[string]any{"content": answer}
				reason := "stop"
				if strings.Contains(string(b), "仅从原始需求判断交付方式") {
					contracts.Add(1)
					if len(req.Tools) != 0 || strings.Contains(string(req.Messages[len(req.Messages)-1].Content), answer) {
						t.Error("交付方式判断不得看到执行结论或使用工具")
					}
					delta["content"] = `{"delivery":"reply"}`
				} else if strings.Contains(string(b), "你是只读验收者") {
					reviews.Add(1)
					if len(req.Tools) != 0 {
						t.Error("验收不应拥有执行工具")
					}
					// This reviewer always claims success, even if only A is present.
					var material string
					var evidence struct{ Receipts []struct{ ID string } }
					if err := json.Unmarshal(req.Messages[len(req.Messages)-1].Content, &material); err != nil {
						t.Error(err)
					}
					if err := json.Unmarshal([]byte(material), &evidence); err != nil {
						t.Error(err)
					}
					checks := []map[string]string{}
					for _, x := range evidence.Receipts {
						checks = append(checks, map[string]string{"ref": x.ID, "quote": "NO_UPDATES"})
					}
					if tc.claimText {
						checks = []map[string]string{{"ref": "answer", "quote": answer}}
					}
					verdict, _ := json.Marshal(map[string]any{"outcome": "passed", "textOnly": tc.claimText, "checks": checks})
					delta["content"] = string(verdict)
				} else if len(req.Tools) > 0 && int(execs.Load())*8 < len(tc.visits) {
					start := int(execs.Add(1)-1) * 8
					code := false
					for _, x := range req.Tools {
						if x.Function.Name == "ExecuteCode" {
							code = true
						}
					}
					calls := []map[string]any{}
					prog := ""
					for i, c := range tc.visits[start:min(start+8, len(tc.visits))] {
						args, _ := json.Marshal(map[string]string{"command": "curl --noproxy 127.0.0.1 -fsS " + src.URL + "/" + string(c), "description": "核对 " + src.URL + "/A、" + src.URL + "/B、" + src.URL + "/C"})
						prog += "text((await tools.Bash(" + string(args) + ")).content);"
						if !code {
							calls = append(calls, map[string]any{"index": i, "id": fmt.Sprint("call-", start+i), "type": "function", "function": map[string]string{"name": "Bash", "arguments": string(args)}})
						}
					}
					if code {
						a, _ := json.Marshal(map[string]string{"code": prog})
						calls = append(calls, map[string]any{"index": 0, "id": fmt.Sprint("code-", start), "type": "function", "function": map[string]string{"name": "ExecuteCode", "arguments": string(a)}})
					}
					delta = map[string]any{"tool_calls": calls}
					reason = "tool_calls"
				}
				w.Header().Set("Content-Type", "text/event-stream")
				for _, v := range []map[string]any{{"delta": delta, "finish_reason": nil}, {"delta": map[string]any{}, "finish_reason": reason}} {
					b, _ := json.Marshal(map[string]any{"choices": []any{v}})
					fmt.Fprintf(w, "data: %s\n\n", b)
				}
				fmt.Fprint(w, "data: [DONE]\n\n")
			}))
			defer model.Close()
			a, _ := operationAppWithEngine(t, cancelIntegrationCatalog{url: model.URL}, engine.Options{Bin: bin}, access.SessionRead)
			a.identity = identity.New(identity.Options{ServerURL: model.URL, ProfileDir: a.opts.ProfileDir, UserID: "fixture", Ephemeral: true, Log: func(string) {}})
			if err := a.identity.Adopt(&identity.Credentials{Server: model.URL, UserID: "fixture", Tokens: &identity.TokenSet{AccessToken: "fixture"}}); err != nil {
				t.Fatal(err)
			}
			db, err := schedule.Open(t.TempDir(), "fixture")
			if err != nil {
				t.Fatal(err)
			}
			defer db.Close()
			a.schedules = db
			ctx, cancel := context.WithTimeout(t.Context(), 60*time.Second)
			defer cancel()
			now := time.Now()
			id := uuid.NewString()
			spec := schedule.Spec{Name: "三个来源", Prompt: "检查三个来源：" + src.URL + "/A、" + src.URL + "/B、" + src.URL + "/C，汇总新增。", Rule: "daily", Zone: "UTC", Clock: "09:00", Effort: "default", Model: "fixture", Notice: "none", NewChat: true}
			if tc.oneURL {
				spec.Prompt = "检查来源 " + src.URL + "/A 并汇总新增。"
			}
			if tc.name == "纯文字写作" {
				spec.Prompt = "请写一句描写雨后的话。"
			}
			if err := db.Save(id, 0, spec, false, now); err != nil {
				t.Fatal(err)
			}
			if err := db.Manual(id, uuid.NewString(), now); err != nil {
				t.Fatal(err)
			}
			run, err := db.Claim(ctx, now)
			if err != nil {
				t.Fatal(err)
			}
			status, detail := a.executeSchedule(ctx, &run, 0, nil)
			if err = db.Finish(run.ID, status, detail); err != nil {
				t.Fatal(err)
			}
			stored, err := db.RunByID(id, run.ID)
			if (contracts.Load() == 1) != (tc.name == "纯文字写作") {
				t.Fatalf("交付方式检查次数 %d", contracts.Load())
			}
			if err != nil {
				t.Fatal(err)
			}
			if reviews.Load() != 1 || tc.wantOK && stored.Status != "completed" || !tc.wantOK && (stored.Status != "failed" || stored.Detail != "schedule_verification_missing") || int(seen[0].Load()) != strings.Count(tc.visits, "A") || int(seen[1].Load()) != strings.Count(tc.visits, "B") || int(seen[2].Load()) != strings.Count(tc.visits, "C") {
				t.Fatalf("结果=%s/%s，验收=%d，来源=%d/%d/%d", status, detail, reviews.Load(), seen[0].Load(), seen[1].Load(), seen[2].Load())
			}
		})
	}
}
