# 客户端配置与本地存储

本机长期计划在当前账号 profile 的 `runtime/schedules.sqlite` 中，和普通会话正文分开。数据库包含指令明文与运行索引，备份时应按用户数据保护；在线时不要单独移动主库或删除旁边的 WAL 文件。请关闭运行时后整份迁移 profile。详见[定时任务](SCHEDULED-PLANS-DESIGN.md)。

服务端是模型配置的唯一持久化来源。系统模型、自己的模型、他人分享的模型全部经服务端网关调用。
客户端不支持离线模型编辑，不保存上游模型配置或待上传队列。运行时持有服务端目录的内存视图，磁盘仅保存不含凭据的资源清单；UI 经 ACP 访问运行时。

## 模型接口与身份

契约：<https://github.com/chaitin/MonkeyCode/blob/main/monkeyai/backend/api/agent.yaml>。

- `GET /api/v1/models` 返回 `{version, models, model_gateway}`，支持独立的 ETag / 304。
- `POST /api/v1/models` 创建个人模型；`GET/PUT/DELETE /api/v1/models/{id}` 读取、修改、删除自己的模型。
- `AgentModel.id` 是资源身份，默认选择、会话、专家配置均引用这个 ID。
- `AgentModel.model` 是网关调用标识，新版服务端下发 `model_id@id`。运行时经 `@monkeyai/protocol/model-gateway` 统一成 `上游型号@资源id` 后送入 engine 的 `model_config.model`：服务端已拼好的原样保留，只给上游型号的补上 `@id`，只给 id 的保持裸 id。思考能力匹配只用去掉后缀的上游型号。
- `UserModelInput.model_id` 是上游型号；`base_url`、`api_key` 是上游配置，仅在个人模型编辑接口使用。对话模型使用 `advanced_config`，图片/视频分别使用 `kind/provider/image_config` 或 `kind/provider/video_config`，不提交 Token 能力或可自设的平台价格。
- 单个模型统一用 `thinking_efforts` 表示支持的思考等级。账号目录在模型条目顶层下发该字段；客户端在设备保存请求的 `input.thinking_efforts` 指定本地覆盖，不上传账号服务。省略表示保留已有覆盖，`null` 清除覆盖，`[]` 明确不传强度。清除后先用服务端声明，再回退引擎目录。
- 设备按账号和模型资源 ID 将覆盖表保存在 `prefs.json.model_effort_overrides`，设置视图通过 `models.model_effort_overrides` 返回。手机修改只作用于选中的执行设备；未连接设备仍可编辑账号接入信息。
- `display_name` 允许重复。新增永远由服务端分配新 ID，改名保留 ID，客户端不按名字去重或更新记录。
- 归属按 `ownership_type=system|user` 与 `user.id` 判断。自己的个人模型可编辑，分享来的只展示与调用。
- 编辑需要先获取 `UserModel`，不能把模型目录转换成上游编辑配置。创建时密钥必填，更新时省略或空字符串保留旧密钥；密钥不在响应中返回。
- 创建或修改成功后刷新模型目录。提交失败直接显示错误，不产生本地待提交模型。
- 新增对话模型时可以先列出服务商的型号再挑：`_monkeyai/config/models/discover` 由运行时用填写的接口地址和密钥直接请求服务商的模型列表（OpenAI 两种协议请求 `{base_url}/models`，Anthropic 补 `/v1` 后请求 `/models` 并按 `after_id` 翻页）；renderer 受 CSP 与 CORS 限制发不出这个请求。密钥只用于本次请求，不落盘、不记日志，请求不跟随跳转。能力按服务商响应字段、引擎能力表、界面默认值三级预填，前两级都没有的标“能力待确认”。
- 对话模型保存前可以先试调用（媒体表单不使用此入口，保存不产生隐式付费生成）：`_monkeyai/config/models/test` 用同一组接入信息向服务商发一次最小请求（`/chat/completions`、`/responses` 或 `/v1/messages`，提示词一个词、输出上限压到最小），确认这个型号真的调得通。服务商不接受输出上限参数时（推理型号常见）去掉该参数重试一次；Anthropic 的 `max_tokens` 是必填项，不做这种重试。调不通是正常结果，返回 `ok: false` 加分类原因与服务商的说明，只有输入本身不合法才算请求错误；说明里抹掉密钥并截断。这个方法有两种形态：给接入信息测还没保存的草稿，直连服务商；给 `id` 测已保存的模型，服务端不回传密钥，改走网关地址加网关密钥、型号用 `上游型号@资源id`，与真实对话同一条路径。编辑时改了接口地址或型号又没填新密钥，就只能重填密钥后再测，避免拿旧配置的结果当成新配置可用。
- 列型号与试调用共用一份失败分类 `UPSTREAM_REASONS`（`@monkeyai/protocol`），界面按分类取文案，认不出的码退回原始文案。
- 勾选多个后经 `_monkeyai/config/models/create-many` 批量新建：运行时先按单条规则校验全部输入，再逐条 `POST /api/v1/models`，逐条返回结果，目录只刷新一次；已建成的不回滚，失败的留在对话框里改后重试。

运行时只向 engine 传网关地址和网关调用密钥，个人上游密钥也不会进入 engine 配置。
协议字段在服务端目录里保持原名，`openai_chat_completions → openai-chat` 等转换只发生在引擎适配边界。
引擎的内部配置 `name` 使用资源 ID，无需 alias 字段。

模型和思考深度是会话选项。新建对话与已有对话共用输入区的一个选择框：一级菜单按团队、我的、共享分组，点击模型名称立即切换，并恢复该模型上次选择的深度；没有记忆时统一使用“中”。模型行右侧的思考入口可选配深度，点击已选模型保留当前会话深度。选择框和模型行显示等级，上下文紧邻模型，以圆环呈现，悬停查看精确用量。
思考菜单按内置引擎的型号能力生成，不用接入协议直接推断档位。DeepSeek 通过 Anthropic 接口时提供 minimal 到 max 六档（档位来自引擎的能力表，引擎更新后随之变）；未知型号沿用对应引擎 Provider 的通用范围。仅支持开关的型号显示“开启/关闭”，不支持关闭的型号不提供关闭选项。默认优先使用 medium，不支持 medium 时使用该型号的首个可用档位；没有档位的型号只传 enabled。菜单、选择记忆及运行时校验共用 `@monkeyai/protocol/thinking`，能力数据由 `scripts/engine.mjs` 从同次编译的 OhMyAgent `internal/provider/models.json` 提取到 `packages/protocol/src/engine-models.json`，并记录源码版本；同一份表也带上下文、输出上限与图片输入，经 `@monkeyai/protocol/model-capabilities` 供新增模型时预填。
历史选择按账号、模型资源 ID 保存在本机 `prefs.json.model_thinking`，由 `_monkeyai/preferences/model-thinking/set` 更新；它只用于下次选择模型的初始值，不修改其它会话。新建、恢复、切换模型及配置刷新都携带该会话自己的 `model_config.thinking`。已有活动会话修改深度通过引擎原生 `session/setThinking`，成功后更新记录和选择记忆；失败保留原值。执行中的会话暂时禁止修改模型与深度，后续输入等待配置操作结束。设置页只管理模型资源。

Composer 显示执行中、等待授权、等待回答和应用设置的状态。权限按钮在“部分信任”和“完全信任”之间点击切换，分别使用引擎的 `auto` 与 `bypassPermissions`；部分信任自动执行常规操作，受保护操作需确认，完全信任跳过常规授权确认。已有其它引擎模式仍如实展示，仅在用户点击时切换。

## 本地文件与写入方

账号 `prefs.json` 使用 `default_model_id`、`default_image_model_id`、`default_video_model_id` 分别记忆三类模型。
对话模型记住最近成功创建会话或切换时的选择。
媒体新会话只提交显式选择，未指定的用途由 runtime 恢复账号默认值。
显式或默认媒体模型已移除、用途不符或未就绪时，回退同类首个就绪模型，没有可用项则留空。
创建成功后仅记住仍有效的显式媒体选择；读取、继承和自动回退不改写偏好。
只改一类媒体时，另一类偏好保持不变。
会话创建时将媒体选择复制到自己的 `meta.json`，后续默认值变化不覆盖已有会话。
清除会话某类媒体选择时，同步清除该类默认偏好。
文件位于执行设备，连接远程 runtime 时不会保存到控制端的浏览器存储。

云电脑未确认请求由控制端保存在 IndexedDB `monkeyai-environments/requests`。记录按服务器与用户隔离，保存请求键、动作和是否已尝试发送。创建参数包含名称、规格 ID／版本、可选镜像 ID 和宿主。其他操作保存环境 ID、代次及适用的更新目标版本。记录提交后才发送。设备页打开时只读取服务端。提交时优先复用相同参数的记录。若旧无镜像申请已尝试发送，升级表单会提供原键、原参数恢复入口，兼容更早的无规格记录。确定拒绝与未知结果的规则见[云电脑接入](CLOUD-COMPUTERS.md)。

2026-10-17 设备工作台调整：窗口不是存储隔离单位。执行数据仍由原设备 runtime 保存，控制端恢复记录包含 server/user/machine。Desktop 使用独立工作台页面复用既有设备分区；同窗口切换及页面弹出不清空或迁移 IndexedDB，未确认操作、上传引用和结果继续可恢复。关闭工作台回收页面，保留分区；删除账号数据仍按原规则清理。

外部浏览器控制另有 main 管理的 `profiles/<accountId>/browser/sessions/<sessionId>/operations.jsonl`、`artifacts/` 与 `uploads/`。操作通过真实工具调用 ID 与引擎历史关联，原有 `events.jsonl` 仍只保留原始引擎消息。控制状态和元素引用不持久化；删除墓碑防止迟到操作恢复已删记录。上传副本按会话和标签页归属；手动暂存句柄有效十五分钟，文件选中成功或结果未知时，副本保留到页面关闭或解除控制，不受句柄到期影响；确定失败的路径上传立即回收；未使用的手选副本到期回收，在途租约结束前保留；新进程清理没有有效授权的旧副本。截图 / 结构产物与上传副本分别受每账号 256 MiB 配额约束。浏览器自身 Cookie 和完成的下载文件由 Chrome / Edge 持有。设备级 `browser-host/registration*.json` 记录 native host 安装状态及 manifest 摘要，只清理本安装实例的注册；AppImage 的稳定 helper 也放在该目录。详见 [浏览器控制](BROWSER-CONTROL.md)。

