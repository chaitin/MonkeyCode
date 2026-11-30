// [INPUT]: 真实本机与远程 ACP、专家 ZIP 夹具及个人资源 HTTP mock。
// [OUTPUT]: 验证受限依赖在预览与提交时分别核对、可复用 ID 的绑定、部分写入回执、进度通知与远程路径隔离。
// [POS]: 专家导入 RPC 接线回归，不直接调用导入处理函数。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package app

import (
	"archive/zip"
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/chaitin/MonkeyAI/runtime/internal/access"
	"github.com/chaitin/MonkeyAI/runtime/internal/controlplane"
	"github.com/chaitin/MonkeyAI/runtime/internal/identity"
	"github.com/chaitin/MonkeyAI/runtime/internal/jsonrpc"
	configsync "github.com/chaitin/MonkeyAI/runtime/internal/sync"
	"github.com/google/uuid"
)

const expertImportSkillMarkdown = "---\nname: analyzer\ndescription: Analyze\n---\nAnalyze carefully\n"

type expertImportKeys struct{}

func (expertImportKeys) Key() *identity.GatewayKey   { return nil }
func (expertImportKeys) SetKey(*identity.GatewayKey) {}

func expertImportRPCFixture(t *testing.T, rules bool) (string, []byte) {
	t.Helper()
	dependencies := map[string]any{"skills": []string{"analyzer"}, "connectors": []string{"published-search"}}
	if rules {
		dependencies["rules"] = []string{"careful"}
	}
	manifest, err := json.Marshal(map[string]any{
		"slug": "published-expert", "name": "Analyst", "description": "Expert description",
		"prompt_path": "agents/expert.md", "depends_on": dependencies,
	})
	if err != nil {
		t.Fatal(err)
	}
	files := []struct {
		name, content string
		mode          os.FileMode
	}{
		{"expert.json", string(manifest), 0644},
		{"agents/expert.md", "Analyze all evidence\n", 0644},
		{"skills/analyzer/SKILL.md", expertImportSkillMarkdown, 0644},
		{"skills/analyzer/bin/analyze", "\x00\xff\x80\x01\r\n", 0755},
		{"skills/analyzer/references/readme.md", "Original reference\r\n", 0640},
	}
	if rules {
		files = append(files, struct {
			name, content string
			mode          os.FileMode
		}{"rules/careful.md", "Check all evidence\r\n", 0644})
	}
	var buf bytes.Buffer
	archive := zip.NewWriter(&buf)
	for _, file := range files {
		header := &zip.FileHeader{Name: file.name, Method: zip.Deflate}
		header.SetMode(file.mode)
		writer, err := archive.CreateHeader(header)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := io.WriteString(writer, file.content); err != nil {
			t.Fatal(err)
		}
	}
	if err := archive.Close(); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(t.TempDir(), "expert.zip")
	if err := os.WriteFile(path, buf.Bytes(), 0600); err != nil {
		t.Fatal(err)
	}
	return path, buf.Bytes()
}

func expertImportRPCBackend(t *testing.T, a *App, handler http.HandlerFunc) *controlplane.API {
	t.Helper()
	backend := httptest.NewServer(handler)
	t.Cleanup(backend.Close)
	api := controlplane.New(backend.URL, func(context.Context) (string, error) { return "resource-token", nil })
	t.Cleanup(api.Stop)
	a.configSync = configsync.New(configsync.Options{API: api, UserID: a.opts.UserID, Keys: expertImportKeys{}})
	a.resourceClient = controlplane.NewResourceClient(api, a.opts.UserID)
	return api
}

func expertImportLocalRPC(t *testing.T, a *App) *remoteTestTransport {
	t.Helper()
	wire := newRemoteTestTransport()
	conn := a.Connect(context.Background(), wire, true)
	t.Cleanup(conn.Close)
	return wire
}

func legacyExpertImportRPCBackend(t *testing.T, a *App, resources http.HandlerFunc) *controlplane.API {
	t.Helper()
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/v1/settings/member_resource_policy", http.NotFound)
	mux.Handle("/", resources)
	return expertImportRPCBackend(t, a, mux.ServeHTTP)
}

