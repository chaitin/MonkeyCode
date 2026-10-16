# apps/runtime/internal/app/

> L2 | 父级: [guidelines.md](../../guidelines.md)

成员清单：

- `reporting.go`：统计状态查询和退出准备路由；组合根注入上报服务。

- `app.go`：组装运行时子系统；按账号隔离数据与凭据；App 组合根和进程生命周期。
- `methods.go`：对客户端暴露经过校验的运行时能力；ACP 初始化、配置和宿主请求路由；`_monkeyai/session/generate-title` 将容器提示词交给现有标题流程，不发送对话；可选 contentOnly 独立总结本次输入并返回 title，默认仍异步更新会话标题；会话队列的画布引用接受协议全部六种节点（image/html/video/audio/text/media-project），保留 ID、标题、数量与去重校验，避免文本白板请求在送入引擎前被拒绝。
- `methods_test.go`：验证队列接受全部画布节点类型，仍拒绝未知类型、缺失标识、空/超长标题、重复标识和超量引用。
- `methods_table.go`：methodFields 是每个客户端方法的参数形状；校验顺序按表里字段的先后。
- `params.go`：校验 ACP 参数类型，保留字段是否提供的区别。
- `resources.go`：资源操作路由；服务端资源使用 ResourceClient，本机偏好使用 LocalConfig；技能、专家、连接器的标签目录与头像图标代取；设置视图带多语言、标签与头像路径。分组搜索允许空关键词列出分组，服务端不支持时以 group_list_unsupported 原因码拒绝。技能上传被服务端拒绝时以 skill_package_rejected 原因码拒绝，正文不透传。
- `sessions.go`：会话的读路径：列表、历史分页、大纲、工具输出全文；项目与草稿。
- `workspace.go`：工作区文件（docs/LOCAL-STORAGE.md）：列目录、读文件、模糊搜索、git 改动与 diff，以及 /files 签名地址。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