`<userData>` 默认是系统的应用数据目录（Windows 为 `%APPDATA%\MonkeyAI`）。Windows 上可以在「设置 → 存储」改到其他位置：把现有数据迁移过去，或者不迁移、在新位置从一份新数据开始（原位置的数据原样保留）；选中已有 MonkeyAI 数据的文件夹时直接使用那份数据。macOS 和 Linux 的设置里没有这个入口，要换位置用 `MONKEYAI_USER_DATA`；位置记录的读取与迁移、恢复流程各平台通用，已有记录照常生效。
位置记录不放在任何数据目录里：Windows 是 `%LOCALAPPDATA%\MonkeyAI\data-location.json`（应用自己的文件夹，不随漫游配置文件到别的机器），其他平台是应用数据目录下的 `MonkeyAI.location.json`（那里的 `MonkeyAI` 目录就是默认数据目录，只能放在旁边）；开发版的名字是 `MonkeyAI Dev`。它由 main 写，记录当前数据目录、待执行的迁移、待删的旧数据（以及要迁到哪里之后才删）、失败迁移留下的待收拾目录和上次迁移结果；ready 前据它定下 userData。用户删掉旧数据文件夹不会带走它。位置不可用时，恢复界面用它旁边的临时 userData（Windows 是同一文件夹下的 `recovery\`，其他平台是 `MonkeyAI.recovery`）。
数据目录根下的 `.monkeyai-data.json` 是 main 写的目录标识，用来识别真正的数据目录。迁移时复制先进目标里的 `.migration/copy` 暂存目录，核对完才把顶层条目改名挪到根下；迁移窗口自己的 Chromium 数据在 `.migration/shell`，新位置正常启动后整个 `.migration` 删掉。迁移过程中目标里有 `.monkeyai-incomplete`，内容记着已经挪到根下的条目名，带着它的半截副本不会被当成数据目录，清理时也只删暂存目录和这些名字；复制成功时等位置记录切过去才删，回滚或收拾时最后删，没删干净时它还在。删除旧数据时旧目录里先写 `.monkeyai-deleting`，整个目录删完才没：删到一半的旧目录不会被当成数据切回去。
普通对话的工作目录跟着数据目录搬家：runtime 读取会话 `meta.json` 时把旧的 `workspaces/chat-*` 换到当前 profile 下，每次搬家在 `relocations` 里记一条旧路径和它作为工作目录期间的事件序号区间。落在某个区间里的历史按那个旧路径换算，历史里的文件仍能打开；搬家后模型照旧路径写到旧位置的文件如实记成旧路径。页面传来的路径不换算。迁移流程见 [数据存储位置](DATA-LOCATION-PLAN.md)。

```text
<userData>/
  .monkeyai-data.json                   main：数据目录标识（dataId）；位置记录里的 dataId 与它一致才使用这个目录
  accounts.json                         main：账号索引、当前账号、上次服务器
  prefs.json                            main：主题、语言、面板状态、改过的快捷键、更新偏好
  logs/data-migration.log               main：迁移结果；成功写在新位置，失败写在原位置
  profiles/<accountId>/
    auth.json                           main：登录态、数据密钥的密文、新账号目录的设备 ID
    credentials.enc.json                runtime：OAuth token 与网关调用密钥，用数据密钥加密
    device.enc.json                     runtime：按服务端能力创建，设备执行种子、身份、登记版本、远程开关与待同步撤销；数据密钥加密
    device.lock                         runtime：设备身份文件读改写的短事务锁；取锁失败时拒绝修改
    runtime.lock                        runtime：同一 profile 只有一个运行时在跑的锁（操作系统持有，进程没了即释放；内容是持有者 PID）
    credentials.lock                    runtime：serve、login、logout 改写凭据文件前拿的短事务锁（同样由操作系统持有，内容为空）
    prefs.json                          runtime：模型/目录偏好、新会话资源默认值、模型请求日志开关 requestLogging
    drafts.json                         runtime：各输入框未发送的文字与附件（按需创建）
    projects.json                       runtime：本机项目
    workspaces/chat-<UUID>/             runtime：普通对话的工作区及产物
    controller/upload-sources/<UUID>/  main：仅远程窗口选择的附件快照，绑定账号及目标设备
      source.json                       原名、大小、SHA-256、目标和创建时间；草稿只保存该 UUID 的引用
      content.<扩展名>                 用户选择时的字节，消息受理或移除附件后回收
    runtime/sessions/<id>/
      meta.json                         会话摘要、资源选择与投影检查点
      events.jsonl                      原始引擎会话消息
      replay.jsonl                      可重建的 UI 历史
      deliveries.json                   runtime：独立交付事实、参数摘要、逐项结果与展示回执；不是文件版本副本
      queue.json                        待发送内容、暂停状态及在途提交标记（按需创建）
    runtime/operations/<账号哈希>/<operationId>.json
                                        runtime：持久操作类型、设备目标、参数摘要、会话映射、状态与原结果
    runtime/interactions/<sessionId>/<interactionVersion>.json
                                        runtime：交互标识、首个答案及引擎确认状态，交互版本为 UUID
    runtime/uploads/<uploadId>/
      slot.json                         runtime：设备、会话、大小、摘要、已持久偏移与 24 小时期限
      content.part                      runtime：已收到的上传块；恢复时只保留已确认偏移之前的字节
    runtime/reporting/<id>/              账号隔离的会话统计；独立于聊天目录
      state.json                        元数据序号、生成与确认游标、进行中上下文及同步状态
      tool-discovery.json               工具身份保存失败时的恢复文件；按轮次及开始时间绑定
      sealed/<10位轮次序号>.json         已冻结的上下文、终态与日志区间；生成报告后回收
      turns/<10位轮次序号>.json          已固定的轮次报告；服务端确认后删除
      snapshots/<sha256>.json            资源快照；仍有轮次引用时保留
      events.jsonl                      仅临时 Agent 使用；固定报告后删除
    runtime/ohmyagent/                   账号资源与引擎运行数据
      logs/requests/                    引擎：开启后按会话追加发给模型的请求体，关闭后保留已有文件；开启时可从侧栏会话菜单定位并选中日志
      <类型>/.catalog.json              资源清单：ID、名称、归属、所有者、版本、相对路径
      skills/<归属>/<资源ID>/<版本>/     服务端技能包，直接传给 agent
      skills/user/local/<名称>/
        resource.json                   本机技能当前版本（包内文件按路径码点序的 SHA-256 摘要）
        <版本>/                         本机技能包，直接传给 agent；旧的按 localeCompare 算出的版本加载时迁移
      experts/<归属>/<资源ID>/<版本>/    可供 agent 加载的 expert.json、Prompt 与依赖
      experts/<归属>/<专家ID>/skills/<技能ID>/<包SHA>/  专家私有技能缓存
      experts/user/local.json           本机专家编辑定义
      experts/user/local/<ID>/<版本>/   本机专家的 agent 包
      connectors/user/local.enc.json    本机 MCP 配置，AES-256-GCM 加密
      rules/team/<规则UUID>.md          团队规则原文
      rules/user/<规则UUID>.md          个人规则原文
      rules/user/local/my-rules.md      本机规则原文
      rules/.monkeyai-managed.json      客户端管理的规则路径
      .resource-versions.json           资源版本登记，用于安全回收旧版本
      skills/.packages.json           独立技能包及命令元数据索引（不作为授权来源）
      experts/.skill-packages.json    专家私有技能包索引
      experts/.packages.json          专家与依赖包的引用记录
      .session-resource-versions.json 会话使用过的源版本引用，删除会话时释放
      images/<读取路径摘要>              专家头像与连接器图标缓存：只缓存带 ?v= 摘要的读取路径，按路径 SHA-256 命名，换了图路径就变；先写临时文件再改名；最多 256 个，超出按修改时间回收
      …                                引擎自行管理的历史、权限与运行快照