func TestExpertImportDiscoverReadOnly(t *testing.T) {
	a, _ := configApp(t, access.SessionRead, access.ResourcesManage)
	var requests atomic.Int32
	expertImportRPCBackend(t, a, func(w http.ResponseWriter, r *http.Request) {
		requests.Add(1)
		w.WriteHeader(http.StatusInternalServerError)
	})
	path, original := expertImportRPCFixture(t, true)
	wire := expertImportLocalRPC(t, a)
	for i := 0; i < 2; i++ {
		reply := wire.call(t, "_monkeyai/resources/experts/discover", map[string]any{"path": path})
		var preview map[string]any
		if reply.Error != nil || json.Unmarshal(reply.Result, &preview) != nil {
			t.Fatalf("预览失败：%v %s", reply.Error, reply.Result)
		}
		want := map[string]any{
			"sha256": fmt.Sprintf("%x", sha256.Sum256(original)), "name": "Analyst", "description": "Expert description",
			// 角色设定随预检下发，供导入前核对；头像不会出现，因为包里没有 avatar 字段
			"prompt":     "Analyze all evidence\n",
			"skills":     []any{map[string]any{"name": "analyzer", "description": "Analyze", "fileCount": float64(3)}},
			"rules":      []any{map[string]any{"slug": "careful", "name": "careful"}},
			"connectors": []any{"published-search"}, "ignoredFields": []any{"slug"},
		}
		if !reflect.DeepEqual(preview, want) {
			t.Fatalf("预览不符合约定：%#v，期望 %#v", preview, want)
		}
	}
	unchanged, err := os.ReadFile(path)
	if err != nil || !bytes.Equal(unchanged, original) || requests.Load() != 0 {
		t.Fatalf("预览修改来源或访问 HTTP：%v，请求数 %d", err, requests.Load())
	}
}

