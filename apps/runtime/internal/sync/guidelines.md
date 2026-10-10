# apps/runtime/internal/sync/

> L2 | 父级: [guidelines.md](../../guidelines.md)

成员清单：

- `configsync.go`：模型目录和网关密钥同步；校验并发布对话、图片与视频模型内存视图。
- `configsync_test.go`：验证视频模型能力目录的接收、解析和异常过滤。
- `models.go`：个人模型读写与共享；写入后刷新模型目录。
- `resources.go`：账号资源目录与专家依赖；显式请求才准备技能包。
- `skillpackages.go`：技能包下载、校验和缓存；隔离授权上下文与版本。
- `json.go`：模型与网关目录的 JSON 转换；空输入不触发解析。
- `configsync_test.go`：验证对话之外的模型类型保留展示、只有对话模型可选。
- `resources_test.go`：验证目录缓存、按需准备、撤权与描述符重试。
- `skillpackages_test.go`：验证下载合并、授权隔离、包校验和缓存迁移。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
