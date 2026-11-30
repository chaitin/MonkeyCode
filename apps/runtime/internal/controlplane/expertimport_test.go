// [INPUT]: 依赖专家包类型、httptest 和真实 API 鉴权请求。
// [OUTPUT]: 验证导入顺序、文件保真、依赖绑定、拒绝原因摘要与各阶段 408 回执未知。
// [POS]: 专家导入编排的 HTTP mock 回归测试。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package controlplane

import (
	"archive/zip"
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/chaitin/MonkeyAI/runtime/internal/store"
)

const (
	importSkillID     = "11111111-1111-4111-8111-111111111111"
	importRuleID      = "22222222-2222-4222-8222-222222222222"
	importExpertID    = "33333333-3333-4333-8333-333333333333"
	importConnectorID = "44444444-4444-4444-8444-444444444444"
)

func expertImportFixture(t *testing.T) *store.ExpertPackage {
	t.Helper()
	var buf bytes.Buffer
	z := zip.NewWriter(&buf)
	for _, file := range []struct {
		name string
		data []byte
		mode uint32
	}{
		{"SKILL.md", []byte("---\nname: analyzer\ndescription: Analyze\n---\nAnalyze"), 0644},
		{"bin/analyze", []byte{0, 255, 1, 128, 10}, 0755},
	} {
		header := &zip.FileHeader{Name: file.name, Method: zip.Deflate}
		if file.mode == 0755 {
			header.SetMode(0755)
		} else {
			header.SetMode(0644)
		}
		writer, err := z.CreateHeader(header)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := writer.Write(file.data); err != nil {
			t.Fatal(err)
		}
	}
	if err := z.Close(); err != nil {
		t.Fatal(err)
	}
	return &store.ExpertPackage{
		Slug: "published-expert", Name: "Analyst", Description: "Expert description", Prompt: "Analyze carefully",
		Skills:     []store.ExpertPackageSkill{{Name: "analyzer", Description: "Analyze", Package: buf.Bytes(), FileCount: 2}},
		Rules:      []store.ExpertPackageRule{{Slug: "careful", Name: "Careful", Content: "Check all evidence"}},
		Connectors: []string{"published-search"},
	}
}

func legacyExpertImportHTTP(resources http.HandlerFunc) http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/v1/settings/member_resource_policy", http.NotFound)
	mux.Handle("/", resources)
	return mux
}

func importReply(w http.ResponseWriter, id, owner, ownership string) {
	w.Header().Set("ETag", `"1"`)
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(map[string]any{"id": id, "revision": 1, "ownership_type": ownership, "user": map[string]any{"id": owner}})
}

