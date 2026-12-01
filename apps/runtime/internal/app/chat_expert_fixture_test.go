package app

import (
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
	configsync "github.com/chaitin/MonkeyAI/runtime/internal/sync"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
)

// 目录和清单只从已经收到的写入生成。技能正文只存在于提供下载的 ZIP 内。
func chatExpertAccount(t *testing.T, a *App, id, skillID string, writes *atomic.Int32, withFlow bool) <-chan struct{} {
	t.Helper()
	archive, err := store.CreateSkillPackage("review-check", "核对需求", chatExpertSkillMarker)
	if withFlow {
		dir := t.TempDir()
		for name, body := range map[string]string{"SKILL.md": "---\nname: review-check\ndescription: 核对需求\n---\n" + chatExpertSkillMarker, "workflow.json": chatPackageWorkflow} {
			if err := os.WriteFile(filepath.Join(dir, name), []byte(body), 0600); err != nil {
				t.Fatal(err)
			}
		}
		archive, err = store.ReadSkillPackage(dir)
	}
	if err != nil {
		t.Fatal(err)
	}
	packagePath := "/api/v1/skills/" + skillID + "/package"
	manifestPath := "/api/v1/experts/" + id + "/manifest"
	skill := map[string]any{"id": skillID, "name": "review-check", "description": "核对需求", "revision": 1, "package_sha256": fmt.Sprintf("%x", sha256.Sum256(archive)), "download_path": packagePath}
	type savedExpert struct {
		Name, Prompt string
		SkillIDs     []string `json:"skill_ids"`
	}
	var saved atomic.Pointer[savedExpert]
	api := expertImportRPCBackend(t, a, func(w http.ResponseWriter, r *http.Request) {
		j := json.NewEncoder(w)
		s := saved.Load()
		row := func() map[string]any {
			return map[string]any{"id": id, "version": "1", "revision": 1, "name": s.Name, "available": true, "manifest_path": manifestPath, "ownership_type": "user", "user": map[string]string{"id": a.opts.UserID}}
		}
		switch r.Method + " " + r.URL.Path {
		case "POST /api/v1/experts":
			var input savedExpert
			if json.NewDecoder(r.Body).Decode(&input) != nil || !slices.Equal(input.SkillIDs, []string{skillID}) {
				t.Error("收到错误的专家依赖")
				w.WriteHeader(400)
				return
			}
			writes.Add(1)
			s = &input
			saved.Store(s)
			w.Header().Set("ETag", `"1"`)
			_ = j.Encode(row())
		case "GET /api/v1/experts":
			rows := []any{}
			version := "before"
			if s != nil {
				rows = append(rows, row())
				version = "after"
			}
			_ = j.Encode(map[string]any{"version": version, "experts": rows})
		case "GET " + manifestPath:
			if s == nil {
				http.NotFound(w, r)
				return
			}
			skills := []any{}
			for _, dep := range s.SkillIDs {
				if dep == skillID {
					skills = append(skills, skill)
				}
			}
			_ = j.Encode(map[string]any{"expert_id": id, "version": "1", "prompt": s.Prompt, "available": true, "rules": []any{}, "connectors": []any{}, "issues": []any{}, "skills": skills})
		case "GET /api/v1/experts/" + id:
			if s == nil {
				http.NotFound(w, r)
				return
			}
			data := row()
			data["prompt"] = s.Prompt
			data["skill_ids"] = s.SkillIDs
			w.Header().Set("ETag", `"1"`)
			_ = j.Encode(data)
		case "GET /api/v1/skills":
			_ = j.Encode(map[string]any{"version": "1", "skills": []any{skill}})
		case "GET " + packagePath:
			_, _ = w.Write(archive)
		case "POST /api/v1/resources/resolve":
			_ = j.Encode(map[string]any{"available": true, "connectors": []any{}, "issues": []any{}})
		default:
			http.NotFound(w, r)
		}
	})
	a.resources = configsync.NewResourceSync(configsync.ResourceOptions{API: api, ProfileDir: a.opts.ProfileDir, UserID: a.opts.UserID})
	t.Cleanup(a.resources.Stop)
	published := make(chan struct{}, 1)
	a.resources.OnChanged = func(kind string) {
		if kind == "experts" && slices.ContainsFunc(a.resources.ServerExperts(), func(e configsync.ServerExpert) bool { return e.ID == id && e.Available }) {
			select {
			case published <- struct{}{}:
			default:
			}
		}
	}
	return published
}

const chatExpertSkillMarker = "review-check-body-7256"

// 第二段对话只发普通用户消息；观察真实引擎送来的角色设定，并请求加载关联技能。
func chatExpertUseModel(t *testing.T, create http.Handler, prompt string, useExpert, verified *atomic.Bool) *httptest.Server {
	t.Helper()
	var called atomic.Bool
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !useExpert.Load() {
			create.ServeHTTP(w, r)
			return
		}
		var req struct {
			Stream   bool
			Tools    []struct{ Function struct{ Name string } }
			Messages []struct {
				Content json.RawMessage
				Role    string
			}
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			t.Error(err)
			return
		}
		if !req.Stream {
			fmt.Fprint(w, `{"choices":[{"message":{"content":"验收"}}]}`)
			return
		}
		delta := map[string]any{"content": "已核对"}
		reason := "stop"
		if len(req.Tools) > 0 {
			var hasRole, loaded bool
			for _, m := range req.Messages {
				hasRole = hasRole || strings.Contains(string(m.Content), prompt)
				loaded = loaded || strings.Contains(string(m.Content), chatExpertSkillMarker)
			}
			if !hasRole {
				t.Error("第二段对话未收到所保存的角色设定")
			}
			if !called.Swap(true) {
				tool, args := "Skill", `{"skill":"review-check"}`
				direct := false
				for _, v := range req.Tools {
					if v.Function.Name == tool {
						direct = true
					}
				}
				if !direct {
					tool = "ExecuteCode"
					encoded, _ := json.Marshal(map[string]string{"code": "text((await tools.Skill(" + args + ")).content)"})
					args = string(encoded)
				}
				delta = map[string]any{"tool_calls": []any{map[string]any{"index": 0, "id": "check-skill", "type": "function", "function": map[string]string{"name": tool, "arguments": args}}}}
				reason = "tool_calls"
			} else if hasRole && loaded {
				verified.Store(true)
			} else {
				t.Error("关联技能未加载")
			}
		}
		w.Header().Set("Content-Type", "text/event-stream")
		raw, _ := json.Marshal(map[string]any{"choices": []any{map[string]any{"index": 0, "delta": delta, "finish_reason": reason}}})
		fmt.Fprintf(w, "data: %s\n\ndata: [DONE]\n\n", raw)
	}))
	t.Cleanup(server.Close)
	return server
}
