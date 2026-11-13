# apps/runtime/internal/terminal/pty/

> L2 | 父级: [guidelines.md](../guidelines.md)

成员清单：

- `pty.go`：平台接口、启动配置与资源预算；启动取消后必须回收迟到进程。
- `output.go`：共享有界输出泵、退出尾部排空与强制截断报告。
- `close.go`：回收尝试串行化、失败重试及部分创建的所有权交回。
- `close_test.go`：并发关闭、取消等待和失败重试的资源所有权回归。
- `output_test.go`：跨环边界字节保真、无人读取和输出截断回归。
- `unix.go`：Unix 控制终端、可取消写入、退出等待和同一终端会话内的进程回收；启动输出泵前初始化描述符与读取方式，按 uname sysname 识别鸿蒙，读 master 改走轮询。
- `harmony_linux.go` / `harmony_other.go`：鸿蒙默认 shell 路径；与读取路径共用同一个内核判断。
- `processes_darwin.go`：通过内核进程表枚举存活进程，不启动外部 ps。
- `processes_linux.go`：通过 procfs 枚举存活进程，不把僵尸当作仍在运行的任务。
- `unsupported.go`：未支持平台拒绝创建，不用普通管道伪装 PTY。
- `unix_test.go`：真实 shell 验证交互、尺寸、退出码、阻塞写入取消与关联进程回收；启动前注入轮询读取，测试不修改运行中的进程配置。
- `helpers_test.go`：有界等待真实终端输出，测试结束时取消发送。
- `windows_test.go`：Windows 实际控制台和子进程探针；尺寸按 conhost 异步生效轮询确认，强制 WinPTY 时缺少资源直接失败。
- `faults_windows_test.go`：暂停当前 Job 的 WinPTY agent，验证在途 resize 与限时回收；替换为不握手的 agent，验证原生启动失败的回收。
- `owner_windows_test.go`：隔离进程异常退出后的 Job 回收；现代 Windows 验证嵌套 Job，Win7 验证拒绝及无残留。agent 的 conhost 早于绑定、只属于外层 Job，外层清空按有界等待确认；失败时转出 helper 的完整输出与残留进程映像。
- `io_windows.go`：Overlapped 管道和逐次 I/O 取消；等待内核结束使用缓冲后才释放资源。
- `process_windows.go`：Windows 进程监督；通过 jobCleanup 确认成员退出后再释放原生资源，保留尾部排空和统一释放顺序。
- `job_windows.go`：按 Job 成员取得并复核进程句柄，逐个终止、等待并重新枚举；未确认句柄跨回收重试保留，Job 计数不能代替退出信号。
- `job_windows_test.go`：挂起创建真实子进程，验证超过初始容量的成员枚举、逐进程退出确认和超时后的句柄保留与重试。
- `conpty_windows.go`：动态解析 ConPTY，build 18309 以下报告不可用；声明空标准句柄避免 shell 继承 runtime 的 stdio 管道，在子进程恢复执行前绑定 Job。
- `backend_windows.go`：普通 Windows 构建按 build 号选择后端：18309 起系统 ConPTY，更早的 Windows 10 用随包 WinPTY。
- `backend_windows_test.go`：build 号分界的后端选择回归，不读取真实系统版本。
- `winpty_windows.go`：锁定目录中的 DLL C ABI 与 agent，先绑定 Job 再 spawn，并显式限制原生超时。
- `startup_windows.go`：串行原生 open；按父 PID、映像和创建时间回收未交回句柄的 agent，失败保持准入保护。
- `backend_win7_windows.go`：兼容构建固定选择 WinPTY，拒绝静默后端回退。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
