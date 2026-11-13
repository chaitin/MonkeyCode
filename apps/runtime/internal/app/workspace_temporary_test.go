// [INPUT]: 实际远程 ACP、临时报告、当前访问授权与文件签发提供方。
// [OUTPUT]: 验证临时报告从引用解析到读取、链接签发和远程 HTTP 内容的完整应用接线及权限门禁。
// [POS]: 临时产物预览的应用回归；签名算法继续由 filegrant 测试覆盖。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package app

import (
	"context"
	"encoding/json"
	"errors"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/chaitin/MonkeyAI/runtime/internal/access"
	"github.com/chaitin/MonkeyAI/runtime/internal/device"
	"github.com/chaitin/MonkeyAI/runtime/internal/filegrant"
	"github.com/chaitin/MonkeyAI/runtime/internal/workspace"
)

type temporaryTestGrants struct{ ref device.FileRef }

func (p *temporaryTestGrants) Available() bool { return true }
func (p *temporaryTestGrants) Link(_ context.Context, _ *access.Context, ref device.FileRef, _ string) (filegrant.Link, error) {
	p.ref = ref
	return filegrant.Link{FileRef: ref, URL: "https://device.example.test/file", ExpiresIn: 60}, nil
}
func (p *temporaryTestGrants) Verify(_ context.Context, _ *access.Context, token, method, path string) (filegrant.Claims, error) {
	if token != "fixture-grant" || (method != "GET" && method != "HEAD") || path != p.ref.Path {
		return filegrant.Claims{}, errors.New("invalid grant")
	}
	return filegrant.Claims{SessionID: p.ref.SessionID, Path: p.ref.Path, Purpose: filegrant.Resource}, nil
}

func TestRemoteTemporaryReportPreview(t *testing.T) {
	for _, allowed := range []bool{true, false} {
		t.Run(map[bool]string{true: "read", false: "denied"}[allowed], func(t *testing.T) {
			scopes := []string{access.SessionRead, access.SessionControl}
			if allowed {
				scopes = append(scopes, access.FilesRead)
			}
			a, auth, old, id := uploadApp(t, scopes...)
			a.registerWorkspace()
			_ = old.Close()
			provider := &temporaryTestGrants{}
			wire := newRemoteTestTransport()
			conn, err := a.ConnectRemote(filegrant.WithProvider(context.Background(), provider), wire, auth)
			if err != nil {
				t.Fatal(err)
			}
			t.Cleanup(conn.Close)
			path := filepath.Join(t.TempDir(), "REPORT.md")
			if err := os.WriteFile(path, []byte("# verified temporary report"), 0600); err != nil {
				t.Fatal(err)
			}
			reply := uploadRPC(t, wire, "_monkeyai/workspace/resolve", map[string]any{"sessionId": id, "paths": []string{path}})
			if !allowed {
				if reply.Error == nil {
					t.Fatal("temporary references bypassed files/read")
				}
				reply = uploadRPC(t, wire, "_monkeyai/workspace/read", map[string]any{"sessionId": id, "path": path})
				if reply.Error == nil {
					t.Fatal("temporary read bypassed files/read")
				}
				return
			}
			if reply.Error != nil {
				t.Fatal(reply.Error)
			}
			var resolved struct {
				Items []struct {
					workspace.Reference
					FileRef *device.FileRef
				}
			}
			if err := json.Unmarshal(reply.Result, &resolved); err != nil {
				t.Fatal(err)
			}
			if len(resolved.Items) != 1 || resolved.Items[0].Status != "resolved" || resolved.Items[0].FileRef == nil {
				t.Fatalf("resolve: %s", reply.Result)
			}
			ref := resolved.Items[0].FileRef
			if ref.Identity != auth.Authority().Identity() || ref.SessionID != id {
				t.Fatalf("identity: %+v", ref)
			}
			reply = uploadRPC(t, wire, "_monkeyai/workspace/read", map[string]any{"sessionId": id, "path": ref.Path})
			var preview workspace.Preview
			if reply.Error != nil || json.Unmarshal(reply.Result, &preview) != nil || preview.Content == nil || *preview.Content != "# verified temporary report" {
				t.Fatalf("read: %+v", reply)
			}
			reply = uploadRPC(t, wire, "_monkeyai/workspace/link", map[string]any{"sessionId": id, "path": path})
			if reply.Error != nil || provider.ref != *ref {
				t.Fatalf("link: %+v %+v", reply, provider.ref)
			}
			ctx, release := auth.Attach(context.Background())
			defer release()
			ctx = filegrant.WithProvider(ctx, provider)
			parts := strings.Split(ref.Path, "/")
			for i := range parts {
				parts[i] = url.PathEscape(parts[i])
			}
			request := httptest.NewRequest("GET", "http://device.internal/", nil).WithContext(ctx)
			w := httptest.NewRecorder()
			a.remoteFileHTTP(w, request, auth, "fixture-grant", strings.Join(parts, "/"))
			if w.Code != 200 || w.Body.String() != "# verified temporary report" {
				t.Fatalf("HTTP: %d %s", w.Code, w.Body.String())
			}
			other := *ref
			other.SessionID = "another-session"
			if _, err := a.remoteFileLink(ctx, other, filegrant.Resource); err == nil {
				t.Fatal("unknown session admitted")
			}
		})
	}
}
