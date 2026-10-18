// [INPUT]: 依赖真实 TLS/yamux、控制流 HTTP 和中转权威核验记录。
// [OUTPUT]: 验证宽限年龄不会重置、180 秒硬截止及每次新访问的实时核验。
// [POS]: 中转侧授权缓存回归；与执行端租约测试分别约束两端责任。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package relayfixture

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net"
	"net/http"
	"testing"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/access"
	"github.com/chaitin/MonkeyAI/runtime/internal/tunnel"
)

func TestControlLeaseGraceDoesNotRefreshAuthoritativeAge(t *testing.T) {
	f := setup(t)
	cfg := f.config(t)
	connection := dial(t, cfg)
	waitOnline(t, f, cfg.Hello.MachineID)
	status, body := f.request(t, "POST", "/api/v1/endpoints/"+cfg.Hello.MachineID+"/connections", f.controller, map[string]any{"scopes": []string{access.SessionRead}})
	if status != 200 {
		t.Fatal(status, string(body))
	}
	var issued struct {
		ID string `json:"connection_id"`
	}
	if json.Unmarshal(body, &issued) != nil {
		t.Fatal("ticket body")
	}
	f.server.mu.Lock()
	authority := f.server.authority(f.server.connections[issued.ID], connection.Ready().LeaseEpoch)
	f.server.mu.Unlock()
	transport := &http.Transport{DisableKeepAlives: true, DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) { return connection.Streams.Open(ctx) }}
	defer transport.CloseIdleConnections()
	client := &http.Client{Transport: transport, Timeout: 3 * time.Second}
	query := func(fresh bool, seq uint64) (int, tunnel.ControlReply) {
		t.Helper()
		request := access.LeaseRequest{Type: "access_lease_request", Auth: authority, Nonce: token(), Sequence: seq, BootID: cfg.Hello.BootID, RequireFresh: fresh}
		data, _ := json.Marshal(request)
		response, err := client.Post("http://"+tunnel.ControlHost+tunnel.ControlLeasePath, "application/json", bytes.NewReader(data))
		if err != nil {
			t.Fatal(err)
		}
		defer response.Body.Close()
		data, err = io.ReadAll(response.Body)
		if err != nil {
			t.Fatal(err)
		}
		var reply tunnel.ControlReply
		if tunnel.Decode(data, &reply) != nil {
			t.Fatal("invalid control reply")
		}
		return response.StatusCode, reply
	}
	verifier, err := access.NewVerifier(f.http.URL, f.server.SigningKeys())
	if err != nil {
		t.Fatal(err)
	}
	status, reply := query(true, 1)
	if status != 200 {
		t.Fatal(status, reply.Code)
	}
	lease, err := verifier.Lease(reply.Signed)
	if err != nil || lease.VerificationState != "fresh" {
		t.Fatal(err)
	}
	// 模拟权威核验已中断 90 秒，无需让测试真实等待数分钟。
	f.server.mu.Lock()
	f.server.unavailable = true
	cached := time.Now().Add(-90 * time.Second)
	f.server.connections[issued.ID].verified = cached
	f.server.mu.Unlock()
	for seq := uint64(2); seq < 4; seq++ {
		status, reply = query(false, seq)
		if status != 200 {
			t.Fatal(status, reply.Code)
		}
		lease, err = verifier.Lease(reply.Signed)
		if err != nil || lease.VerificationState != "grace" || lease.AuthAgeMS < 90_000 {
			t.Fatal("cached lease pretended fresh verification", err)
		}
		f.server.mu.Lock()
		unchanged := f.server.connections[issued.ID].verified.Equal(cached)
		f.server.mu.Unlock()
		if !unchanged {
			t.Fatal("cache hit updated authority timestamp")
		}
	}
	status, reply = query(true, 4)
	if status != 503 || reply.Signed != "" {
		t.Fatal("new access used cached verification")
	}
	f.server.mu.Lock()
	f.server.connections[issued.ID].verified = time.Now().Add(-181 * time.Second)
	f.server.mu.Unlock()
	status, reply = query(false, 5)
	if status != 403 || reply.Revocation == "" {
		t.Fatal("grace exceeded hard deadline", status)
	}
	revoked, err := verifier.Revocation(reply.Revocation)
	if err != nil || revoked.ConnectionID != issued.ID || revoked.AccessVersion != authority.AccessVersion {
		t.Fatal("hard expiry did not return verifiable revocation", err)
	}
}
