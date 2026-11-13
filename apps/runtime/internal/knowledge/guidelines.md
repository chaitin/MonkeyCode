# apps/runtime/internal/knowledge/

> L2 | 父级: [guidelines.md](../../guidelines.md)

成员清单：

- `permissions_test.go`：服务端 expected_revision 工具定义和调用参数原样通过；权限/版本错误不重试，不增加文档归属查询。

- `gateway.go`：按会话签发内存凭据；配置变化或关闭时撤销，只转发受约束的 MCP 请求；选库校验返回 ErrUnavailable，供新会话跳过停用默认库。
- `tools.go`：把工具目录和参数限制到所选知识库；文档读改删校验 `kb_id` 后单次转发，由服务端核对文档归属，列表只返回所选且仍可访问的库。
- `gateway_test.go`：真实 HTTP 验证跨库请求零转发、文档无需探测即可单次调用、取消旧调用、会话关闭撤权与工具目录收窄。

服务端继续负责知识库权限、学习、检索与文档写入。
范围检查位于工具调用层，不依赖模型遵守提示词。
本机 HTTP 入口验证独立会话凭据，不接收宿主总凭据。

文档契约以服务端 [9dd7058](https://github.com/coltea/MonkeyCode/blob/9dd70582d9af2728d0574f537cf86d9697fbf1e8/monkeyai/backend/internal/kb/mcp.go) 为基线。
读、改、删都必须提交 `kb_id` 和 `document_id`。
以支持上述契约的服务端为接入前提。
工具调用通过会话范围校验后直接转发，不探测或缓存接口契约，不预查文档元数据。
服务端 [PR #1528](https://github.com/chaitin/MonkeyCode/pull/1528) 为文档修改和删除增加 expected_revision；网关原样保留工具定义、调用参数与权限/冲突回执。
runtime 不保存文档或索引。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