```

类型统一为 `models / rules / skills / experts / connectors`，归属统一为 `team / user / shared`，对应界面的“团队／我的／共享”。模型、规则、技能、专家和连接器使用同一套 `scope`、`origin`、`user` 元信息：服务端归属由 `ownership_type` 与当前账号判断，本机资源属于“我的”并标记 `origin=local`。`shared_users` 是我分享给的用户，不改变资源归属。个人规则目前不支持共享，因此规则目录只有团队与个人。

`ResourceLibrary` 直接引用这些技能和专家版本，不再建立 `packages/` 或单独的 `execution/` 目录。每种资源的 `.catalog.json` 仅用于检查本机保存了什么，不包含正文、模型密钥、MCP headers/env 或授权配置，也不作为离线授权来源；冷启动仍必须从服务端刷新。版本目录是资源自身，当前版本指针和仍在使用的版本可并存，完成异步准备后才回收失去引用的旧版本。专家要求依赖文件位于自己的包内，这是当前 agent 包格式的要求。

当前锁定的 OhMyAgent 直接读取客户端包目录，并校验完整包摘要。运行时把会话接收过的路径登记到 `.session-resource-versions.json`，关停和重启后仍保留；删除会话才释放持久引用。准备完成只释放短期应用租约，不能据此删除引擎可能仍固定使用的旧版本。

本机技能的 `resource.json`、专家编译索引、展示清单和资源账本均原子替换。写入失败记录错误，不更新“已保存”的内容指纹。会话引用保存失败时，新建会话不发布，恢复和热更新不下发资源；相同内容重试仍会尝试保存。

会话引用只在集合变化时序列化和保存。重复登记不遍历全部历史会话，也不写盘；没有释放准备期租约的资源通知不触发回收扫描。失败的新登记回滚内存集合，下次同配置仍会检测到变化并重试。

会话引用账本损坏或不可读时保留原文件并暂停资源包回收。有历史会话但账本丢失时，只有有效的空资源版本账本可证明没有包引用，允许初始化空会话账本；否则暂停回收。目录同步不能重建历史引用，不能把新会话的局部引用覆盖成完整账本。代价是旧版本暂不清理，需恢复可信账本后重启。技能下载缓存不承担历史引用职责；其 JSON 损坏、`null` 或部分解码失败时丢弃缓存条目，再按当前授权准备包。


`accountId` 使用服务端稳定的 `user.id`；同一用户重新登录时复用账号 ID 和 profile 目录。服务器 URL 保存为可更新的连接信息。
移除账号默认只把账号从索引摘掉并作废凭证：auth.json 保留数据密钥和设备 ID，并标记未登录，credentials.enc.json 删除，profile 里的会话、工作区、技能包等原地保留，同一用户重新登录后复用；确认框勾选“同时删除本机数据”（`accounts:remove` 的第二个参数）时才删掉整个 profile 目录，并清掉内嵌浏览器、预览及远程窗口分区的存储。删除整个目录后，同一用户下次登录会以新设备 ID 和新执行密钥登记；原设备的会话归属保持在服务端。保留旧账号目录时，accounts.json 的 retainedProfiles 记录用户 ID 与旧目录名的映射。完整删除成功后移除映射；删除中断时账号仍在列表，可重试删除。两种方式都和退出登录一样撤销 runtime 保管的凭据：它没在跑就由 `monkeyai-runtime logout` 代劳。

远程工作窗口使用 `persist:monkeyai-device-v2-<账号摘要>-<设备键摘要>` 分区。两段摘要分别保留 SHA-256 的前 128 位，以 32 个小写十六进制字符表示。账号摘要来自宿主 accountId；设备键包含 serverId、userId 和 machineId。Chromium 将数据写入 `sessionData/Partitions/`，默认位于 userData。目录名缩为 84 字符，给 Win7 的 IndexedDB 文件路径留出空间；自定义数据目录仍应避免过深路径。

旧格式为 `monkeyai-device-<64 字符账号摘要>-<64 字符设备键摘要>`。首次创建该目标的 Session 前，宿主在同一 Partitions 目录内整体重命名，保留 localStorage、IndexedDB 和未确认提交。新旧目录同时存在、非普通目录或重命名失败时明确报错，不覆盖、不删除记录，也不回退到空分区。窗口重开和跨窗口移动仍复用该目标的数据。

删除账号数据前先关闭远程工作台，再清空该账号的新旧格式分区，包含本次启动未打开的目录。清理失败会中止账号移除并保留重试入口。

远程窗口的 IndexedDB `monkeyai-operations` 保存控制端尚未消费的操作，键包含完整设备作用域和 operationId。内容包括参数、确认状态、简短结果及创建时的首次输入，不含连接票据。严格写事务完成后才发送；空间不足或记录损坏时拒绝降级成未记录的变更。界面消费确认后删除记录，重载后查询执行端。账号数据清理也清空该数据库。恢复首次输入只保存为目标会话草稿，已有草稿不会被直接替换。
设备级 `prefs.json.browserSitePermissions` 由 main 保存内置浏览器的网站权限选择。键为账号 ID、网站 origin 和权限类型组成的 JSON 数组，值为允许或拒绝。麦克风和摄像头分别保存；删除账号数据时清理对应键。设置页可经专用 IPC 重置当前登录账号的选择，重置使在途询问失效。renderer 不能直接改写该字段。

设备级 `prefs.json.updates` 保存自动下载开关、跳过的版本和提醒时间；由更新控制器写入，不随账号切换而改变。跳过仅匹配指定版本，稍后提醒延迟 24 小时，手动检查仍可重新下载。
偏好文件采用临时文件写入后 rename，解析失败不会被当成空配置覆盖。
账号切换或服务地址变更会串行停止旧 runtime 并启动新 runtime；UI 清除旧配置视图，失效请求不得回填到新连接。

操作记录由持有 profile 进程锁的 runtime 单写。当前普通创建先保存受理记录，再经 PrepareSession 分配会话 ID 并持久保存映射，随后创建引擎会话。写入使用 WriteDurable；受理或映射保存失败时不继续创建。记录不保存请求正文。控制连接取消只结束等待，任务使用 runtime 的独立 context；runtime 退出会取消任务。重启后未完成记录返回 outcome_unknown，同 ID 不自动执行。记录独立于会话目录保留，目前不自动清理。

远程规则、技能和专家保存复用该操作记录。控制端在 IndexedDB 保存正文参数，单个设备保留的资源操作记录合计最多 64 MiB；其它普通操作单条最多 2 MiB（设计命令使用下述独立预算），所有操作最多 64 条。连接器凭据不进入文本资源操作记录。runtime 仅保存参数摘要及 `{kind,resourceId,etag}` 小回执；确认丢失不自动重放，ETag 冲突保留失败。界面确认回执后移除控制端记录，后续配置读取失败不能恢复发送资格。

远程设计命令复用操作记录，方法为 `_monkeyai/capabilities/invoke`。控制端单命令正文最多 20 MiB，每设备待确认设计正文合计最多 64 MiB；runtime 只保存摘要、会话映射、原权限集合及最多 64 KiB 的回执。提供方不可用时，结果查询仍复核原权限。未知结果不自动重放。新版本机在设备身份就绪时也可使用该命令路径，旧本机继续使用 MCP。

画布 canvas.json 新增单调 revision，旧文档读取为 0；画布和恢复事务共用原子提交。设计上下文的风格/系统使用独立 revision。生成任务可记录 originOperationId，已有供应商任务 ID 仍是恢复依据。上传槽位绑定观察者并保存在内存，provider 重启后不能续传；失活导出暂存文件按十五分钟清理。

队列 add、sendNow 保存操作到 sessionId、clientMessageId 的映射；出队后仍保留去重依据。入队正文和附件引用仍由 queue.json 保存，操作结果只保留 action 与两个标识构成的简短回执。RPC 应答另读最新队列快照。add 的完成确认入队，模型执行进度仍从会话与当前队列读取；sendNow 的确认丢失保留 outcome_unknown。

交互记录在投递前保存 pending，首答写入 answerId、规范化回答和 answering 后才发送给引擎。引擎确认后记录 resolved；确认丢失保留 outcome_unknown，其他答案不能替换已受理答案。取消只撤销尚未受理的请求。远程回答另有以 answerId 为键的操作记录，供控制端恢复查询。本机旧式回复也经过同一持久仲裁。

删除操作记录保留在 runtime/operations，删除会话目录时不移除。单会话结果保存 sessionId 与 deleted，批量结果保存成功和失败清单。带操作标识的路径检查引擎删除结果，并在移除元数据前确认请求的默认工作区清理；非空工作区在未请求删除文件时保留。失败可能已经关闭会话或删除引擎数据，因此同 ID 不重新执行；新尝试需要新标识。

支持条件取消的引擎返回独立 executionId，runtime 将它投影到会话元信息与状态通知，轮次结束时清空。界面保存点击时的 executionId，取消回执包含 matched 与 stopped；旧标识不能取消新执行。引擎重新启动后，旧标识不再代表活动执行。当前锁定引擎尚未包含该能力，开发补丁见条件取消调查记录。
已有账号在同一地址重新登录时 runtime 不停：`monkeyai-runtime login` 写好凭据文件后 main 让它重读（`_monkeyai/auth/credentials`）；换了地址才先停掉它。地址改变后重新创建网关调用密钥，本机数据密钥保持不变。

OAuth token 与网关调用密钥由 runtime 保存在 credentials.enc.json，用该 profile 的数据密钥做 AES-256-GCM 加密；文件记着凭据属于哪台服务器、哪个用户，与当前账号不一致时不使用。登录由 runtime 的 `login` 子命令完成：main 只打开系统浏览器、在知道登录的是谁之后定下 profile 与数据密钥，token 不经 main 的手。旧版本 main 自己登录时暂存在 auth.json 里的 token 与网关密钥，升级后第一次拉起 runtime 时交接给它；runtime 在 ready 里确认已写进 credentials.enc.json 后才从 auth.json 去掉，没写进去就留到下次拉起再交。access token 由 runtime 在到期前 5 分钟内续期，refresh token 被拒时丢弃 token、提示重新登录。详见 [运行时架构](RUNTIME-ARCHITECTURE.md) 第 7 节。

二期授权模块在同一加密载荷中保存 `clientId`。旧文件缺少该字段时按 `monkeyai-desktop` 解释；独立凭据使用 `monkeyai-runtime`。独立设备授权另保存 `deviceGrant {serverId,machineId,grantId,scope}`，不保存兑换用的 device_code。刷新、密钥更新和退出保留实际 client 归属；身份层拒绝跨 client 采用、覆盖或删除。独立授权族更换时不继承旧网关密钥。AES-GCM 外层信封仍为版本 1。

独立安装使用显式 `--state-dir`：`installation.key` 是受限的文件密钥来源，保存 machine_id、数据密钥和安装执行种子；`accounts.json` 保存当前账号及目录映射。OAuth 位于 `auth/<server_id>/<user_id>/credentials.enc.json`，执行数据位于 `data/<server_id>/<user_id>/`。各账号的 device.enc.json 使用同一安装执行种子，但分别保存服务端归属、版本和开关。启动时核对种子与授权回执，不生成替代密钥。已有 Desktop profile 仍用原布局，不自动导入。权限、备份和命令见 [独立运行说明](STANDALONE-RUNTIME.md#5-存储与权限)。

凭据读取与写入都持有短事务锁；取锁失败停止事务，不退回无锁写入。设备授权返回 Session 后仍需调用方选择独立凭据目录和数据密钥，保存失败须撤销已拿到的新 token；这一步不等于执行服务已上线。

独立 Linux runtime 把随包设计代码释放到 `<state-dir>/design-cache/`。serve 在安装锁内复核文件清单，换版或内容损坏时从当前二进制重建。停机可取消校验与解压。新目录 `design-cache.next` 就绪后，serve 将旧目录改名为 `design-cache.old`，再移入新目录。两次改名之间中断时，下次启动先恢复旧目录。缓存不含账号凭据、画布或工作区文件。

Linux 系统安装使用 sudo 发起者或 --run-as 指定的已有用户，状态根为该用户私有的 `/var/lib/monkeyai-runtime`。HOME 仍为真实用户主目录，用户工具缓存沿用其配置。程序和释放的 OMA 位于 `/opt/monkeyai-runtime/versions/<version>-<摘要前12位>`，由管理员写入。`/etc/monkeyai-runtime/install.json` 记录固定的 serviceMode（systemd/manual）、运行用户名称、UID/GID、主目录、shell、绑定目标、活动版本、待切换版本及 restartAfterUpgrade 重启意图；安装器不创建或删除 Linux 用户。environment.json 提供显式运行环境，service.env 供 systemd 使用，两者不写入 OAuth。manual 的 run 在子进程整个生命周期持有 install.lock，关闭启动检查与维护之间的空窗。卸载默认保留身份、数据及恢复记录；purge 删除固定状态根和安装配置，保留 install.lock 与状态根旁的空文件 `monkeyai-runtime.maintenance.lock`。运行命令与删除过程共用后者，避免状态目录删除后出现另一把锁。用户主目录、用户缓存与外部工作区保留。

服务端声明 device_binding 后，runtime 在原目录创建 device.enc.json，保存 Ed25519 种子及 server/user/machine 归属。首次创建要求原凭据明确属于当前账号与服务器。密钥写入和登记确认使用持久原子替换；损坏、解密失败或身份不匹配时不覆盖原文件。只认证握手不启用远程访问。远程开关与待同步撤销一同保存，迟到 ready 不能越过本机状态代次；boot_id、活动连接和 restore_revoked 不落盘。设备文件保留到显式删除本机数据，不随凭据换发而更换。

设备身份只由 server_id、user_id、machine_id 确定。
设备文件的 server_url 保留旧格式兼容，不参与身份校验。
换地址不改写设备文件，密钥、版本与开关保持不变。
当前连接地址仍须匹配 OAuth 凭据；换地址后，各设备使用新地址登录。
runtime 复用发现与完整身份校验，再绑定、发布或撤销设备。
开启意图和待撤销记录驱动既有发现重试；身份或凭据不符时停止。
本地读取和关闭不依赖发现或 OAuth；仍校验密文、账号、机器与执行密钥。
用户手动关闭时保存关闭意图，原开关开启时同时记录待撤销。
Desktop 托管运行时退出登录会断开当前连接，保留开关与已有待撤销记录。
同一设备身份交接新凭据时沿用原开关和待撤销记录，保留开关代次。
已开启时用新凭据重验身份和发布权限。已关闭时恢复设备绑定，已有待撤销记录继续同步。
登录与唤醒分别恢复。两者均完成后才重新连接。
托管重登不携带 restore_revoked，服务端已撤销的访问仍须手动开启。
普通重启和网络恢复沿用已保存的关闭状态。

独立 CLI 的 `login --device-code` 是显式发布授权。原开关关闭且没有待撤销记录时，成功登录会开启开关并推进代次。仍有待撤销记录时，本次设备码登录失败并清理新凭据，开关保持关闭。独立 `serve` 启动本身只读取开关。

设备页的 `device_state_unavailable` 同时覆盖读取、解密、校验和写入失败，不能仅凭提示判定磁盘不可写。runtime 日志保留 `device.enc.json stage=...`：`decode_envelope` 表示外层 JSON 无效，`decrypt` 表示当前数据密钥无法验证密文，`decode_payload`、`seed`、`state_values` 表示解密后的结构或字段无效；`stat`、`read_file`、`lock`、`write` 保留系统错误。格式与解密诊断不输出文件正文、密钥或 OAuth。后台启动、显式开关与重登均记录失败阶段。

排查时先确认当前数据目录，再备份对应 profile。重新登录保留 `auth.json` 的数据密钥与 `device.enc.json`，因此不能修复已损坏或无法解密的设备文件。不要单独删除这两个文件来重试：服务端已登记原公钥时，另一把执行密钥会触发登记冲突。优先恢复同一 profile 的有效备份；如果可以放弃该账号的本机数据，可在移除账号时勾选“同时删除本机数据”，再登录以新设备登记。已删除且尚未上报的记录无法通过新设备补传。

数据密钥由 main 生成并用 safeStorage 加密保存在 auth.json。
已有密钥原样复用。缺少 auth.json 或 dataKey 时，main 先检查当前和历史密文：`credentials.enc.json`、`device.enc.json`、`mcp.enc.json`、`gateway.enc.json` 和 `runtime/ohmyagent/connectors/user/local.enc.json`。任一文件存在，或无法确认文件是否存在时，拒绝生成替代密钥，也不向登录子进程交付落盘指令。显式登录提示保留应用数据并联系支持。全新或空账号目录生成新的设备 ID；已有 auth.json 或明文历史的旧目录沿用原设备 ID。
数据位置迁移清理覆盖所有 profile，包括已从账号索引移除的目录。auth.json 损坏、无法读取，密钥无法解封或解封后为空，或缺少密钥但仍有上述密文时，保留旧位置。递归删除账号中断后遗留的密文同样受此保护；重新登录不会将残留目录当成新账号换钥。
安全存储不可用时阻止登录和新密钥写入，不降级为 Base64 明文；Linux 只接受系统密钥库后端，拒绝 `basic_text` 和未知后端。使用前需启用并解锁系统钥匙串、GNOME Keyring 或 KWallet。后端保护范围见 [Electron safeStorage 文档](https://www.electronjs.org/docs/latest/api/safe-storage)。
读取旧凭据时，在安全存储可用且解密成功后原子迁移为新格式，保留原数据密钥；解锁或迁移失败时保留原文件，不生成替代密钥。安全存储暂不可用时仍可退出登录并清除本地 token。
退出登录时 runtime 先撤销网关调用密钥（还需要 access token），删掉 credentials.enc.json，再撤销 OAuth token；runtime 不在运行时 main 把数据密钥交给 `monkeyai-runtime logout` 替它撤销（access token 快到期先续一次，删网关密钥，撤销两个 token，最后删文件；撤销期间一次新登录写进来的凭据不删），并兜底删文件。
取消登录会关掉 login 子进程的 stdin：它中断回调等待与 token 交换，已拿到的 token 撤销；落盘指令写出之后只剩本机落盘，不再打断，凭据文件与账号索引不会对不上。
开发版在 Electron ready 前将应用名称和默认数据目录设为 `MonkeyAI Dev`，使用独立的 `MonkeyAI Dev Safe Storage` 钥匙串；正式版继续使用 `MonkeyAI` 和 `MonkeyAI Safe Storage`。开发版从独立的新目录启动，不迁移旧开发数据。`MONKEYAI_USER_DATA` 可指定独立的测试目录，优先于位置记录，此时设置页不能更改数据位置。
模型配置视图不会暴露网关密钥。
数据密钥用于凭据、设备执行身份与本机 MCP，经 stdin 的 init 行交给 runtime（`login` 的落盘指令与 `logout` 同样走 stdin），不进参数、不写进引擎子进程环境变量；已有密钥无法解密时不会自动覆盖它。

### WSL / AppImage 提示“系统安全存储不可用”

WSL 中的 AppImage 使用 Linux 密钥库，不会使用 Windows 的 DPAPI。WSLg 提供窗口显示，但不是完整的 Linux 桌面会话，不能据此假定 GNOME Keyring 已启动和解锁。Electron 在无法识别桌面环境时还可能选择 `basic_text`；MonkeyAI 会拒绝这种使用固定密码的存储方式。参见 [WSLg 的桌面限制](https://learn.microsoft.com/en-us/windows/wsl/tutorials/gui-apps)和 [Electron 后端选择规则](https://www.electronjs.org/docs/latest/api/safe-storage)。

MonkeyAI 启动时会为没有桌面会话的 WSL 默认选择 `gnome-libsecret`。显式的 `--password-store` 参数及已有 GNOME/KDE 等桌面会话保留原来的选择规则；此处理仍要求系统已安装并解锁密钥库。

AppImage 没有自定义 AppRun，启动时也不执行额外的 shell 脚本，所以后端判定放在主进程 ready 之前的 `configureSecureStorage` 里：那里补上的参数与手动传参等价，不需要为同一份安装再重启一次。Chromium 认得 GNOME、KDE/Plasma、Unity、LXDE、X-Cinnamon、Pantheon、Deepin 等桌面并自行选择后端，这些环境不干预。其它环境（Hyprland、sway、i3 等）它只按 `XDG_CURRENT_DESKTOP` 判断，认不出就落到 `basic_text`，此时才由 MonkeyAI 指定后端：只看本用户正在运行的密钥库进程（`kwalletd6/5` 或 `gnome-keyring-daemon`，进程名读 `/proc/<pid>/comm`，属主必须是自己），正在跑的是哪个就指定哪个，KWallet 优先；没有任何运行证据时不猜，避免把用户已有密钥库加密的数据密钥切到另一套库上。之后写 `.desktop` 时沿用本次实际生效的后端，从应用菜单启动同样不需要额外参数。

Linux 主窗口就绪后检查安全存储。
不可用时显示原生分页指引，说明组件、解锁和重启步骤。
用户可复制安装命令或完整步骤，也可直接退出应用。
选择「稍后」后，后台重连和数据密钥读写失败只返回错误。
用户再次发起登录且安全存储不可用时，指引才会重新显示。
凭据模块不触发恢复界面；登录入口负责发出故障通知。
托盘的「安全存储设置」也可再次打开指引。
安全存储正常时启动不弹窗，手动打开则显示已就绪。
macOS 与 Windows 不进入这套 Linux 指引。

指引按 `/etc/os-release` 的 `ID` 和 `ID_LIKE` 选择命令。
文件缺失时读取 `/usr/lib/os-release`。
目前预设 Debian/Ubuntu 的 apt、Fedora 的 dnf、Arch 的 pacman 命令。
未知发行版及检测到 OSTree 的系统只显示软件管理器指引。
安装命令仅供复制，MonkeyAI 不执行安装或提权。
包名依据 [Ubuntu](https://packages.ubuntu.com/noble/seahorse)、[Fedora](https://packages.fedoraproject.org/pkgs/gnome-keyring/gnome-keyring/) 与 [Arch](https://archlinux.org/packages/extra/x86_64/seahorse/) 的软件包信息。

可执行文件提供组件线索，Electron 后端用于保留钱包选择。
这些线索不表示密钥库已经解锁。
检测到已有组件时先提示检查解锁与服务状态。
缺少 Seahorse 等工具时提供补齐说明。
已有 KWallet 配置时，指引要求启用并解锁原钱包。
该路径不生成切换到 GNOME Keyring 的命令。
WSL 指引要求密钥库和应用从同一 D-Bus 会话启动。
指引先检查环境变量及用户运行目录中的总线 socket。
它通过 `dbus-send --bus=…` 只读查询 Secret Service 是否存在。
单次查询限时 1.5 秒，不使用可能自动启动总线的 `--session`。
优先复用已承载密钥库的总线；否则复用可达且没有旧密钥库控制 socket 的总线。
已有地址不可达、缺少查询工具或发现无法归属的控制 socket 时，要求用户回到原会话排查。
只有没有发现总线地址、用户总线 socket 和控制 socket 时，才提供新建会话步骤。
用户从组件安装页进入下一步时，指引重新检测环境。
AppImage 启动命令使用原安装文件路径，并对路径单独作 shell 引用。
Wayland 上的用户级 .desktop 入口只在确认 Chromium 自动选择拿不到密钥库时才把 --password-store 写进 Exec：本次启动已带可用后端就照抄；已自动选到密钥库后端则不加，避免把菜单启动固定在当前会话的选择上；落到 basic_text 或未知且机器上装有密钥库时显式指定 GNOME Keyring 或对应版本的 KWallet。入口缺少当前需要的参数会被当成需要更新，组件都没装时留给指引先安装。

Ubuntu / Debian WSL 可按以下步骤处理。先从托盘菜单**退出 MonkeyAI**，仅关闭窗口不会结束进程；否则新的启动参数只会唤起旧实例。

1. 在 WSL 终端安装缺少的依赖：

   ```bash
   sudo apt update
   sudo apt install gnome-keyring libsecret-1-0 dbus-x11
   ```

2. 优先复用原密钥库所在的 D-Bus 会话。已有 `DBUS_SESSION_BUS_ADDRESS` 时保留它；应用指引找到其他有效地址时，使用指引中的 `export` 命令。变量为空且系统提供用户总线时，可在 Bash 中执行：

   ```bash
   if [ -z "${DBUS_SESSION_BUS_ADDRESS:-}" ] && [ -S "/run/user/$(id -u)/bus" ]; then
     export DBUS_SESSION_BUS_ADDRESS="unix:path=/run/user/$(id -u)/bus"
   fi
   ```

   已有 Keyring 但无法连接时，回到启动它的原桌面或终端排查。只有确认没有已有会话和运行中的密钥库时，才执行 `dbus-run-session -- bash` 创建新会话。不要为一个仅被锁定的密钥库另建会话。

3. 在同一 Bash 中逐条执行，启动并解锁密钥库。提示时输入现有 `login` 密钥库的密码；首次使用会创建密钥库，请设置并记住非空密码。密码通过标准输入传递，不写进命令行或脚本：

   ```bash
   eval "$(gnome-keyring-daemon --start --components=secrets)"
   read -r -s -p 'Keyring password: ' monkeyai_keyring_password
   printf '\n'
   printf '%s' "$monkeyai_keyring_password" | gnome-keyring-daemon --unlock
   unset monkeyai_keyring_password
   ```

4. 仍在这个 Bash 中启动 AppImage，将路径替换为实际下载的文件。显式参数也适用于尚未包含 WSL 自动选择逻辑的旧版：

   ```bash
   ./MonkeyAI-26.1008.1-linux-x86_64.AppImage --password-store=gnome-libsecret
   ```

每次 WSL 会话重建后可能需要重新启动并解锁 Keyring，再从同一会话启动应用。已有 KWallet 配置的用户应解锁原钱包并使用对应的 `--password-store=kwallet5` 或 `kwallet6`，保持原来的密钥库。不要删除 `auth.json` 或密钥库来重试，已有数据密钥仍需原密钥库解密；`--password-store=basic` 无法通过 MonkeyAI 的安全检查。

`dbus-run-session` 让子 Shell 和应用共享会话总线，退出该 Shell 后总线结束；`gnome-keyring-daemon --unlock` 从标准输入读取密码并解锁或创建 `login` 密钥库。参数说明见 [D-Bus 手册](https://dbus.freedesktop.org/doc/dbus-run-session.1.html)和 [GNOME Keyring 手册](https://manpages.debian.org/stable/gnome-keyring/gnome-keyring-daemon.1.en.html)。

## 会话日志、恢复与长会话

项目通过 `_monkeyai/projects/list` 和 `_monkeyai/projects/create` 管理，按账号保存在本机。创建时选择现有文件夹和项目名称，目录规范化后禁止重复添加；名称可以相同，身份使用 UUID。侧栏可从项目创建任务，`session/new._meta.projectId` 关联项目，runtime 校验工作目录与项目一致。会话的 `projectId` 随摘要和历史返回，侧栏按该 ID 归类。侧栏项目的展开与收起通过 `_monkeyai/projects/update` 写回项目记录的 `expanded` 字段，随账号保存；没有记录过的项目只在包含当前页面时默认展开。项目名右边的排序入口同样写回这条记录的 `sort` 字段（`updated-desc`、`updated-asc`、`created-desc`、`created-asc`），每个项目各记各的，没记过按更新时间倒序；认不出来的值会被忽略，保留上一次的选择。创建任务时在 composer 左上角选择项目文件夹，已有会话的目录只在 header 展示。

项目和文件夹都是可选项。新建页默认“普通对话”，以空 `cwd` 发起 `session/new`；runtime 为该会话创建独立的 `workspaces/chat-<UUID>` 目录（和项目 ID 一样用 `randomUUID()`，不再是 mkdtemp 的 6 位随机尾巴），将实际 `cwd` 和 `isDefaultWorkspace=true` 返回并存入会话元信息。普通对话不创建项目、不沿用上次项目目录，恢复时继续使用原工作区。删除会话默认保留这个工作区和其中的产物（仍是空目录的顺手移除，没产生过文件的对话不留空壳）；确认框里勾选“同时删除工作区”（单删是 `session/delete` 的 `_meta.deleteWorkspace`，批删是 `_monkeyai/sessions/delete` 的 `deleteWorkspace`，省略按保留）时才一起删，且只删 `workspaces/chat-*` 下、没有别的会话共用的目录，项目和文件夹会话的目录不动；移除账号并勾选删除本机数据时随该账号的 profile 一起删除。

本机窗口中的附件可通过桌面文件对话框选择，或直接拖入 composer；拖放由 preload 的 `webUtils.getPathForFile` 提取本地路径，与文件选择共用主进程校验，返回名称、`file:` URI 和大小。只检查普通文件，不读取正文或限制格式、大小；重复附件按 URI 去重，拖放保留当前草稿且不会自动发送。本机队列提交使用附件 URI，兼容的 `session/prompt` 入口仍接受 `resource_link`；runtime 流式复制到会话工作区的 `.monkeyai/uploads/attachment-*/`，以 `[图片] 路径` / `[文件] 路径` 交给引擎，避免 `mentions` 的文本展开与 100 KB 内联上限。文件内容不经过前端 IPC。输入框 `@` 引用的工作区文件与附件不同：它只是正文里的 `@相对路径` 文本，不复制、不内联，由模型按需读取；候选由 `_monkeyai/workspace/search` 提供，见 [FILE-MENTIONS-PLAN.md](FILE-MENTIONS-PLAN.md)。

远程上传已接入 Desktop 分块发送与 runtime 接收。main 在 `controller/upload-sources/` 保存用户选择时的快照和摘要，返回 `monkeyai-upload-source:<UUID>` 引用；远程草稿的 file URI 不能用于读取控制端路径。快照按账号和执行目标隔离，最多 128 份、合计 512 MiB，30 天后在后续选择时清理。无本机路径的剪贴板图片沿用既有 IPC 暂存，远程文件在读取字节前限制为 64 MiB。

Web 的设备分区 IndexedDB `monkeyai-uploads` 保存上传标识、原生引用、摘要与确认状态；不含票据和文件正文。runtime 槽位保存在执行设备账号目录 `runtime/uploads/`，完成后原子发布到会话工作区 `.monkeyai/uploads/upload-<uploadId>/`。消息只提交完成的 uploadId，再生成独立 `attachment-*` 副本。消息确认受理后回收控制端快照和上传槽位；确认丢失时保留恢复依据。目标工作区里的消息副本继续遵循原队列与工作区生命周期。

执行端槽位默认 24 小时过期，每个 runtime 最多 128 个槽位，按文件大小的两倍计入 512 MiB 预留配额。账号删除且选择清除数据时，同时清除主进程快照目录与该账号各设备分区中的 IndexedDB 上传记录。

远程文件读取只在内存缓存短期链接，缓存键包含完整设备、会话、规范路径和用途；相对有效期从请求起点计算。用户保存文件时，main 保存当前窗口内的临时下载计划，renderer 只持计划标识。字节先写入所选目标旁的随机 `.part` 文件，完整接收后原子替换；失败或关闭窗口回收临时文件。链接到期重试复用计划，不再次询问保存位置。

远程 HTML 预览沿用账号分区，但 origin 键增加 server/user/machine，与会话和规范路径一起隔离。每个页面版本有独立资源前缀，页面正文保存在 main 内存，相对资源按需从执行设备读取，不映射到控制端文件系统。短期链接不写入 HTML；到期重签资源，不改变页面地址、存储来源或交互状态。关闭页面会撤回该版本的资源入口并取消在途读取。

Office 源字节缓存在控制端临时目录，索引包含账号、设备、会话、规范路径和指纹。本机指纹为大小及修改时间，远程指纹来自授权 HEAD 的弱 ETag。缓存命中也先验证当前远程授权；没有指纹则重新取副本。GET 和结束后的 HEAD 指纹变化时不提交缓存。缓存文件丢失视为未命中；清除账号数据同时删除该账号当前和延迟回收的源文件。

composer 也接收粘贴事件中的文件：Finder / Explorer 复制的文件仍只传本地路径；截图等没有源路径的剪贴板文件才由 preload 读取字节，经 IPC 交给主进程，保存到系统临时目录下本次进程独占的 `monkeyai-paste-*` 目录。文件以名称和内容的哈希去重，写完后才返回附件元数据；临时副本在桌面进程退出时清理，发送后的工作区副本继续保留。普通文字粘贴走原生输入行为，保留选区替换和撤销，不主动读取系统剪贴板。

每次发送使用独立目录，目录内带 `.gitignore`；失败或发送前取消会清理本次副本，已发送副本随工作区保留。路径不含空白，供引擎识别图片；附件行尾用制表符附加 JSON 文件名，保留原始名称（其中空白用 Unicode 转义）。原始 JSON-RPC 原样落日志，回放将路径行恢复成附件卡片，旧 `mentions` 历史继续兼容。修改原生文件选择、拖放或粘贴桥接逻辑后需要重启桌面进程，仅刷新渲染页面不会更新它。

每个会话由 runtime 单独写入一个目录：

桌面提交通过队列接口确认接收，附件在入队时复制一次并持久保存；后续自动发送和 steer 使用已保存的引用。取消当前轮只暂停已保存的队列，不回收这些附件。标准 ACP prompt 仍接受 `resource_link` 并按上述直接发送流程复制附件。

引用历史消息不是重新添加附件。草稿与队列保留来源和消息内的附件序号，不增加文件副本。新上传文件在首次暂存时流式计算 SHA-256，将指纹编码进持久附件路径；助手发送的工作区文件在首次发送事件中单独记指纹，历史回放不补算。检查时读取实际内容，不凭修改时间推断。无原始指纹或版本不符时，输入框要求选择本次使用当前版本或仅引用文字。前者只在该引用保存用户确认的摘要，后者不带该消息任何附件。入队和派发前再次核对；模型收到原路径和已核对的指纹。移除引用不清理原文件。

当前引擎仍按路径打开文件，派发后到工具读取之间的变更尚未受强制保护。后续需由引擎在读取时对本轮绑定的路径与摘要校验实际返回的字节，不匹配则不返回内容；不能用派发时的检查或提示词冒充读取时的保证。

- `meta.json` 是会话身份和选项的持久化文件，保存 ID、工作目录、标题及来源 `titleSource`、模型资源 ID、thinking/effort、模式、`session/new` 时点名给各能力的负载 `capabilities`（设计会话的画布身份等；旧版本的 `design` 字段读取时迁成 `capabilities.design`），以及派生的状态、时间、用量、计划和投影检查点；不保存消息正文或工具输出。会话列表读取这些摘要，并按下述规则核对旧活动时间。
- `queue.json` 保存待发送消息的顺序、正文、已复制的附件引用、暂停标志，以及结果待确认时的提交标记，由 `SessionStore` 原子替换写入。历史分页与会话列表不读取队列正文；队列通过 `_monkeyai/session/queue` 独立读取，变更复用 `session/state` 的队列载荷和视图序号。重启、关闭会话后保留并暂停队列；删除会话时随目录删除。文件损坏会报错，不当作空队列覆盖。
- `events.jsonl` 每行是 `{version, seq, at, direction, message, requestMethod?, queueMessageId?}`。`message` 保留引擎实际 JSON-RPC 消息的完整字段，包括 `jsonrpc/id/method/params/result/error` 和未知字段；日志信封添加本机顺序、时间、收发方向、响应对应的请求方法，以及可选的队列提交关联。`in` 表示引擎发给 runtime，`out` 表示 runtime 发给引擎。引擎自己的 `seq/timestamp/event_id/source` 原样保留在 message 中。
- 历史读取兼容直接保存原生事件的旧记录：`{type, session_id, timestamp, seq, data, ...}`，其中 `timestamp` 为非负整数毫秒。旧记录和新版信封可混存在同一日志，`seq` 仍须连续。重建、活动时间恢复与自动标题查询共用解码入口；原生载荷只在内存中转换成 `event/stream`，旧 `turn_done` 转为轮次结束。原始日志保持不变，新增事件继续写新版信封。已带新版字段的损坏记录不降级为旧格式；时间、身份及数据类型无效时仍报错。冻结样本 `packages/contract/vectors/native-history.json` 覆盖混合日志和版本 2 检查点恢复。
- 旧原生历史没有发送请求和回执，普通 `user_message` 直接确认新轮次。若上轮没有 `turn_done`，投影器先按中断收尾，保留已有正文与报错，再接受新输入；`data.source: steer` 仍属于本轮。解码器的原生标记只保存在内存中，当前格式的用户消息回声继续沿用请求判重。
- `replay.jsonl` 每行是一条完整 UI 消息及其工具数据，带来源事件区间 `from_seq/to_seq`。消息的 `parts` 按事件序号保留正文、思考、工具调用的交替顺序；仅合并相邻的同类文本块，工具结果按 `toolCallId` 更新原卡片，不改变位置。轮次结束或中断后追加落盘。它可以从事件日志重建，不用于拼装模型上下文。当前检查点版本为 12，回放版本为 11。v12 更新定时任务名称索引，v7 从原始事件补回助手发送的附件，保留 v6 的错误记录可选 `rawError`、v5 的 Goal 输入与 v4 的任务停止投影规则。原因码用于简短提示，原文用于详情与复制；读取旧会话时重建投影，不改写原始事件，replay 格式版本保持不变。固定样本 `packages/contract/vectors/error-history-v5.json` 验证旧检查点恢复。契约套件（`packages/contract`，`storage` 与 `projector` 场景）核对它们，并要求只有事件日志时重建出同样的历史。要改格式先加新的冻结 fixture，旧的继续要求能读。

`updatedAt` 表示最近的会话活动。`session/destroy` 请求及其回执只释放引擎资源，记录到原始日志但不刷新活动时间。列表和会话加载共用旧时间恢复规则：若 `updatedAt` 等于 meta 最后事件对应的销毁时间，倒读日志找到此前的活动；只有销毁记录的空会话回退到 `createdAt`。完整检查点通常只需读取末尾几条；未完成轮次从文件末尾跳过未换行记录，再按 `last_event_seq` 限定范围，不顺扫整轮。恢复时校验事件时间、非空方法名与连续序号，回退的创建时间也须有效。检查点不足时沿用原摘要；日志读取或校验失败时保留原时间并上报。列表只修正内存摘要，会话打开后写回 meta；原始日志、历史正文与用户排序偏好保持不变。

聊天界面把连续的思考和工具调用归入默认收起的“执行过程”，遇到正文就结束当前分组。展开后按原顺序列出步骤，每段思考和工具详情仍默认收起；流式更新保留用户的展开选择。授权请求、提问和正文直接展示。分组只作用于 UI，不改变原始事件或 replay 数据。

工具行按界面语言显示“执行命令、读取文件、查找文件”等动作，命令优先使用引擎提供的说明，项目内文件显示相对路径，悬停保留完整目标。详情按工具类型呈现命令与结果、带行号的文件内容、搜索列表、修改前后对照和子任务说明；授权确认复用这些详情。长输出先显示预览，可展开完整内容或复制。工具名保留在详情顶部，界面不提供原始参数的调试入口；无法识别的结果格式保留输出原文，展示适配不改写事件和历史。

计划显示在 composer 顶部：默认一行当前步骤与完成数量，点击展开紧凑列表，完成项不加删除线。每条 assistant 回复末尾显示该轮成功的文件改动，可展开文件列表，HTML 等可预览成果直接提供预览按钮。会话 header 的“工作区”入口依次提供文件变动、文件、终端和浏览器四个页签，默认打开文件变动，入口和文件选择按账号、会话在内存中分别保留。展开时聊天区与工作区按 40% / 60% 分配宽度，可拖动调整；收起后聊天区恢复全部宽度。

浏览器由 main 管理 WebContentsView：支持 HTTP(S) 网页和 localhost 服务，没有应用 preload / Node 权限，使用 `userData/Partitions/` 下独立的账号分区保存网站状态；删除账号时清理该分区。切换页签或收起右栏隐藏页面，保持浏览状态。终端由执行端 runtime 持有（见 [远程终端技术方案](REMOTE-TERMINAL-PLAN.md)），xterm.js 经 ACP 与独立 WebSocket 收发输入输出，main 不再管理终端进程。

“文件”通过 `_monkeyai/workspace/list` 分页浏览实际工作目录，`_monkeyai/workspace/read` 读取未修改过的文件也不受会话改动清单限制；路径限制在工作区内，不展开目录或文件符号链接。“文件变动”通过 `_monkeyai/workspace/changes` / `diff` 查看 Git 已暂存、未暂存、未跟踪及重命名变化，禁用外部 diff/textconv 和已配置的 clean/process 过滤器，不递归扫描子模块工作区，也不触发缺失对象的自动下载。过滤器配置检查失败时停止查看；Git LFS 等内容按原始文件比较，可能与使用过滤器的终端 Git 输出不同。没有 Git 仓库时展示会话记录。终端中产生的修改也会出现在 Git 工作区变动中。原有会话修改记录继续用于回看每轮的对应操作。

成功的 Write、Edit、NotebookEdit 和 apply_patch 由原始事件投影成 `SessionInfo.files`，只在 meta 中保存路径、操作类型、工具 ID 和所属消息 ID；每条 replay 消息另保存本轮的去重文件摘要。失败和未完成的调用不计入，后续失败不覆盖已有的成功改动。预览通过 `_monkeyai/session/files/preview` 获取当前文件内容与对应工具的修改记录，路径必须已被本会话成功修改；修改正文按需从 replay 读取，不进入 meta。预览上限为 2 MiB，拒绝最终路径的符号链接和非普通文件；图片、Markdown 和独立 HTML 可直接预览，依赖项目脚本的 HTML 入口引导查看源码或运行项目。桌面 HTML 使用无应用 preload 的 WebContentsView 和独立 `monkeyai-preview://` 来源；预览 CSP 允许内联脚本，禁止网络资源及页面导航，主界面 CSP 保持不变。HTML 内容仅在宿主内存暂存，关闭预览即关闭视图并撤销地址。Web Storage 按会话和文件隔离，持久存入专用的 `persist:monkeyai-preview-<accountId>` 分区，删除账号时清空该分区。文件清单来自这些明确的文件操作，不把命令执行推断成文件修改，也不等同于 Git 的完整 diff。

