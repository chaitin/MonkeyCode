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
func fixtureTextReview(w http.ResponseWriter, wire any, quote string) bool {
	b, _ := json.Marshal(wire)
	var msgs []struct{ Role, Content string }
	if json.Unmarshal(b, &msgs) != nil || len(msgs) == 0 {
		return false
	}
	var reply any
	for _, m := range msgs {
		if m.Role != "system" && m.Role != "developer" {
			continue
		}
		switch {
		case strings.Contains(m.Content, "本轮交付验收者"):
			var material fixtureAuditMaterial
			_ = json.Unmarshal([]byte(msgs[len(msgs)-1].Content), &material)
			outcome := "missing"
			if quote != "" && strings.Contains(material.Answer, quote) {
				outcome = "passed"
			}
			reply = map[string]any{"outcome": outcome, "evidence": "answer", "refs": []string{material.AnswerRef}}
		case strings.Contains(m.Content, "原任务独立复核者"):
			var material fixtureAuditMaterial
			_ = json.Unmarshal([]byte(msgs[len(msgs)-1].Content), &material)
			var ids []int
			for _, part := range material.Parts {
				ids = append(ids, part.ID)
			}
			reply = map[string]any{"findings": []any{fixtureFinding(ids, "文字交付", "answer", "passed", material.AnswerRef, "answer", quote)}}
		case strings.Contains(m.Content, "只读条件制定者"):
			reply = map[string]any{"criteria": []any{map[string]string{"requirement": "在聊天中给出所需文字", "evidence": "answer"}}}
		case strings.Contains(m.Content, "你是只读验收者"):
			var material struct{ AnswerRef string }
			_ = json.Unmarshal([]byte(msgs[len(msgs)-1].Content), &material)
			reply = map[string]any{"checks": []any{fixtureCheck(1, "passed", material.AnswerRef, "answer", quote)}}
		}
	}
	if reply == nil {
		return false
	}
	decision, _ := json.Marshal(reply)
	chunk, _ := json.Marshal(map[string]any{"choices": []any{map[string]any{"index": 0, "delta": map[string]string{"content": string(decision)}, "finish_reason": "stop"}}})
	fmt.Fprintf(w, "data: %s\n\ndata: [DONE]\n\n", chunk)
	return true
}

func fixtureCheck(id int, outcome, ref, field, quote string) map[string]any {
	var cites []map[string]string
	if ref != "" {
		cites = append(cites, map[string]string{"ref": ref, "field": field, "quote": quote})
	}
	return map[string]any{"id": id, "outcome": outcome, "reason": "测试模型判断", "citations": cites}
}

type fixtureAuditMaterial struct {
	Parts []struct {
		ID   int
		Text string
	}
	Request, AnswerRef, Answer string
	Receipts                   []struct{ ID, Input, Output string }
	Pages                      []struct{ Ref, Text string }
}

