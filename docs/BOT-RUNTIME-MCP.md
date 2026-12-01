# 文字 Bot：会话接口与现有能力目录（分期草案）

**一期支持带附件的文字问答、可选项目和会话归档。** 用户可以在新项目或已有项目里开始会话，也可以不选项目直接问。前提是账号和设备已绑定，runtime 在线。二期为候选范围。

一期 7 个工具已接入本机 runtime 的可选 MCP 入口，默认关闭。二期仍是设计，不代表现有注册名或已上线能力。

**可信宿主接入。** 已绑定账号和设备的宿主在 runtime 启动的 stdin init 消息中传入独立的 `botToken`（32 随机字节的无填充 base64url，不能是宿主主令牌）和 `botProjectRoot`（明确授权、已存在的项目根目录）。在 ready 回执给出的回环端口向 `/bot/mcp` 发 POST，使用专用 Bearer 凭据，不带浏览器 Origin。入口不注入专家，不监听公网，退出账号后旧凭据失效。此处是给可信同机 Bot 进程的接口，不是群聊用户之间的鉴权层。

握手支持 `initialize`、`tools/list`、`tools/call`。写请求由 Bot 宿主在 `params._meta.request_id` 注入 UUID，不放在模型填写的 arguments 中。创建后首问若未得到确认，返回已建会话 ID 和 `submission_not_confirmed`；先查原会话，不重新创建。一次上传最多引用 32 个附件，只接受已有上传或授权会话工作区的文件引用，不接收任意本机路径。读取消息默认从最近一页开始，用返回游标向前读。

## 一期：文字问答、项目选择与归档

首问和追问均支持可选的 `attachments`。每项包含显示名称 `name`，并在已上传文件标识 `uploadId` 与已授权设备文件引用 `fileRef` 中二选一。附件只属于本条消息，不修改会话资源。格式、数量和大小上限待按接入通道核实；若通道不支持该附件，明确提示，不静默忽略。

| 分期 | 已实现的 Bot 接口 | 输入 | 行为与回执 |
|---|---|---|---|
| 一期 | `list_projects` | 可选名称、分页位置 | 列出可见项目，或按名称查找。返回项目 ID、名称和可区分同名项目的目录标识。未找到时返回空列表，不自动创建。 |
| 一期 | `create_project` | 名称、可选已授权目录 | 返回项目 ID 和实际目录。未指定目录时使用已授权的默认根目录；没有默认位置就提示，不弹窗口。 |
| 一期 | `create_session` | 必填 `message`；可选 `project_id`、`attachments`、`expert_id`（首问专家）、`permission_mode`（会话执行权限模式）、`model_id`（首问模型） | 在创建前校验工作区、所选配置及其兼容性，通过后以该配置提交首问一次。未选项目则使用已授权默认工作区，归入未分组。显式选择无效、无权使用或不兼容时，不提交首问、不静默回退。返回会话、消息及轮次 ID。 |
| 一期 | `update_session` | `session_id`、`archived`（布尔值） | 一期只开放归档：true 归档，false 恢复。返回实际状态，不删除记录，不停止执行，不改变项目归属。 |
| 一期 | `send_session_message` | `session_id`、`message`；可选 `attachments` | 在已有会话继续一轮对话，返回消息与轮次 ID。运行中不能接收新一轮时明确报忙，不暗中排队。 |
| 一期 | `stop_session_turn` | 必填 `session_id`、`turn_id` | 只停止指定会话的这一轮，保留聊天记录，用户可在原会话继续提问。若目标轮次已结束，返回“已结束”，不影响后续轮次。 |
| 一期 | `list_session_messages` | `session_id`，可选轮次、分页位置 | 读取该轮已产生的消息和下一位置，让 Bot 转达实际回答，不把发送回执当成回答。复用已有消息历史；不需要跨会话通知服务。 |

**验收例：** 用户问“给我三条标题”，Bot 记录新会话 ID，读回三条标题。用户说“把第二条写短一点”，Bot 在同一会话发送追问并读回答案。两步都不调用资源工具，不弹资源选择框。发送回执超时，用原请求标识重试，不重复提交首问。 另验收：创建项目后用返回的 ID 发起首问；选择已有项目时先查询再传 ID；不传 ID 的会话始终未分组。两类会话均能归档和恢复。

## 二期：项目、会话管理与执行控制

以下均为拟适配的 Bot 接口。应复用现有项目、会话及消息能力，不另建数据源。侧边栏是会话的一种展示方式，不另设服务。