远程会话读取在响应副本中补充 `DeviceFileRef`，覆盖历史附件、文件变更、队列和消息通知。设备身份来自已验证访问上下文，路径在执行设备归一化。此引用不写回 meta、replay 或 queue，也不触发存储版本升级。本机读取继续返回原格式；远程界面缓存完整引用，展示时再申请临时读取凭据。

`drafts.json` 的附件可选保存 `fileRef`，兼容原有 name、uri、size 字段。复用旧消息时保存完整执行设备身份；URI 只作显示与草稿标识。读取草稿时按连接投影，响应转换不改磁盘字节。复用提交在执行端生成新的 `attachment-<批次>` 副本，原文件不归新消息的清理流程所有；消息去重后才打开来源文件。

记录点位于引擎适配器、ACP 转换之前。保留原始 `event/stream`、`turn/started`、`turn/stopped`、审批/提问和取消通知，以及实际发送的 `session/sendMessage`、`permission/respond`、`question/respond`、`cancel` 等会话请求及响应。子代理原始消息归入主会话日志，但不混入主会话展示。包含模型调用密钥和 MCP 凭据的 `session/create/session/switchModel` 配置请求不写入。

创建会话时直接写 meta 并创建空日志；改名、切换模型以及 runtime 异常退出只更新 meta 和派生投影，不伪造引擎消息。`_monkeyai/session/state` 仅用于向 UI 同步状态，不写入 events。标准 ACP `session/update`、`session/prompt` 响应和历史回读也不写回原始日志。队列变更同样不伪造引擎事件；实际提交的 `session/steer` 与它的回复进入原始日志，v9 投影保留 `source=steer` 用户消息的独立边界、接收/应用状态和应用时间，也保留后台通知触发回复的来源。已提交但未收到原生接收事件的 steer 仍在 queue.json 中，重启转为结果待确认并暂停。
OhMyAgent 自己保存执行历史，恢复执行仍调用引擎的 resume；这里的三文件负责客户端历史和展示状态。

