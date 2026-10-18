# apps/runtime/internal/filelock/

> L2 | 父级: [guidelines.md](../../guidelines.md)

成员清单：

- `lock.go`：立即或限时取得文件锁；内核在进程退出后释放锁。
- `lock_unix.go`：Unix flock 实现与锁文件内容同步。
- `lock_windows.go`：Windows 共享模式实现与句柄内容同步。
- `lock_test.go`：互斥、等待、重复释放和目录错误回归。

锁文件不删除，避免等待者与后来者锁住不同文件。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