func TestExpertImportRestrictedDependencies(t *testing.T) {
	a, _ := configApp(t, access.SessionRead, access.ResourcesManage)
	path, _ := expertImportRPCFixture(t, true)
	ruleID, skillID, expertID := uuid.NewString(), uuid.NewString(), uuid.NewString()
	var ruleExists bool
	denied := "rule"
	var writes []string
	expertImportRPCBackend(t, a, func(w http.ResponseWriter, r *http.Request) {
		switch r.Method + " " + r.URL.Path {
		case "GET /api/v1/settings/member_resource_policy":
			if denied == "offline" {
				w.WriteHeader(http.StatusServiceUnavailable)
				return
			}
			if denied == "incomplete" {
				_, _ = io.WriteString(w, `{"value":{"expert":{"write":"allow","share":"allow"}}}`)
				return
			}
			policy := map[string]map[string]string{}
			for _, kind := range []string{"model", "kb", "skill", "expert", "connector", "rule"} {
				mode := "allow"
				if kind == denied {
					mode = "deny"
				}
				policy[kind] = map[string]string{"write": mode, "share": "allow"}
			}
			_ = json.NewEncoder(w).Encode(map[string]any{"value": policy})
		case "GET /api/v1/rules", "GET /api/v1/skills":
			kind := strings.TrimPrefix(r.URL.Path, "/api/v1/")
			rows := []any{}
			if kind == "rules" && ruleExists {
				rows = append(rows, map[string]any{"id": ruleID, "name": "careful", "content": "Check all evidence\r\n", "ownership_type": "user", "user": map[string]string{"id": a.opts.UserID}})
			}
			_ = json.NewEncoder(w).Encode(map[string]any{"version": "v1", kind: rows})
		case "POST /api/v1/skills", "POST /api/v1/experts":
			writes = append(writes, r.URL.Path)
			id := skillID
			if r.URL.Path == "/api/v1/experts" {
				var input struct {
					Rules []string `json:"rule_ids"`
				}
				if json.NewDecoder(r.Body).Decode(&input) != nil || !reflect.DeepEqual(input.Rules, []string{ruleID}) {
					t.Errorf("专家没有绑定已核对的规则 ID: %v", input.Rules)
				}
				id = expertID
			}
			w.Header().Set("ETag", `"1"`)
			_ = json.NewEncoder(w).Encode(map[string]any{"id": id, "revision": 1, "ownership_type": "user", "user": map[string]string{"id": a.opts.UserID}})
		default:
			t.Errorf("意外的请求 %s %s", r.Method, r.URL)
			w.WriteHeader(500)
		}
	})
	wire := expertImportLocalRPC(t, a)
	discover := func() (string, controlplane.ExpertDependencyCheck) {
		t.Helper()
		reply := wire.call(t, "_monkeyai/resources/experts/discover", params{"path": path, "reuseOnly": []string{"rule"}})
		var preview struct {
			SHA256          string
			DependencyCheck *controlplane.ExpertDependencyCheck
		}
		if reply.Error != nil || json.Unmarshal(reply.Result, &preview) != nil || preview.DependencyCheck == nil {
			t.Fatalf("预检失败 %s %v", reply.Result, reply.Error)
		}
		return preview.SHA256, *preview.DependencyCheck
	}
	sha, check := discover()
	if check.FailedResource != "rule:careful" || check.Error != "member_resource_denied" {
		t.Fatalf("未识别缺少的受限规则 %+v", check)
	}
	ruleExists = true
	if _, check = discover(); check.Error != "" {
		t.Fatalf("相同规则应可复用 %+v", check)
	}
	input := params{"path": path, "sha256": sha, "connectors": map[string]string{"published-search": uuid.NewString()}}
	submit := func() controlplane.ExpertImportResult {
		t.Helper()
		reply := wire.call(t, "_monkeyai/resources/experts/import", input)
		var out struct {
			Result controlplane.ExpertImportResult
		}
		if reply.Error != nil || json.Unmarshal(reply.Result, &out) != nil {
			t.Fatalf("导入失败 %s %v", reply.Result, reply.Error)
		}
		return out.Result
	}
	ruleExists = false
	for _, test := range []struct{ mode, resource, reason string }{
		{"rule", "rule:careful", "member_resource_denied"}, {"skill", "skill:analyzer", "member_resource_denied"},
		{"expert", "expert:Analyst", "member_resource_denied"}, {"offline", "", "expert_import_policy_unavailable"},
		{"incomplete", "", "expert_import_policy_unavailable"},
	} {
		denied = test.mode
		result := submit()
		if result.FailedResource != test.resource || result.Error != test.reason || len(writes) != 0 || result.OutcomeUnknown {
			t.Fatalf("预检应在写入前停止 %+v，实际写入 %v", result, writes)
		}
	}
	denied, ruleExists = "rule", true
	input["reuseOnly"] = []string{"rule"}
	result := submit()
	if result.Expert == nil || len(result.Rules) != 1 || !result.Rules[0].Reused || !reflect.DeepEqual(writes, []string{"/api/v1/skills", "/api/v1/experts"}) {
		t.Fatalf("未复用限制新建的规则 %+v，实际写入 %v", result, writes)
	}
}