投影沿用 v9，将日志信封中的可选 `queueMessageId` 保留在用户消息中，普通输入在出站记录时建立关联，steer 在原生接收事件时建立关联。旧日志没有此字段，照常读取，不触发历史重建。队列快照另用不落盘的 `submittingMessageId` 标明本次普通发送已记录的消息；准备阶段为空，重试建立新的消息关联。因此历史先于发送确认到达时只显示一个气泡，旧尝试也不会被标成“发送中”。

MonkeyAI 客户端在 `initialize.clientCapabilities._meta.messageSnapshots` 声明支持完整消息通知。运行时通过 `_monkeyai/session/message` 发送用户输入和 `session/load` 回放，通知包含完整消息、可选工具预览和快照的 `eventSeq`；客户端按消息 ID 和版本替换，正文和附件不做追加。未声明能力的 ACP 客户端继续接收标准分片。助手实时输出仍通过 `session/update` 传输，`_meta` 同时携带 `messageId/eventSeq/updateIndex`，同一事件拆出的多条更新按 `updateIndex` 区分。单连接通知按发送顺序投递，客户端为每条消息保存已应用位置，忽略重复或已被快照覆盖的更新；加载期间先显示并缓冲实时更新，历史落地后只重放快照之后尚未应用的变化。消息来源状态有独立版本，不会把同一事件中的正文提前标成已处理。任务结束时的历史刷新负责校验，执行中已经保证每条消息只展示一次。

