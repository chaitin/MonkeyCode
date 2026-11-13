// [INPUT]: 真实工作区、系统临时目录、别名、URI 和设备文件引用。
// [OUTPUT]: 验证临时报告解析、读取、指纹和链接一致，保留非临时越界及符号链接限制。
// [POS]: 只读预览范围回归；不扩大目录浏览和相对路径边界。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package workspace

import (
	"encoding/json"
	"net/url"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"

	"github.com/chaitin/MonkeyAI/runtime/internal/device"
)

func TestTemporaryReportPreviewRoundTrip(t *testing.T) {
	cwd, root := tempWorkspace(t)
	dir := t.TempDir()
	path := filepath.Join(dir, "测试 100% REPORT.md")
	if err := os.WriteFile(path, []byte("# report\nverified"), 0600); err != nil {
		t.Fatal(err)
	}
	uri := filepath.ToSlash(path)
	if !strings.HasPrefix(uri, "/") {
		uri = "/" + uri
	}
	ref := ResolveReference(cwd, root, path)
	if ref.Status != "resolved" || ref.Kind != "file" || !strings.HasPrefix(ref.Path, temporaryPrefix) {
		t.Fatalf("reference: %+v", ref)
	}
	identity := device.Identity{ServerID: "11111111-1111-4111-8111-111111111111", UserID: "22222222-2222-4222-8222-222222222222", MachineID: "33333333-3333-4333-8333-333333333333"}
	data, _ := json.Marshal(device.FileRef{Identity: identity, SessionID: "session", Path: ref.Path})
	if _, err := device.ParseFileRef(data); err != nil {
		t.Fatalf("remote reference: %v", err)
	}
	for _, input := range []string{path, (&url.URL{Scheme: "file", Path: uri}).String(), ref.Path} {
		got := ResolveReference(cwd, root, input)
		if got.Status != "resolved" || got.Path != ref.Path {
			t.Fatalf("%s: %+v", input, got)
		}
		preview, err := Read(cwd, root, input)
		if err != nil || preview.Kind != "markdown" || preview.Content == nil || *preview.Content != "# report\nverified" {
			t.Fatalf("read: %+v %v", preview, err)
		}
		stat, err := Stat(cwd, root, input)
		if err != nil || !stat.Exists || stat.Size != int64(len(*preview.Content)) {
			t.Fatalf("stat: %+v %v", stat, err)
		}
		link, err := LinkPath(cwd, root, input)
		if err != nil || link != ref.Path {
			t.Fatalf("link: %s %v", link, err)
		}
	}
	if err := os.Remove(path); err != nil {
		t.Fatal(err)
	}
	if got := ResolveReference(cwd, root, ref.Path); got.Status != "missing" {
		t.Fatalf("deleted: %+v", got)
	}
	if got, err := Read(cwd, root, ref.Path); err != nil || got.Reason != "missing" {
		t.Fatalf("deleted read: %+v %v", got, err)
	}
}

func TestTemporaryPreviewKeepsOtherBoundaries(t *testing.T) {
	cwd, root := tempWorkspace(t)
	outside := filepath.Join(filepath.VolumeName(root)+string(os.PathSeparator), "monkeyai-outside-temporary", "secret.md")
	for _, input := range []string{outside, "../secret.md", temporaryPrefix + url.PathEscape(filepath.Dir(outside)) + "/secret.md", temporaryPrefix + url.PathEscape(os.TempDir()) + "/../secret.md"} {
		got := ResolveReference(cwd, root, input)
		if got.Status != "outside" && got.Status != "invalid" {
			t.Fatalf("unexpected access: %+v", got)
		}
		if _, err := Read(cwd, root, input); err == nil {
			t.Fatalf("read admitted %q", input)
		}
	}
	dir := t.TempDir()
	if _, err := List(cwd, root, dir, 0); err == nil {
		t.Fatal("directory browser escaped workspace")
	}
	if got := ResolveReference(cwd, root, dir); got.Status != "unsupported" {
		t.Fatalf("temporary directory: %+v", got)
	}
	if runtime.GOOS == "windows" {
		return
	}
	target := filepath.Join(dir, "actual.md")
	if err := os.WriteFile(target, []byte("secret"), 0600); err != nil {
		t.Fatal(err)
	}
	link := filepath.Join(dir, "link.md")
	if err := os.Symlink(target, link); err != nil {
		t.Skipf("symlink unavailable: %v", err)
	}
	if got := ResolveReference(cwd, root, link); got.Status != "denied" {
		t.Fatalf("symlink: %+v", got)
	}
	if _, err := Read(cwd, root, link); err == nil {
		t.Fatal("symlink read admitted")
	}
	if _, err := LinkPath(cwd, root, link); err == nil {
		t.Fatal("symlink link admitted")
	}
	nested := filepath.Join(dir, "nested")
	if err := os.Symlink(filepath.Dir(target), nested); err != nil {
		t.Fatal(err)
	}
	if got := ResolveReference(cwd, root, filepath.Join(nested, "actual.md")); got.Status != "denied" {
		t.Fatalf("directory symlink: %+v", got)
	}
}

func TestTemporaryPreviewRecognizesTmpAlias(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("Unix /tmp alias")
	}
	cwd, root := tempWorkspace(t)
	dir, err := os.MkdirTemp("/tmp", "monkeyai-report-preview-")
	if err != nil {
		t.Skipf("/tmp unavailable: %v", err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(dir) })
	path := filepath.Join(dir, "REPORT.md")
	if err := os.WriteFile(path, []byte("report"), 0600); err != nil {
		t.Fatal(err)
	}
	real, err := filepath.EvalSymlinks(path)
	if err != nil {
		t.Fatal(err)
	}
	first, second := ResolveReference(cwd, root, path), ResolveReference(cwd, root, real)
	if first.Status != "resolved" || second.Path != first.Path {
		t.Fatalf("aliases: %+v %+v", first, second)
	}
}
