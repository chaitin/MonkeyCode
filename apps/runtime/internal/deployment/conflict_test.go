//go:build !windows

// [INPUT]: 依赖真实安装文件和可控运行中服务。
// [OUTPUT]: 验证 root 记录必须显式保存 UID/GID；区分旧记录、权限与入口冲突，拒绝时保留运行中的安装。
// [POS]: 安装诊断回归；不把诊断增强当作放宽归属校验。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package deployment

import (
	"bytes"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestRootRecordRequiresExplicitIDs(t *testing.T) {
	m := Manager{Paths: Paths{Config: t.TempDir()}}
	path := filepath.Join(m.Paths.Config, "install.json")
	for _, tc := range []struct {
		ids   string
		valid bool
	}{
		{`"uid":0,"gid":0`, true},
		{`"gid":0`, false},
		{`"uid":0`, false},
		{`"uid":null,"gid":0`, false},
		{`"uid":0,"gid":null`, false},
	} {
		data := `{"schema":1,"account":{"name":"root","home":"/root","shell":"/bin/bash",` + tc.ids + `}}`
		if err := os.WriteFile(path, []byte(data), 0600); err != nil {
			t.Fatal(err)
		}
		_, err := m.readRecord()
		if tc.valid && err != nil || !tc.valid && !errors.Is(err, ErrConflict) {
			t.Fatalf("ids %s: got %v", tc.ids, err)
		}
	}
}

func TestUpgradeConflictDiagnosticsPreserveInstallation(t *testing.T) {
	cases := []struct {
		name, detail string
		change       func(*testing.T, *Manager, *Record) string
	}{
		{"legacy-account", "缺少运行账号信息", func(t *testing.T, m *Manager, r *Record) string {
			r.Account.Name, r.Account.Home, r.Account.Shell = "", "", ""
			if err := m.saveRecord(r); err != nil {
				t.Fatal(err)
			}
			return filepath.Join(m.Paths.Config, "install.json")
		}},
		{"unknown-field", "JSON 格式或字段", func(t *testing.T, m *Manager, r *Record) string {
			path := filepath.Join(m.Paths.Config, "install.json")
			data, _ := json.Marshal(r)
			data = append(data[:len(data)-1], []byte(`,"private-fixture-value":"do-not-print"}`)...)
			if err := os.WriteFile(path, data, 0600); err != nil {
				t.Fatal(err)
			}
			return path
		}},
		{"writable-record", "不允许组或其他用户写入", func(t *testing.T, m *Manager, _ *Record) string {
			path := filepath.Join(m.Paths.Config, "install.json")
			if err := os.Chmod(path, 0666); err != nil {
				t.Fatal(err)
			}
			return path
		}},
		{"foreign-service", "缺少安装器标记", func(t *testing.T, m *Manager, _ *Record) string {
			if err := os.WriteFile(m.Paths.Unit, []byte("[Unit]\nDescription=Another service\n"), 0644); err != nil {
				t.Fatal(err)
			}
			return m.Paths.Unit
		}},
		{"foreign-command", "未指向安装记录", func(t *testing.T, m *Manager, _ *Record) string {
			if err := os.Remove(m.Paths.Link); err != nil {
				t.Fatal(err)
			}
			if err := os.Symlink("/another-installation/runtime", m.Paths.Link); err != nil {
				t.Fatal(err)
			}
			return m.Paths.Link
		}},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			m, system, record := upgradeFixture(t)
			path := tc.change(t, m, record)
			before, err := os.ReadFile(filepath.Join(m.Paths.Config, "install.json"))
			if err != nil {
				t.Fatal(err)
			}
			err = m.Upgrade(t.Context())
			var diagnostic *ConflictError
			if !errors.Is(err, ErrConflict) || !errors.As(err, &diagnostic) || ErrorCode(err) != 4 {
				t.Fatal("lost conflict classification", err)
			}
			if diagnostic.Path != path || !strings.Contains(diagnostic.Detail, tc.detail) {
				t.Fatal("wrong diagnostic", diagnostic)
			}
			if strings.Contains(err.Error(), "private-fixture-value") || strings.Contains(err.Error(), "do-not-print") {
				t.Fatal("diagnostic disclosed file contents")
			}
			after, err := os.ReadFile(filepath.Join(m.Paths.Config, "install.json"))
			if err != nil || !bytes.Equal(before, after) || !system.active || len(system.calls) != 0 {
				t.Fatal("conflict changed the installation or running service", system.calls, err)
			}
		})
	}
}
