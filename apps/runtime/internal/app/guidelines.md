# apps/runtime/internal/app/

> L2 | 父级: [guidelines.md](../../guidelines.md)

成员清单：

- `reporting.go`：统计状态查询和退出准备路由；组合根注入上报服务。

- `app.go`：组装运行时子系统；按账号隔离数据与凭据；App 组合根和进程生命周期。
- `methods.go`：对客户端暴露经过校验的运行时能力；ACP 初始化、配置和宿主请求路由。
- `methods_table.go`：methodFields 是每个客户端方法的参数形状；校验顺序按表里字段的先后。
- `params.go`：校验 ACP 参数类型，保留字段是否提供的区别。
- `resources.go`：资源操作路由；服务端资源使用 ResourceClient，本机偏好使用 LocalConfig。
- `sessions.go`：会话的读路径：列表、历史分页、大纲、工具输出全文；项目与草稿。
- `workspace.go`：工作区文件（docs/LOCAL-STORAGE.md）：列目录、读文件、模糊搜索、git 改动与 diff，以及 /files 签名地址。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