例如同一轮的展示顺序是 `text → tool_call → text → tool_call → text`，不会将所有工具移到正文前面。实时流、分页历史和标准 `session/load` 都遍历这一顺序。排序依据是事件先后，不用可能相同或回拨的墙钟时间重新排序。

写入顺序为先追加原始消息、再更新投影、最后原子替换 meta。提交检查点前 fsync 事件与 replay；用户输入和交互决定在送往引擎前强制刷盘，流式期间最多每 300ms 刷盘一次。未完成轮次只在内存保存当前消息，检查点停在它之前；进程重启从检查点之后的原始消息恢复，保留部分输出并将轮次标为 `interrupted`，未闭合的工具标为失败。原始 `turn/stopped` 是正常轮次的结束依据；异常收口不往日志追加合成的 `state/turn/stopped`。突然断电仍可能丢失最近尚未 fsync 的流式片段。

首条输入只生成 `titleSource=prompt` 的临时标题（空白折叠后取前 60 个码点）。引擎的每次 `session_summary` 更新自动标题，标为 `agent`，并通过 ACP `session_info_update` 同步侧边栏和会话 header；摘要事件不会增加聊天消息。手动改名标为 `user`，之后的自动摘要不会覆盖它，重启或重建投影后也保留手动名称。读取历史快照时同时同步侧边栏摘要，快照读取期间到达的新标题按视图修订号重放。

replay 缺失、被截短或投影检查点无效时，从原始消息顺序重建展示投影。meta 的身份和配置不能从消息正文猜测，文件缺失或损坏时会报错并保留日志。崩溃留下的最后一条未换行记录会截去；完整行中的非法 JSON、无效事件元信息或不连续序号会报错，不会静默跳过。事件元信息校验与活动时间恢复共用，涵盖版本、时间、JSON-RPC 标识及非空方法名。replay 写入后、meta 提交前中断时，先截去未提交的投影尾部，再重做原始消息，避免重复展示。

同一会话的并发打开共享一次历史重建。重建期间，其他会话可以分页、创建和发送消息。列表和父子关系使用已保存的元数据。

原始日志重建遇到坏行时，runtime 会尝试恢复版本 10 或 11 已完成提交的检查点。坏行必须在提交偏移之前，回放版本须为 11。runtime 校验会话身份、全部回放记录、消息数、轮次区间和工具引用。坏行之前已经重建的消息须与旧回放一致。最后一轮须与原始事件边界匹配。提交点后的事件必须完整、连续，多写的回放字节须能从这些事件重现。需要重新换算工作目录的会话仍走原始日志重建。

校验通过后，runtime 将原始元数据备份为 `meta.before-recovery-<SHA256>.json`，原子写入版本 12 检查点。恢复保留手动任务名称，从成功的定时工具结果重新提取短标题，保留回放代号和分页游标。正常打开随后重放检查点以后的事件。被覆盖的原始事件仍留在日志内。旧客户端可在退出后运行 `monkeyai-session-recover --apply <会话目录>`，复用同一套校验和写入逻辑。

重建读到文件末尾时，runtime 和离线工具核对最后一个完整事件。若字节位置和事件序号都落后于已提交的检查点，两者均返回错误，并保留原始日志、回放和元数据。检查点之后尚未写完的尾行仍可在正常加载时截去。

跨平台核对旧回放时，runtime 比较文件改动和附件实际指向的路径。它识别 Windows 盘符、共享目录和分隔符。文件目标不一致时拒绝恢复。

证据不足时，runtime 保留现场并向该会话返回错误。完整坏行和已提交日志缺失的错误缓存在本次运行的内存中。文件身份、长度、修改时间或损坏位置的采样内容改变后，runtime 重新校验。文件读取的暂时错误可重试。

`_monkeyai/session/messages` 接受 `{sessionId, limit?, cursor?}`，返回 `{session, messages, toolCalls, eventSeq, hasMore, nextCursor}`。游标定位 replay 的 UTF-8 字节边界并包含文件代次，后续追加不会移动旧游标；重建后旧游标失效。倒读只读取本页所需记录，不扫描整个文件前缀。limit 为 2–200，默认 50；UI 每页 100 条，翻页替换当前页，可查看更早、较新和最新消息。页面的 `eventSeq` 是视图修订号（meta 中的 `view_seq`），包括原始消息和本机元信息更新；它用于衔接快照与实时通知，不等同于日志中的原始记录序号。

每页另有 8MiB 的软限制；单条超大消息或当前轮次仍完整返回，因此内存也取决于最大单条消息/当前轮次的大小。标准 `session/load` 最多回放最近 100 条，在响应 `_meta.history` 返回 `hasMore/nextCursor`，较早内容用上述分页扩展读取。只读回放不会再次追加事件。

删除会话会移除本地三文件目录：先对活动的 OhMyAgent 实例调用 `session/destroy` 释放资源，再在引擎声明 `sessionDelete` 能力时调用 `session/delete`，永久删除引擎自己的会话目录（transcript、会话技能、cron 任务和索引）。引擎不支持、未能启动或删除失败只记日志，本地数据照删；移除账号并勾选删除本机数据时随账号的引擎目录一起兜底清理。

## 目录缓存与资源文件

模型、规则、技能、专家、连接器分别请求 `/api/v1/models|rules|skills|experts|connectors`。
每个目录的正文和 ETag 一起保存在内存，冷启动重新拉完整目录。当前客户端不再请求旧的 `/api/v1/config`。
默认每五分钟刷新，也支持设置页手动刷新；资源目录故障不会阻止模型目录独立更新。

