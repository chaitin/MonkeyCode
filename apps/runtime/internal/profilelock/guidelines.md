# apps/runtime/internal/profilelock/

> L2 | 父级: [guidelines.md](../../guidelines.md)

成员清单：

- `lock.go`：立即取得执行目录或安装根的进程锁；PID 仅作诊断，存活由操作系统锁决定。
- `lock_test.go`：同进程与跨进程互斥、等待进程结束和锁内容诊断。

锁文件保留，进程退出后锁由操作系统释放。
本模块不等待网络，不撤销凭据，不删除执行数据。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
