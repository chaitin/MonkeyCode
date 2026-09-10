# 客户端配置与本地存储

服务端是模型配置的唯一持久化来源。系统模型、自己的模型、他人分享的模型全部经服务端网关调用。
客户端不支持离线模型编辑，不保存模型定义、别名或待上传队列。运行时持有服务端目录的内存视图，UI 经 ACP 访问运行时。

## 模型接口与身份

契约：<https://github.com/chaitin/MonkeyCode/blob/main/monkeyai/backend/api/agent.yaml>。

- `GET /api/v1/models` 返回 `{version, models, model_gateway}`，支持独立的 ETag / 304。
- `POST /api/v1/models` 创建个人模型；`GET/PUT/DELETE /api/v1/models/{id}` 读取、修改、删除自己的模型。
- `AgentModel.id` 是资源身份，默认选择、会话、专家配置均引用这个 ID。
- `AgentModel.model` 是网关调用标识，原样送入 engine 的 `model_config.model`。当前服务端令它等于 id，客户端不依赖二者永远相等。
- `UserModelInput.model_id` 是上游型号；`base_url`、`api_key` 是上游配置，仅在个人模型编辑接口使用。
- `display_name` 允许重复。新增永远由服务端分配新 ID，改名保留 ID，客户端不按名字去重或更新记录。
- 归属按 `ownership_type=system|user` 与 `owner_user_id` 判断。自己的个人模型可编辑，分享来的只展示与调用。
- 编辑需要先获取 `UserModel`，不能把模型目录转换成上游编辑配置。创建时密钥必填，更新时省略或空字符串保留旧密钥；密钥不在响应中返回。
- 创建或修改成功后刷新模型目录。提交失败直接显示错误，不产生本地待提交模型。

运行时只向 engine 传网关地址和网关调用密钥，个人上游密钥也不会进入 engine 配置。
协议字段在服务端目录里保持原名，`openai_chat_completions → openai-chat` 等转换只发生在引擎适配边界。
引擎的内部配置 `name` 使用资源 ID，无需 alias 字段。

模型和思考深度是会话选项。新建对话与已有对话共用输入区的一个选择框：一级菜单按团队、我的、共享分组，点击模型名称立即切换，并恢复该模型上次选择的深度；没有记忆时统一使用“中”。模型行右侧的思考入口可选配深度，点击已选模型保留当前会话深度。选择框和模型行显示等级，上下文紧邻模型，以圆环呈现，悬停查看精确用量。
思考菜单只保留“关闭”和分级选项，不再提供“默认”或“自动强度”。关闭传 `thinking.enabled=false`，其它选择明确传入 effort。OpenAI 通用接口提供 minimal/low/medium/high/xhigh 五档，Anthropic 通用接口提供 low/medium/high/max 四档，具体型号的进一步限制由引擎和上游验证。未指定 thinking 或启用后未指定 effort 时使用 medium。
历史选择按账号、模型资源 ID 保存在本机 `prefs.json.model_thinking`，由 `_monkeyai/preferences/model-thinking/set` 更新；它只用于下次选择模型的初始值，不修改其它会话。新建、恢复、切换模型及配置刷新都携带该会话自己的 `model_config.thinking`。已有活动会话修改深度通过引擎原生 `session/setThinking`，成功后更新记录和选择记忆；失败保留原值。执行中的会话暂时禁止修改模型与深度，后续输入等待配置操作结束。设置页只管理模型资源。

Composer 显示执行中、等待授权、等待回答和应用设置的状态。权限按钮在“部分信任”和“完全信任”之间点击切换，分别使用引擎的 `auto` 与 `bypassPermissions`；部分信任自动执行常规操作，受保护操作需确认，完全信任跳过常规授权确认。已有其它引擎模式仍如实展示，仅在用户点击时切换。

## 本地文件与写入方

