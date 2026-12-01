// [INPUT]: 依赖真实工作区图片、服务端上传声明和 HTTP gateway 替身。
// [OUTPUT]: 验证模型仅传路径、图片字节和账号鉴权保真、越界及坏参数拒绝、目录变化撤权。
// [POS]: 图片文件适配的契约回归；大图片预算由 proxy_test.go 覆盖，服务端仍负责完整图片解码。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package knowledge

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"image"
	"image/png"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/chaitin/MonkeyAI/runtime/internal/engine"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
)

func uploadPNG(t *testing.T) []byte {
	t.Helper()
	var data bytes.Buffer
	if err := png.Encode(&data, image.NewNRGBA(image.Rect(0, 0, 2, 2))); err != nil {
		t.Fatal(err)
	}
	return data.Bytes()
}

func writeUploadFile(t *testing.T, path string, data []byte) {
	t.Helper()
	if err := os.WriteFile(path, data, 0o600); err != nil {
		t.Fatal(err)
	}
}

func TestImageUploadUsesFileAndGateway(t *testing.T) {
	cwd := t.TempDir()
	name := "图片 with spaces.png"
	pixels := uploadPNG(t)
	writeUploadFile(t, filepath.Join(cwd, name), pixels)
	reply := `{"jsonrpc":"2.0","id":9007199254740993,"result":{"structuredContent":{"name":"asset.png","markdown":"![](/asset.png)","revision":9007199254740993}}}`
	catalog := strings.Replace(fixtureCatalog, `"name":"kb_upload_image"`, `"name":"kb_upload_image","description":"use data_base64","annotations":{"readOnlyHint":false},"outputSchema":{"type":"object"},"_meta":{"revision":9007199254740993}`, 1)
	var calls atomic.Int32
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.RequestURI() != "/prefix/mcp/kb?configured=1" || r.Header.Get("Authorization") != "Bearer gateway-key" || r.Header.Get("X-MonkeyAI-Resource-Version") != "catalog" {
			t.Error("upload changed configured endpoint or credentials")
		}
		body, _ := io.ReadAll(r.Body)
		var request struct {
			Method string
			ID     json.RawMessage
			Params struct {
				Name      string
				Arguments map[string]json.RawMessage
				Meta      json.RawMessage `json:"_meta"`
			}
		}
		if err := json.Unmarshal(body, &request); err != nil {
			t.Error(err)
			return
		}
		if request.Method == "tools/list" {
			writeCatalog(w, catalog)
			return
		}
		calls.Add(1)
		args := request.Params.Arguments
		var kbID, encoded string
		_ = json.Unmarshal(args["kb_id"], &kbID)
		_ = json.Unmarshal(args["data_base64"], &encoded)
		decoded, err := base64.StdEncoding.Strict().DecodeString(encoded)
		if request.Params.Name != imageUploadTool || len(args) != 2 || kbID != kbA || err != nil || !bytes.Equal(decoded, pixels) {
			t.Error("image bytes, scope or tool name changed")
		}
		if string(request.ID) != "9007199254740993" || string(request.Params.Meta) != `{"tool_call_id":"image-call","revision":9007199254740993}` || bytes.Contains(body, []byte("source_path")) || bytes.Contains(body, []byte(cwd)) {
			t.Error("local path leaked or request metadata changed")
		}
		if r.Header.Get("Mcp-Session-Id") != "mcp-session" || r.Header.Get("Mcp-Protocol-Version") != "2025-11-25" {
			t.Error("MCP transport headers lost")
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, reply)
	}))
	defer upstream.Close()
	g := localGateway(t)
	bound := g.Bind("s", cwd, engine.MCPServer{URL: upstream.URL + "/prefix/mcp/kb?configured=1", Headers: map[string]string{"Authorization": "Bearer gateway-key", "X-MonkeyAI-Resource-Version": "catalog"}}, []string{kbA})
	var upload map[string]any
	for _, raw := range discover(t, bound)["tools"].([]any) {
		tool := raw.(map[string]any)
		if tool["name"] == imageUploadTool {
			upload = tool
		}
	}
	if upload == nil {
		t.Fatal("image upload not discovered")
	}
	schema := upload["inputSchema"].(map[string]any)
	properties := schema["properties"].(map[string]any)
	if len(properties) != 2 || properties["data_base64"] != nil || properties["source_path"] == nil || !reflect.DeepEqual(schema["required"], []any{"kb_id", "source_path"}) || schema["additionalProperties"] != false || strings.Contains(upload["description"].(string), "data_base64") {
		t.Fatal("model still receives the binary transport contract", upload)
	}
	if upload["annotations"].(map[string]any)["readOnlyHint"] != false || upload["outputSchema"].(map[string]any)["type"] != "object" || upload["_meta"].(map[string]any)["revision"] != json.Number("9007199254740993") {
		t.Fatal("tool metadata lost", upload)
	}
	for _, source := range []string{name, filepath.Join(cwd, name), store.FileURL(filepath.Join(cwd, name))} {
		args, _ := json.Marshal(map[string]any{"kb_id": kbA, "source_path": source})
		body := `{"jsonrpc":"2.0","id":9007199254740993,"method":"tools/call","params":{"name":"kb_upload_image","arguments":` + string(args) + `,"_meta":{"tool_call_id":"image-call","revision":9007199254740993}}}`
		headers := http.Header{"Mcp-Session-Id": {"mcp-session"}, "Mcp-Protocol-Version": {"2025-11-25"}, "Content-Type": {"application/json"}}
		response := gatewayRequest(t, bound, http.MethodPost, body, headers)
		if response.StatusCode != http.StatusOK || responseText(t, response) != reply {
			t.Fatal("upload receipt changed", response.StatusCode)
		}
	}
	if calls.Load() != 3 {
		t.Fatal("upload was retried or bypassed", calls.Load())
	}
}