func TestImportExpertHTTPOrderAndCompletePackage(t *testing.T) {
	for _, rules := range []bool{true, false} {
		t.Run(map[bool]string{true: "with_rules", false: "without_rules"}[rules], func(t *testing.T) {
			pkg := expertImportFixture(t)
			if !rules {
				pkg.Rules = nil
			}
			var paths []string
			server := httptest.NewServer(legacyExpertImportHTTP(func(w http.ResponseWriter, r *http.Request) {
				paths = append(paths, r.URL.Path)
				if r.Method != http.MethodPost || r.Header.Get("Authorization") != "Bearer account-token" || r.Header.Get("If-Match") != "" {
					t.Errorf("unexpected request: %s %s %v", r.Method, r.URL.Path, r.Header)
				}
				switch r.URL.Path {
				case "/api/v1/skills":
					if err := r.ParseMultipartForm(1 << 20); err != nil {
						t.Error(err)
						w.WriteHeader(400)
						return
					}
					defer r.MultipartForm.RemoveAll()
					file, header, err := r.FormFile("package")
					if err != nil {
						t.Error(err)
						w.WriteHeader(400)
						return
					}
					defer file.Close()
					data, err := io.ReadAll(file)
					if err != nil || !bytes.Equal(data, pkg.Skills[0].Package) || header.Header.Get("Content-Type") != "application/zip" {
						t.Errorf("package changed: %v", err)
					}
					archive, err := zip.NewReader(bytes.NewReader(data), int64(len(data)))
					if err != nil {
						t.Error(err)
						return
					}
					if len(archive.File) != 2 || archive.File[1].Mode().Perm() != 0755 {
						t.Error("binary or executable permissions lost")
					}
					importReply(w, importSkillID, "owner", "user")
				case "/api/v1/rules", "/api/v1/experts":
					var body map[string]any
					if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
						t.Error(err)
					}
					if _, exists := body["ownership_type"]; exists {
						t.Error("creation must use authenticated personal ownership")
					}
					if r.URL.Path == "/api/v1/rules" {
						if body["content"] != pkg.Rules[0].Content || body["name"] != pkg.Rules[0].Name {
							t.Errorf("rule body: %#v", body)
						}
						importReply(w, importRuleID, "owner", "user")
						return
					}
					wantRules := []any{}
					if rules {
						wantRules = append(wantRules, importRuleID)
					}
					want := map[string]any{
						"name": pkg.Name, "description": pkg.Description, "prompt": pkg.Prompt, "default_model_id": nil,
						"skill_ids": []any{importSkillID}, "rule_ids": wantRules,
						"connectors": []any{map[string]any{"connector_id": importConnectorID, "required": true}},
					}
					if !reflect.DeepEqual(body, want) {
						t.Errorf("expert body: %#v, want %#v", body, want)
					}
					importReply(w, importExpertID, "owner", "user")
				default:
					t.Errorf("unexpected path %s", r.URL.Path)
					w.WriteHeader(404)
				}
			}))
			defer server.Close()
			api := New(server.URL, func(context.Context) (string, error) { return "account-token", nil })
			defer api.Stop()
			result, err := NewResourceClient(api, "owner").ImportExpert(context.Background(), pkg, map[string]string{"published-search": importConnectorID})
			if err != nil || result == nil || result.Expert == nil || result.Error != "" || len(result.Skills) != 1 || len(result.Rules) != len(pkg.Rules) {
				t.Fatalf("result %#v, error %v", result, err)
			}
			wantPaths := []string{"/api/v1/skills"}
			if rules {
				wantPaths = append(wantPaths, "/api/v1/rules")
			}
			wantPaths = append(wantPaths, "/api/v1/experts")
			if !reflect.DeepEqual(paths, wantPaths) {
				t.Fatalf("order %v", paths)
			}
			encoded, _ := json.Marshal(result)
			if !rules && !strings.Contains(string(encoded), `"rules":[]`) {
				t.Fatalf("empty rules must be an array: %s", encoded)
			}
		})
	}
}

func TestImportExpertPreflightZeroRequests(t *testing.T) {
	for _, name := range []string{"nil_package", "missing", "extra", "invalid_uuid", "duplicate_uuid", "duplicate_slug", "expert_name", "prompt", "late_rule", "late_skill", "empty_zip", "canceled", "stopped"} {
		t.Run(name, func(t *testing.T) {
			pkg := expertImportFixture(t)
			mapping := map[string]string{"published-search": importConnectorID}
			ctx, cancel := context.WithCancel(context.Background())
			defer cancel()
			var requests atomic.Int32
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { requests.Add(1); w.WriteHeader(500) }))
			defer server.Close()
			api := New(server.URL, func(context.Context) (string, error) { return "token", nil })
			defer api.Stop()
			switch name {
			case "nil_package":
				pkg = nil
			case "missing":
				delete(mapping, "published-search")
			case "extra":
				mapping["unknown"] = importRuleID
			case "invalid_uuid":
				mapping["published-search"] = "not-uuid"
			case "duplicate_uuid":
				pkg.Connectors = append(pkg.Connectors, "another")
				mapping["another"] = importConnectorID
			case "duplicate_slug":
				pkg.Connectors = append(pkg.Connectors, "published-search")
			case "expert_name":
				pkg.Name = strings.Repeat("x", 201)
			case "prompt":
				pkg.Prompt = " "
			case "late_rule":
				pkg.Rules = append(pkg.Rules, store.ExpertPackageRule{Name: " "})
			case "late_skill":
				pkg.Skills = append(pkg.Skills, store.ExpertPackageSkill{Name: " "})
			case "empty_zip":
				pkg.Skills[0].Package = nil
			case "canceled":
				cancel()
			case "stopped":
				api.Stop()
			}
			result, err := NewResourceClient(api, "owner").ImportExpert(ctx, pkg, mapping)
			if err == nil || result != nil || requests.Load() != 0 {
				t.Fatalf("preflight result %#v error %v requests %d", result, err, requests.Load())
			}
		})
	}
}

