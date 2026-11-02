/**
 * [INPUT]: 依赖真实技能下载队列、共用 ZIP 夹具与本机 HTTP 替身。
 * [OUTPUT]: 验证附属 SKILL.md 和 macOS 元数据兼容，入口超限时不发布缓存。
 * [POS]: 下载准备与上传校验一致性的集成回归。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
package sync

import (
	"context"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestSkillDownloadAcceptsNestedManifestsAndIgnoresMacMetadata(t *testing.T) {
	for _, root := range []string{"", "skill/"} {
		t.Run(root, func(t *testing.T) {
			body := packageZip(t, map[string]string{
				root + "SKILL.md":            reviewManifest,
				root + "references/SKILL.md": "example, not an entry point",
				root + "scripts/check.py":    "print('unchanged')",
				"__MACOSX/._skill":           "metadata",
				".DS_Store":                  "metadata",
			})
			api := packageAPI(t, func(w http.ResponseWriter, _ *http.Request) { _, _ = w.Write(body) })
			p := managedPackages(t, t.TempDir(), api, func(PackageSource) bool { return true })
			source := packageSource("review", body)
			prepared := ensurePackage(t, p, source)
			if !p.Ready(source) || prepared.CommandName != "review" {
				t.Fatalf("not ready: %#v", prepared)
			}
			for name, expected := range map[string]string{"references/SKILL.md": "example, not an entry point", "scripts/check.py": "print('unchanged')"} {
				data, err := os.ReadFile(filepath.Join(prepared.Path, name))
				if err != nil || string(data) != expected {
					t.Fatalf("file changed: %s %v", name, err)
				}
			}
			for _, name := range []string{"__MACOSX", ".DS_Store"} {
				if _, err := os.Stat(filepath.Join(prepared.Path, name)); !os.IsNotExist(err) {
					t.Fatalf("metadata published: %s", name)
				}
			}
		})
	}
}

func TestSkillDownloadRejectsOversizedEntryBeforePublishing(t *testing.T) {
	body := packageZip(t, map[string]string{"SKILL.md": reviewManifest + strings.Repeat("x", 600<<10)})
	api := packageAPI(t, func(w http.ResponseWriter, _ *http.Request) { _, _ = w.Write(body) })
	p := managedPackages(t, t.TempDir(), api, func(PackageSource) bool { return true })
	source := packageSource("review", body)
	_, err := p.Ensure(context.Background(), source, 1)
	if err == nil || err.Error() != "skill_content_too_large" {
		t.Fatalf("wrong error: %v", err)
	}
	if p.Ready(source) || p.Cached(source) != nil {
		t.Fatal("invalid package published")
	}
}
