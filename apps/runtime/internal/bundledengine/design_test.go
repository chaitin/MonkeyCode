//go:build !windows

// [INPUT]: 依赖内存资源、临时状态根和两版设计清单。
// [OUTPUT]: 验证缓存复用、升级回退、受损文件与外部链接的恢复，以及失败换版保留旧内容。
// [POS]: 独立设计组件的磁盘回归，使用与真实 serve 一致的准备入口。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package bundledengine

import (
	"bytes"
	"compress/gzip"
	"context"
	"encoding/json"
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"testing/fstest"
)

func designFixture(t *testing.T, version string) fstest.MapFS {
	t.Helper()
	assets := fstest.MapFS{}
	index := designIndex{"design-expert": nil}
	for path, data := range map[string]string{"monkeyai-node": "node", "design.cjs": version, "design-expert/prompt": "draw"} {
		var compressed bytes.Buffer
		writer := gzip.NewWriter(&compressed)
		if _, err := writer.Write([]byte(data)); err != nil {
			t.Fatal(err)
		}
		if err := writer.Close(); err != nil {
			t.Fatal(err)
		}
		hash := digest([]byte(data))
		assets["payload/design/"+hash+".gz"] = &fstest.MapFile{Data: compressed.Bytes()}
		index[path] = &designFile{SHA256: hash, Size: int64(len(data))}
	}
	manifest, err := json.Marshal(index)
	if err != nil {
		t.Fatal(err)
	}
	assets["payload/design-files.json"] = &fstest.MapFile{Data: manifest}
	return assets
}

type cancelOnDesignBlob struct {
	fs.FS
	cancel context.CancelFunc
}

func (f cancelOnDesignBlob) Open(name string) (fs.File, error) {
	if strings.HasPrefix(name, "payload/design/") {
		f.cancel()
	}
	return f.FS.Open(name)
}

func TestPrepareDesignAcrossVersions(t *testing.T) {
	root := t.TempDir()
	first, second := designFixture(t, "v1"), designFixture(t, "v2")
	prepare := func(assets fstest.MapFS, expected string) os.FileInfo {
		t.Helper()
		dir, err := prepareDesign(t.Context(), root, assets)
		if err != nil {
			t.Fatal(err)
		}
		path := filepath.Join(dir, "design.cjs")
		data, err := os.ReadFile(path)
		if err != nil || string(data) != expected {
			t.Fatalf("设计入口 %q, %v", data, err)
		}
		entry, err := os.Stat(path)
		if err != nil {
			t.Fatal(err)
		}
		return entry
	}
	entry := prepare(first, "v1")
	if !os.SameFile(entry, prepare(first, "v1")) {
		t.Fatal("相同清单必须复用缓存")
	}
	prepare(second, "v2")
	prepare(first, "v1")

	cache := filepath.Join(root, "design-cache")
	external := filepath.Join(t.TempDir(), "outside")
	if err := os.WriteFile(external, []byte("outside"), 0600); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(cache, "design.cjs")
	if err := os.Remove(path); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte("xx"), 0400); err != nil {
		t.Fatal(err)
	}
	prepare(first, "v1")
	if err := os.Remove(path); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(external, path); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(cache, "injected.cjs"), nil, 0600); err != nil {
		t.Fatal(err)
	}
	prepare(first, "v1")
	if _, err := os.Lstat(filepath.Join(cache, "injected.cjs")); !os.IsNotExist(err) {
		t.Fatalf("多余代码未被清理: %v", err)
	}
	if data, err := os.ReadFile(external); err != nil || string(data) != "outside" {
		t.Fatalf("外部文件被修改: %q %v", data, err)
	}

	// 运行账号不能直接删除只读子目录中的文件，换版仍应成功并回收旧树。
	if err := os.Chmod(filepath.Join(cache, "design-expert"), 0500); err != nil {
		t.Fatal(err)
	}
	prepare(second, "v2")
	if _, err := os.Lstat(cache + ".old"); !os.IsNotExist(err) {
		t.Fatalf("未回收旧树: %v", err)
	}
	cancelled, cancel := context.WithCancel(t.Context())
	defer cancel()
	if _, err := prepareDesign(cancelled, root, cancelOnDesignBlob{first, cancel}); !errors.Is(err, context.Canceled) {
		t.Fatalf("取消准备: %v", err)
	}
	if data, err := os.ReadFile(path); err != nil || string(data) != "v2" {
		t.Fatalf("取消准备后旧组件发生变化: %q %v", data, err)
	}
	before := prepare(first, "v1")
	// 模拟旧目录已移开、暂存尚未就位时退出，下一次启动应直接复用旧文件。
	if err := os.Rename(cache, cache+".old"); err != nil {
		t.Fatal(err)
	}
	if !os.SameFile(before, prepare(first, "v1")) {
		t.Fatal("中断后未恢复此前完整的目录")
	}
	delete(second, "payload/design/"+digest([]byte("v2"))+".gz")
	if _, err := prepareDesign(t.Context(), root, second); err == nil {
		t.Fatal("资源缺失时不能切换版本")
	}
	if !os.SameFile(before, prepare(first, "v1")) {
		t.Fatal("失败换版必须保留原缓存")
	}
}
