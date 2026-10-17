// [INPUT]: 依赖平台文件锁和临时目录。
// [OUTPUT]: 验证互斥、限时等待、释放和目录错误。
// [POS]: filelock 跨平台共用行为测试。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package filelock

import (
	"errors"
	"path/filepath"
	"testing"
	"time"
)

// 锁跟打开的文件走：同一进程里第二个持有者也拿不到；放开之后等着的那个拿到
func TestAcquireWaitsForTheHolderAndTimesOut(t *testing.T) {
	path := filepath.Join(t.TempDir(), "x.lock")
	first, err := TryLock(path)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := TryLock(path); !errors.Is(err, ErrBusy) {
		t.Fatalf("second TryLock: %v", err)
	}
	started := time.Now()
	if _, err := Acquire(path, 60*time.Millisecond); !errors.Is(err, ErrBusy) {
		t.Fatalf("Acquire while held: %v", err)
	}
	if waited := time.Since(started); waited < 50*time.Millisecond {
		t.Fatalf("gave up after %v instead of waiting", waited)
	}
	got := make(chan error, 1)
	go func() {
		lock, err := Acquire(path, 5*time.Second)
		if err == nil {
			lock.Release()
		}
		got <- err
	}()
	time.Sleep(30 * time.Millisecond)
	select {
	case err := <-got:
		t.Fatalf("acquired while still held: %v", err)
	default:
	}
	first.Release()
	first.Release() // 重复放开无害
	select {
	case err := <-got:
		if err != nil {
			t.Fatal(err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("the waiter never got the lock after it was released")
	}
}

func TestMissingDirectoryIsAnErrorNotBusy(t *testing.T) {
	_, err := Acquire(filepath.Join(t.TempDir(), "missing", "x.lock"), time.Second)
	if err == nil || errors.Is(err, ErrBusy) {
		t.Fatalf("expected an open error, got %v", err)
	}
}
