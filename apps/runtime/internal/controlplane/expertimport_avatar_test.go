// [INPUT]: 真实 ZIP 解析、头像校验、资源客户端和可控 HTTP 服务。
// [OUTPUT]: 验证头像随专家一次保存、预检零写入，以及依赖上传后头像能力失效时保留具体原因和已建资源。
// [POS]: 专家 ZIP 头像的端到端导入契约，不连接真实账号。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package controlplane

import (
	"archive/zip"
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"

	"github.com/chaitin/MonkeyAI/runtime/internal/store"
)

func TestImportExpertAvatarFromZip(t *testing.T) {
	avatar := avatarPNG(t)
	data, err := base64.StdEncoding.DecodeString(strings.SplitN(avatar, ",", 2)[1])
	if err != nil {
		t.Fatal(err)
	}
	var archive bytes.Buffer
	z := zip.NewWriter(&archive)
	for name, content := range map[string]string{
		"expert.json":      `{"slug":"writer","name":"Writer","avatar":"avatar.png","prompt_path":"agents/expert.md","depends_on":{"skills":["writing"],"rules":["style"],"connectors":[]}}`,
		"agents/expert.md": "Write clearly", "avatar.png": string(data), "rules/style.md": "Use plain words",
		"skills/writing/SKILL.md": "---\nname: writing\ndescription: Write\n---\nWrite",
	} {
		w, err := z.Create(name)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := w.Write([]byte(content)); err != nil {
			t.Fatal(err)
		}
	}
	if err := z.Close(); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(t.TempDir(), "expert.zip")
	if err := os.WriteFile(path, archive.Bytes(), 0600); err != nil {
		t.Fatal(err)
	}
	pkg, err := store.ReadExpertPackage(path)
	if err != nil || pkg.Preview().Avatar != avatar {
		t.Fatalf("package: %v", err)
	}
	var requests []string
	server := httptest.NewServer(legacyExpertImportHTTP(func(w http.ResponseWriter, r *http.Request) {
		requests = append(requests, r.Method+" "+r.URL.Path)
		switch r.URL.Path {
		case "/api/v1/experts/avatar-support":
			_, _ = w.Write([]byte(`{"version":1,"available":true}`))
		case "/api/v1/skills":
			importReply(w, importSkillID, "owner", "user")
		case "/api/v1/rules":
			importReply(w, importRuleID, "owner", "user")
		case "/api/v1/experts":
			var body map[string]any
			if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
				t.Error(err)
			}
			if body["avatar"] != avatar || body["prompt"] != pkg.Prompt || !reflect.DeepEqual(body["skill_ids"], []any{importSkillID}) || !reflect.DeepEqual(body["rule_ids"], []any{importRuleID}) {
				t.Errorf("avatar or dependencies lost: %#v", body)
			}
			importReply(w, importExpertID, "owner", "user")
		default:
			t.Errorf("unexpected path: %s", r.URL.Path)
		}
	}))
	defer server.Close()
	api := New(server.URL, func(context.Context) (string, error) { return "token", nil })
	defer api.Stop()
	result, err := NewResourceClient(api, "owner").ImportExpert(t.Context(), pkg, nil)
	if err != nil || result == nil || result.Expert == nil || result.Error != "" {
		t.Fatalf("result=%#v err=%v", result, err)
	}
	want := []string{"GET /api/v1/experts/avatar-support", "POST /api/v1/skills", "POST /api/v1/rules", "GET /api/v1/experts/avatar-support", "POST /api/v1/experts"}
	if !reflect.DeepEqual(requests, want) {
		t.Fatalf("requests=%v", requests)
	}
}

func TestImportExpertAvatarPreflightRejectsBeforeDependencies(t *testing.T) {
	for _, mode := range []string{"invalid", "old_server", "unavailable", "unknown_version", "network_error"} {
		t.Run(mode, func(t *testing.T) {
			pkg := expertImportFixture(t)
			pkg.Avatar = avatarPNG(t)
			if mode == "invalid" {
				pkg.Avatar = "data:image/png;base64,broken"
			}
			var requests []string
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				requests = append(requests, r.Method+" "+r.URL.Path)
				switch mode {
				case "old_server":
					w.WriteHeader(http.StatusNotFound)
				case "unavailable":
					_, _ = w.Write([]byte(`{"version":1,"available":false}`))
				case "unknown_version":
					_, _ = w.Write([]byte(`{"version":2,"available":true}`))
				default:
					w.WriteHeader(http.StatusServiceUnavailable)
				}
			}))
			defer server.Close()
			api := New(server.URL, func(context.Context) (string, error) { return "token", nil })
			defer api.Stop()
			result, err := NewResourceClient(api, "owner").ImportExpert(t.Context(), pkg, map[string]string{"published-search": importConnectorID})
			if mode == "invalid" {
				if err == nil || result != nil || len(requests) != 0 {
					t.Fatalf("invalid avatar: result=%#v err=%v requests=%v", result, err, requests)
				}
				return
			}
			if err != nil || result == nil || result.Error == "" || result.OutcomeUnknown || result.Expert != nil || len(result.Skills)+len(result.Rules) != 0 {
				t.Fatalf("preflight: result=%#v err=%v", result, err)
			}
			if !reflect.DeepEqual(requests, []string{"GET /api/v1/experts/avatar-support"}) {
				t.Fatalf("unexpected dependency writes: %v", requests)
			}
		})
	}
}

func TestImportExpertAvatarUnavailableAfterDependenciesPreservesReason(t *testing.T) {
	pkg := expertImportFixture(t)
	pkg.Avatar = avatarPNG(t)
	supportChecks, expertWrites := 0, 0
	server := httptest.NewServer(legacyExpertImportHTTP(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/v1/experts/avatar-support":
			supportChecks++
			_ = json.NewEncoder(w).Encode(map[string]any{"version": 1, "available": supportChecks == 1})
		case "/api/v1/skills":
			importReply(w, importSkillID, "owner", "user")
		case "/api/v1/rules":
			importReply(w, importRuleID, "owner", "user")
		default:
			expertWrites++
			w.WriteHeader(http.StatusInternalServerError)
		}
	}))
	defer server.Close()
	api := New(server.URL, func(context.Context) (string, error) { return "token", nil })
	defer api.Stop()
	result, err := NewResourceClient(api, "owner").ImportExpert(t.Context(), pkg, map[string]string{"published-search": importConnectorID})
	if err != nil || result == nil || result.Error != "expert_avatar_unavailable" || result.OutcomeUnknown || result.Expert != nil || result.FailedResource != "expert:"+pkg.Name {
		t.Fatalf("result=%#v err=%v", result, err)
	}
	if len(result.Skills) != 1 || len(result.Rules) != 1 || expertWrites != 0 || supportChecks != 2 {
		t.Fatalf("confirmed resources lost or expert written: result=%#v expertWrites=%d checks=%d", result, expertWrites, supportChecks)
	}
}
