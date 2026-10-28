//go:build linux

// [INPUT]: 依赖运行账号选择与系统用户记录解析，不修改宿主用户数据库。
// [OUTPUT]: 验证运行账号选择、安装归属与 csh 实现识别，拒绝无法按命令加载登录环境的 shell。
// [POS]: 运行身份规则回归；真实附加组和 profile 由 systemd 套件验证。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package deployment

import (
	"os"
	"path/filepath"
	"testing"
)

func TestLoginShellCompatibility(t *testing.T) {
	root := t.TempDir()
	tcsh, bsd, alias := filepath.Join(root, "tcsh"), filepath.Join(root, "bsd-csh"), filepath.Join(root, "csh")
	for _, path := range []string{tcsh, bsd} {
		if err := os.WriteFile(path, []byte("must not be executed by account validation"), 0755); err != nil {
			t.Fatal(err)
		}
	}
	if err := checkLoginShell(bsd); err == nil || err.Error() != "service_shell_unsupported" {
		t.Fatal("accepted BSD csh", err)
	}
	for _, target := range []string{tcsh, bsd} {
		if err := os.Symlink(target, alias); err != nil {
			t.Fatal(err)
		}
		if err := checkLoginShell(alias); (target == tcsh) != (err == nil) {
			t.Fatalf("wrong csh alias classification: target=%s err=%v", target, err)
		}
		if err := os.Remove(alias); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.Link(tcsh, alias); err != nil {
		t.Fatal(err)
	}
	if err := checkLoginShell(alias); err != nil {
		t.Fatal("rejected tcsh hard link", err)
	}
}

func TestRunUserSelection(t *testing.T) {
	for _, test := range []struct {
		name, requested, sudoUser, sudoUID, want string
		expected                                 *Account
	}{
		{name: "sudo caller", sudoUser: "alice", sudoUID: "1000", want: "alice"},
		{name: "explicit user", requested: "bob", sudoUser: "alice", sudoUID: "1000", want: "bob"},
		{name: "root chooses user", requested: "bob", want: "bob"},
		{name: "root without target"},
		{name: "root caller", sudoUser: "root", sudoUID: "0"},
		{name: "explicit root", requested: "root"},
		{name: "missing sudo UID", sudoUser: "alice"},
		{name: "negative UID", sudoUser: "alice", sudoUID: "-1"},
		{name: "unit injection", requested: "alice\nUser=root"},
		{name: "existing identity", expected: &Account{Name: "alice"}, sudoUser: "bob", sudoUID: "1001", want: "alice"},
		{name: "same explicit identity", expected: &Account{Name: "alice"}, requested: "alice", want: "alice"},
		{name: "cannot change identity", expected: &Account{Name: "alice"}, requested: "bob"},
	} {
		t.Run(test.name, func(t *testing.T) {
			name, err := runUser(test.requested, test.expected, test.sudoUser, test.sudoUID)
			if test.want == "" && err == nil || test.want != "" && (err != nil || name != test.want) {
				t.Fatalf("name=%q err=%v; want %q", name, err, test.want)
			}
		})
	}
}

func TestAccountRecord(t *testing.T) {
	account, err := parseAccount("alice:x:1000:100:Alice:/home/alice:/bin/zsh\n")
	if err != nil || account != (Account{Name: "alice", UID: 1000, GID: 100, Home: "/home/alice", Shell: "/bin/zsh"}) {
		t.Fatal(account, err)
	}
	for _, record := range []string{
		"root:x:0:0:root:/root:/bin/bash\n",
		"alias:x:0:100:root:/home/alias:/bin/bash\n",
		"alice:x:1000:100:Alice:/home/alice:/usr/sbin/nologin\n",
		"alice:x:1000:100:Alice:/home/alice:/bin/false\n",
		"alice:x:1000:100:Alice:relative:/bin/bash\n",
		"alice:x:1000:100:Alice:/home/alice:/bin/bash\nbob:x:1001:100:Bob:/home/bob:/bin/bash\n",
	} {
		if _, err := parseAccount(record); err == nil {
			t.Fatalf("accepted invalid account %q", record)
		}
	}
}
