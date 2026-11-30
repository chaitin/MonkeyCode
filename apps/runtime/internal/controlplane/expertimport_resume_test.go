// [INPUT]: 专家导入的 HTTP 替身、真实技能摘要、目录所有权和进度回调。
// [OUTPUT]: 验证写入回执丢失后的再次导入、内容冲突、外部所有者和上传超时预算。
// [POS]: 个人依赖核对回归；统计服务端 POST 次数和最终专家绑定的 ID。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package controlplane

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"reflect"
	"testing"
	"time"
)

func TestExpertImportResumeLostReceipt(t *testing.T) {
	pkg := expertImportFixture(t)
	pkg.Connectors = nil
	const user = "owner"
	var skillPosts, rulePosts, expertPosts int
	row := func(name, id string) map[string]any {
		return map[string]any{"name": name, "id": id, "ownership_type": "user", "user": map[string]any{"id": user}}
	}
	server := httptest.NewServer(legacyExpertImportHTTP(func(w http.ResponseWriter, r *http.Request) {
		switch r.Method + " " + r.URL.Path {
		case "GET /api/v1/skills", "GET /api/v1/rules":
			if r.URL.Query().Get("owner") != "mine" {
				t.Error("导入核对必须请求个人目录")
			}
			key := r.URL.Path[len("/api/v1/"):]
			rows := []any{}
			if key == "skills" {
				other := row("analyzer", importExpertID)
				other["user"] = map[string]any{"id": "other"}
				rows = append(rows, other)
				if skillPosts > 0 {
					own := row("analyzer", importSkillID)
					own["package_sha256"] = fmt.Sprintf("%x", sha256.Sum256(pkg.Skills[0].Package))
					rows = append(rows, own)
				}
			} else {
				rule := row("Careful", importRuleID)
				rule["content"] = pkg.Rules[0].Content
				rows = append(rows, rule)
			}
			_ = json.NewEncoder(w).Encode(map[string]any{"version": "v1", key: rows})
		case "POST /api/v1/skills":
			skillPosts++
			w.WriteHeader(http.StatusRequestTimeout)
		case "POST /api/v1/rules":
			rulePosts++
			w.WriteHeader(500)
		case "POST /api/v1/experts":
			expertPosts++
			var input struct {
				Skills []string `json:"skill_ids"`
				Rules  []string `json:"rule_ids"`
			}
			if err := json.NewDecoder(r.Body).Decode(&input); err != nil || !reflect.DeepEqual(input.Skills, []string{importSkillID}) || !reflect.DeepEqual(input.Rules, []string{importRuleID}) {
				t.Errorf("绑定 ID 不匹配：%+v %v", input, err)
			}
			importReply(w, importExpertID, user, "user")
		default:
			t.Errorf("意外请求 %s %s", r.Method, r.URL)
			w.WriteHeader(500)
		}
	}))
	defer server.Close()
	api := New(server.URL, func(context.Context) (string, error) { return "token", nil })
	defer api.Stop()
	api.client.Transport = expertImportTransport(func(r *http.Request) (*http.Response, error) {
		if r.Method == "POST" && r.URL.Path == "/api/v1/skills" {
			deadline, ok := r.Context().Deadline()
			if !ok || time.Until(deadline) < time.Minute {
				t.Error("技能上传仍受短请求预算限制")
			}
		}
		return http.DefaultTransport.RoundTrip(r)
	})
	client := NewResourceClient(api, user)
	var steps []ExpertImportProgress
	progress := func(p ExpertImportProgress) { steps = append(steps, p) }
	first, err := client.ImportExpertWithProgress(t.Context(), pkg, nil, progress)
	if err != nil || !first.OutcomeUnknown || !first.CanResume || first.Cause != "timeout" || first.FailedResource != "skill:analyzer" || expertPosts != 0 {
		t.Fatalf("%+v %v", first, err)
	}
	steps = nil
	next, err := client.ImportExpertWithProgress(t.Context(), pkg, nil, progress)
	if err != nil || next.Expert == nil || len(next.Skills) != 1 || !next.Skills[0].Reused || len(next.Rules) != 1 || !next.Rules[0].Reused || skillPosts != 1 || rulePosts != 0 || expertPosts != 1 {
		t.Fatalf("%+v %v, POST %d/%d/%d", next, err, skillPosts, rulePosts, expertPosts)
	}
	want := []ExpertImportProgress{{0, 3, "checking", "analyzer"}, {1, 3, "checking", "Careful"}, {2, 3, "expert", "Analyst"}}
	if !reflect.DeepEqual(steps, want) {
		t.Fatalf("实际进度 %+v", steps)
	}
}

func TestExpertImportDifferentContentStopsBeforeUpload(t *testing.T) {
	for _, kind := range []string{"skill", "rule"} {
		t.Run(kind, func(t *testing.T) {
			pkg := expertImportFixture(t)
			pkg.Connectors = nil
			if kind == "rule" {
				pkg.Skills = nil
			}
			server := httptest.NewServer(legacyExpertImportHTTP(func(w http.ResponseWriter, r *http.Request) {
				if r.Method != "GET" {
					t.Errorf("同名冲突后仍写入 %s", r.URL)
					w.WriteHeader(500)
					return
				}
				key, name := "skills", "analyzer"
				if kind == "rule" {
					key, name = "rules", "Careful"
				}
				_ = json.NewEncoder(w).Encode(map[string]any{"version": "v1", key: []any{map[string]any{"id": importSkillID, "name": name, "package_sha256": "different", "content": "different", "ownership_type": "user", "user": map[string]any{"id": "owner"}}}})
			}))
			defer server.Close()
			api := New(server.URL, func(context.Context) (string, error) { return "token", nil })
			defer api.Stop()
			res, err := NewResourceClient(api, "owner").ImportExpertWithProgress(t.Context(), pkg, nil, func(ExpertImportProgress) {})
			if err != nil || res.Error != "expert_import_dependency_conflict" || res.OutcomeUnknown || res.CanResume {
				t.Fatalf("%+v %v", res, err)
			}
		})
	}
}