```text
<userData>/
  accounts.json                         main：账号索引、当前账号、上次服务器
  prefs.json                            main：主题、语言、面板状态、更新偏好
  profiles/<accountId>/
    auth.json                           main：登录凭证、数据密钥、网关调用密钥的密文
    prefs.json                          runtime：default_model_id、model_thinking、additional_directories、last_workspace、my_rules
    projects.json                       runtime：本机项目 ID、名称、项目文件夹、创建时间
    workspaces/chat-<随机目录>/          runtime：普通对话各自的默认工作区及产物
    mcp.enc.json                        runtime：本机 MCP 配置，AES-256-GCM 加密
    packages/<资源id>/<sha256>/          runtime：已下载的服务端技能包
    runtime/sessions/<id>/
      meta.json                         runtime：会话摘要与投影检查点
      events.jsonl                      runtime：原始引擎 JSON-RPC 会话消息
      replay.jsonl                      runtime：按消息聚合的可重建 UI 历史
    runtime/ohmyagent/                   引擎数据、生成配置、个人专家和技能
```

`accountId` 使用服务端稳定的 `user.id`；同一用户重新登录时复用账号 ID 和 profile 目录。服务器 URL 保存为可更新的连接信息。
设备级 `prefs.json.updates` 保存自动下载开关、跳过的版本和提醒时间；由更新控制器写入，不随账号切换而改变。跳过仅匹配指定版本，稍后提醒延迟 24 小时，手动检查仍可重新下载。
偏好文件采用临时文件写入后 rename，解析失败不会被当成空配置覆盖。
账号切换或服务地址变更会串行停止旧 runtime 并启动新 runtime；UI 清除旧配置视图，失效请求不得回填到新连接。
地址变更后重新登录时，先停止使用该 profile 的旧 runtime，再保存新凭证；同地址重新登录不打断已有 runtime。地址改变后重新创建网关调用密钥，本机数据密钥保持不变。
旧地址正在进行的 OAuth 刷新结果不能覆盖新登录的凭证。

登录凭证和网关调用密钥由 main 保存到 auth.json，通过 Electron safeStorage 加密。
开发版在 Electron ready 前将应用名称和默认数据目录设为 `MonkeyAI Dev`，使用独立的 `MonkeyAI Dev Safe Storage` 钥匙串；正式版继续使用 `MonkeyAI` 和 `MonkeyAI Safe Storage`。开发版从独立的新目录启动，不迁移旧开发数据。`MONKEYAI_USER_DATA` 可指定独立的测试目录。
main 将网关调用密钥及当前用户 ID 经 parentPort 交给对应 runtime；密钥更新需要 main 确认保存成功。
刷新 OAuth token 时合并最新凭证文件，避免覆盖同时更新的网关密钥。模型配置视图不会暴露网关密钥。
数据密钥用于本机 MCP，经 parentPort 传递，不写进引擎子进程环境变量；已有密钥无法解密时不会自动覆盖它。

## 会话日志、恢复与长会话

项目通过 `_monkeyai/projects/list` 和 `_monkeyai/projects/create` 管理，按账号保存在本机。创建时选择现有文件夹和项目名称，目录规范化后禁止重复添加；名称可以相同，身份使用 UUID。侧栏可从项目创建任务，`session/new._meta.projectId` 关联项目，runtime 校验工作目录与项目一致。会话的 `projectId` 随摘要和历史返回，侧栏按该 ID 归类。创建任务时在 composer 左上角选择项目文件夹，已有会话的目录只在 header 展示。

项目和文件夹都是可选项。新建页默认“普通对话”，以空 `cwd` 发起 `session/new`；runtime 为该会话创建独立的 `workspaces/chat-*` 目录，将实际 `cwd` 和 `isDefaultWorkspace=true` 返回并存入会话元信息。普通对话不创建项目、不沿用上次项目目录，恢复时继续使用原工作区。删除会话不会移除工作区中的产物；移除账号时随该账号的本机数据一起删除。

附件可通过桌面文件对话框选择，或直接拖入 composer；拖放由 preload 的 `webUtils.getPathForFile` 提取本地路径，与文件选择共用主进程校验，返回名称、`file:` URI 和大小。只检查普通文件，不读取正文或限制格式、大小；重复附件按 URI 去重，拖放保留当前草稿且不会自动发送。发送时仍使用 ACP `resource_link`，runtime 在本地把文件复制到会话工作区的 `.monkeyai/uploads/attachment-*/`，以 `[图片] 路径` / `[文件] 路径` 交给引擎，避免 `mentions` 的文本展开与 100 KB 内联上限。文件内容不经过前端 IPC。