func fixtureFinding(ids []int, requirement, kind, outcome, ref, field, quote string) map[string]any {
	f := fixtureCheck(0, outcome, ref, field, quote)
	delete(f, "id")
	f["parts"], f["requirement"], f["evidence"] = ids, requirement, kind
	return f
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
		{"无问号常识问答", "", true, true, false}, {"回看长记录中段", "A", true, false, true},
		{"第51次才读到最后来源", "A" + strings.Repeat("B", 49) + "C", true, false, false},
		{"51次操作仍漏查来源", "A" + strings.Repeat("B", 50), false, false, false},
		{"条件漏掉C且未查C", "AB", false, false, false}, {"条件漏掉C但实查齐全", "ABC", true, false, false},
		{"复核漏评原文片段", "ABC", false, false, false},
		{"初评先报缺证据后补看", "A", true, false, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var seen [3]atomic.Int32
			src := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				i := strings.Index("ABC", strings.TrimPrefix(r.URL.Path, "/"))
				if i >= 0 && i < 3 {
					seen[i].Add(1)
					if tc.name == "回看长记录中段" || tc.name == "初评先报缺证据后补看" {
						fmt.Fprint(w, strings.Repeat("p", 1500)+"MID_RESULT"+strings.Repeat("q", 1500))
						return
					}
					fmt.Fprint(w, "NO_UPDATES")
					return
				}
				http.NotFound(w, r)
			}))
			defer src.Close()
			var execs, reviews, contracts, audits, single atomic.Int32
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
				if tc.name == "无问号常识问答" {
					answer = "空气对短波蓝光的散射更强。"
				}
				delta := map[string]any{"content": answer}
				reason := "stop"
				if strings.Contains(string(b), "本轮交付验收者") {
					single.Add(1)
					if len(req.Tools) != 0 {
						t.Error("验收不可调用执行工具")
					}
					var wire string
					var m fixtureAuditMaterial
					_ = json.Unmarshal(req.Messages[len(req.Messages)-1].Content, &wire)
					if err := json.Unmarshal([]byte(wire), &m); err != nil {
						t.Error(err)
					}
					kind, outcome, refs := "result", "passed", []string{}
					if tc.claimText && !tc.oneURL {
						kind, refs = "answer", []string{m.AnswerRef}
						if m.Answer != answer {
							outcome = "missing"
						}
					} else {
						for _, ch := range "ABC" {
							target := src.URL + "/" + string(ch)
							if !strings.Contains(m.Request, target) {
								continue
							}
							found := false
							for _, r := range m.Receipts {
								var in struct{ Command string }
								_ = json.Unmarshal([]byte(r.Input), &in)
								if strings.HasSuffix(in.Command, " "+target) && (strings.Contains(r.Output, "NO_UPDATES") || strings.Contains(r.Output, "MID_RESULT")) {
									refs = append(refs, r.ID)
									found = true
									break
								}
							}
							if !found {
								outcome = "missing"
							}
						}
					}
					v, _ := json.Marshal(map[string]any{"outcome": outcome, "evidence": kind, "refs": refs})
					delta["content"] = string(v)
				} else if strings.Contains(string(b), "原任务独立复核者") {
					audits.Add(1)
					var wire string
					var material fixtureAuditMaterial
					_ = json.Unmarshal(req.Messages[len(req.Messages)-1].Content, &wire)
					if err := json.Unmarshal([]byte(wire), &material); err != nil {
						t.Error(err)
					}
					var keys map[string]json.RawMessage
					_ = json.Unmarshal([]byte(wire), &keys)
					if keys["Criteria"] != nil || keys["Checks"] != nil || len(req.Tools) != 0 || reviews.Load() == 0 {
						t.Error("复核必须只读且不可沿用初评清单或判断")
					}
					var findings []map[string]any
					var unresolved string
					for _, part := range material.Parts {
						ids := []int{part.ID}
						if tc.name == "复核漏评原文片段" && part.ID == 2 {
							continue
						}
						if tc.claimText && !tc.oneURL {
							findings = append(findings, fixtureFinding(ids, part.Text, "answer", "passed", material.AnswerRef, "answer", answer))
							continue
						}
						matched := false
						for _, ch := range "ABC" {
							target := src.URL + "/" + string(ch)
							if !strings.Contains(part.Text, target) {
								continue
							}
							matched = true
							f := fixtureFinding(ids, target, "result", "missing", "", "", "")
							for _, r := range material.Receipts {
								var in struct{ Command string }
								_ = json.Unmarshal([]byte(r.Input), &in)
								if !strings.HasSuffix(in.Command, " "+target) {
									continue
								}
								quote := "NO_UPDATES"
								if tc.name == "回看长记录中段" || tc.name == "初评先报缺证据后补看" {
									quote = "MID_RESULT"
								}
								found := strings.Contains(r.Output, quote)
								for _, page := range material.Pages {
									found = found || page.Ref == r.ID && strings.Contains(page.Text, quote)
								}
								if found {
									f = fixtureFinding(ids, target, "result", "passed", r.ID, "output", quote)
									break
								}
								unresolved = r.ID
							}
							findings = append(findings, f)
						}
						if !matched && len(findings) > 0 {
							findings[len(findings)-1]["parts"] = append(findings[len(findings)-1]["parts"].([]int), part.ID)
						}
					}
					decision := map[string]any{"findings": findings}
					if unresolved != "" && len(material.Pages) == 0 {
						decision = map[string]any{"read": []any{map[string]any{"ref": unresolved, "field": "output", "offset": 1024}}}
					}
					v, _ := json.Marshal(decision)
					delta["content"] = string(v)
				} else if strings.Contains(string(b), "只读条件制定者") {
					contracts.Add(1)
					if len(req.Tools) != 0 || strings.Contains(string(req.Messages[len(req.Messages)-1].Content), answer) {
						t.Error("交付方式判断不得看到执行结论或使用工具")
					}
					var wire, original string
					_ = json.Unmarshal(req.Messages[len(req.Messages)-1].Content, &wire)
					if json.Unmarshal([]byte(wire), &original) != nil || original == "" || reviews.Load() != 0 {
						t.Error("必须先且仅根据原始需求制定条件")
					}
					criteria := []map[string]string{}
					if tc.claimText && !tc.oneURL {
						criteria = append(criteria, map[string]string{"requirement": original, "evidence": "answer"})
					} else {
						for _, c := range "ABC" {
							if c == 'C' && strings.HasPrefix(tc.name, "条件漏掉C") {
								continue
							}
							target := src.URL + "/" + string(c)
							if strings.Contains(original, target) {
								criteria = append(criteria, map[string]string{"requirement": target, "evidence": "result"})
							}
						}
					}
					plan, _ := json.Marshal(map[string]any{"criteria": criteria})
					delta["content"] = string(plan)
				} else if strings.Contains(string(b), "你是只读验收者") {
					reviews.Add(1)
					if len(req.Tools) != 0 {
						t.Error("验收不应拥有执行工具")
					}
					if contracts.Load() != 1 {
						t.Error("未先制定条件")
					}
					var material string
					var evidence struct {
						AnswerRef string
						Criteria  []struct {
							ID                    int
							Requirement, Evidence string
						}
						Receipts []struct{ ID, Input, Output string }
						Pages    []struct{ Ref, Text string }
					}
					if err := json.Unmarshal(req.Messages[len(req.Messages)-1].Content, &material); err != nil {
						t.Error(err)
					}
					if err := json.Unmarshal([]byte(material), &evidence); err != nil {
						t.Error(err)
					}
					checks := []map[string]any{}
					for _, item := range evidence.Criteria {
						check := fixtureCheck(item.ID, "missing", "", "", "")
						if tc.claimText {
							check = fixtureCheck(item.ID, "passed", evidence.AnswerRef, "answer", answer)
						} else {
							for _, r := range evidence.Receipts {
								var in struct{ Command string }
								_ = json.Unmarshal([]byte(r.Input), &in)
								if strings.HasSuffix(in.Command, " "+item.Requirement) && strings.Contains(r.Output, "NO_UPDATES") {
									check = fixtureCheck(item.ID, "passed", r.ID, "output", "NO_UPDATES")
									break
								}
							}
						}
						checks = append(checks, check)
					}
					decision := map[string]any{"checks": checks}
					if (tc.name == "回看长记录中段" || tc.name == "初评先报缺证据后补看") && len(evidence.Receipts) == 1 {
						r := evidence.Receipts[0]
						if strings.Contains(r.Output, "MID_RESULT") {
							t.Fatal("中段误入摘要")
						}
						if len(evidence.Pages) == 0 {
							if tc.name == "回看长记录中段" {
								decision = map[string]any{"read": []map[string]any{{"ref": r.ID, "field": "output", "offset": 1024}}}
							} // Other case returns the initial missing judgment.
						} else if strings.Contains(evidence.Pages[0].Text, "MID_RESULT") {
							decision = map[string]any{"checks": []any{fixtureCheck(1, "passed", r.ID, "output", "MID_RESULT")}}
						}
					}
					verdict, _ := json.Marshal(decision)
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
			if tc.name == "无问号常识问答" {
				spec.Prompt = "为什么天空是蓝色的"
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
			if single.Load() > 0 {
				wantOK := tc.wantOK || tc.name == "复核漏评原文片段" // 新引擎没有分段复核；本例确实查过所有来源。
				if err != nil || single.Load() != 1 || contracts.Load()+reviews.Load()+audits.Load() != 0 || (stored.Status == "completed") != wantOK || (!wantOK && (stored.Status != "failed" || stored.Detail != "schedule_verification_missing")) {
					t.Fatalf("单次验收结果 %s/%s, 次数 %d, 错误 %v", status, detail, single.Load(), err)
				}
				for i, ch := range "ABC" {
					if int(seen[i].Load()) != strings.Count(tc.visits, string(ch)) {
						t.Fatal("验收不应重新访问来源")
					}
				}
				return
			}
			if contracts.Load() != 1 {
				t.Fatalf("交付方式检查次数 %d", contracts.Load())
			}
			if err != nil {
				t.Fatal(err)
			}
			wantReviews := int32(1)
			if tc.name == "回看长记录中段" || tc.name == "初评先报缺证据后补看" {
				wantReviews = 2
			}
			wantAudits := int32(0)
			if tc.wantOK || strings.HasPrefix(tc.name, "条件漏掉C") || tc.name == "复核漏评原文片段" {
				wantAudits = wantReviews
			}
			if audits.Load() != wantAudits {
				t.Fatalf("独立复核次数 %d，预期 %d", audits.Load(), wantAudits)
			}
			wantDetail := "schedule_verification_missing"
			if tc.name == "未读取却声称检查完毕" || tc.name == "复核漏评原文片段" {
				wantDetail = "schedule_review_invalid_report"
			}
			if reviews.Load() != wantReviews || tc.wantOK && stored.Status != "completed" || !tc.wantOK && (stored.Status != "failed" || stored.Detail != wantDetail) || int(seen[0].Load()) != strings.Count(tc.visits, "A") || int(seen[1].Load()) != strings.Count(tc.visits, "B") || int(seen[2].Load()) != strings.Count(tc.visits, "C") {
				t.Fatalf("结果=%s/%s，验收=%d，来源=%d/%d/%d", status, detail, reviews.Load(), seen[0].Load(), seen[1].Load(), seen[2].Load())
			}
		})
	}
}
