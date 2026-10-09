# apps/runtime/cmd/monkeyai-runtime/

> L2 | 父级: [guidelines.md](../../guidelines.md)

成员清单：

- `login_test.go`：login / logout 子命令的协议在进程内跑一遍：stdin/stdout 换成管道，控制面是 httptest 替身，"浏览器"由测试扮演。
- `main.go`：将宿主设备信息交给组合根；运行时命令入口和本机 HTTP 服务。
- `serve_test.go`：同一个 profile 已经有运行时在跑（哪怕是正在退出的旧进程）：serve 报 profile_locked 退出，由宿主退避重试，不会两个进程同时改一份数据。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