func TestImageUploadRejectsInvalidFilesAndArguments(t *testing.T) {
	cwd, outside := t.TempDir(), t.TempDir()
	writeUploadFile(t, filepath.Join(cwd, "image.png"), uploadPNG(t))
	writeUploadFile(t, filepath.Join(outside, "private.png"), uploadPNG(t))
	writeUploadFile(t, filepath.Join(cwd, "empty.png"), nil)
	writeUploadFile(t, filepath.Join(cwd, "text.png"), []byte("not an image"))
	large, err := os.Create(filepath.Join(cwd, "large.png"))
	if err != nil {
		t.Fatal(err)
	}
	if err := large.Truncate(maxUploadBytes + 1); err != nil {
		_ = large.Close()
		t.Fatal(err)
	}
	_ = large.Close()
	var calls atomic.Int32
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		if strings.Contains(string(body), `"method":"tools/list"`) {
			writeCatalog(w, fixtureCatalog)
			return
		}
		calls.Add(1)
	}))
	defer upstream.Close()
	g := localGateway(t)
	bound := g.Bind("s", cwd, engine.MCPServer{URL: upstream.URL}, []string{kbA})
	discover(t, bound)
	paths := []string{"", " ", "missing.png", "empty.png", "text.png", "large.png", ".", "https://example.invalid/image.png", filepath.Join(outside, "private.png"), "../" + filepath.Base(outside) + "/private.png"}
	for _, pair := range [][2]string{{filepath.Join(outside, "private.png"), "outside-link.png"}, {filepath.Join(cwd, "image.png"), "inside-link.png"}, {outside, "directory-link"}} {
		if err := os.Symlink(pair[0], filepath.Join(cwd, pair[1])); err == nil {
			if pair[1] == "directory-link" {
				paths = append(paths, pair[1]+"/private.png")
			} else {
				paths = append(paths, pair[1])
			}
		}
	}
	for _, source := range paths {
		if result := callTool(t, bound, imageUploadTool, map[string]any{"kb_id": kbA, "source_path": source}); result["error"] == nil {
			t.Fatal("invalid file accepted", source)
		}
	}
	for _, args := range []map[string]any{
		{"kb_id": kbC, "source_path": "image.png"},
		{"kb_id": kbA, "data_base64": base64.StdEncoding.EncodeToString(uploadPNG(t))},
		{"kb_id": kbA, "source_path": "image.png", "data_base64": "unused"},
		{"kb_id": kbA, "source_path": "image.png", "sourcePath": "image.png"},
		{"kb_id": kbA, "source_path": nil},
		{"kb_id": kbA, "source_path": 12},
		{"kb_id": kbA, "Source_Path": "image.png"},
		{"source_path": "image.png"},
	} {
		if result := callTool(t, bound, imageUploadTool, args); result["error"] == nil {
			t.Fatal("invalid upload arguments accepted", args)
		}
	}
	if calls.Load() != 0 {
		t.Fatal("invalid upload reached gateway", calls.Load())
	}
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	if _, _, err := (&toolPolicy{cwd: cwd}).readUploadFile(ctx, "image.png", 0); !errors.Is(err, context.Canceled) {
		t.Fatal("cancelled file read accepted", err)
	}
}

