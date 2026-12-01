// [INPUT]: 依赖会话工作区文件、MCP 工具目录、HTTP gateway 替身及转换回执。
// [OUTPUT]: 验证工作区原件的读取、服务端上传上限、重试身份、目标选项、上下文续传与状态查询。
// [POS]: 文件导入的会话级契约回归，字节与权限通过真实 HTTP 边界校验。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package knowledge

import (
	"encoding/base64"
	"encoding/json"
	"io"
	"maps"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"

	"github.com/chaitin/MonkeyAI/runtime/internal/engine"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
)

const importCatalog = `{"tools":[{"name":"kb_upload_file","inputSchema":{"type":"object","properties":{"kb_id":{"type":"string"},"model_id":{"type":"string"},"upload_key":{"type":"string"},"title":{"type":"string"},"file_name":{"type":"string"},"data_base64":{"type":"string"},"parent_id":{"type":["string","null"]},"import_context":{"type":"string"}},"required":["kb_id"],"additionalProperties":false}},{"name":"kb_get_file_import_status","inputSchema":{"type":"object","properties":{"kb_id":{"type":"string"},"task_context":{"type":"string"}},"required":["kb_id","task_context"]}}]}`

func TestImportCatalogUploadLimit(t *testing.T) {
	p := &toolPolicy{cwd: t.TempDir(), ids: []string{kbA}}
	writeUploadFile(t, filepath.Join(p.cwd, "note.txt"), []byte("abc"))
	for _, tc := range []struct {
		name, constraint string
		valid, canUpload bool
	}{
		{"omitted", "", true, true},
		{"zero", `,"maxLength":0`, true, false},
		{"tooSmall", `,"maxLength":3`, true, false},
		{"exact", `,"maxLength":4`, true, true},
		{"negative", `,"maxLength":-1`, false, false},
		{"null", `,"maxLength":null`, false, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var catalog struct{ Tools []map[string]json.RawMessage }
			raw := strings.Replace(importCatalog, `"data_base64":{"type":"string"}`, `"data_base64":{"type":"string"`+tc.constraint+`}`, 1)
			if err := json.Unmarshal([]byte(raw), &catalog); err != nil {
				t.Fatal(err)
			}
			rule, valid := p.toolRule(fileImportTool, catalog.Tools[0])
			if valid != tc.valid {
				t.Fatalf("catalog accepted = %v, want %v", valid, tc.valid)
			}
			if !valid {
				return
			}
			_, err := p.fileImportArguments(t.Context(), map[string]json.RawMessage{"source_path": json.RawMessage(`"note.txt"`)}, rule)
			if (err == nil) != tc.canUpload {
				t.Fatalf("file upload error = %v, want accepted = %v", err, tc.canUpload)
			}
			data, err := p.fileImportArguments(t.Context(), map[string]json.RawMessage{"import_context": json.RawMessage(`"resume"`)}, rule)
			if err != nil || data != nil {
				t.Fatalf("context-only continuation: data = %v, error = %v", data, err)
			}
		})
	}
}

func TestImportWorkspaceFileThroughScopedGateway(t *testing.T) {
	t.Run("globalModel", func(t *testing.T) { testWorkspaceImport(t, false) })
	t.Run("legacyModel", func(t *testing.T) { testWorkspaceImport(t, true) })
}