func TestImportExpertPartialFailures(t *testing.T) {
	for _, name := range []string{"skill_rejected", "second_skill_conflict", "rule_conflict", "expert_conflict", "server_error", "network", "invalid_detail", "foreign_skill", "foreign_rule", "foreign_expert", "team_skill", "stop", "cancel"} {
		t.Run(name, func(t *testing.T) {
			pkg := expertImportFixture(t)
			if name == "second_skill_conflict" {
				pkg.Skills = append(pkg.Skills, pkg.Skills[0])
			}
			ctx, cancel := context.WithCancel(context.Background())
			defer cancel()
			var api *API
			var requests atomic.Int32
			server := httptest.NewServer(legacyExpertImportHTTP(func(w http.ResponseWriter, r *http.Request) {
				n := requests.Add(1)
				if r.Method != http.MethodPost {
					t.Errorf("unexpected method %s", r.Method)
				}
				if (name == "skill_rejected" && n == 1) || (name == "rule_conflict" && n == 2) || (name == "expert_conflict" && n == 3) || (name == "second_skill_conflict" && n == 2) || (name == "server_error" && n == 2) {
					status := http.StatusConflict
					if name == "skill_rejected" {
						status = http.StatusBadRequest
					}
					if name == "server_error" {
						status = http.StatusInternalServerError
					}
					w.WriteHeader(status)
					if name == "skill_rejected" {
						_, _ = io.WriteString(w, `{"error":{"code":"invalid_request","message":"技能包包含根目录外文件","references":{"private":"SECRET server body"}},"stack":"SECRET stack"}`)
						return
					}
					_, _ = io.WriteString(w, `{"error":{"code":"conflict","message":"SECRET server body"}}`)
					return
				}
				if name == "network" && n == 2 {
					conn, _, err := w.(http.Hijacker).Hijack()
					if err != nil {
						t.Error(err)
						return
					}
					_ = conn.Close()
					return
				}
				if name == "invalid_detail" && n == 2 {
					_, _ = io.WriteString(w, "SECRET invalid response")
					return
				}
				owner, ownership := "owner", "user"
				if (name == "foreign_skill" && n == 1) || (name == "foreign_rule" && n == 2) || (name == "foreign_expert" && n == 3) {
					owner = "other-account"
				}
				if name == "team_skill" && n == 1 {
					ownership = "team"
				}
				id := []string{importSkillID, importRuleID, importExpertID}[n-1]
				importReply(w, id, owner, ownership)
			}))
			defer server.Close()
			api = New(server.URL, func(context.Context) (string, error) {
				// 在两个请求之间取消，避免在回执读取中取消造成不确定性。
				if requests.Load() == 1 {
					if name == "stop" {
						api.Stop()
						return "new-account-token", nil
					}
					if name == "cancel" {
						cancel()
						return "", ctx.Err()
					}
				}
				return "token", nil
			})
			defer api.Stop()
			result, err := NewResourceClient(api, "owner").ImportExpert(ctx, pkg, map[string]string{"published-search": importConnectorID})
			wantRequests, skills, rules := int32(2), 1, 0
			switch name {
			case "skill_rejected", "foreign_skill", "team_skill":
				wantRequests, skills = 1, 0
			case "expert_conflict", "foreign_expert":
				wantRequests, rules = 3, 1
			case "stop", "cancel":
				wantRequests = 1
			}
			if err != nil || result == nil || result.Expert != nil || result.Error == "" || result.FailedResource == "" || len(result.Skills) != skills || len(result.Rules) != rules || requests.Load() != wantRequests {
				t.Fatalf("partial %#v error %v requests %d", result, err, requests.Load())
			}
			if strings.Contains(result.Error, "SECRET") {
				t.Fatalf("unsafe error: %s", result.Error)
			}
			unknown := name == "network" || name == "server_error" || name == "invalid_detail" || strings.HasPrefix(name, "foreign_") || name == "team_skill"
			if result.OutcomeUnknown != unknown || (unknown && !strings.Contains(result.Error, "do not automatically retry")) {
				t.Fatalf("unknown outcome: %#v", result)
			}
			if name == "skill_rejected" && result.Error != "skill_package_rejected: 技能包包含根目录外文件" {
				t.Fatalf("rejection: %#v", result)
			}
		})
	}
}

type expertImportTransport func(*http.Request) (*http.Response, error)

func (f expertImportTransport) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

type expertImportBody struct {
	io.ReadCloser
	afterClose func()
}

func (b *expertImportBody) Close() error {
	err := b.ReadCloser.Close()
	b.afterClose()
	return err
}

