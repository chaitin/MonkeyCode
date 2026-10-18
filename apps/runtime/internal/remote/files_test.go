// [INPUT]: 依赖真实 WS/WSS/yamux、App 文件入口和独立文件 grant 中转。
// [OUTPUT]: 验证签发、无 ticket 下载、Range、活动内容隔离与撤销。
// [POS]: 从远程 ACP 到工作区文件的完整 Go 链路回归。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package remote_test

import (
	"encoding/json"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/chaitin/MonkeyAI/runtime/internal/device"
	"github.com/chaitin/MonkeyAI/runtime/internal/filegrant"
)

func TestFileGrantTraversesRealRelayAndBindsItsWorkspace(t *testing.T) {
	for _, scheme := range []string{"http", "https"} {
		t.Run(scheme, func(t *testing.T) { testFileGrantRelay(t, scheme) })
	}
}

func testFileGrantRelay(t *testing.T, scheme string) {
	f := endpointSetupTransport(t, scheme, true, 200, nil)
	root := filepath.Join(f.profile, "workspace")
	if err := os.MkdirAll(root, 0700); err != nil {
		t.Fatal(err)
	}
	for name, body := range map[string]string{"result.txt": "0123456789", "other.txt": "private other file", "page.html": "<script>localStorage.secret='x'</script>"} {
		if err := os.WriteFile(filepath.Join(root, name), []byte(body), 0600); err != nil {
			t.Fatal(err)
		}
	}
	ticket := f.ticket(map[string]any{})
	ws := f.connect(ticket)
	initialized := rpc(t, ws, "initialize", map[string]any{"protocolVersion": 1})
	if !strings.Contains(string(initialized["result"]), `"fileLinks"`) {
		t.Fatalf("file capability missing: %s", initialized["result"])
	}
	ref := device.FileRef{Identity: f.id, SessionID: f.sessionID, Path: "result.txt"}
	reply := rpc(t, ws, "_monkeyai/files/link", map[string]any{"fileRef": ref, "purpose": "download"})
	if reply["error"] != nil {
		t.Fatal(string(reply["error"]))
	}
	var link filegrant.Link
	if err := json.Unmarshal(reply["result"], &link); err != nil {
		t.Fatal(err)
	}
	if link.FileRef != ref || link.ExpiresIn == 0 || link.ExpiresIn > 300 || !strings.HasPrefix(link.URL, f.http.URL+"/endpoints/"+f.id.MachineID+"/files/") {
		t.Fatalf("bad link: %+v", link)
	}
	read := func(address, method, byteRange string) (int, http.Header, string) {
		t.Helper()
		req, _ := http.NewRequest(method, address, nil)
		if byteRange != "" {
			req.Header.Set("Range", byteRange)
		}
		response, err := f.http.Client().Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer response.Body.Close()
		body, err := io.ReadAll(response.Body)
		if err != nil {
			t.Fatal(err)
		}
		return response.StatusCode, response.Header, string(body)
	}
	code, headers, body := read(link.URL, "GET", "bytes=2-5")
	if code != 206 || body != "2345" || headers.Get("Content-Range") != "bytes 2-5/10" || !strings.Contains(headers.Get("Content-Disposition"), "attachment") {
		t.Fatalf("download: %d %v %q", code, headers, body)
	}
	code, headers, body = read(link.URL, "HEAD", "")
	if code != 200 || headers.Get("Content-Length") != "10" || body != "" {
		t.Fatalf("HEAD: %d %v %q", code, headers, body)
	}
	changed := strings.TrimSuffix(link.URL, "result.txt") + "other.txt"
	if code, _, _ := read(changed, "GET", ""); code != 403 {
		t.Fatalf("path substitution: %d", code)
	}
	if code, _, _ := read(link.URL, "POST", ""); code != 405 {
		t.Fatalf("write grant: %d", code)
	}
	ref.Path = "page.html"
	reply = rpc(t, ws, "_monkeyai/files/link", map[string]any{"fileRef": ref, "purpose": "resource"})
	if reply["error"] != nil {
		t.Fatal(string(reply["error"]))
	}
	var page filegrant.Link
	if err := json.Unmarshal(reply["result"], &page); err != nil {
		t.Fatal(err)
	}
	code, headers, body = read(page.URL, "GET", "")
	if code != 200 || headers.Get("Content-Type") != "application/octet-stream" || !strings.Contains(headers.Get("Content-Disposition"), "attachment") || !strings.Contains(headers.Get("Content-Security-Policy"), "sandbox") {
		t.Fatalf("active document shared an executable origin: %d %v %s", code, headers, body)
	}
	wrong := ref
	wrong.MachineID = "10000000-0000-4000-8000-000000000099"
	if response := rpc(t, ws, "_monkeyai/files/link", map[string]any{"fileRef": wrong}); response["error"] == nil {
		t.Fatal("cross-device file reference signed")
	}
	f.control(map[string]any{"action": "authorization_unavailable"})
	if response := rpc(t, ws, "_monkeyai/files/link", map[string]any{"fileRef": ref}); response["error"] == nil {
		t.Fatal("authorization outage minted a grant")
	}
	if code, _, _ := read(link.URL, "GET", ""); code != 503 {
		t.Fatalf("outage created new file access: %d", code)
	}
	f.control(map[string]any{"action": "authorization_available"})
	f.control(map[string]any{"action": "revoke_grant", "grant_id": f.controlGrant})
	if code, _, _ := read(link.URL, "GET", ""); code != 403 {
		t.Fatalf("revoked connection read file: %d", code)
	}
	parsed, _ := url.Parse(link.URL)
	if strings.Contains(parsed.RawQuery, "ticket") {
		t.Fatal("ticket leaked into file URL")
	}
}