func TestExpertImportCreatesPersonalResources(t *testing.T) {
	for _, name := range []string{"完整导入", "无规则", "规则失败"} {
		t.Run(name, func(t *testing.T) {
			a, _ := configApp(t, access.SessionRead, access.ResourcesManage)
			withRules, partial := name != "无规则", name == "规则失败"
			path, _ := expertImportRPCFixture(t, withRules)
			skillID, ruleID, expertID, connectorID := uuid.NewString(), uuid.NewString(), uuid.NewString(), uuid.NewString()
			var paths []string
			legacyExpertImportRPCBackend(t, a, func(w http.ResponseWriter, r *http.Request) {
				paths = append(paths, r.URL.Path)
				if r.Method != http.MethodPost || r.Header.Get("Authorization") != "Bearer resource-token" || r.Header.Get("If-Match") != "" {
					t.Errorf("必须新建个人资源：%s %s %v", r.Method, r.URL.Path, r.Header)
				}
				id := ""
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
					if err != nil || header.Header.Get("Content-Type") != "application/zip" {
						t.Errorf("技能上传格式错误：%v %v", err, header.Header)
					}
					archive, err := zip.NewReader(bytes.NewReader(data), int64(len(data)))
					if err != nil {
						t.Error(err)
						w.WriteHeader(400)
						return
					}
					want := map[string]string{"SKILL.md": expertImportSkillMarkdown, "bin/analyze": "\x00\xff\x80\x01\r\n", "references/readme.md": "Original reference\r\n"}
					modes := map[string]os.FileMode{"SKILL.md": 0644, "bin/analyze": 0755, "references/readme.md": 0640}
					for _, entry := range archive.File {
						reader, err := entry.Open()
						if err != nil {
							t.Error(err)
							continue
						}
						content, err := io.ReadAll(reader)
						reader.Close()
						original, exists := want[entry.Name]
						if err != nil || !exists || string(content) != original || entry.Mode().Perm() != modes[entry.Name] {
							t.Errorf("技能资源丢失或变化：%s %v", entry.Name, err)
						}
						delete(want, entry.Name)
					}
					if len(want) != 0 || len(archive.File) != 3 {
						t.Errorf("技能资源不完整：%v", want)
					}
					id = skillID
				case "/api/v1/rules", "/api/v1/experts":
					var input map[string]any
					if err := json.NewDecoder(r.Body).Decode(&input); err != nil {
						t.Error(err)
					}
					if r.URL.Path == "/api/v1/rules" {
						if !reflect.DeepEqual(input, map[string]any{"name": "careful", "content": "Check all evidence\r\n"}) {
							t.Errorf("规则未按原文创建：%#v", input)
						}
						if partial {
							w.WriteHeader(http.StatusConflict)
							_, _ = io.WriteString(w, `{"error":{"code":"conflict"}}`)
							return
						}
						id = ruleID
					} else {
						rules := []any{}
						if withRules {
							rules = append(rules, ruleID)
						}
						want := map[string]any{
							"name": "Analyst", "description": "Expert description", "prompt": "Analyze all evidence\n", "default_model_id": nil,
							"skill_ids": []any{skillID}, "rule_ids": rules,
							"connectors": []any{map[string]any{"connector_id": connectorID, "required": true}},
						}
						if !reflect.DeepEqual(input, want) {
							t.Errorf("专家依赖必须使用新资源 UUID：%#v", input)
						}
						id = expertID
					}
				default:
					t.Errorf("意外 HTTP 请求：%s", r.URL.Path)
					w.WriteHeader(404)
					return
				}
				w.Header().Set("ETag", `"1"`)
				_ = json.NewEncoder(w).Encode(map[string]any{"id": id, "revision": 1, "ownership_type": "user", "user": map[string]any{"id": a.opts.UserID}})
			})
			wire := expertImportLocalRPC(t, a)
			preview := wire.call(t, "_monkeyai/resources/experts/discover", map[string]any{"path": path})
			var discovered struct {
				SHA256 string `json:"sha256"`
			}
			if preview.Error != nil || json.Unmarshal(preview.Result, &discovered) != nil || discovered.SHA256 == "" {
				t.Fatalf("预览失败：%v %s", preview.Error, preview.Result)
			}
			reply := wire.call(t, "_monkeyai/resources/experts/import", map[string]any{"path": path, "sha256": discovered.SHA256, "connectors": map[string]any{"published-search": connectorID}})
			var output struct {
				Result *controlplane.ExpertImportResult `json:"result"`
				Config map[string]any                   `json:"config"`
			}
			if reply.Error != nil || json.Unmarshal(reply.Result, &output) != nil || output.Result == nil || output.Config["viewRevision"] == nil {
				t.Fatalf("导入回执错误：%v %s", reply.Error, reply.Result)
			}
			result := output.Result
			if !reflect.DeepEqual(result.Skills, []controlplane.ExpertImportResource{{Name: "analyzer", ID: skillID}}) || result.Rules == nil {
				t.Fatalf("未返回已创建资源：%#v", result)
			}
			wantPaths := []string{"/api/v1/skills"}
			if withRules {
				wantPaths = append(wantPaths, "/api/v1/rules")
			}
			if partial {
				if result.Expert != nil || result.Error == "" || result.FailedResource != "rule:careful" || len(result.Rules) != 0 || result.OutcomeUnknown {
					t.Fatalf("部分失败结果错误：%#v", result)
				}
			} else {
				wantPaths = append(wantPaths, "/api/v1/experts")
				if result.Expert == nil || result.Expert.Resource["id"] != expertID || result.Error != "" {
					t.Fatalf("专家创建失败：%#v", result)
				}
				wantRules := []controlplane.ExpertImportResource{}
				if withRules {
					wantRules = append(wantRules, controlplane.ExpertImportResource{Name: "careful", ID: ruleID})
				}
				if !reflect.DeepEqual(result.Rules, wantRules) {
					t.Fatalf("规则创建回执错误：%#v", result.Rules)
				}
			}
			if !reflect.DeepEqual(paths, wantPaths) {
				t.Fatalf("请求顺序或失败后写入错误：%v，期望 %v", paths, wantPaths)
			}
		})
	}
}