composer 也接收粘贴事件中的文件：Finder / Explorer 复制的文件仍只传本地路径；截图等没有源路径的剪贴板文件才由 preload 读取字节，经 IPC 交给主进程，保存到系统临时目录下本次进程独占的 `monkeyai-paste-*` 目录。文件以名称和内容的哈希去重，写完后才返回附件元数据；临时副本在桌面进程退出时清理，发送后的工作区副本继续保留。普通文字粘贴走原生输入行为，保留选区替换和撤销，不主动读取系统剪贴板。

每次发送使用独立目录，目录内带 `.gitignore`；失败或发送前取消会清理本次副本，已发送副本随工作区保留。路径不含空白，供引擎识别图片；附件行尾用制表符附加 JSON 文件名，保留原始名称（其中空白用 Unicode 转义）。原始 JSON-RPC 原样落日志，回放将路径行恢复成附件卡片，旧 `mentions` 历史继续兼容。修改原生文件选择、拖放或粘贴桥接逻辑后需要重启桌面进程，仅刷新渲染页面不会更新它。

每个会话由 runtime 单独写入一个目录：

- `meta.json` 是会话身份和选项的持久化文件，保存 ID、工作目录、标题及来源 `titleSource`、模型资源 ID、thinking/effort、模式，以及派生的状态、时间、用量、计划和投影检查点；不保存消息正文或工具输出。会话列表只读取这些摘要。
- `events.jsonl` 每行是 `{version, seq, at, direction, message, requestMethod?}`。`message` 保留引擎实际 JSON-RPC 消息的完整字段，包括 `jsonrpc/id/method/params/result/error` 和未知字段；日志信封只添加本机顺序、时间、收发方向，以及响应对应的请求方法。`in` 表示引擎发给 runtime，`out` 表示 runtime 发给引擎。引擎自己的 `seq/timestamp/event_id/source` 原样保留在 message 中。
- `replay.jsonl` 每行是一条完整 UI 消息及其工具数据，带来源事件区间 `from_seq/to_seq`。消息的 `parts` 按事件序号保留正文、思考、工具调用的交替顺序；仅合并相邻的同类文本块，工具结果按 `toolCallId` 更新原卡片，不改变位置。轮次结束或中断后追加落盘。它可以从事件日志重建，不用于拼装模型上下文。

聊天界面把连续的思考和工具调用归入默认收起的“执行过程”，遇到正文就结束当前分组。展开后按原顺序列出步骤，每段思考和工具详情仍默认收起；流式更新保留用户的展开选择。授权请求、提问和正文直接展示。分组只作用于 UI，不改变原始事件或 replay 数据。

工具行按界面语言显示“执行命令、读取文件、查找文件”等动作，命令优先使用引擎提供的说明，项目内文件显示相对路径，悬停保留完整目标。详情按工具类型呈现命令与结果、带行号的文件内容、搜索列表、修改前后对照和子任务说明；授权确认复用这些详情。长输出先显示预览，可展开完整内容或复制。工具名保留在详情顶部，界面不提供原始参数的调试入口；无法识别的结果格式保留输出原文，展示适配不改写事件和历史。

计划显示在 composer 顶部：默认一行当前步骤与完成数量，点击展开紧凑列表，完成项不加删除线。每条 assistant 回复末尾显示该轮成功的文件改动，可展开文件列表，HTML 等可预览成果直接提供预览按钮。会话 header 的“工作区”入口依次提供文件变动、文件、终端和浏览器四个页签，默认打开文件变动，入口和文件选择按账号、会话在内存中分别保留。展开时聊天区与工作区按 40% / 60% 分配宽度，可拖动调整；收起后聊天区恢复全部宽度。

