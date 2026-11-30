// [INPUT]: 依赖随包的 macOS 脚本、系统 osascript 和两个同名的候选应用。
// [OUTPUT]: 验证查询和打开独立执行、同名安装可区分、完整 URI 传递与候选项校验。
// [POS]: 登录浏览器系统接口的 macOS 回归，打开动作由替身记录。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package main

import (
	"context"
	"encoding/json"
	"os/exec"
	"strings"
	"testing"
	"time"
)

func TestMacLoginBrowsers(t *testing.T) {
	const address = "https://example.invalid/oauth/authorize?state=one%2Btwo&redirect_uri=http%3A%2F%2F127.0.0.1%3A5432%2Fcallback"
	const second = "/Users/test/Applications/Test.app"
	const harness = `
candidatesForURL = () => ['/Applications/Test.app', '/Users/test/Applications/Test.app'].map((id, i) =>
  ({ id, name: 'Test', isDefault: i === 0 }))
openInApplication = (url, app) => console.log(JSON.stringify({url: url.absoluteString.js, app: app.path.js}))
`
	call := func(action, id string) (string, error) {
		ctx, cancel := context.WithTimeout(t.Context(), 10*time.Second)
		defer cancel()
		data, err := json.Marshal(map[string]string{"url": address, "id": id})
		if err != nil {
			t.Fatal(err)
		}
		cmd := exec.CommandContext(ctx, "/usr/bin/osascript", "-l", "JavaScript", "-e", macLoginBrowserScript+harness, action)
		cmd.Stdin = strings.NewReader(string(data))
		out, err := cmd.CombinedOutput()
		return strings.TrimSpace(string(out)), err
	}
	list, err := call("list", "")
	var apps []struct {
		ID, Name  string
		IsDefault bool
	}
	if err != nil || json.Unmarshal([]byte(list), &apps) != nil || len(apps) != 2 || !apps[0].IsDefault || apps[1].IsDefault || apps[1].ID != second || apps[0].Name == apps[1].Name {
		t.Fatalf("unexpected candidates: %s (%v)", list, err)
	}
	opened, err := call("open", second)
	var received struct{ URL, App string }
	if err != nil || json.Unmarshal([]byte(opened), &received) != nil || received.URL != address || received.App != second {
		t.Fatalf("wrong open request: %s (%v)", opened, err)
	}
	if out, err := call("open", "/Applications/Other.app"); err == nil || !strings.Contains(out, "invalid_login_browser") {
		t.Fatalf("unregistered application accepted: %s (%v)", out, err)
	}
}
