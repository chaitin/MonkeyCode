//go:build !windows

// [INPUT]: 依赖真实临时目录、压缩引擎与配对清单。
// [OUTPUT]: 验证重复安装、字节损坏、长度预算和符号链接拒绝。
// [POS]: 单文件的释放回归，不运行用户引擎或创建设备身份。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package bundledengine

import (
	"bytes"
	"compress/gzip"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"testing"
)

func testBundle(t *testing.T) (*Bundle, []byte) {
	t.Helper()
	engine := bytes.Repeat([]byte("engine fixture\n"), 100)
	var compressed bytes.Buffer
	writer := gzip.NewWriter(&compressed)
	_, _ = writer.Write(engine)
	_ = writer.Close()
	notices := []byte("test license\n")
	info := Info{Schema: 1, Version: "26.1019.7", RuntimeRevision: "test", EngineRevision: "test-engine", OS: runtime.GOOS, Arch: runtime.GOARCH, EngineSize: int64(len(engine)), EngineSHA256: digest(engine), LicenseSHA256: digest(notices)}
	meta, _ := json.Marshal(info)
	bundle, err := Parse(meta, compressed.Bytes(), notices)
	if err != nil {
		t.Fatal(err)
	}
	return bundle, engine
}

func TestInstallPreservesVerifiedBundle(t *testing.T) {
	bundle, contents := testBundle(t)
	directory := t.TempDir()
	path, err := bundle.Install(directory)
	if err != nil {
		t.Fatal(err)
	}
	if again, err := bundle.Install(directory); err != nil || again != path {
		t.Fatalf("repeated install: %s %v", again, err)
	}
	actual, err := os.ReadFile(path)
	if err != nil || !bytes.Equal(contents, actual) {
		t.Fatal("installed engine differs", err)
	}
	if resolved, err := bundle.InstalledEngine(filepath.Join(directory, "monkeyai-runtime")); err != nil || resolved != path {
		t.Fatalf("resolve: %s %v", resolved, err)
	}
	if err := os.WriteFile(path, []byte("other engine"), 0755); err != nil {
		t.Fatal(err)
	}
	if _, err := bundle.Install(directory); !errors.Is(err, ErrInvalid) {
		t.Fatal("overwrote changed engine", err)
	}
	if _, err := bundle.InstalledEngine(filepath.Join(directory, "monkeyai-runtime")); !errors.Is(err, ErrInstalled) {
		t.Fatal("accepted changed engine", err)
	}
}

func TestInstallRejectsCorruptOrOversizedOutput(t *testing.T) {
	for _, change := range []string{"truncated", "short", "long", "checksum"} {
		t.Run(change, func(t *testing.T) {
			bundle, _ := testBundle(t)
			switch change {
			case "truncated":
				bundle.compressed = bundle.compressed[:len(bundle.compressed)-4]
			case "short":
				bundle.Info.EngineSize--
			case "long":
				bundle.Info.EngineSize++
			case "checksum":
				bundle.Info.EngineSHA256 = digest([]byte("wrong"))
			}
			directory := t.TempDir()
			if _, err := bundle.Install(directory); !errors.Is(err, ErrInvalid) {
				t.Fatal("accepted corrupt payload", err)
			}
			entries, _ := os.ReadDir(directory)
			if len(entries) != 0 {
				t.Fatal("partial output survived", entries)
			}
		})
	}
}

func TestInstallRejectsSymlinks(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("symlinks require Windows privileges")
	}
	bundle, _ := testBundle(t)
	directory, outside := t.TempDir(), t.TempDir()
	if err := os.Symlink(outside, filepath.Join(directory, bundle.EngineName())); err != nil {
		t.Fatal(err)
	}
	if _, err := bundle.Install(directory); !errors.Is(err, ErrInvalid) {
		t.Fatal("accepted symlink engine", err)
	}
	link := filepath.Join(t.TempDir(), "directory")
	if err := os.Symlink(outside, link); err != nil {
		t.Fatal(err)
	}
	if _, err := bundle.Install(link); !errors.Is(err, ErrInvalid) {
		t.Fatal("accepted symlink directory", err)
	}
}
