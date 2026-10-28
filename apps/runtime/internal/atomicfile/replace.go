// [INPUT]: 依赖调用方给出的操作、暂态错误判断与时限。
// [OUTPUT]: 提供 retryTransient：暂态错误按指数退避重试，其它错误或超出时限立即返回最后一次错误。
// [POS]: 替换与读取重试的平台无关部分；暂态错误的定义在各平台文件里。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package atomicfile

import "time"

// replaceTimeout 是替换或读取被其它句柄占住时的最长等待。读者占用只有几毫秒，杀毒软件扫描小文件通常不到 100 ms；
// 不照搬 cmd/go robustio 的 2 秒：会话创建超时后的回收会在锁内同步写账本，等太久会拖住返回和其它资源操作。
const replaceTimeout = 300 * time.Millisecond

func retryTransient(operation func() error, transient func(error) bool, timeout time.Duration, sleep func(time.Duration)) error {
	deadline := time.Now().Add(timeout)
	delay := time.Millisecond
	for {
		err := operation()
		if err == nil || !transient(err) || !time.Now().Before(deadline) {
			return err
		}
		sleep(min(delay, time.Until(deadline)))
		delay = min(delay*2, 100*time.Millisecond)
	}
}