| 分期 | 工具 | 输入 | 返回与边界 |
|---|---|---|---|
| 二期 | `rename_project` | 项目 ID、新名称 | 只改项目显示名称，不移动目录。 |
| 二期 | `remove_project` | 项目 ID、针对该项目的用户确认 | 只移除项目分组。已有会话归入未分组列表，磁盘文件不变。不能保证这些条件时拒绝执行。 |
| 二期 | `list_sessions`（查询已有会话） | 全部可选：`project_id` 按所属项目筛选（也支持仅查未分组）、`title_contains` 按标题包含的文字筛选、`status` 执行状态、`pinned` 是否置顶、`archived` 是否归档、`cursor` 分页位置 | 只查询，不创建。返回会话 ID、项目 ID、标题、状态、置顶／归档标记、最近活动时间和下一页位置。 |
| 二期 | `delete_session` | 会话 ID、明确确认 | 删除前说明对聊天记录的影响。第一版不提供连带删除工作目录的选项。 |
| 二期 | `get_session` | 会话 ID | 返回当前配置、配置版本、执行状态、当前轮次（如有）及仍有效的待处理请求（ID、问题、允许的回答）。不返回聊天历史。 |
| 二期 | `respond_to_session_request` | 会话 ID、请求 ID、答案或选项 | 回答指定提问或允许远程处理的审批，不新开一轮。过期、已处理或必须在设备上确认时返回对应状态。 |

一期创建时未指定专家或权限模式，沿用客户端默认选择（默认模式为 `auto`）。未指定模型时沿用客户端模型选择逻辑；所选专家配置了默认模型时可继承该模型。指定权限模式不扩大账号或设备权限。创建时选择配置不等于开放专家目录管理，也不改变下表中创建后修改配置的分期。

**`update_session` 更新字段（一期归档，二期扩展）**：

| 分期 | 参数 | 类型 | 要求与含义 |
|---|---|---|---|
| 一期 | `session_id` | 字符串 | 必填。要更新的已有会话。 |
| 二期 | `expert_id` | 字符串或 null | 指定新专家；null 表示恢复默认选择。 |
| 二期 | `model_id` | 字符串或 null | 指定模型；null 表示恢复继承的模型。 |
| 二期 | `expected_config_version` | 配置版本标识 | 改执行配置时必填，使用 `get_session` 返回的版本。只改标题、置顶或归档时不传。 |
| 二期 | `title` | 非空字符串 | 只改已有会话的标题，不改首条消息。 |
| 二期 | `pinned` | 布尔值 | true 置顶，false 取消置顶。 |
| 一期 | `archived` | 布尔值 | true 归档，false 恢复；归档不停止执行。 |
| 二期 | `resource_overrides` | 列表 | 每项指定资源类型、ID 和“启用／停用／恢复继承”；仅可修改允许覆盖的规则或技能。 |

`update_session` 只保存会话属性或下一轮默认配置，不接手工作、不发消息、不启动或停止轮次、不删除数据。未传字段不变；不兼容或版本冲突时整次不写入。例如“改名并置顶”用一次更新；“立即让专家接手”走交接动作。

## 二期：按对象盘点资源，不建通用资源操作接口

分类是文档边界，不要求拆分已有 MCP server。下列条目均不属于 Bot 一期；二期优先复用，不为统一命名复制实现。会话内 Agent 能用的工具，不自动成为外部 Bot 有权调用的工具。

**命名约定：** 自有工具使用小写下划线和动宾顺序：精确读取用 `get_`，列举和筛选用 `list_`，按相关性找候选用 `search_`。MCP 不强制词序，这是本项目的约定。第三方工具保留上游名。

下表左列是设计目标，注册名以“现有入口”列为准。迁移前不能直接调用新名。一个旧名对应多行表示建议拆分意图，不表示今天已存在多个入口。迁移时同步更新调用方、权限记录与测试。