func TestExpertImportUnknownWriteRefreshesResourceSync(t *testing.T) {
	for _, kind := range []string{"skill", "rule"} {
		for _, failure := range []string{"408", "503", "断连"} {
			t.Run(kind+"/"+failure, func(t *testing.T) {
				a, _ := configApp(t, access.SessionRead, access.ResourcesManage)
				path, original := expertImportRPCFixture(t, true)
				skillID, ruleID := uuid.NewString(), uuid.NewString()
				var skillPosts, rulePosts, expertPosts atomic.Int32
				var skillGets, ruleGets, expertGets atomic.Int32
				api := legacyExpertImportRPCBackend(t, a, func(w http.ResponseWriter, r *http.Request) {
					if r.Method == http.MethodGet {
						rows := []any{}
						directory := strings.TrimPrefix(r.URL.Path, "/api/v1/")
						switch directory {
						case "skills":
							skillGets.Add(1)
							if skillPosts.Load() > 0 {
								rows = append(rows, map[string]any{
									"id": skillID, "name": "analyzer", "description": "Analyze", "revision": 1,
									"ownership_type": "user", "user": map[string]any{"id": a.opts.UserID},
									"package_sha256": strings.Repeat("a", 64), "download_path": "/packages/analyzer.zip",
								})
							}
						case "rules":
							ruleGets.Add(1)
							if rulePosts.Load() > 0 {
								rows = append(rows, map[string]any{
									"id": ruleID, "name": "careful", "content": "Check all evidence\r\n", "revision": 1,
									"ownership_type": "user", "user": map[string]any{"id": a.opts.UserID},
								})
							}
						case "experts":
							expertGets.Add(1)
						default:
							t.Errorf("意外目录请求：%s", r.URL)
							w.WriteHeader(404)
							return
						}
						_ = json.NewEncoder(w).Encode(map[string]any{"version": "v1", directory: rows})
						return
					}
					if r.Method != http.MethodPost {
						t.Errorf("意外请求：%s %s", r.Method, r.URL)
						w.WriteHeader(405)
						return
					}
					// 先完整接收并记录资源创建，再模拟写入回执丢失。
					if _, err := io.Copy(io.Discard, r.Body); err != nil {
						t.Error(err)
					}
					switch r.URL.Path {
					case "/api/v1/skills":
						skillPosts.Add(1)
						if kind == "rule" {
							w.Header().Set("ETag", `"1"`)
							_ = json.NewEncoder(w).Encode(map[string]any{"id": skillID, "revision": 1, "ownership_type": "user", "user": map[string]any{"id": a.opts.UserID}})
							return
						}
					case "/api/v1/rules":
						rulePosts.Add(1)
					case "/api/v1/experts":
						expertPosts.Add(1)
						t.Error("未知写入后不得继续创建专家")
					default:
						t.Errorf("意外写入：%s", r.URL)
					}
					if failure == "断连" {
						conn, _, err := w.(http.Hijacker).Hijack()
						if err != nil {
							t.Error(err)
							return
						}
						_ = conn.Close()
						return
					}
					status := http.StatusRequestTimeout
					if failure == "503" {
						status = http.StatusServiceUnavailable
					}
					w.WriteHeader(status)
					_, _ = io.WriteString(w, `{"error":{"code":"write_unconfirmed"}}`)
				})
				a.resources = configsync.NewResourceSync(configsync.ResourceOptions{ProfileDir: a.opts.ProfileDir, UserID: a.opts.UserID, API: api})
				t.Cleanup(a.resources.Stop)
				wire := expertImportLocalRPC(t, a)
				reply, _ := fileProjectionRPC(t, wire, "_monkeyai/resources/experts/import", map[string]any{
					"path": path, "sha256": fmt.Sprintf("%x", sha256.Sum256(original)),
					"connectors": map[string]any{"published-search": uuid.NewString()},
				})
				var output struct {
					Result *controlplane.ExpertImportResult `json:"result"`
					Config struct {
						Server map[string][]map[string]any `json:"server"`
					} `json:"config"`
				}
				if reply.Error != nil || json.Unmarshal(reply.Result, &output) != nil || output.Result == nil {
					t.Fatalf("未知写入回执错误：%v %s", reply.Error, reply.Result)
				}
				wantSkills := []controlplane.ExpertImportResource{}
				wantRulePosts, wantFailedResource := int32(0), "skill:analyzer"
				if kind == "rule" {
					wantSkills = append(wantSkills, controlplane.ExpertImportResource{Name: "analyzer", ID: skillID})
					wantRulePosts, wantFailedResource = 1, "rule:careful"
				}
				result := output.Result
				if !result.OutcomeUnknown || result.Expert != nil || result.FailedResource != wantFailedResource || !strings.Contains(result.Error, "do not automatically retry") || !reflect.DeepEqual(result.Skills, wantSkills) || !reflect.DeepEqual(result.Rules, []controlplane.ExpertImportResource{}) {
					t.Fatalf("部分成功结果错误：%#v", result)
				}
				if skillPosts.Load() != 1 || rulePosts.Load() != wantRulePosts || expertPosts.Load() != 0 {
					t.Fatalf("写入被重放或失败后继续执行：skills=%d rules=%d experts=%d", skillPosts.Load(), rulePosts.Load(), expertPosts.Load())
				}
				if skillGets.Load() != 1 || ruleGets.Load() != 1 || expertGets.Load() != 1 {
					t.Fatalf("未知写入后未刷新全部目录：skills=%d rules=%d experts=%d", skillGets.Load(), ruleGets.Load(), expertGets.Load())
				}
				server := output.Config.Server
				if len(server["skills"]) != 1 || server["skills"][0]["id"] != skillID || server["skills"][0]["scope"] != "mine" || len(server["rules"]) != int(wantRulePosts) || server["experts"] == nil || len(server["experts"]) != 0 {
					t.Fatalf("配置未包含刷新后的个人资源目录：%#v", server)
				}
				if kind == "rule" && (server["rules"][0]["id"] != ruleID || server["rules"][0]["content"] != "Check all evidence\r\n" || server["rules"][0]["scope"] != "mine") {
					t.Fatalf("配置未包含回执未知但实际已创建的规则：%#v", server["rules"])
				}
			})
		}
	}
}

