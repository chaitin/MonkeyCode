package profilelock

import (
	"bufio"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestSecondAcquireIsRefusedUntilRelease(t *testing.T) {
	dir := t.TempDir()
	first, err := Acquire(dir)
	if err != nil {
		t.Fatal(err)
	}
	_, err = Acquire(dir)
	var locked *LockedError
	if !errors.As(err, &locked) {
		t.Fatalf("second acquire: %v", err)
	}
	if locked.PID != os.Getpid() {
		t.Fatalf("holder pid %d, want %d", locked.PID, os.Getpid())
	}
	if data, _ := os.ReadFile(filepath.Join(dir, FileName)); strings.TrimSpace(string(data)) != fmt.Sprint(os.Getpid()) {
		t.Fatalf("lock file content %q", data)
	}
	first.Release()
	first.Release() // 重复放开无害
	second, err := Acquire(dir)
	if err != nil {
		t.Fatalf("after release: %v", err)
	}
	second.Release()
}

// 锁由操作系统持有：持有进程被强杀后，不用清理任何文件，下一个运行时就能拿到锁
func TestLockDiesWithItsProcess(t *testing.T) {
	dir := t.TempDir()
	helper := exec.Command(os.Args[0], "-test.run=TestHelperHoldsTheLock")
	helper.Env = append(os.Environ(), "PROFILELOCK_HOLD="+dir)
	stdin, err := helper.StdinPipe()
	if err != nil {
		t.Fatal(err)
	}
	stdout, err := helper.StdoutPipe()
	if err != nil {
		t.Fatal(err)
	}
	helper.Stderr = os.Stderr
	if err := helper.Start(); err != nil {
		t.Fatal(err)
	}
	defer func() {
		_ = stdin.Close()
		_ = helper.Process.Kill()
		_ = helper.Wait()
	}()
	line, err := bufio.NewReader(stdout).ReadString('\n')
	if err != nil || strings.TrimSpace(line) != "held" {
		t.Fatalf("helper did not take the lock: %q %v", line, err)
	}
	_, err = Acquire(dir)
	var locked *LockedError
	if !errors.As(err, &locked) || locked.PID != helper.Process.Pid {
		t.Fatalf("expected the helper (pid %d) to hold the lock, got %v", helper.Process.Pid, err)
	}
	if err := helper.Process.Kill(); err != nil {
		t.Fatal(err)
	}
	_ = helper.Wait()
	deadline := time.Now().Add(5 * time.Second)
	for {
		lock, err := Acquire(dir)
		if err == nil {
			lock.Release()
			return
		}
		if time.Now().After(deadline) {
			t.Fatalf("lock not released after the holder died: %v", err)
		}
		time.Sleep(20 * time.Millisecond)
	}
}

// 测试二进制自己扮演另一个运行时：拿到锁后报 held，等 stdin 关闭或被杀
func TestHelperHoldsTheLock(t *testing.T) {
	dir := os.Getenv("PROFILELOCK_HOLD")
	if dir == "" {
		t.Skip("helper process only")
	}
	lock, err := Acquire(dir)
	if err != nil {
		fmt.Println("error:", err)
		os.Exit(1)
	}
	fmt.Println("held")
	_, _ = io.ReadAll(os.Stdin)
	lock.Release()
}
