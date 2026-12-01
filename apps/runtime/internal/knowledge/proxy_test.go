// [INPUT]: 依赖真实工作区文件、HTTP 传输、统一正文预算和知识库代理。
// [OUTPUT]: 验证 100 MiB 图片经路径上传及 Base64 下载保真，超限请求和响应被终止，目标地址保留服务端前缀。
// [POS]: 图片文件适配与代理的完整载荷回归；不替代服务端图片解码测试。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package knowledge

import (
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/chaitin/MonkeyAI/runtime/internal/engine"
)

func TestProxyCarriesFullSizeImagePayload(t *testing.T) {
	cwd := t.TempDir()
	pixels := make([]byte, maxUploadBytes)
	copy(pixels, uploadPNG(t))
	writeUploadFile(t, filepath.Join(cwd, "large.png"), pixels)
	encoded := base64.StdEncoding.EncodeToString(pixels)
	body := rpcBody("tools/call", map[string]any{"name": "kb_upload_image", "arguments": map[string]any{"kb_id": kbA, "source_path": "large.png"}})
	imageReply := `{"jsonrpc":"2.0","id":7,"result":{"content":[{"type":"image","mimeType":"image/png","data":"` + encoded + `"}]}}`
	uploadReply := `{"jsonrpc":"2.0","id":7,"result":{"structuredContent":{"name":"asset.png"}}}`
	expectedImage, expectedResponse := sha256.Sum256(pixels), sha256.Sum256([]byte(imageReply))
	var calls atomic.Int32
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		data, _ := io.ReadAll(r.Body)
		var request struct {
			Method string
			Params struct {
				Name      string
				Arguments map[string]string
			}
		}
		_ = json.Unmarshal(data, &request)
		if request.Method == "tools/list" {
			writeCatalog(w, fixtureCatalog)
			return
		}
		calls.Add(1)
		w.Header().Set("Content-Type", "application/json")
		switch request.Params.Name {
		case "kb_upload_image":
			decoded, err := base64.StdEncoding.Strict().DecodeString(request.Params.Arguments["data_base64"])
			if err != nil || len(decoded) != maxUploadBytes || sha256.Sum256(decoded) != expectedImage || len(request.Params.Arguments) != 2 || request.Params.Arguments["kb_id"] != kbA {
				t.Error("large file changed or truncated")
			}
			_, _ = io.WriteString(w, uploadReply)
		case "kb_get_image":
			_, _ = io.WriteString(w, imageReply)
		default:
			t.Error("unexpected tool", request.Params.Name)
		}
	}))
	defer upstream.Close()
	gateway := localGateway(t)
	bound := gateway.Bind("session", cwd, engine.MCPServer{URL: upstream.URL + "/mcp/kb"}, []string{kbA})
	discover(t, bound)
	uploaded := gatewayRequest(t, bound, http.MethodPost, body, nil)
	if uploaded.StatusCode != http.StatusOK || responseText(t, uploaded) != uploadReply {
		t.Fatal("upload failed")
	}
	response := gatewayRequest(t, bound, http.MethodPost, rpcBody("tools/call", map[string]any{"name": "kb_get_image", "arguments": map[string]any{"kb_id": kbA, "name": "asset.png"}}), nil)
	hash := sha256.New()
	size, err := io.Copy(hash, response.Body)
	if err != nil || response.StatusCode != http.StatusOK || size != int64(len(imageReply)) || string(hash.Sum(nil)) != string(expectedResponse[:]) || calls.Load() != 2 {
		t.Fatal("large response changed or truncated", response.StatusCode, size, err)
	}
}

func TestProxyRejectsOversizedBodies(t *testing.T) {
	var calls atomic.Int32
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		w.Header().Set("Content-Length", fmt.Sprint(maxProxyBodyBytes+1))
		w.WriteHeader(http.StatusOK)
	}))
	defer upstream.Close()
	gateway := localGateway(t)
	bound := gateway.Bind("session", "", engine.MCPServer{URL: upstream.URL + "/mcp/kb"}, []string{kbA})
	request := httptest.NewRequest(http.MethodPost, Path, strings.NewReader("oversized"))
	request.ContentLength = maxClientBodyBytes + 1
	request.Header.Set("Authorization", bound.Headers["Authorization"])
	recorder := httptest.NewRecorder()
	gateway.ServeHTTP(recorder, request)
	if recorder.Code != http.StatusRequestEntityTooLarge || calls.Load() != 0 {
		t.Fatal("oversized request reached upstream")
	}
	response := gatewayRequest(t, bound, http.MethodPost, rpcBody("ping", nil), nil)
	if response.StatusCode != http.StatusBadGateway || calls.Load() != 1 {
		t.Fatal("oversized response accepted", response.StatusCode)
	}
}

func TestProxyURLPreservesConfiguredAddressAndRejectsInvalidTargets(t *testing.T) {
	for raw, want := range map[string]string{
		"https://server.test/prefix/mcp/kb?key=value": "https://server.test/prefix/mcp/kb?key=value",
		"https://server.test/mcp/kb/":                 "https://server.test/mcp/kb/",
		"https://server.test/custom/entry":            "https://server.test/custom/entry",
		"https://server.test/a%20b/mcp/kb":            "https://server.test/a%20b/mcp/kb",
	} {
		target, err := proxyURL(raw)
		if err != nil || target.String() != want {
			t.Fatal(raw, target, err)
		}
	}
	for _, raw := range []string{"", "/mcp/kb", "file:///mcp/kb", "https://user:secret@server.test/mcp/kb", "https://server.test/mcp/kb#fragment"} {
		if _, err := proxyURL(raw); err == nil {
			t.Fatal("invalid target accepted", raw)
		}
	}
}
