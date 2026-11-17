# apps/runtime/internal/delivery/

> L2 | 父级: [guidelines.md](../../guidelines.md)

runtime 内置单 MCP 服务，只注册 present_files。
参数只表达有序目标、可选标题、展示意图和说明。
身份、轮次与调用来源由引擎元数据和真实活动工具核对，不接受模型自报。

成员清单：

- `gateway.go`：独立范围 bearer、严格有界参数、MCP 初始化/查询/调用及撤销；受理事实与展示成功分开。
- `targets.go`：沿现有工作区/获准临时根核验文件；HTTP(S) 凭据过滤；第三方只留卡片，回环仅有本会话运行中进程才做有界 HEAD，不走代理、不重定向、不运行命令。
- `gateway_test.go`：单工具、参数、范围隔离、撤销、文件与符号链接、回环探测回归。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