刷新只同步目录，304 不触发技能包或专家清单下载。用户点击技能详情、明确设置默认启用、实际创建/恢复选定会话或调用技能时，由 SkillPackages 合并相同版本的需求，最多并行下载 4 个包、解包 2 个包。下载流写临时文件，校验后原子发布，资源版本按归属、ID 和包摘要定位。
技能和专家目录都发布到内存后才允许清理资源版本；HTTP 响应先到但尚未发布不能算目录已就绪。专家未准备时保留上次登记的私有包，确认完整引用集合后才删除无引用版本。重启复用相同账号、归属、资源 ID 和摘要的包，目录尚未加载不能被当成“没有技能”。
专家可选性由服务端目录决定，选择后按需获取 manifest 和依赖；专家创建等待其必需资源就绪，普通对话不等待其他专家。专家私有技能按专家授权路径获取，缓存写入 `experts/<归属>/<专家ID>/skills/<技能ID>/<包SHA>/`；专家引用的独立可见技能若版本相同，继续复用顶层 `skills/` 缓存。旧的 `skills/<归属>/expert-<hash>/<包SHA>/` 缓存在下次使用专家时异步复制到新位置并更新索引，无需再次下载；旧文件交由引用回收机制清理，仍被会话引用的路径继续保留。依赖消失后只清理无引用的资源版本。专家的 MCP 工具范围按清单的允许、排除列表写入引擎，连接名称由完整 UUID 压缩生成，与会话配置一致。
执行资源统一经 `session/create.resource_config` 传入，不再生成旧专家 JSON 或通过全局目录扫描提供技能。专家包包含新版 `expert.json`、Prompt、专家专属规则和完整技能依赖，先写临时目录再整体发布。包内容变化产生新版本；引擎异步准备期间和当前专家使用中的源版本由 runtime 保留，准备完成后仍保留会话持久引用，只回收没有任何引用的登记版本。本机导入时生成资源包，不再复制出另一套执行文件；删除技能只先撤下当前版本指针，已被会话使用的版本按引用保留。

后台标为必选的规则自动用于普通和专家会话，关不掉；其余规则在设置页逐条设新会话默认（团队默认开、个人和收到的默认关），并能在“更多操作 → 规则”中按会话调整。专家引用的可见个人规则作为该角色的新会话默认选择，用户仍可关闭，设置页显式设过的默认优先于这项引用；这些规则不再固定写入专家包，避免绕过会话选择。仅由专家清单提供、未出现在可见规则目录中的专属规则继续属于专家。全局或项目 AGENTS.md 不自动加载。

本机规则直接保存到 `rules/user/local/my-rules.md`。服务端规则目录同步后，正文按条目写入账号引擎配置目录的 `rules/team/<规则UUID>.md` 和 `rules/user/<规则UUID>.md`，保留 Markdown 原文与 frontmatter。所有可见个人规则都会落盘，不以会话勾选状态决定文件是否存在。内容变化原子替换原文件，未变化时不重写；完整规则目录确认后，仅清理 `.monkeyai-managed.json` 登记的失效文件，保留手工添加的文件。初次目录未就绪时不清理之前的文件；删除会话不会删除共享规则库，不同账号各自隔离。

规则正文和受管索引都通过共享文件工具原子替换。索引的空清单是 `[]`，零字节文件属于损坏。损坏索引只失去旧文件的回收依据，不阻止当前规则正文重建；同步会记录诊断、保留未知文件并重建索引。真实文件读写错误仍报到运行日志；删除失败保留旧索引供下次重试。

本机规则由 `LocalConfig.SetMyRules` 独占保存和删除。规则同步只读取本机正文用于会话配置，不用编目快照回写，也不自动回收本机源文件。旧索引中的 `user/local/my-rules.md` 在刷新时移出索引，正文保留。

Desktop 使用 OhMyAgent `c9aa7a067806dd91a6a2f11c64f9a03dfbf49198` 的原生 `resource_config.rules`。创建、恢复和更新都显式传入规则数组，每项包含资源 ID、上述 Markdown 文件的绝对路径、正文 SHA-256 版本与 enabled；无规则时传 `[]`。必选规则在所有会话中启用，其余规则按各会话的选择计算（团队默认开、个人默认跟随专家），正文变化会产生新版本并更新活动会话。

引擎在接受配置前把启用的规则读入内存快照，每次模型请求从当前规则集合生成动态系统提示。规则不通过用户消息或附件注入，不再生成 JSON 上下文缓存，也不按会话复制 Markdown。开关或更新会影响下一次模型请求，包括同一轮工具调用后的继续请求；已发出的请求继续完成。

资源状态增加 `kind=rule`，前端展示加载失败，runtime 在发送新消息前校验所有已选规则的版本、摘要和可用性；缺失或未生效时阻止发送，刷新后可重试。规则采用显式文件选择，不扫描全局或项目 Rules；当前接口把启用文件的全文加入提示，不按 frontmatter 的 paths 字段进行条件触发。客户端只接入此新版协议，不保留旧规则注入或历史 mentions 读取分支。

设置页新建、导入和编辑的规则、技能保存到服务端，目录与编辑详情在客户端内存驻留，规则正文另同步到上述 Markdown 目录。技能 ZIP 通过 multipart 上传，本机限制为 20 MiB ZIP、50 MiB 展开内容，SKILL.md 最多 512 KiB；文件数等策略上限以服务端为准，服务端拒绝时运行时以 skill_package_rejected 原因码回报，不透传正文；编辑正文保留包内附属文件，替换 ZIP 保留已有分享。现有本机内容不做自动上传。

规则、技能、连接器与个人专家的管理详情返回 revision ETag；客户端在用户开始编辑时读取，PUT/DELETE 原样带入 `If-Match`，不会在冲突后自动改用新版本覆盖。写入失败保持原目录和草稿，成功后重新拉取资源并生成引擎配置。共享支持 model、skill、connector、expert 的追加和按用户撤销，规则不支持直接共享。服务器专家按资源 UUID 保存和共享，本机专家仍是本机文件；接收个人专家不自动获得依赖资源权限，接收连接器不复制所有者凭证。

服务器连接直接保存 URL 和认证配置，支持按用户保存多份命名凭证。认证凭据保存在服务器。客户端仅持有配置摘要、认证状态和 MCP gateway 地址；给引擎传入已认证且允许 invoke 的连接，使用账号的调用 API key，不使用 OAuth access token 或上游凭据。本机 MCP 作为单独的设备配置保留。保存、授权变化与密钥轮换向每个活动顶层会话发送完整资源配置，不等待当前任务结束；revision 递增，同一请求重试保持版本与内容不变。

新版会话 meta 保存 `expertId/resourceRevision/resourceIds` 和独立的 `resourcePreferences/resourcePreferencesRevision`。新建会话复制当时的默认值，之后通过 `_monkeyai/session/resources/set` 按字段修改；设置页的默认值变化不会覆盖已有会话，两个会话的技能、MCP 和内置工具选择互不影响。新增资源默认不加入已有会话，可在该会话中启用。恢复时使用保存的选择重新组合当前仍可用的资源与凭证，资源撤销和授权变化仍会生效。

新建前的技能/连接选择保存在页面草稿中，通过 `session/new._meta.resourceChanges` 合并到本会话的默认值，首次调用前完成配置。专家作为独立的 `expertId` 单选角色，不使用技能/工具启停标记。

资源配置 RPC 不进入对话日志；可用状态通过独立的 `session/resources/changed` 接收，以 `state_version` 合并，并用 list 补查。输入框底栏的“更多操作”菜单分别展开规则、技能、工具和专家子菜单，技能、连接器与专家均按团队、我的、共享分组；技能多选并标明专家自带内容，工具按连接展开。专家只在新对话中选择，已有对话不显示专家选项。开关只修改当前会话；保存成功不等于每个包或连接已可用。

引擎目录内仍包含会话记录，不能当作可随意删除的缓存。旧用户资源和历史不做自动转换或清除。

## 验证

