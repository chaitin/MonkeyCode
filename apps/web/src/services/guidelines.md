# apps/web/src/services/

> L2 | 父级: [guidelines.md](../../guidelines.md)

成员清单：

- `knowledge-bases.ts`：知识库账号客户端，图标和正文图片经账号通道读取；正文图片提交库 ID 和摘要文件名，保留原始路径；授权快照分开读取生效授权和待审对象，已发布库保留 ETag，文档写入保留原版本；移动、删除和重学返回逐项回执，单篇失败由 runtime 拒绝；请求前后核对账号；目录逐页汇总摘要，失效中止后续请求；UTF-8 Markdown/TXT 导入最多 1 MiB，按扩展名确定正文格式。 KnowledgeFileError 提供五种本地读取失败原因，调用方按当前语言展示。整库保存和授权更新可返回审核单。读取账号原件字节，上传文件并查询导入模型、任务和保存结果。 按上传键读取发送进度，文档可单独提交标题和原版本。 作者草稿读取显式传入 forEdit；保存可使用首版审核单。

- `account.ts`：读取成员策略，旧 runtime 或服务端缺少接口时返回 null。 控制端账号业务请求；Desktop 经宿主白名单代理，执行设备离线不阻止查询。 审核查询通过控制端读取本人资源与分享记录，旧接口可省略。

子模块：

- [environments/guidelines.md](environments/guidelines.md)：账号云电脑 API、全量设备身份索引与重复提交时的请求键复用。

- [acp/guidelines.md](acp/guidelines.md)：固定设备工作台的会话协议。
- [terminal/guidelines.md](terminal/guidelines.md)：目标终端的生命周期、独立数据流、输入控制与显示续接。
- [host/guidelines.md](host/guidelines.md)：原生宿主与工作台目标。
- [capabilities/guidelines.md](capabilities/guidelines.md)：能力服务的 MCP 调用与通知。
- [billing/guidelines.md](billing/guidelines.md)：账号计费请求入口。
- `browser/`：浏览器能力请求与状态。
- [design/guidelines.md](design/guidelines.md)：设计能力调用与通知；按执行端声明和当前权限开放远程设计。
- [feedback/guidelines.md](feedback/guidelines.md)：控制端反馈请求入口。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