func TestImageUploadRequiresSupportedServerContract(t *testing.T) {
	for _, definition := range []string{
		`{"name":"kb_upload_image","inputSchema":{"type":"object","properties":{"kb_id":{"type":"string"}},"required":["kb_id"]}}`,
		`{"name":"kb_upload_image","inputSchema":{"type":"object","properties":{"kb_id":{"type":"string"},"data_base64":{"type":"array"}},"required":["kb_id","data_base64"]}}`,
		`{"name":"kb_upload_image","inputSchema":{"type":"object","properties":{"kb_id":{"type":"string"},"data_base64":{"type":"string"},"file_name":{"type":"string"}},"required":["kb_id","data_base64","file_name"]}}`,
	} {
		t.Run(definition, func(t *testing.T) {
			var calls atomic.Int32
			upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				body, _ := io.ReadAll(r.Body)
				if strings.Contains(string(body), `"method":"tools/list"`) {
					writeCatalog(w, `{"tools":[`+definition+`]}`)
					return
				}
				calls.Add(1)
			}))
			defer upstream.Close()
			g := localGateway(t)
			bound := g.Bind("s", t.TempDir(), engine.MCPServer{URL: upstream.URL}, []string{kbA})
			if directory := discover(t, bound); len(directory["tools"].([]any)) != 0 {
				t.Fatal("unsupported image contract exposed", directory)
			}
			if result := callTool(t, bound, imageUploadTool, map[string]any{"kb_id": kbA, "source_path": "image.png"}); result["error"] == nil || calls.Load() != 0 {
				t.Fatal("unsupported image contract invoked", result)
			}
		})
	}
}

func TestImageUploadWorkspaceChangeRevokesOldScope(t *testing.T) {
	first, second := t.TempDir(), t.TempDir()
	writeUploadFile(t, filepath.Join(first, "image.png"), uploadPNG(t))
	writeUploadFile(t, filepath.Join(second, "image.png"), uploadPNG(t))
	var calls atomic.Int32
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		if strings.Contains(string(body), `"method":"tools/list"`) {
			writeCatalog(w, fixtureCatalog)
			return
		}
		calls.Add(1)
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, `{"jsonrpc":"2.0","id":7,"result":{"structuredContent":{"name":"image.png"}}}`)
	}))
	defer upstream.Close()
	g := localGateway(t)
	server := engine.MCPServer{URL: upstream.URL}
	old := g.Bind("s", first, server, []string{kbA})
	discover(t, old)
	if same := g.Bind("s", first, server, []string{kbA}); same.Headers["Authorization"] != old.Headers["Authorization"] {
		t.Fatal("unchanged workspace rotated scope")
	}
	current := g.Bind("s", second, server, []string{kbA})
	if current.Headers["Authorization"] == old.Headers["Authorization"] {
		t.Fatal("workspace change retained old credential")
	}
	body := rpcBody("tools/call", map[string]any{"name": imageUploadTool, "arguments": map[string]any{"kb_id": kbA, "source_path": "image.png"}})
	if response := gatewayRequest(t, old, http.MethodPost, body, nil); response.StatusCode != http.StatusUnauthorized {
		t.Fatal("old workspace scope remained active", response.StatusCode)
	}
	discover(t, current)
	if result := callTool(t, current, imageUploadTool, map[string]any{"kb_id": kbA, "source_path": filepath.Join(first, "image.png")}); result["error"] == nil {
		t.Fatal("new scope read old workspace")
	}
	if result := callTool(t, current, imageUploadTool, map[string]any{"kb_id": kbA, "source_path": "image.png"}); result["error"] != nil || calls.Load() != 1 {
		t.Fatal("current workspace upload failed", result, calls.Load())
	}
}