func TestImportExpertCancellationBetweenSteps(t *testing.T) {
	for _, stopAPI := range []bool{false, true} {
		t.Run(map[bool]string{false: "context", true: "api_stop"}[stopAPI], func(t *testing.T) {
			var requests, tokens atomic.Int32
			server := httptest.NewServer(legacyExpertImportHTTP(func(w http.ResponseWriter, r *http.Request) {
				requests.Add(1)
				importReply(w, importSkillID, "owner", "user")
			}))
			defer server.Close()
			ctx, cancel := context.WithCancel(context.Background())
			defer cancel()
			api := New(server.URL, func(context.Context) (string, error) { tokens.Add(1); return "token", nil })
			defer api.Stop()
			api.client.Transport = expertImportTransport(func(r *http.Request) (*http.Response, error) {
				response, err := http.DefaultTransport.RoundTrip(r)
				if err == nil && r.Method == http.MethodPost {
					response.Body = &expertImportBody{ReadCloser: response.Body, afterClose: func() {
						if stopAPI {
							api.Stop()
						} else {
							cancel()
						}
					}}
				}
				return response, err
			})
			result, err := NewResourceClient(api, "owner").ImportExpert(ctx, expertImportFixture(t), map[string]string{"published-search": importConnectorID})
			if err != nil || result == nil || result.Expert != nil || len(result.Skills) != 1 || len(result.Rules) != 0 || result.OutcomeUnknown || result.Error != "Expert import canceled" || result.FailedResource != "rule:Careful" || requests.Load() != 1 || tokens.Load() != 2 {
				t.Fatalf("cancel result %#v error %v requests %d tokens %d", result, err, requests.Load(), tokens.Load())
			}
		})
	}
}

func TestImportExpertWithoutDependencies(t *testing.T) {
	var requests atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		requests.Add(1)
		var body map[string]any
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
			t.Error(err)
		}
		for _, field := range []string{"skill_ids", "rule_ids", "connectors"} {
			if !reflect.DeepEqual(body[field], []any{}) {
				t.Errorf("%s must be []: %#v", field, body[field])
			}
		}
		if r.Method != http.MethodPost || r.URL.Path != "/api/v1/experts" {
			t.Errorf("unexpected request %s %s", r.Method, r.URL.Path)
		}
		importReply(w, importExpertID, "owner", "user")
	}))
	defer server.Close()
	api := New(server.URL, func(context.Context) (string, error) { return "token", nil })
	defer api.Stop()
	result, err := NewResourceClient(api, "owner").ImportExpert(context.Background(), &store.ExpertPackage{Name: "Standalone", Prompt: "Work"}, nil)
	if err != nil || result == nil || result.Expert == nil || result.Error != "" || requests.Load() != 1 {
		t.Fatalf("result %#v error %v requests %d", result, err, requests.Load())
	}
	encoded, _ := json.Marshal(result)
	if !strings.Contains(string(encoded), `"skills":[]`) || !strings.Contains(string(encoded), `"rules":[]`) {
		t.Fatalf("empty result arrays: %s", encoded)
	}
}

func TestImportExpert408OutcomeUnknownAtEachStage(t *testing.T) {
	for stage, kind := range []string{"skill", "rule", "expert"} {
		t.Run(kind, func(t *testing.T) {
			var requests atomic.Int32
			server := httptest.NewServer(legacyExpertImportHTTP(func(w http.ResponseWriter, r *http.Request) {
				n := int(requests.Add(1))
				if r.Method != http.MethodPost {
					t.Errorf("unexpected method %s", r.Method)
				}
				if n == stage+1 {
					w.WriteHeader(http.StatusRequestTimeout)
					_, _ = io.WriteString(w, `{"error":{"message":"SECRET server body"}}`)
					return
				}
				if n > stage+1 {
					t.Error("continued after 408")
					w.WriteHeader(500)
					return
				}
				importReply(w, []string{importSkillID, importRuleID}[n-1], "owner", "user")
			}))
			defer server.Close()
			api := New(server.URL, func(context.Context) (string, error) { return "token", nil })
			defer api.Stop()
			result, err := NewResourceClient(api, "owner").ImportExpert(context.Background(), expertImportFixture(t), map[string]string{"published-search": importConnectorID})
			wantSkills, wantRules := 0, 0
			if stage > 0 {
				wantSkills = 1
			}
			if stage > 1 {
				wantRules = 1
			}
			if err != nil || result == nil || result.Expert != nil || !result.OutcomeUnknown || len(result.Skills) != wantSkills || len(result.Rules) != wantRules || requests.Load() != int32(stage+1) {
				t.Fatalf("408 result %#v error %v requests %d", result, err, requests.Load())
			}
			if result.FailedResource != kind+":"+[]string{"analyzer", "Careful", "Analyst"}[stage] || !strings.Contains(result.Error, "HTTP 408") || !strings.Contains(result.Error, "do not automatically retry") || strings.Contains(result.Error, "SECRET") {
				t.Fatalf("unsafe or incomplete 408 result: %#v", result)
			}
		})
	}
}
