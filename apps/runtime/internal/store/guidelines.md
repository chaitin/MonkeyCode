# apps/runtime/internal/store/

> L2 | 父级: [guidelines.md](../../guidelines.md)

成员清单：

- `attachments.go`：附件在消息里的表示（与 store/attachments.ts 一致）：消息末尾由本应用生成的附件行；`PromptText` 供上报提取不含附件行的输入正文。
- `connectorkeys.go`：服务端连接器在资源选择里的服务键（server/<id>），以及把旧版按服务名记的连接器选择迁到服务键。
- `connectorkeys_test.go`：验证旧选择按已知 ID 精确迁移、新旧并存时旧键优先、认不出的旧键不动，迁移后写回 prefs.json。
- `display.go`：引擎事件的展示投影：工具标题与类别、任务通知文案、压缩记录、错误原因码、批次小结。
- `display_test.go`：验证网关把请求被拒包成 5xx 时仍归为请求被拒，工具名被拒单独成码。
- `filechanges.go`：投影与统计共同使用的文件变更规则；成功文件改动的统一提取。
- `files.go`：原子文件替换和 JSON 编码；WriteDurable 为统计提交提供可确认落盘。
- `jsonl.go`：Line 是 JSONL 文件里的一条记录：字节区间 [Start, End) 含换行，Raw 不含换行。
- `localconfig.go`：本机偏好（prefs.json）、本机规则、本机 MCP（加密）与草稿。模型定义由服务端管理，不在这里保存。
- `localconfig_test.go`：RPC 请求并发执行：草稿、项目这类整文件读改写要串行化，不然同时保存只剩最后一个。
- `profile.go`：profile 根下的本机文件：projects.json（项目书签）、drafts.json（输入框草稿）。
- `projector.go`：投影：直接消费引擎原始 JSON-RPC 事件，生成展示用的消息与工具记录；实时持久化和恢复重放共用，不依赖 ACP 通知。
- `queue.go`：待发送列表 queue.json：独立加载，历史与列表不读取它的正文；首次加载是本次 runtime 的恢复边界。
- `sessions.go`：会话存储入口；上报队列不进入 meta.json；会话存取、历史投影及持久化游标。
- `sessions_race_test.go`：改状态只写真正变了的字段：会话记录与管理器里的实例共享同一个对象，会话 id、cwd 这类不变的字段不被重写。
- `sessions_test.go`：验证 sessions 的行为；入口 newHistoryFixture、open、create、path。
- `skillpackage.go`：技能包读写、发现和元信息预检；ZIP 入口共用 skillzip 的路径规则。
- `skillzip.go`：有界读取并校验原包 CRC、描述符与目录负载；本机按普通文件计数，上传另限全部条目，有界重写路径并保留压缩内容和权限。
- `skillpackage_test.go`：验证 YAML 元信息、UTF-8 解码和文件 URL 转换。
- `skillzip_test.go`：验证技能 ZIP 的 Windows 路径兼容、内容保真和不安全路径拒绝。
- `skillzip_validation_test.go`：验证目录负载、原始校验和、文件计数和重写大小限制。
- `tasks.go`：会话任务的投影：后台命令和子代理的身份与状态，从父会话自己的工具调用、结果和任务通知里得出。
- `types.go`：与 packages/protocol/src/sessions.ts 对应的存储类型。可省略的键用指针或 omitempty 表达"没有这个键"。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
