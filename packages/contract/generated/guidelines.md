# packages/contract/generated/

> L2 | 父级: [guidelines.md](../guidelines.md)

成员清单：

- `client-theme.schema.json`：服务端皮肤 v1 的 JSON Schema，约束主题版本、完整明暗色板及各角色允许的色值。

- `methods.json`：知识库原件读取校验文档地址；导入查询区分转换任务和已保存结果。成员资源策略查询要求 serverUrl 与 userId。 本机请求日志查询接受可选字符串 sessionId，设置开关要求布尔参数 enabled。资源取图接收可选 expectedPath。登记设备默认资源单项修改和账号设备列表移除。由协议方法表生成的 ACP 扩展参数与方向约定，包含账号云电脑镜像查询与创建的可选 image_id、账号知识库图标及正文图片、读写授权与文档方法（含重学、移动与批量操作）及全部可访问库的 all 查询、会话目标控制、可清除的默认 Token 预算、已读标记及只登记观察者的会话订阅；包含默认凭证的独立写入方法。 包含本机专家导入进度通知。 配置同步可选 kind 指定类别。 本人资源分页与分享审核查询均要求账号范围与合法资源类型。
- `capability-manifest.schema.json`：生成的能力清单 JSON Schema。
- `device-identity.schema.json`：生成的设备身份结构，要求 server/user/machine 完整。
- `device-target.schema.json`：生成的窗口目标结构，包含本机或中转传输类型。
- `device-file-ref.schema.json`：生成的设备文件引用结构，拒绝越界相对路径。
- `device-hello.schema.json`：生成的设备上线结构，约束通道、用途、代次和协议版本范围；升序由 Go/TypeScript 语义解析器校验。
- `device-challenge.schema.json`：生成的挑战结构，限定 nonce、TTL 和设备授权绑定。
- `device-proof.schema.json`：生成的挑战签名结构。

JSON 文件由 `pnpm --filter @monkeyai/contract export` 生成，不手工修改。
`node scripts/gen-go-methods.mjs` 同步生成 methods.json 与 Go 参数表。设置写入的可选 _meta 声明由协议源定义维护。 专家 ZIP 预检与导入方法的 `reuseOnly` 为可选字符串数组。

capability-manifest.schema.json 包含 remote 逐工具策略、修订空间和上传能力；跨字段同注册者约束由解析器校验。

methods.json 的上传创建增加可选 purpose；capability-manifest.schema.json 移除不再使用的 binaryUpload 声明。

methods.json 的 session/workspace 描述包含活动输入的 inputSelection；旧 runtime 可省略，明确空引用返回空 nodeIds。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
