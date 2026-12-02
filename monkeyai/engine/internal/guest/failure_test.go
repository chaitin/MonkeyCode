package guest

import (
	"context"
	"github.com/chaitin/MonkeyCode/monkeyai/engine/internal/lifecycle"
	"os/exec"
	"strings"
	"testing"
)

func TestLoginFailureAcrossGuestProtocol(t *testing.T) {
	for _, tc := range []struct{ reason, want string }{{"network_error", "network_error"}, {"private-token-value", "unknown"}} {
		t.Run(tc.want, func(t *testing.T) {
			p := NewProcess()
			p.command = func(ctx context.Context, _ []string) (*exec.Cmd, error) {
				return exec.CommandContext(ctx, "sh", "-c", `printf '%s\n' '{"event":"error","reason":"'`+tc.reason+`'","userCode":"SECRET"}'; exit 7`), nil
			}
			s, err := NewService(testBinding(), p)
			if err != nil {
				t.Fatal(err)
			}
			c := fixture(t, s, testBinding())
			spec := lifecycle.Spec{Runtime: &lifecycle.Runtime{Server: "https://center.example", ServerID: "server", UserID: "user"}}
			err = c.Login(t.Context(), spec, func(string) error { t.Fatal("不应触发授权"); return nil })
			if err == nil || !strings.Contains(err.Error(), "login") || !strings.Contains(err.Error(), "reason="+tc.want+" exit=7") || strings.Contains(err.Error(), "SECRET") || strings.Contains(err.Error(), "private-token") {
				t.Fatalf("登录错误未安全传递: %v", err)
			}
		})
	}
}
