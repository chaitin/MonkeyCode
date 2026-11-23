<!--
[INPUT]: MonkeyCode 的 OAuth、设备绑定、资源授权和网关实现，以及 MonkeyAI 的设备授权和会话工具实现。
[OUTPUT]: 桌面与独立 runtime 的资源授权现状、旧设备升级条件、登录兼容问题和验收用例。
[POS]: 后端、runtime 和客户端共用的账号 AI 资源契约与联调说明。
[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
-->

# 桌面与独立 runtime 的账号 AI 资源授权设计

**后端已合入主线，部署状态待确认。** 2026-11-23 核对 MonkeyCode `main@af8f9735`。桌面、云电脑和自建 runtime 的账号 AI 资源请求均由资源模块按账号权限裁决。已授权设备可沿用有效凭据。本仓 runtime 已适配新设备的固定授权回执。

## 旧版 403 的来历

桌面使用 `monkeyai-desktop` 交互登录。云电脑和自建 runtime 使用 `monkeyai-runtime` 发起设备码申请。自建设备由用户批准，云电脑由环境控制流程核对该实例的机器身份和公钥后批准。服务端主线签发固定设备能力，老客户端提交的 scope 仍可被接收。[设备授权契约](https://github.com/chaitin/MonkeyCode/blob/af8f9735ecd743d10add6b31c0046a930815ed61/monkeyai/design/remote-runtime-protocol.md#L116)

在旧服务端基线 `7f647c95`，`RequireAgent` 已经解析出用户、授权记录、设备和 scopes。对于 `purpose=runtime`，它当时会检查执行环境状态，然后用 `runtimeRoute` 按 HTTP 方法和 URL 再筛一次。访问模型目录可以通过，访问知识库详情却在知识库模块检查用户权限前收到 403。云电脑和自建设备都会进入这个分支。显式选库创建会话时，runtime 先通过 `GET /api/v1/kb/{id}` 校验访问权限。此时尚未调用 MCP。[身份与路由判断](https://github.com/chaitin/MonkeyCode/blob/7f647c9519f96c840fbac3b8334138888e0f1116/monkeyai/backend/internal/identity/middleware.go#L85) · [显式选库与默认选库](https://github.com/chaitin/MonkeyAI/blob/93f4661bac247ba29116643ec140477d9a3b9ce1/apps/runtime/internal/session/knowledge.go#L16)

## 授权由谁决定

| 问题 | 负责方 | 规则 |
| --- | --- | --- |
| 谁在代表用户调用？ | 身份服务 | 校验凭据、用户、受众、有效期和撤销状态。独立设备沿用设备绑定与环境可执行状态校验，保留授权来源供撤销和审计。 |
| 这个用户能对这个资源做什么？ | 资源所属模块 | 按用户、操作和目标资源校验所有权、共享权限、启用状态及既有业务约束。创建时没有资源 ID，由模块检查集合上的创建权，并以认证用户确定归属。 |
| 操作代表哪台设备？ | 设备或令牌签发服务 | 发布执行端、为本机上报、领取绑定设备的素材令牌时，核对授权记录中的机器与目标机器。跨设备控制另按用户授予的连接、控制等权限校验。 |
| 模型在本次会话里可以用什么？ | 执行任务的 runtime | 按本会话启用的工具和用户选中的资源限制模型调用。服务端每次仍校验该用户对目标资源的有效权限。 |

**账号 AI 资源直接使用现有账号权限。** 绑定设备时说明它可以代表用户使用和管理本人有权操作的 AI 资源。沿用现有登录和设备码授权协议。`resources:manage` 仍用于管理目标设备的资源配置。[现有 scope 定义](https://github.com/chaitin/MonkeyCode/blob/7f647c9519f96c840fbac3b8334138888e0f1116/monkeyai/backend/internal/identity/principal.go#L12)

## 服务端主线的实现

服务端已移除 `runtimeRoute` 的 URL 清单。账号 AI 资源路由统一使用 `RequireAccountResources`，独立设备通过 `Principal.IsRuntime` 核验授权用途、客户端与受众，再进入资源模块。模型、规则、技能、专家、连接器、知识库、设计素材、共享和资源解析均接入这一策略。运行环境状态仍由身份服务核验。[身份判断](https://github.com/chaitin/MonkeyCode/blob/af8f9735ecd743d10add6b31c0046a930815ed61/monkeyai/backend/internal/identity/principal.go#L48) · [资源路由注册](https://github.com/chaitin/MonkeyCode/blob/af8f9735ecd743d10add6b31c0046a930815ed61/monkeyai/backend/internal/app/app.go#L315)

账号交互操作使用 `RequireInteractive`，网关密钥操作使用 `RequireGatewayKeys`，本机上报校验宿主身份。访问其他设备仍走控制端授权。新账号资源只需挂到账号资源路由组，并在业务模块定义资源权限。[路由策略](https://github.com/chaitin/MonkeyCode/blob/af8f9735ecd743d10add6b31c0046a930815ed61/monkeyai/backend/internal/identity/middleware.go#L140)

OAuth 用于目录和 REST 操作。知识库 MCP 通过带 `mcp:invoke` 的网关密钥调用。服务端核验独立设备派生密钥关联的机器、公钥和活动授权记录，资源模块逐次校验账号权限。撤销该设备授权后，其原有密钥也失效。[网关密钥认证](https://github.com/chaitin/MonkeyCode/blob/af8f9735ecd743d10add6b31c0046a930815ed61/monkeyai/backend/internal/apikey/query.sql#L12)

设计素材目录按素材源规则开放。签发执行令牌时，服务端同时校验账号、目标机器与设备身份。[素材签发](https://github.com/chaitin/MonkeyCode/blob/af8f9735ecd743d10add6b31c0046a930815ed61/monkeyai/backend/internal/designcatalog/api.go#L221)

## 用知识库验证完整设计

服务端已有两个建库入口。客户端通过 `POST /api/v1/kb` 创建个人库，成功返回 201。模型通过 `POST /mcp/kb` 的 `tools/call` 调用 `kb_create`，传入 `name` 和可选的 `description`。两条路径都将库归属到当前账号。对已有库，服务端分别校验读取、内容写入、整库管理、分享和删除权限。资源所有者和只读协作者在三种部署上都应得到各自一致的结果。[REST 创建](https://github.com/chaitin/MonkeyCode/blob/7f647c9519f96c840fbac3b8334138888e0f1116/monkeyai/backend/internal/kb/agent.go#L81) · [MCP 创建](https://github.com/chaitin/MonkeyCode/blob/7f647c9519f96c840fbac3b8334138888e0f1116/monkeyai/backend/internal/kb/mcp.go#L383) · [知识库有效权限](https://github.com/chaitin/MonkeyCode/blob/7f647c9519f96c840fbac3b8334138888e0f1116/monkeyai/backend/internal/kb/permissions.go#L14)

当前 runtime 把空的选库列表解释成停用整个知识库 MCP。因此即使服务端已发布 `kb_create`，用户也无法在没有现成库时让模型创建第一个库。桌面、云电脑、自建设备共用这段逻辑。建议将“用户启用知识库工具”和“本会话选中了哪些库”分开表达，工具发现与实际调用使用同一个判断。[会话工具装配](https://github.com/chaitin/MonkeyAI/blob/93f4661bac247ba29116643ec140477d9a3b9ce1/apps/runtime/internal/session/resources.go#L178) · [当前代理约定](KNOWLEDGE-MCP-PROXY.md)

| 会话状态 | 建议行为 |
| --- | --- |
| 用户关闭知识库工具 | 模型看不到也不能调用知识库工具。 |
| 用户启用工具，尚未选库 | 若连接器已发布并允许 `kb_create`，模型可以创建个人库。没有选中的库可供读取、检索或写入。空集合始终表示零个库。 |
| 用户启用工具，已选 A 库 | 模型可对 A 执行账号和工具配置允许的操作。检索省略库 ID 时，仅检索 A。 |
| 模型新建 B 库 | 返回 B 的 ID。用户明确选入后，会话才可向 B 写文档。用户可以继续使用原选库范围。 |

## 后端交付与存量设备

1. **已有云电脑。** 服务端先在 [#1573](https://github.com/chaitin/MonkeyCode/pull/1573) 引入委托 scope，又在 [#1576](https://github.com/chaitin/MonkeyCode/pull/1576) 改为固定设备能力。部署包含后者的版本后，仍有效的旧授权和网关密钥可直接使用，无需重新批准、重登、重启或为授权记录补写 scope。已过期、被撤销的授权仍然失效。[旧授权契约](https://github.com/chaitin/MonkeyCode/blob/af8f9735ecd743d10add6b31c0046a930815ed61/monkeyai/design/remote-runtime-protocol.md#L124)
2. **新建或重新登录的云电脑。** 服务端在设备码 token 回执中返回四项兼容 scope，包含 `account:ai-resources`。本仓 runtime 已移除回执与申请 scope 的相等校验。设备登录继续核对服务端、机器、授权 ID 和账号。旧版 runtime 仍可能因第四项返回 `invalid_device_grant`，新建或重登实例时应使用含此修复的 runtime。[服务端签发](https://github.com/chaitin/MonkeyCode/blob/af8f9735ecd743d10add6b31c0046a930815ed61/monkeyai/backend/internal/identity/device.go#L463) · [runtime 回执校验](../apps/runtime/internal/identity/device_authorization.go)
3. **空选库建库仍待实现。** 当前会话必须先选库才会启用知识库 MCP。让用户在空会话启用 `kb_create` 的方案见上表，需单独交付。

## 验收标准

服务端主线的集成测试覆盖同一账号三种来源的凭据、个人库创建和读取、`kb_search`、共享只读库拒写和设备撤销。下列用例还用于部署后联调，当前未对截图中的实例做端到端验证。[服务端集成测试](https://github.com/chaitin/MonkeyCode/blob/af8f9735ecd743d10add6b31c0046a930815ed61/monkeyai/backend/internal/app/accountresources_test.go#L70)

| 用例 | 通过条件 |
| --- | --- |
| 账号 AI 资源 | 比较三个执行端可见的模型、规则、技能、专家、连接器和设计素材。调用同一模型和连接器，读取同一素材并下载。对支持写入的个人资源，以创建和更新各验证一次。 |
| 知识库从零开始 | 空账号用 REST 创建个人库返回 201。另用空账号启用知识库工具，`tools/list` 包含 `kb_create`，实际调用成功。选入新库、写入含已知关键词的文档，等待学习完成，`kb_search` 能命中。 |
| 角色与会话范围 | 同一只读共享库在三端都可读且拒绝内容写入；有写权限的协作者能写，所有者能按产品规则分享和删除。会话仅选 A 时，B 不出现在结果中。取消 A 的共享后再次调用，立即按新权限裁决。 |
| 设备身份与授权生命周期 | A、B 同属一人。A 为本机领素材令牌、上报会话可成功，冒用 B 的执行身份失败。撤销 A 的授权后，用原 OAuth 凭据和原派生网关密钥调用均失败，B 继续工作。 |
| 升级兼容 | 保持旧设备在线，使用原 OAuth 凭据和网关密钥重试选库、读取和检索。另在新设备完成首次登录，验证新版回执被接受。旧会话保留原选库。 |
| 下一种资源 | 在账号 AI 资源组注册一个测试操作，只定义其资源权限。相同授权的桌面与独立设备都能调用，权限不足的账号均被拒绝，身份模块无需增加该操作的 URL。 |
