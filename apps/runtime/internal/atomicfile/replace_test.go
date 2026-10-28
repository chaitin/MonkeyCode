// [INPUT]: 依赖可控的操作结果与睡眠记录。
// [OUTPUT]: 验证暂态错误按退避重试到成功，确定性错误立即返回，持续暂态在时限后交回最后的错误。
// [POS]: 替换重试的平台无关回归；Windows 的真实占用由并发读取用例在 Windows CI 上覆盖。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package atomicfile

import (
	"errors"
	"testing"
	"time"
)

var errBusy, errFatal = errors.New("busy"), errors.New("fatal")

func isBusy(err error) bool { return errors.Is(err, errBusy) }

func TestTransientReplacementRetriesWithBackoffUntilSuccess(t *testing.T) {
	calls, slept := 0, []time.Duration{}
	err := retryTransient(func() error {
		calls++
		if calls < 4 {
			return errBusy
		}
		return nil
	}, isBusy, time.Second, func(d time.Duration) { slept = append(slept, d) })
	if err != nil || calls != 4 {
		t.Fatalf("err=%v calls=%d", err, calls)
	}
	if len(slept) != 3 || slept[0] != time.Millisecond || slept[1] != 2*time.Millisecond || slept[2] != 4*time.Millisecond {
		t.Fatalf("unexpected backoff: %v", slept)
	}
}

func TestDeterministicReplacementFailureIsNotRetried(t *testing.T) {
	calls := 0
	err := retryTransient(func() error { calls++; return errFatal }, isBusy, time.Second, func(time.Duration) { t.Fatal("must not sleep") })
	if !errors.Is(err, errFatal) || calls != 1 {
		t.Fatalf("err=%v calls=%d", err, calls)
	}
}

func TestPersistentlyBusyReplacementGivesUpAfterTimeout(t *testing.T) {
	calls, start := 0, time.Now()
	err := retryTransient(func() error { calls++; return errBusy }, isBusy, 30*time.Millisecond, time.Sleep)
	if !errors.Is(err, errBusy) || calls < 2 {
		t.Fatalf("err=%v calls=%d", err, calls)
	}
	if elapsed := time.Since(start); elapsed < 30*time.Millisecond || elapsed > time.Second {
		t.Fatalf("retry window not bounded by the timeout: %v", elapsed)
	}
}