func TestExpertImportInvalidInputZeroWrites(t *testing.T) {
	a, _ := configApp(t, access.SessionRead, access.ResourcesManage)
	var requests atomic.Int32
	expertImportRPCBackend(t, a, func(w http.ResponseWriter, r *http.Request) {
		requests.Add(1)
		w.WriteHeader(500)
	})
	path, original := expertImportRPCFixture(t, true)
	hash := fmt.Sprintf("%x", sha256.Sum256(original))
	wire := expertImportLocalRPC(t, a)
	for _, name := range []string{"摘要变化", "相对路径", "文件不存在", "损坏ZIP", "映射值类型", "缺少连接器", "额外连接器", "无效UUID"} {
		t.Run(name, func(t *testing.T) {
			input := map[string]any{"path": path, "sha256": hash, "connectors": map[string]any{"published-search": uuid.NewString()}}
			switch name {
			case "摘要变化":
				// 改动后的 ZIP 仍合法，确保拒绝原因是预览摘要过期。
				changed := append(append([]byte(nil), original...), 'x')
				if err := os.WriteFile(path, changed, 0600); err != nil {
					t.Fatal(err)
				}
				t.Cleanup(func() {
					if err := os.WriteFile(path, original, 0600); err != nil {
						t.Error(err)
					}
				})
			case "相对路径":
				input["path"] = "expert.zip"
			case "文件不存在":
				input["path"] = filepath.Join(t.TempDir(), "missing.zip")
			case "损坏ZIP":
				bad := filepath.Join(t.TempDir(), "bad.zip")
				if err := os.WriteFile(bad, []byte("not a zip"), 0600); err != nil {
					t.Fatal(err)
				}
				input["path"] = bad
			case "映射值类型":
				input["connectors"] = map[string]any{"published-search": 1}
			case "缺少连接器":
				input["connectors"] = map[string]any{}
			case "额外连接器":
				input["connectors"].(map[string]any)["extra"] = uuid.NewString()
			case "无效UUID":
				input["connectors"] = map[string]any{"published-search": "not-uuid"}
			}
			reply := wire.call(t, "_monkeyai/resources/experts/import", input)
			if reply.Error == nil || requests.Load() != 0 {
				t.Fatalf("无效输入未在写入前拒绝：%v %s，请求数 %d", reply.Error, reply.Result, requests.Load())
			}
			if name == "摘要变化" && !strings.Contains(reply.Error.Message, "已发生变化") {
				t.Fatalf("未通过摘要校验拒绝：%v", reply.Error)
			}
		})
	}
}

