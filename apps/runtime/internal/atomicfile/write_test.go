// [INPUT]: 依赖临时文件系统与并发读取。
// [OUTPUT]: 验证替换失败不损坏已有内容、清理临时文件，以及读取只看到完整版本。
// [POS]: 共享原子写入原语的回归，普通与持久模式共用。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package atomicfile

import (
	"bytes"
	"os"
	"path/filepath"
	"testing"
)

func TestFailedReplacementPreservesTargetAndCleansTemporaryFile(t *testing.T) {
	for _, write := range []func(string, []byte) error{Write, WriteDurable} {
		root := t.TempDir()
		target := filepath.Join(root, "state.json")
		if err := os.Mkdir(target, 0o700); err != nil {
			t.Fatal(err)
		}
		keep := filepath.Join(target, "keep")
		if err := os.WriteFile(keep, []byte("original"), 0o600); err != nil {
			t.Fatal(err)
		}
		if err := write(target, []byte("new")); err == nil {
			t.Fatal("expected replacement to fail")
		}
		if data, err := os.ReadFile(keep); err != nil || string(data) != "original" {
			t.Fatalf("target lost: %s, %v", data, err)
		}
		entries, err := os.ReadDir(root)
		if err != nil || len(entries) != 1 {
			t.Fatalf("temporary file leaked: %v, %v", entries, err)
		}
	}
}

func TestConcurrentReadersOnlySeeCompleteReplacements(t *testing.T) {
	path := filepath.Join(t.TempDir(), "index.json")
	first, second := bytes.Repeat([]byte("a"), 8192), bytes.Repeat([]byte("b"), 16384)
	if err := Write(path, first); err != nil {
		t.Fatal(err)
	}
	done := make(chan struct{})
	result := make(chan error, 1)
	go func() {
		defer close(done)
		for i := 0; i < 100; i++ {
			value := first
			if i%2 != 0 {
				value = second
			}
			if err := Write(path, value); err != nil {
				result <- err
				return
			}
		}
		result <- nil
	}()
	for {
		data, err := os.ReadFile(path)
		if err != nil || (!bytes.Equal(data, first) && !bytes.Equal(data, second)) {
			t.Errorf("reader observed partial file: size=%d err=%v", len(data), err)
			break
		}
		select {
		case <-done:
			if err := <-result; err != nil {
				t.Fatal(err)
			}
			return
		default:
		}
	}
	<-done
}