浏览器由 main 管理 WebContentsView：支持 HTTP(S) 网页和 localhost 服务，没有应用 preload / Node 权限，使用 `userData/Partitions/` 下独立的账号分区保存网站状态；删除账号时清理该分区。切换页签或收起右栏隐藏页面，保持浏览状态。终端由 main 的 node-pty 管理，工作目录来自已验证的会话 meta；xterm.js 经宿主 IPC 收发输入输出。原生请求显式绑定账号、会话和主窗口，终端重连使用独立 attachmentId，迟到的 detach 不会断开新连接。终端缓存最多约 1 MiB，实时输出通过确认序号控制背压；隐藏显示后进程继续运行，删除会话、切换账号或退出时释放。

“文件”通过 `_monkeyai/workspace/list` 分页浏览实际工作目录，`_monkeyai/workspace/read` 读取未修改过的文件也不受会话改动清单限制；路径限制在工作区内，不展开目录或文件符号链接。“文件变动”通过 `_monkeyai/workspace/changes` / `diff` 查看 Git 已暂存、未暂存、未跟踪及重命名变化，禁用外部 diff/textconv；没有 Git 仓库时展示会话记录。终端中产生的修改也会出现在 Git 工作区变动中。原有会话修改记录继续用于回看每轮的对应操作。

成功的 Write、Edit、NotebookEdit 和 apply_patch 由原始事件投影成 `SessionInfo.files`，只在 meta 中保存路径、操作类型、工具 ID 和所属消息 ID；每条 replay 消息另保存本轮的去重文件摘要。失败和未完成的调用不计入，后续失败不覆盖已有的成功改动。预览通过 `_monkeyai/session/files/preview` 获取当前文件内容与对应工具的修改记录，路径必须已被本会话成功修改；修改正文按需从 replay 读取，不进入 meta。预览上限为 2 MiB，拒绝最终路径的符号链接和非普通文件；图片、Markdown 和独立 HTML 可直接预览，依赖项目脚本的 HTML 入口引导查看源码或运行项目。桌面 HTML 使用无应用 preload 的 WebContentsView 和独立 `monkeyai-preview://` 来源；预览 CSP 允许内联脚本，禁止网络资源及页面导航，主界面 CSP 保持不变。HTML 内容仅在宿主内存暂存，关闭预览即关闭视图并撤销地址。Web Storage 按会话和文件隔离，持久存入专用的 `persist:monkeyai-preview-<accountId>` 分区，删除账号时清空该分区。文件清单来自这些明确的文件操作，不把命令执行推断成文件修改，也不等同于 Git 的完整 diff。

记录点位于引擎适配器、ACP 转换之前。保留原始 `event/stream`、`turn/started`、`turn/stopped`、审批/提问和取消通知，以及实际发送的 `session/sendMessage`、`permission/respond`、`question/respond`、`cancel` 等会话请求及响应。子代理原始消息归入主会话日志，但不混入主会话展示。包含模型调用密钥和 MCP 凭据的 `session/create/session/switchModel` 配置请求不写入。

创建会话时直接写 meta 并创建空日志；改名、切换模型以及 runtime 异常退出只更新 meta 和派生投影，不伪造引擎消息。`_monkeyai/session/state` 仅用于向 UI 同步状态，不写入 events。标准 ACP `session/update`、`session/prompt` 响应和历史回读也不写回原始日志。
OhMyAgent 自己保存执行历史，恢复执行仍调用引擎的 resume；这里的三文件负责客户端历史和展示状态。

例如同一轮的展示顺序是 `text → tool_call → text → tool_call → text`，不会将所有工具移到正文前面。实时流、分页历史和标准 `session/load` 都遍历这一顺序。排序依据是事件先后，不用可能相同或回拨的墙钟时间重新排序。

写入顺序为先追加原始消息、再更新投影、最后原子替换 meta。提交检查点前 fsync 事件与 replay；用户输入和交互决定在送往引擎前强制刷盘，流式期间最多每 300ms 刷盘一次。未完成轮次只在内存保存当前消息，检查点停在它之前；进程重启从检查点之后的原始消息恢复，保留部分输出并将轮次标为 `interrupted`，未闭合的工具标为失败。原始 `turn/stopped` 是正常轮次的结束依据；异常收口不往日志追加合成的 `state/turn/stopped`。突然断电仍可能丢失最近尚未 fsync 的流式片段。