func TestExpertImportInvalidParamsZeroWrites(t *testing.T) {
	// 缺少生成表时，生产处理函数的类型断言会使整个测试进程崩溃。
	for _, method := range []string{"_monkeyai/resources/experts/discover", "_monkeyai/resources/experts/import"} {
		if _, exists := methodFields[method]; !exists {
			t.Fatalf("协议方法表尚未更新：%s；请先生成方法表，本测试不生成协议文件", method)
		}
	}
	a, _ := configApp(t, access.SessionRead, access.ResourcesManage)
	var requests atomic.Int32
	expertImportRPCBackend(t, a, func(w http.ResponseWriter, r *http.Request) {
		requests.Add(1)
		w.WriteHeader(500)
	})
	path, original := expertImportRPCFixture(t, true)
	wire := expertImportLocalRPC(t, a)
	for _, method := range []string{"_monkeyai/resources/experts/discover", "_monkeyai/resources/experts/import"} {
		fields := []string{"path"}
		if strings.HasSuffix(method, "/import") {
			fields = append(fields, "sha256", "connectors")
		}
		for _, field := range fields {
			for _, missing := range []bool{true, false} {
				t.Run(fmt.Sprintf("%s/%s/缺失=%t", method, field, missing), func(t *testing.T) {
					input := map[string]any{"path": path, "sha256": fmt.Sprintf("%x", sha256.Sum256(original)), "connectors": map[string]any{"published-search": uuid.NewString()}}
					reason := "invalid_" + field
					input[field] = 1
					if missing {
						delete(input, field)
						reason = "missing_" + field
					}
					reply := wire.call(t, method, input)
					if reply.Error == nil || reply.Error.Code != jsonrpc.CodeInvalidParams || !reflect.DeepEqual(reply.Error.Data, map[string]any{"reason": reason}) || requests.Load() != 0 {
						t.Fatalf("参数未在写入前按协议拒绝：%v %s，请求数 %d", reply.Error, reply.Result, requests.Load())
					}
				})
			}
		}
	}
}

