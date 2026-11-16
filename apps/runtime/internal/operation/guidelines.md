# apps/runtime/internal/operation/

> L2 | 父级: [guidelines.md](../../guidelines.md)

成员清单：

- `records.go`：操作身份、参数摘要和有界持久记录；复用 store 的原子落盘，账号目录中的操作 ID 唯一。
- `service.go`：持久受理、并发合并和结果查询；支持立即返回受理记录或等待终态；接管调用方预算直到执行结束，观察连接只决定等待时间。
- `reservation_test.go`：验证断线等待者不提前释放预算，重复观察者只释放自身名额。
- `service_test.go`：并发与重启恢复、落盘失败、目标隔离、冲突及运行时关停回归。

进程重启后，未确认完成的记录返回 outcome_unknown。重试不能自动重新执行。
记录独立于会话目录保存，删除会话不会恢复旧操作的执行资格。
服务依赖 runtime 已持有的 profile 进程锁；同一目录由一个进程写入。

records.go 的能力命令记录额外持久保存权限集合。查询即使提供方已离线，仍按原集合校验，不能因登记消失扩大读取权限。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
