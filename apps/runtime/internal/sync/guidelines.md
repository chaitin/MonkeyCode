# apps/runtime/internal/sync/

> L2 | 父级: [guidelines.md](../../guidelines.md)

成员清单：

- `configsync.go`：模型目录和网关密钥同步；校验并发布对话、图片与视频模型内存视图。
- `branding.go`：当前账号的品牌身份内存快照、并发合并和失败保留；品牌变化独立触发配置更新。
- `branding_test.go`：品牌改名、缓存隔离、复制边界、失败保留与无变化幂等回归。
- `configsync_test.go`：验证视频模型能力目录的接收、解析和异常过滤。
- `models.go`：个人对话/图片/视频模型读写与共享；区分文本 Token 能力和媒体配置，写入后刷新目录。
- `media_models.go`：个人媒体提供方、精确视频型号、图片/视频管理输入形状校验，服务端仍负责最终能力和授权。
- `media_models_test.go`：五类接入、30 秒/音频、留空密钥编辑、媒体保存/刷新与共享所有权保护。
- `resources.go`：账号资源目录与专家依赖；显式请求才准备技能包；目录行的多语言、标签与头像路径清洗后透传；连接器目录提供授权与可调用状态，启用选择交给 session。
- `presentation.go`：专家展示投影；设置视图和会话状态共用的多语言、头像与标签字段，以及专家技能的显示名与翻译（命令名不变）。
- `tags.go`：技能、专家、连接器的标签目录；各自单飞、各自 ETag，只在内存。
- `images.go`：专家头像与连接器图标代取；路径只取自目录，按内容校验图片类型，内存与磁盘缓存。
- `skillpackages.go`：技能包下载、校验和缓存；隔离授权上下文与版本；坏 JSON、null 和部分解码失败按空缓存重新准备。
- `json.go`：模型与网关目录的 JSON 转换；空输入不触发解析。
- `configsync_test.go`：验证对话之外的模型类型保留展示、只有对话模型可选。
- `resources_test.go`：验证目录缓存、按需准备、撤权与描述符重试。
- `presentation_test.go`：验证目录展示字段、专家与连接器标签目录，以及头像图标代取与缓存。
- `skillpackages_test.go`：验证下载合并、授权隔离、包校验、缓存迁移和坏缓存重建。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