首条输入只生成 `titleSource=prompt` 的临时标题。引擎的每次 `session_summary` 更新自动标题，标为 `agent`，并通过 ACP `session_info_update` 同步侧边栏和会话 header；摘要事件不会增加聊天消息。手动改名标为 `user`，之后的自动摘要不会覆盖它，重启或重建投影后也保留手动名称。读取历史快照时同时同步侧边栏摘要，快照读取期间到达的新标题按视图修订号重放。

replay 缺失、被截短或投影检查点无效时，从原始消息顺序重建展示投影。meta 的身份和配置不能从消息正文猜测，文件缺失或损坏时会报错并保留日志。崩溃留下的最后一条未换行记录会截去；完整行中的非法 JSON 或不连续序号会报错，不会静默跳过。replay 写入后、meta 提交前中断时，先截去未提交的投影尾部，再重做原始消息，避免重复展示。

`_monkeyai/session/messages` 接受 `{sessionId, limit?, cursor?}`，返回 `{session, messages, toolCalls, eventSeq, hasMore, nextCursor}`。游标定位 replay 的 UTF-8 字节边界并包含文件代次，后续追加不会移动旧游标；重建后旧游标失效。倒读只读取本页所需记录，不扫描整个文件前缀。limit 为 2–200，默认 50；UI 每页 100 条，翻页替换当前页，可查看更早、较新和最新消息。页面的 `eventSeq` 是视图修订号（meta 中的 `view_seq`），包括原始消息和本机元信息更新；它用于衔接快照与实时通知，不等同于日志中的原始记录序号。

每页另有 8MiB 的软限制；单条超大消息或当前轮次仍完整返回，因此内存也取决于最大单条消息/当前轮次的大小。标准 `session/load` 最多回放最近 100 条，在响应 `_meta.history` 返回 `hasMore/nextCursor`，较早内容用上述分页扩展读取。只读回放不会再次追加事件。

删除会话会移除本地三文件目录。当前只对活动的 OhMyAgent 实例调用 `session/destroy` 释放资源；引擎尚无永久删除历史的 RPC，因此这一步不会清除引擎自己的会话文件。

## 目录缓存与资源文件

模型、规则、技能、专家、连接器分别请求 `/api/v1/models|rules|skills|experts|connectors`。
每个目录的正文和 ETag 一起保存在内存，冷启动重新拉完整目录。当前客户端不再请求旧的 `/api/v1/config`。
默认每五分钟刷新，也支持设置页手动刷新；资源目录故障不会阻止模型目录独立更新。

技能包下载到临时目录后 rename，缓存以资源 ID 和包摘要定位。即使目录返回 304，也重试缺失的包或专家清单。
技能与专家目录、专家清单尚未加载完成时，不清理技能包缓存；确认完整引用集合后才删除无引用版本。重启沿用相同账号、资源 ID 和摘要的缓存，目录尚未加载不能被当成“没有技能”。
专家清单中专属的技能包同样按授权路径下载，依赖未就绪时不提供给新会话选择；依赖消失后清理物化文件及未引用的缓存版本。专家的 MCP 工具范围按清单的允许、排除列表写入引擎，连接名称由完整 UUID 压缩生成，与会话配置一致。
规则生成到 AGENTS.md，技能和专家生成到引擎目录。只清理由服务端生成清单登记的文件，不覆盖同名的本地原件。

设置页新建、导入和编辑的规则、技能保存到服务端，目录和编辑详情仅在客户端内存驻留。技能 ZIP 通过 multipart 上传，限制为 20 MiB ZIP、50 MiB 展开内容、500 个文件，SKILL.md 最多 512 KiB；编辑正文保留包内附属文件，替换 ZIP 保留已有分享。现有本机内容不做自动上传。

规则、技能、连接器、服务模板与个人专家的管理详情返回 revision ETag；客户端在用户开始编辑时读取，PUT/DELETE 原样带入 `If-Match`，不会在冲突后自动改用新版本覆盖。写入失败保持原目录和草稿，成功后重新拉取资源并生成引擎配置。共享支持 model、skill、connector、expert 的追加和按用户撤销，规则与服务模板不支持直接共享。服务器专家按资源 UUID 保存和共享，本机专家仍是本机文件；接收个人专家不自动获得依赖资源权限，接收连接器不复制所有者凭证。

