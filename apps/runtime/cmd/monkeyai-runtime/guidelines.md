# apps/runtime/cmd/monkeyai-runtime/

> L2 | 父级: [guidelines.md](../../guidelines.md)

成员清单：

- `login_test.go`：管道驱动 login/logout；验证保存握手、取消撤销、安装版和开发版回调入口及独立运行隔离。
- `main.go`：运行时命令入口和本机 HTTP 服务；将设备信息交给组合根，登录接收 --desktop-return 固定地址。
- `serve_test.go`：同一个 profile 已经有运行时在跑（哪怕是正在退出的旧进程）：serve 报 profile_locked 退出，由宿主退避重试，不会两个进程同时改一份数据。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