| Bot 分期 | 分类 | 目标名 | 现有入口 | 职责 |
|---|---|---|---|---|
| 二期 | 专家 | `search_experts` | 引擎已有：`ExpertSearch` | 按名称或用途找候选专家。 |
| 二期 | 专家 | `get_expert` | runtime 会话 MCP 已有：`ExpertGet` | 按专家 ID 读取详情和修订号。 |
| 二期 | 专家 | `delegate_to_expert` | runtime 会话 MCP 已有：`ExpertSwitch` | 将当前工作交给专家执行，不改默认专家。 |
| 二期 | 专家 | `switch_session_expert` | runtime 会话 MCP 已有：`ExpertSwitch` | 在会话内交接给指定专家；与仅保存下轮配置区分。 |
| 二期 | 专家 | `return_from_expert` | runtime 会话 MCP 已有：`ExpertSwitch` | 结束临时接手并交还当前工作。 |
| 二期 | 专家 | `get_expert_creation_guide` | runtime 会话 MCP 已有：`ExpertCreateGuide` | 指导准备个人专家草稿，不创建专家。 |
| 二期 | 专家 | `create_expert` | runtime 会话 MCP 已有：`ExpertCreate` | 预览并确认后创建个人专家。 |
| 二期 | 专家 | `update_expert` | runtime 会话 MCP 已有：`ExpertUpdate` | 修改个人专家资料，不修改工作流。 |
| 二期 | 专家 | `update_expert_workflow` | runtime 会话 MCP 已有：`ExpertWorkflowUpdate` | 更新个人专家的一条工作流。 |
| 二期 | 专家 | `delete_expert` | runtime 会话 MCP 已有：`ExpertDelete` | 经确认后删除个人专家。 |
| 二期 | 专家 | `list_experts` | 无同名 Bot 入口；拟适配 | 创建会话前列出或查找可见专家；不是已注册的同名 runtime 工具。 |
| 二期 | 技能 | `search_skills` | runtime 会话 MCP 已有：`SkillFind` | 按名称或用途返回候选技能。 |
| 二期 | 技能 | `get_skill` | runtime 会话 MCP 已有：`SkillFind` | 按准确 ID 读取技能内容和修订号。 |
| 二期 | 技能 | `create_skill_draft` | runtime 会话 MCP 已有：`SkillCreate` | 在当前工作区创建草稿，不上传。 |
| 二期 | 技能 | `update_skill` | runtime 会话 MCP 已有：`SkillUpdate` | 更新可编辑的技能，遵守来源与版本限制。 |
| 二期 | 技能 | `delete_skill` | runtime 会话 MCP 已有：`SkillDelete` | 经确认后删除指定技能。 |
| 二期 | 知识库 | `kb_list` | 上游 MCP，经会话代理：`kb_list` | 列出当前会话已选且可访问的知识库。 |
| 二期 | 知识库 | `kb_search` | 上游 MCP，经会话代理：`kb_search` | 在获准的知识库中检索。 |
| 二期 | 知识库 | `kb_read_document` | 上游 MCP，经会话代理：`kb_read_document` | 分段读取可见文档正文。 |

专家管理工具按账号和服务条件注册。查询不授予编辑权限。知识库仅列代表性工具，完整清单随网关和授权变化。

**客户端协议方法（不是 MCP 工具）**。以下名称包含路径分隔符，保留原样；二期如需接入，先复用已有方法与权限。

| Bot 分期 | 分类 | 已有方法 | 职责 |
|---|---|---|---|
| 二期 | 规则 | `_monkeyai/config/rules/set` | 保存本机规则正文，不等于给专家绑定规则。独立规则管理 MCP 的范围待核实。 |
| 二期 | MCP 服务 | `_monkeyai/config/mcp/test` | 测试本机配置并列出工具，不保存。 |
| 二期 | MCP 服务 | `_monkeyai/config/mcp/set` | 保存本机 MCP 配置。 |
| 二期 | 连接器 | `_monkeyai/resources/connectors/tools` | 查看连接器工具目录，不执行工具。 |

原草案的 `list_resources`、`get_resource` 不作为 Bot 工具规划。定时任务、浏览器、画布、媒体等保持各自现有服务边界；不纳入文字问答接口。

## 为什么这样划分

一个工具表达一个用户意图，不等于一个字段或一个底层调用。第一次发消息可以同时建立对话；只移除项目分组称 `remove_project`，避免暗示删除磁盘目录。发送、停止、删除等有独立后果的动作不放入 `update_session`。

依据：[MCP 工具命名规范](https://modelcontextprotocol.io/specification/2025-11-25/server/tools)、[Anthropic 工具设计指南](https://www.anthropic.com/engineering/writing-tools-for-agents)、[Google AIP-134：局部更新与副作用](https://google.aip.dev/134)。

## 实现核对与调用约定

- 专家注册与条件：`apps/runtime/internal/app/chat_expert.go`；专家查询：`apps/runtime/internal/app/expert_candidates.go`；技能名称及会话校验：`apps/runtime/internal/app/chat_skill_http.go`。
- 客户端项目、会话、规则、知识库和连接器方法：`packages/protocol/src/methods.ts`。知识库 MCP 与能力代理边界见 `docs/RUNTIME-ARCHITECTURE.md`。这里记录的是代码与协议现状，不代表任意设备已登录、已启用或获授权。
- 拟适配的 Bot 写操作共用 `request_id`，由调用层生成。同一操作重试复用同一标识；先验权，再检查重复请求。不要把 Bot 的去重约定强加到已有工具，尤其不能自动重试结果未知的专家写入。