服务器连接的模板、认证凭据均保存在服务器。客户端仅持有配置摘要、认证状态和 MCP gateway 地址；新会话给引擎传入已认证且允许 invoke 的连接，使用账号的调用 API key，不使用 OAuth access token 或上游凭据。已存在的会话通过重启引擎应用连接变更，本机 MCP 作为单独的设备配置保留。

整个引擎目录仍不能当作可随意删除的缓存；其中还有本机专家、技能原件与引擎会话记录。

## 验证与 stdio

`pnpm --filter @monkeyai/runtime test` 覆盖服务端模型 CRUD、重名、身份引用、网关参数、失败与 304、主进程保存确认、配置隔离和资源恢复，也覆盖会话日志、分页、SIGKILL 后恢复、残缺尾部、重建与只读回放。
`pnpm --filter @monkeyai/web test` 包含历史分页、实时通知与快照衔接、发送时的翻页竞争和账号切换后的失效响应测试。
`resource-client.test.ts` 覆盖资源方法、所有权、ETag、共享、ZIP/multipart 和连接器认证；`resource-flow.test.ts` 使用真实前端 store、ACP 与 runtime 验证保存后的目录刷新、冲突保留、MCP 网关配置及旧账号响应失效。

stdio 与实际引擎冒烟同样要求服务端：设置 `MONKEYAI_SERVER_URL`、`MONKEYAI_USER_ID`、`MONKEYAI_ACCESS_TOKEN`，
再运行 `pnpm --filter @monkeyai/runtime smoke`。不从本机引擎配置导入上游模型。
stdio 若需要保存凭据或重用包含加密配置的 profile，另外提供固定的 base64 编码 32 字节 `MONKEYAI_DATA_KEY`。
未提供数据密钥时新建的 stdio profile 只在当前进程持有网关调用密钥。

## 诊断

`设置 → 诊断` 集中展示后台服务、引擎、服务器和配置同步状态；刷新与复制信息位于顶部，重启操作紧邻引擎状态。版本、协议和数据目录收在默认折叠的“技术详情”中。
进入页面和点击刷新时重新读取应用与运行时状态。页面及复制内容不包含 HTTP 请求记录；运行时也不再缓存或通过 ACP 转发这类日志。
配置 HTTP 请求由独立 runtime 的 Node fetch 发出，页面 DevTools 的 Network 不包含它们。请求失败仍报告目标地址和状态码，省略凭据和正文；404 原样上报，不探测或回退到旧配置接口。

### 调试 runtime 本身

开发环境退出旧 desktop 实例后，从仓库根目录启动：

```sh
MONKEYAI_RUNTIME_INSPECT_PORT=9230 corepack pnpm dev
```

登录后 runtime 才会启动。打开 Chrome 的 `chrome://inspect/#devices`，在 Configure 中添加 `127.0.0.1:9230`，
然后 inspect 该端口下的 Node 目标。可查看 Console、Sources 断点、内存与性能；Network 展示 runtime 的 Node fetch 请求。
先连接调试器，再从模型设置页点击“立即同步”产生请求。

此开关通过 utilityProcess 的 execArgv 启用 Node Inspector 和 `--experimental-network-inspection`，
只绑定 127.0.0.1，打包版本忽略该变量。调试构建同时生成 source map。
`MONKEYAI_DEBUG_PORT` 是页面 Chromium 的调试端口，与此 runtime 端口独立。

验证入口：`node --test apps/desktop/scripts/runtime-debug.test.mjs`；
`node apps/desktop/scripts/runtime-inspector-smoke.mjs` 使用临时 profile 和本机 HTTP 服务验证真实 Electron utilityProcess 的 Inspector、Network 事件和响应正文。

账号身份测试：`node --test apps/desktop/scripts/accounts.test.mjs`，覆盖地址变化、旧 profile 复用、不同用户隔离、旧刷新请求失效及 runtime 连接重建。
