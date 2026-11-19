# apps/runtime/internal/delivery/

> L2 | 父级: [guidelines.md](../../guidelines.md)

runtime 校验引擎内置 PresentFiles 的交付请求，不再提供 MCP 服务。
参数只表达有序目标、可选标题、展示意图和说明。
身份、轮次与调用来源由引擎可信请求和真实活动工具核对，不接受模型自报。

成员清单：

- `gateway.go`：仅保留纯参数、可信身份类型、严格有界解析和规范化摘要；受理事实与展示成功分开。
- `targets.go`：沿现有工作区/获准临时根核验文件；HTTP(S) 凭据过滤；第三方只留卡片，回环仅有本会话运行中进程才做有界 HEAD，不走代理、不重定向、不运行命令。
- `gateway_test.go`：参数、拒绝自报身份、文件与符号链接、回环探测回归。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