func TestExpertImportRemoteRejectsLocalPaths(t *testing.T) {
	a, auth := configApp(t, access.SessionRead, access.SessionControl, access.ResourcesManage, access.FilesRead, access.FilesWrite)
	var requests atomic.Int32
	expertImportRPCBackend(t, a, func(w http.ResponseWriter, r *http.Request) {
		requests.Add(1)
		w.WriteHeader(500)
	})
	path, original := expertImportRPCFixture(t, true)
	wire := newRemoteTestTransport()
	conn, err := a.ConnectRemote(context.Background(), wire, auth)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(conn.Close)
	for _, method := range []string{"_monkeyai/resources/experts/discover", "_monkeyai/resources/experts/import"} {
		for _, source := range []string{path, filepath.Join(t.TempDir(), "missing.zip")} {
			reply := wire.call(t, method, map[string]any{"path": source, "sha256": fmt.Sprintf("%x", sha256.Sum256(original)), "connectors": map[string]any{"published-search": uuid.NewString()}})
			if reply.Error == nil || reply.Error.Code != jsonrpc.CodeInvalidRequest || !reflect.DeepEqual(reply.Error.Data, map[string]any{"reason": "permission_denied"}) || len(reply.Result) != 0 {
				t.Fatalf("远程路径必须在读取前拒绝：%s %v %s", method, reply.Error, reply.Result)
			}
		}
	}
	if requests.Load() != 0 {
		t.Fatalf("远程请求访问了控制面：%d", requests.Load())
	}
}

func TestExpertImportProgressOnlyOnCallingConnection(t *testing.T) {
	a, _ := configApp(t, access.ResourcesManage, access.SessionRead)
	path, original := expertImportRPCFixture(t, false)
	legacyExpertImportRPCBackend(t, a, func(w http.ResponseWriter, r *http.Request) {
		if r.Method == "GET" && r.URL.Path == "/api/v1/skills" {
			_ = json.NewEncoder(w).Encode(map[string]any{"version": "v1", "skills": []any{}})
			return
		}
		if r.Method != "POST" || r.URL.Path != "/api/v1/skills" {
			t.Errorf("超时后意外请求 %s %s", r.Method, r.URL)
		}
		w.WriteHeader(http.StatusRequestTimeout)
	})
	wire := expertImportLocalRPC(t, a)
	observer := expertImportLocalRPC(t, a)
	id := uuid.NewString()
	reply, events := fileProjectionRPC(t, wire, "_monkeyai/resources/experts/import", map[string]any{
		"path": path, "sha256": fmt.Sprintf("%x", sha256.Sum256(original)), "progressId": id,
		"connectors": map[string]string{"published-search": uuid.NewString()},
	})
	var result struct {
		Result controlplane.ExpertImportResult `json:"result"`
	}
	if err := json.Unmarshal(reply.Result, &result); err != nil || !result.Result.CanResume || result.Result.Cause != "timeout" {
		t.Fatalf("错误回执 %s", reply.Result)
	}
	var steps []string
	for _, event := range events {
		if event.Method != "_monkeyai/resources/experts/import_progress" {
			continue
		}
		var item struct {
			ID   string                            `json:"progressId"`
			Step controlplane.ExpertImportProgress `json:"progress"`
		}
		if err := json.Unmarshal(event.Params, &item); err != nil || item.ID != id || item.Step.Completed != 0 || item.Step.Total != 2 || item.Step.Name != "analyzer" {
			t.Fatalf("错误进度 %s", event.Params)
		}
		steps = append(steps, item.Step.Stage)
	}
	if !reflect.DeepEqual(steps, []string{"checking", "skill"}) {
		t.Fatalf("步骤 %v", steps)
	}
	select {
	case event := <-observer.out:
		t.Fatalf("无关窗口收到通知 %s", event)
	default:
	}
}