func testWorkspaceImport(t *testing.T, legacy bool) {
	catalog := importCatalog
	if !legacy {
		catalog = strings.Replace(catalog, `"model_id":{"type":"string"},`, "", 1)
	}
	cwd, outside := t.TempDir(), t.TempDir()
	name, content := "资料 2026.PDF", "%PDF-test"
	writeUploadFile(t, filepath.Join(cwd, name), []byte(content))
	writeUploadFile(t, filepath.Join(cwd, "a.png"), uploadPNG(t))
	writeUploadFile(t, filepath.Join(outside, name), []byte(content))
	requests := make(chan map[string]string, 20)
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer test-key" {
			t.Error("gateway credentials lost")
		}
		var req struct {
			Method string
			Params struct {
				Name      string
				Arguments map[string]string
			}
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			t.Error(err)
			return
		}
		if req.Method == "tools/list" {
			writeCatalog(w, catalog)
			return
		}
		requests <- req.Params.Arguments
		w.Header().Set("Content-Type", "application/json")
		result := `{"status":"pending","task_context":"task","poll_after_seconds":4}`
		if req.Params.Name == "kb_get_file_import_status" {
			result = `{"status":"completed","document_id":"doc"}`
		}
		_, _ = io.WriteString(w, `{"jsonrpc":"2.0","id":7,"result":{"structuredContent":`+result+`}}`)
	}))
	defer upstream.Close()
	g := localGateway(t)
	bound := g.Bind("session", cwd, engine.MCPServer{URL: upstream.URL, Headers: map[string]string{"Authorization": "Bearer test-key"}}, []string{kbA})
	defs := discover(t, bound)["tools"].([]any)
	if len(defs) != 2 {
		t.Fatalf("missing import tools: %v", defs)
	}
	props := defs[0].(map[string]any)["inputSchema"].(map[string]any)["properties"].(map[string]any)
	if props["source_path"] == nil || props["file_name"] != nil || props["data_base64"] != nil || (props["model_id"] != nil) != legacy {
		t.Fatal("file bytes exposed to model")
	}
	input := map[string]string{"kb_id": kbA, "source_path": name, "title": "报价", "parent_id": "folder"}
	upload := func(args map[string]string) map[string]string {
		t.Helper()
		out := callTool(t, bound, fileImportTool, args)
		if out["error"] != nil {
			t.Fatalf("upload failed: %v", out)
		}
		if out["result"].(map[string]any)["structuredContent"].(map[string]any)["task_context"] != "task" {
			t.Fatal("pending receipt lost")
		}
		return <-requests
	}
	got := upload(input)
	if len(got["upload_key"]) != 32 || got["data_base64"] != base64.StdEncoding.EncodeToString([]byte(content)) || got["file_name"] != name || got["title"] != "报价" || got["parent_id"] != "folder" || got["source_path"] != "" || got["kb_id"] != kbA {
		t.Fatal("original bytes, file name or target options changed")
	}
	input["source_path"] = store.FileURL(filepath.Join(cwd, name))
	if upload(input)["upload_key"] != got["upload_key"] {
		t.Fatal("retry used a new document identity")
	}
	input["parent_id"] = "another"
	if upload(input)["upload_key"] == got["upload_key"] {
		t.Fatal("different destination reused identity")
	}
	input["upload_key"] = strings.Repeat("a", 32)
	if upload(input)["upload_key"] != input["upload_key"] {
		t.Fatal("explicit upload key lost")
	}
	for _, args := range []map[string]string{{"kb_id": kbA}, {"kb_id": kbA, "import_context": "resume", "title": "继续"}} {
		if !maps.Equal(upload(args), args) {
			t.Fatal("context or discovery request changed")
		}
	}
	imageArgs := map[string]string{"kb_id": kbA, "source_path": "a.png"}
	webpArgs := map[string]string{"kb_id": kbA, "source_path": "a.webp"}
	writeUploadFile(t, filepath.Join(cwd, "a.webp"), []byte("RIFF0000WEBP"))
	if legacy {
		for _, args := range []map[string]string{imageArgs, webpArgs} {
			if callTool(t, bound, fileImportTool, args)["error"] == nil {
				t.Fatal("legacy image accepted without model", args)
			}
		}
		imageArgs["model_id"] = "vision"
		if upload(imageArgs)["model_id"] != "vision" {
			t.Fatal("model selection lost")
		}
	} else {
		for _, args := range []map[string]string{imageArgs, webpArgs} {
			if _, hasModel := upload(args)["model_id"]; hasModel {
				t.Fatal("unexpected global model override")
			}
		}
		if callTool(t, bound, fileImportTool, map[string]string{"kb_id": kbA, "model_id": "override", "import_context": "original"})["error"] == nil {
			t.Fatal("model override reached upstream")
		}
	}
	status := callTool(t, bound, "kb_get_file_import_status", map[string]string{"kb_id": kbA, "task_context": "task"})
	if status["result"].(map[string]any)["structuredContent"].(map[string]any)["document_id"] != "doc" || (<-requests)["task_context"] != "task" {
		t.Fatal("import result lost")
	}
	for _, args := range []map[string]string{
		{"kb_id": kbC, "source_path": name}, {"kb_id": kbA, "source_path": filepath.Join(outside, name)}, {"kb_id": kbA, "source_path": name, "import_context": "ctx"},
		{"kb_id": kbA, "file_name": name, "data_base64": "AA=="}, {"kb_id": kbA, "source_path": name, "upload_key": "bad"},
	} {
		if out := callTool(t, bound, fileImportTool, args); out["error"] == nil {
			t.Fatal("invalid import accepted", args)
		}
	}
	if len(requests) != 0 {
		t.Fatal("invalid import reached upstream")
	}
}
