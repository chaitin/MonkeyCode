package httpserver

import (
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"testing"
)

// 签名地址里的路径只解码一次：名字里本来就有 % 或 %20 的文件也要能取到（与 TS 内核一致）
func TestSignedLinksDecodeThePathExactlyOnce(t *testing.T) {
	workspace := t.TempDir()
	for _, name := range []string{"100%.svg", "literal%20space.svg", "plain space.svg"} {
		if err := os.WriteFile(filepath.Join(workspace, name), []byte("<svg xmlns=\"http://www.w3.org/2000/svg\"/>"), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	const sessionID = "11111111-1111-4111-8111-111111111111"
	files := NewWorkspaceFiles(func(string) string { return workspace })
	server, err := Start(Options{Token: "token-for-tests", Files: files.Serve, Log: func(string) {}})
	if err != nil {
		t.Fatal(err)
	}
	defer server.Close()
	for _, name := range []string{"100%.svg", "literal%20space.svg", "plain space.svg"} {
		link, err := files.Link(sessionID, name, 0, false)
		if err != nil {
			t.Fatalf("%s: %v", name, err)
		}
		for _, method := range []string{http.MethodGet, http.MethodHead} {
			request, _ := http.NewRequest(method, fmt.Sprintf("http://127.0.0.1:%d%s", server.Port, link), nil)
			response, err := http.DefaultClient.Do(request)
			if err != nil {
				t.Fatal(err)
			}
			response.Body.Close()
			if response.StatusCode != http.StatusOK {
				t.Fatalf("%s %s (%s): %d", method, name, link, response.StatusCode)
			}
		}
	}
	// 伪造的路径仍然拒绝
	response, err := http.Get(fmt.Sprintf("http://127.0.0.1:%d/files/%s.0.bad/100%%25.svg", server.Port, sessionID))
	if err != nil {
		t.Fatal(err)
	}
	response.Body.Close()
	if response.StatusCode != http.StatusForbidden {
		t.Fatalf("forged grant: %d", response.StatusCode)
	}
}
