// [INPUT]: 依赖 shell 解析、PTY 平台默认值与进程环境。
// [OUTPUT]: 验证 shell 路径、鸿蒙默认值优先级和宿主变量过滤。
// [POS]: 终端启动配置回归，不启动实际终端进程。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package terminal

import (
	"runtime"
	"testing"

	"github.com/chaitin/MonkeyAI/runtime/internal/terminal/pty"
)

// 鸿蒙沙箱允许执行 /bin/sh，但 stat 返回 EACCES；exec.LookPath 不能因此判死。
func TestPermissionDeniedKeepsAbsoluteShell(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip()
	}
	got, err := resolveShell("/bin/sh")
	if err != nil {
		t.Fatalf("absolute shell rejected: %v", err)
	}
	if got == "" {
		t.Fatal("empty shell path")
	}
}

func TestMissingShellStillFails(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip()
	}
	if _, err := resolveShell("/nonexistent/shell"); err == nil {
		t.Fatal("expected missing shell to fail")
	}
}

func TestDefaultConfigFiltersHostEnvironment(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip()
	}
	t.Setenv("MONKEYAI_SECRET", "1")
	t.Setenv("ELECTRON_RUN_AS_NODE", "1")
	cfg, err := defaultConfig(Session{Cwd: t.TempDir()}, pty.Size{Cols: 80, Rows: 24})
	if err != nil {
		t.Fatal(err)
	}
	for _, item := range cfg.Env {
		if item == "MONKEYAI_SECRET=1" || item == "ELECTRON_RUN_AS_NODE=1" {
			t.Fatalf("leaked host variable: %s", item)
		}
	}
	found := false
	for _, item := range cfg.Env {
		if item == "TERM=xterm-256color" {
			found = true
		}
	}
	if !found {
		t.Fatal("missing TERM")
	}
}

// 鸿蒙上 SHELL 常常为空；默认值必须是 /system/bin/sh，不能是 /bin/sh。
func TestHarmonyDefaultShellAvoidsSymlink(t *testing.T) {
	shell := pty.OhosShell()
	if shell != "" && shell != "/system/bin/sh" {
		t.Fatalf("harmony default shell = %q", shell)
	}
}

// 鸿蒙上即使 SHELL 有值也不能采信：它可能指向不可 stat 的 /bin/sh 软链。
func TestChooseShellPrefersHarmony(t *testing.T) {
	cases := []struct{ inherited, defaultOhosShell, want string }{
		{"/bin/sh", "/system/bin/sh", "/system/bin/sh"},
		{"/usr/local/bin/zsh", "/system/bin/sh", "/system/bin/sh"},
		{"", "/system/bin/sh", "/system/bin/sh"},
		{"/bin/zsh", "", "/bin/zsh"},
		{"", "", "/bin/sh"},
	}
	for _, c := range cases {
		if got := chooseShell(c.inherited, c.defaultOhosShell); got != c.want {
			t.Errorf("chooseShell(%q, %q) = %q, want %q", c.inherited, c.defaultOhosShell, got, c.want)
		}
	}
}