`pnpm test:runtime-go` 跑 Go 内核的单元测试（并发读改写、身份与凭据文件、签名地址、方法表），`pnpm contract` 用假引擎跑协议与存储金样（会话日志与按游标分页、从事件日志重建投影、存储格式冻结），`pnpm contract:engine` 用真引擎跑工具、专家与附件场景。
`pnpm --filter @monkeyai/web test` 包含历史分页、实时通知与快照衔接、发送时的翻页竞争和账号切换后的失效响应测试。
资源目录、技能包与连接器的场景在契约套件的 `resources` 组里；桌面端的 `smoke:resources` 起真 Electron、Go 内核与真引擎，核对规则与本机技能、专家到会话的整条链路。托管 Go 内核通过宿主 stdin 的 init 接收数据密钥；独立服务使用受限 installation.key，Linux 运行用户完成授权与读取，见[独立运行方案](REMOTE-RUNTIME-PLAN.md#12-独立运行与原地接管)。

## 诊断

`设置 → 诊断` 集中展示后台服务、引擎、服务器和配置同步状态；刷新与复制信息位于顶部，重启操作紧邻引擎状态。版本、协议和数据目录收在默认折叠的“技术详情”中。
进入页面和点击刷新时重新读取应用与运行时状态。页面及复制内容不包含 HTTP 请求记录；运行时也不再缓存或通过 ACP 转发这类日志。
配置 HTTP 请求由 Go runtime 的 HTTP 客户端发出，页面 DevTools 的 Network 不包含它们。请求失败仍报告目标地址和状态码，省略凭据和正文；404 原样上报，不探测或回退到旧配置接口。

ACP 请求超时时，前端通过可选宿主接口写入 `logs/main.log`，标记为 `[acp-timeout]`。
记录包含可信窗口 ID、请求方法、会话 ID（若有）、本机或远程传输类型、等待上限 `timeoutMs` 和实际耗时 `elapsedMs`。
主进程校验并重建这些字段，不记录请求正文、地址或凭据；宿主缺失或日志失败不改变原有超时结果，也不重试请求。

桌面登录打开浏览器时，可在 `main.log` 搜索 `[auth]`。用 `attempt` 序号将同一主进程内的请求和结果配对。
`browser open requested` 记录协议和系统登记的默认应用。`handler="none"` 表示系统返回空名称，`"unknown"` 表示查询失败。
`browser open accepted` 表示系统调用已成功返回。宿主无法确认浏览器窗口是否出现。
`cannot open the browser` 保留系统返回的错误说明及可用错误码，省略授权 URL。用户仍可在登录页复制链接。
如果只有 `oauth login discovery` 重试且最终报 `oauth_discovery_failed`，该次登录在生成链接前已结束。

### 调试 runtime 本身

runtime 是 Go 二进制（`apps/runtime`），由 main 以 `monkeyai-runtime serve` 拉起，登录后才会启动。它和引擎的 stderr 按行进 `logs/main.log`（`[runtime]`、`[engine]` 前缀区分来源），控制面请求失败时记目标地址与状态码，不记凭据。
`MONKEYAI_RUNTIME_BIN` 可以让 main 拉起别处编译的二进制（比如 `go build -race` 的产物），`MONKEYAI_OHMYAGENT_BIN` 指定引擎；这两个覆盖只在未打包的开发版生效，打包版不能让环境变量把拿到数据密钥的进程换掉。改了 Go 代码重新 `pnpm runtime:go` 后退出登录再登录（或重启应用）即可换上新的。`MONKEYAI_OAUTH_NO_BROWSER=1` 让 main 只把授权地址打进日志、不开浏览器，自动化测试登录时用。
`MONKEYAI_DEBUG_PORT` 是页面 Chromium 的调试端口，与 runtime 无关。

验证入口：`node --test apps/desktop/scripts/runtime-supervisor.test.mjs apps/desktop/scripts/runtime-cli.test.mjs` 用替身子进程覆盖拉起、ready、退避、停止与 login/logout 子命令的协议；
`pnpm --filter @monkeyai/desktop smoke:resources` 在真实 Electron 里拉起构建好的 Go runtime 与内置引擎。

账号身份测试：`node --test apps/desktop/scripts/accounts.test.mjs`，覆盖地址变化、旧 profile 复用、不同用户隔离、取消登录及 runtime 连接重建。

服务端资源公开归属统一为 `user: {id, name, email}`，客户端不读取旧归属字段或 Provider 模板接口。专家编辑数据使用 `connectors: [{connector_id, required, tool_allowlist, tool_denylist}]`；编译为引擎包时，以 Connector ID 映射 OhMyAgent 的内部依赖标识。

默认凭证存于执行 runtime 的账号目录 `<profileDir>/prefs.json`，字段为 `resources.connector_bindings`，仅保存连接器 ID 到凭证 ID 的映射。密钥仍归服务端；不同账号和不同执行设备分别保存，控制同一 runtime 的客户端共享该偏好。

新会话草稿确认凭证时，客户端立即调用 `_monkeyai/preferences/connector-credential/set`。runtime 校验当前本机目录后落盘，不请求上游工具列表。回执包含两个标识及配置修订，旧配置读取不得覆盖刚确认的绑定。写入成功才更新草稿；失败保留原选择并允许重试。创建失败、取消发送和重启均不撤销已确认的默认绑定。草稿所属页面持有保存任务，关闭菜单继续选择；切页或取消配置后，迟到回执只保留默认绑定，不启用新草稿。查看、测试和仅配置凭证不改默认绑定。切换默认凭证仅清除该连接器原有的默认工具开关，不改变默认启用开关或已有会话。已有会话明确切换凭证时沿用会话入口保存并记为默认，恢复旧会话不回写默认值。

每个会话在 `resourcePreferences.connector_bindings` 保存独立连接 ID 到凭证 ID 的映射。只有一份有效凭证时自动选定并持久化，多份时由用户选择；失效后不回退到另一份。切换凭证会清除该连接原先的工具开关，避免把另一认证上下文的选择带入。新建、恢复及资源更新通过 `/api/v1/resources/resolve` 确认连接、凭证和专家工具范围，使用返回的专属网关及全局调用 Key。新建、恢复和热更新时若被服务端以 404 拒绝（本地目录里的资源已在服务端删除或重建），运行时立即同步一次目录并按新目录重试一次，仍失败才报错。目录同步就绪后，已删除连接器、已删除凭证以及非独立授权（none/centralized）连接的旧绑定在解析时直接丢弃并从会话偏好移除（只记日志，不阻塞会话）；免授权和统一授权连接仍按原选择与专家依赖启用。凭证仅失效未删除时仍保留绑定，由服务端提示重新授权。服务端返回 `400/credential_binding_unsupported` 时，新建、恢复和热更新至多同步目录并重试一次，再按最新授权方式清理绑定；其他 400 不重试。服务端返回 `403/authorization_required` 时，新建、恢复和热更新至多同步目录并重试一次。新建重试固定本次请求的默认选择，仍按最新目录与专家约束校验；其他会话改过的默认凭证不替换本次选择。手动选择的凭证已被目录拒绝时，直接点名连接器并停止重试；已删除的手动选择不会自动换成另一份凭证。解析仍失败则按目录点名凭证已失效的连接器，提示重新授权或更换凭证；目录无法确认名字时只提示凭证失效。其他 403 提示资源权限问题并保留 HTTP 状态码，不推断为连接器授权失败，也不自动重试或要求重新登录。新建失败释放准备引用，保留默认资源选择。目录刷新支持取消本次等待，共享刷新独立完成。失败的连接从挂载配置移除，并阻止依赖它的新输入；历史仍可查看和重新配置。

服务端连接器没有显式默认开关时保持关闭，授权成功、可调用或记住凭证都不自动启用；专家必需依赖仍强制开启。已保存的会话选择不随默认值变化。

关闭全部 MCP 仍保留会话内有效的凭证选择；目录未就绪时不清理绑定。首次目录发布先检查就绪状态，再读取目录，避免把旧空目录当成完整目录。新建成功仅以实际解析使用的独立凭证初始化尚未保存的默认值；已保存的默认值不被迟到创建覆盖，未启用连接的历史绑定只保留在该会话。会话内切换专家也对目录过期、凭证失效及不支持绑定执行最多一次同步重试，并重新校验目标专家；成功切换将必需 MCP 的启用状态写入该会话。

解析结果中带 `connector_id` 的问题按会话选择过滤。未指定连接器的全局问题仍按服务端返回处理。阻塞诊断记录连接器 ID、问题码、会话选择范围及专家 ID，不记录凭证或响应正文。

目录工具集合与专家限制共同收窄引擎工具，空集合不会被解释为无限制。非秘密的目录摘要通过 `X-MonkeyAI-Resource-Version` 下发给 MCP 客户端，使同地址的凭证重新授权或工具 schema 更新触发重新连接和发现。摘要包括凭证元数据修订号与公开工具版本，不包含 Header/Token 原文。

凭证新增使用集合 POST；改名、替换 Header、撤销和重新授权使用具体凭证 ID。修改、撤销和重新授权携带打开编辑界面时读取的凭证 ETag。Header 不回填，改名不提交 Header；保存与测试分别执行，测试失败保留已保存凭证。OAuth 状态使用 succeeded/failed，成功后刷新目录。


## 技能库与按需准备

设置页使用 shadcn Tabs 按“团队／我的／他人分享”分类，默认团队，不设置“全部”入口或来源筛选。技能以 shadcn Table 单列展示信息，右侧列对齐默认启用开关，首批 30 条，触底追加 30 条。分类内支持搜索，仅团队有标签搜索、筛选及展示；标签弹层从 `/api/v1/skills/tags` 读取，运行时按账号缓存和校验 ETag，弹层触底自动追加展示。工具栏支持“仅看默认启用”；切换分类保留此选项、清空搜索和标签，分类或筛选变化重置批次与滚动位置。右侧开关只设置新对话是否默认启用该技能，已有对话保留自己的选择。默认启用项在所属分类中置顶，开关列标题为“新对话默认启用”；搜索仍以匹配程度优先。下载生命周期仅在内部维护，列表只对设为默认启用的技能当前版本失败提示“暂时无法使用”并提供重试。服务端归属与编辑权限仍按原字段校验。普通列表不下载技能包；点击详情优先读取本地，缺失时通过包队列只准备当前技能并读取 SKILL.md，并发预览合并下载。该过程不修改默认值或会话选择，也不依赖新增的服务端正文接口；自己的编辑仍使用 revision ETag 的 `/manifest`。

新发现的技能缺省关闭；账号显式默认值和会话内选择分别保存。已有会话的 true/false 原样迁移，写入 `skillSelectionVersion: 2`。无偏好但有 `resourceIds` 的会话按原记录迁移；两者都没有的历史会话只读浏览正常，执行前在技能菜单确认选择。

包进度通过 `_monkeyai/resources/skills/packages/changed` 增量通知，不触发整份配置重载。模型目录和调用密钥独立于技能目录就绪；各类资源在 `resourceSyncStatus` 单独报告错误。更多设计和部署依赖见 [技能库方案](SKILL-LIBRARY-ON-DEMAND-PLAN.md)。


### 会话统计的提交与恢复

Electron main 在新账号目录的 `auth.json.machineId` 保存 UUIDv4，与封装后的数据密钥一起原子写入。
旧目录缺少该字段时沿用 `prefs.json.machine_id`。普通退出、重登和切换账号均保留各自的设备 ID。
宿主通过 init 将机器标识与系统信息交给 runtime。

统计报告采用独立目录，不放进高频重写的 `meta.json`。
旧会话开始新轮次时，按当前策略补建上报状态。
采集从当时的日志游标开始，历史轮次不补传。
只打开历史或改名不触发登记；关闭或暂停上报时也不登记。
原上报目录仍有文件时，缺失或损坏的状态不能按新会话重置编号，原文件保留供恢复。
`state.json.session` 保存待上传的标题及来源；改名生成新 `state_seq`。
标题按值复制；本机投影变化不能改写已排队版本的内容。
旧快照缺少标题时继续按原内容重试；恢复会话后另存新版本补齐标题。
`held` 保存会话快照被拒或归属冲突的原因，`turn_held` 保存轮次上传被拒的原因；设备证明完成后提前重试上次返回 `403 device_identity_required` 的请求，其余拒绝遵循对应的退避和归属规则。`build_error` 保存本地构建或恢复故障。
三个错误字段不进入 HTTP 对象；标题确认不清除轮次故障，报告生成成功不清除上传冲突。
读取旧状态时，把来源明确的报告错误迁到对应字段。
旧 `held=forbidden` 丢失了原始 403 原因，恢复时将 `acked_state` 置零，以原快照重新校验登记。
`not_host` 与 `session_owned_by_other` 仍停止整个会话；其他 HTTP 403 保留原因并自动退避重试。
本地状态格式仍为 2；错误迁移不改变会话快照、版本序号、轮次确认游标或已生成报告。
元数据确认不清空未生成报告的积压时间；游标推进后从下一份报告或 sealed 上下文读取起点。
`state.json` 的 `pending` 保存本轮模型、资源身份和原始日志偏移。
`pending.resource_revision` 固定开轮时的资源配置版本。
同版本或更新配置的资源发现，按快照对应的已生效服务映射核对归属。
服务归属与开轮时一致，才向 `pending.resources` 补充工具名；重复发现不重复写入。
普通会话和临时会话均保留稳定服务名与模型命名空间。
`state.json` 写入失败时保留待重试身份，并尝试保存 `tool-discovery.json`。
恢复文件绑定轮次序号与开始时间，只含可信工具身份；不含参数或输出。
后台自动重试，封存前也合并待保存身份；重启从恢复文件补齐。
状态与恢复文件都无法写入时，仅能依靠当前进程的内存重试。
合并成功或开轮被拒后回收恢复文件；旧轮次文件不能进入新轮次。
发现不改变开启快照或已固定终态。
普通会话从自己的 `events.jsonl` 恢复；临时会话从统计目录恢复。
本地 `cwd` 和身份映射用于恢复，不进入 HTTP 上报对象。

每轮收尾先保存终态和日志结束偏移，再写 sealed 文件，最后清除 pending。
本机生成器在后台读取 sealed 指定的固定区间，写报告后才推进 built_through。
生成器不持有会话锁；后续轮次可以开始，不能改变已封存的日志区间。
若报告已写而生成游标未提交，恢复时复用原文件，不能改写报告内容。
本机统计状态格式为 2，读取格式 1 时迁移生成游标；服务端 facts_version 仍为 1。
没有终态事件的未完成轮次恢复为 interrupted，usage 为空。
已固定的报告不因重启、资源改名或重试而重算。

统计提交复用 `store.WriteDurable`：临时文件同步后原子替换，支持的平台再同步父目录。
确认游标落盘成功后才回收报告；快照只在没有未确认轮次引用时回收。
服务端清除会话后保留本地终止标记，防止重建。
待传统计超过 50 MiB 或最老报告超过 7 天时告警，不自动丢弃。
删除普通会话前先生成尚未完成的报告，以免丢掉其原始日志；不会等待网络确认。
首次策略未知时的候选记录在确认关闭后清除；已知开启期间产生的积压仍保留。
已登记会话在重启后的首次策略返回前，也暂存新轮次。
`policy_pending.from` 固定待确认轮次的起点；旧积压继续生成，新轮次仅封存。
确认开启后清除边界，再生成新轮次；确认关闭时先保存 `policy_pending.discard`，再清理这些轮次并回退未确认的本机编号。
丢弃决定写盘失败时保留在内存，后续开启先重试保存；保存成功前不清理封存文件。
清理失败保留决定，重启后继续；后续开启不能重新上传已决定丢弃的轮次。
普通会话存在待确认轮次时，删除返回 `reporting_policy_pending`，避免丢失生成报告所需的日志。
删除整个账号数据会删除该目录。

设计上传复用既有槽位与 controller/upload-sources 目录。purpose 缺省仍按聊天预算；design-import 为 30 MiB，design-export 为 16 GiB。B 设计槽位按两倍大小预留共 32 GiB，A 设计来源总计 32 GiB；聊天 512 MiB 额度独立保留。未完成 Blob 暂存最多八个，空闲十五分钟清理；完成的来源沿原恢复周期保存。
