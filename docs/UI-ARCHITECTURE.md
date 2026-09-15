# MonkeyAI 桌面端页面架构

> 配合 ARCHITECTURE.md 阅读。那份定的是运行时与壳的边界；这份定的是 renderer 里的页面、布局、状态与技术栈。
> 不变量 3 在这里的含义：renderer 没有持久状态，会话数据是运行时给的投影，偏好经 IPC 由 main 落盘。
> 核心决定：**renderer 自己是 ACP client**，直连运行时；main 不在会话数据路径上。

## 1. 页面清单（信息架构）

```
主窗口（唯一常驻窗口）
├── 未登录 ── /login（默认入口）   选择服务器（官方 / 私有化地址）、勾选用户协议与隐私政策、切换语言，
│                                  然后由宿主发起系统浏览器 OAuth；登录态归宿主，前端只缓存结果做路由守卫
└── 工作台 AppShell（三栏，右栏可折叠）
    ├── 左栏 Sidebar                项目与会话列表（按时间分组、搜索）、新建、设置
    ├── 中栏 Main（路由出口）
    │   ├── /                      首页：选专家画像、选工作区目录、选模型，快捷任务模板，最近会话
    │   └── /sessions/:id          会话视图：消息流（连续区间、滚动拼接）、计划与待办、工具调用卡、审批卡、Composer、对话大纲
    └── 工作区 WorkspacePanel       文件变动 / 文件 / 终端 / 浏览器四个入口

叠加层
├── 设置弹窗 SettingsDialog       账号与团队 / 模型 / 技能 / 工具(MCP) / 规则 / 专家 /
│                                  外观(主题·语言·缩放) / 更新 / 诊断(运行状态·技术详情)
├── 审批 PermissionCard           内联在消息流里：允许一次 / 总是允许 / 拒绝（本会话 / 本工作区 / 永久的记忆范围是【目标】）
├── 更新弹窗 UpdateDialog          更新日志、下载、跳过此版本、稍后提醒、重启安装
├── 断线横幅 DisconnectedBanner    运行时断开：退避倒计时、手动重试、连续崩溃熔断提示
├── 路由错误页 RouteErrorPage      渲染异常兜底：回到首页 / 重新加载；每条助手消息另有自己的错误边界
└── 【目标】命令面板 CommandPalette（Cmd+K）

第二阶段
└── 托盘快捷面板（独立小窗）       最近会话 + 快速输入
```

导航是单窗口、路由驱动。会话链接、通知跳转及新会话入口使用显式同步导航，启动入口配合 `react-router/dom` 的 RouterProvider，避免导航过渡被流式外部 store 更新反复抢占；链接保留修饰键和中键行为。文件预览按账号和会话匹配；切换到其它会话不会带入前一个会话的文件。

设置通过当前页面的 `?settings=<分区>` 打开，工作台与会话保持挂载，输入草稿和滚动位置保留。切换分区替换当前历史记录，X、Esc 或遮罩关闭弹窗；编辑器等嵌套弹窗优先处理自己的 Esc。原来的 `/settings/:section?` 链接跳转到首页上的对应设置弹窗。

普通弹窗与确认弹窗每层都有独立遮罩，尺寸限制在视口内，长内容在内部滚动。标题允许长名称换行并给关闭按钮留位；包含表单控件的内部滚动区域需保留至少 4px 内边距，避免裁切 3px 的焦点边框。

模型、技能、工具和专家统一按「团队 / 我的 / 与我共享」排列，空分类也保留。规则不提供共享操作，只在目录中仍有已收到的共享规则时保留该分类用于只读查看。系统资源和内置专家归团队；当前用户拥有的资源归我的，共享给别人仍属于我的；他人共享给当前用户的资源归与我共享。操作名称使用「共享」。服务器目录的归属字段完整保留，旧目录缺少归属字段时按团队资源兼容。修改和删除只出现在支持编辑的自有资源上。

五个资源页共用 `ResourcePage`、`ResourceGroup`、`ResourceList` 和 `ResourceRow`：统一宽度、分组间距、图标、名称、摘要和状态标签，刷新位于页头，创建位于“我的”分组右侧。编辑、共享、删除及各资源专属操作统一收进 `ResourceActions` 菜单；编辑和删除复用 `ResourceDialog`，长表单只滚动内容，底部按钮固定，提交期间防止重复操作，失败保留输入。本机专家和本机 MCP 沿用相同组件。

团队与共享模型、技能的名称可打开只读详情。模型使用目录中的公开能力信息；技能通过 `_monkeyai/resources/skills/content` 按当前可见资源 ID 读取缓存包的 `SKILL.md`，不调用仅限所有者的编辑接口。资源名称自己截断长文本，外层标题允许焦点框完整显示；关闭详情后保留焦点返回。

“我的”模型、技能、服务器连接器和服务器专家共用共享弹窗，可按用户名或邮箱搜索用户，一次追加最多 100 位接收者，并单独撤销已有授权。运行时调用 `GET /api/v1/users` 和 `POST/DELETE /api/v1/resources/shares`，提交资源类型、UUID 和用户 ID；接收方仅可使用，不能编辑或转共享。共享读取与追加/撤销单独校验资源身份和所有权，不依赖编辑用的修订号 ETag；修改、删除资源仍使用原有版本锁。已有授权从资源详情读取，以授权 ID 为准，使用服务端 `shared_users` 补充姓名和邮箱；缺少用户摘要时仍可按 ID 撤销。共享连接器不会复制所有者凭证，接收者独立认证；共享专家不会自动授予其依赖资源的权限。

规则、技能和个人服务器专家的创建、修改、删除直接请求服务端。编辑器保留详情 ETag，修改和删除带 `If-Match`；412 冲突保留草稿，由用户决定重新加载。技能可新建 Markdown 指令、上传 ZIP 或技能文件夹，也可替换完整技能包。专家可关联模型、规则、技能及具体连接及其必需状态、工具范围；编辑仅提交修改过的依赖字段，保留原有工具过滤配置。本机专家仍单独标记并保留本机编辑入口，不能直接共享。工具页直接编辑服务器连接，连接详情管理命名凭证及各自的请求头/OAuth 认证、测试与工具目录；本机 MCP 单独收在折叠区。对话工具子菜单选择本会话使用的凭证，多份凭证明确单选，选择后保留菜单并更新对应工具；凭证管理仍留在设置页。集中认证的测试操作不向普通用户显示。

技能导入支持多选 ZIP、多个技能文件夹，以及包含技能直接子目录的父文件夹。所选目录根部有 `SKILL.md` 时按一个完整技能包导入，内部引用目录不拆分；重复选中的路径会去重。选择后打开导入弹窗，先在本地解析技能名称、描述和文件数，展示解析错误及个人同名技能，并允许取消勾选；确认后仅导入所选的明确路径，不重新展开父目录。进度和逐项结果保留在同一个弹窗内，单项失败不会阻止其余项。切换账号后关闭原账号预览并停止剩余导入，避免写到另一个账号。替换已有技能包仍要求选择一个 ZIP。

## 2. 布局与窗口 chrome

- 三栏用 `react-resizable-panels`，尺寸只在内存里（【目标】落到偏好，经 IPC 由 main 持久化）。左栏用 shadcn 的 Sidebar 组件，支持折叠成图标栏。
- 标题栏用系统原生的，不自绘。导航折叠后在会话 header 左侧显示展开按钮；工作区收起时在右侧显示“工作区”入口，展开后由右栏工具栏末尾的面板图标收起。右栏四个入口按内容宽度靠左排列，选中项使用浅灰底；“变更”的数量跟随当前会话或 Git 列表。窄面板优先保留当前入口文字，其余显示图标，全部保留可访问名称和提示。
- 消息流左侧固定留出一条 14px 宽的对话大纲导航轨，阅读列按去掉导航轨后的正文区宽度计算：整个会话每条用户消息一个圆点，超过 12 轮时均匀抽样（轮次来自 `_monkeyai/session/outline`，本地刚发出的消息追加在末尾），当前轮的圆点高亮并跟随滚动位置；悬停或键盘聚焦时在右侧弹出完整的大纲列表并定位到当前轮，每行带消息时间，当前轮加粗，底部有“回到最新”；点击圆点或条目滚到对应消息，不在已加载区间里的先从条目自带的游标（那一轮的起点）往后读一页作为新区间再滚。没有用户消息时只占位不显示。
- 计划和每轮文件改动摘要保留在对话主流程。右栏依次提供变更、文件、终端、浏览器，首次打开默认显示变更；每个账号、会话分别记住上次入口和文件选择。展开时聊天区占 40%、工作区占 60%，可拖动调整；收起后聊天区恢复全部宽度。
- 浏览器通过 WebContentsView 加载网页和本地服务，不受网页的 iframe 嵌入限制。ResizeObserver 同步布局；浮层通过矩形相交及 DOM 命中测试判断遮挡，排除祖先弹窗和 Base UI 透明点击层。视图可见时最多每秒更新一张占位画面，解码成功后原子替换并保留；实际遮挡时尝试获取当前帧，最多等待 250ms 后使用最近成功画面，完全没有画面时显示临时提示。隐藏后停止采集，关闭所有重叠浮层后恢复同一页面；切换页面、刷新或卸载时清理缓存与回调。主页面整页重新加载后，主进程隐藏该窗口的浏览器视图并释放其预览视图，工作区再打开时重新显示，不留下新页面无法控制的原生视图。网站没有应用 preload 或 Node 权限，cookie 按账号分区。
- 桌面 HTML 文件预览使用 WebContentsView 和独立的 `monkeyai-preview://` 来源，内联脚本、Canvas 与 Web Storage 可运行。文件仍经 ACP 读取，宿主仅暂存已读取的 HTML 并分配可撤销地址，不提供文件系统或网络资源访问。预览无应用 preload 或 Node 权限，按账号使用专用存储分区，来源按会话和文件进一步隔离；刷新保留该文件的存储，删除账号清空其预览分区。与浏览器共用浮层重叠检测及画面占位，面板不可见时直接隐藏原生视图。主界面 CSP 保持不变。引用外部 JS/CSS 的项目入口仍通过项目服务预览。
- 终端使用 xterm.js + node-pty，在会话工作目录启动交互 shell。切换入口和关闭面板只断开显示，保留进程与有界输出；重连按序号衔接快照和实时数据，输出背压避免刷屏拖垮界面。账号切换、会话删除、窗口关闭或应用退出会释放对应原生资源。
- 快捷键集中在 `shared/hotkeys`：Cmd+N 新建、Cmd+, 设置、Cmd+Shift+B 切右栏；输入框 Enter 发送。【目标】Cmd+K 命令面板、Esc 取消当前轮。

## 3. 数据流与状态

### 3.1 renderer 直连运行时

```
                 MessageChannelMain
main ──────────────────────────────▶ renderer ── ACP client（官方 TS SDK）
  │   把一端 port 交给运行时、另一端交给 renderer          │
  │                                                     ▼
  └── 自己也开一条 ACP 连接 ──────────────────▶ 运行时（多客户端）
      只管宿主的事：托盘状态、系统通知、窗口不在时接住审批
```

- 运行时支持多客户端。会话更新发给打开过该会话的所有在线连接；审批请求（`session/request_permission`）发给该会话最近活跃的连接，没有在线客户端时在运行时排队，重连并打开会话后重新投递。【目标】图中 main 的那条 ACP 连接与系统通知兜底，现状 main 不是 ACP client。
- Web 版把 MessagePort 换成 WebSocket，ACP client 代码一行不改。这就是"传输层抽象"的全部：`AcpTransport = MessagePort | WebSocket`，没有自定义的会话 IPC。
- main 与 renderer 之间只剩宿主 IPC（第 7 节）。

### 3.2 三类状态

| 状态 | 例子 | 工具 |
|---|---|---|
| 会话数据（投影） | 会话列表、当前会话的消息、工具调用、计划、审批、用量 | Zustand store，数据来自 ACP 方法与通知 |
| 控制面只读数据 | 账单、任务历史、个人资料 | 【目标】TanStack Query，直连控制面 HTTP；现状没有这类页面 |
| UI 偏好 | 主题、语言、导航展开状态 | Zustand，经宿主 IPC persist 到 main；文件预览选择仅驻留内存 |

会话列表不用 Query 轮询：`_monkeyai/session/list` 取一次，之后靠 `session.status` 通知维护。

### 3.3 历史由运行时物化，UI 只拼实时尾部

- 打开会话：`_monkeyai/session/messages`（按**消息**分页，不是按事件）返回已经折叠好的消息列表，工具调用带状态与截到 `TOOL_OUTPUT_PREVIEW_CHARS` 的输出头。游标是 replay.jsonl 的记录边界，可以往前也可以往后读一页；前端把页累积成一段连续区间，滚到顶部附近自动往前拼、滚到底部附近自动往后拼，最多保留八页，超出从另一端整页丢弃。区间到最新时实时增量直接进入，停在历史中间时只记“有新消息”，消息流底部浮出“回到最新”。一轮结束时用最新页刷新区间尾部，从第一条重合的消息处接上，用户不会感知分页。
- 实时：ACP `session/update` 的增量只作用于尾部那条正在生成的消息。renderer 的 reducer 是 `features/sessions/transcript.ts` 里的纯函数，负责 eventSeq 衔接与缓冲回放。
- 大字段：工具输出超过上限时投影里只有头部与 `outputTruncated` / `outputLength` 标记，卡片展开时经 `_monkeyai/session/tool_output` 取全文，不写回 store。
- 不存在"回放"：UI 永远不看原始事件，也就没有回放等价性这回事。

### 3.4 渲染性能

文本与思考增量在 sessions store 内按会话暂存，约每 33ms 发布一次；单会话积压达到 256 条时提前发布，后台窗口节流定时器时也有内存边界。原始通知仍逐条进入历史加载缓冲，保留 eventSeq 水位；快照应用前处理待显示文本，再只重放快照之后的通知。用户消息、工具、状态和交互先处理前面的文本，再立即生效。断线保留已收到文本，账号切换丢弃待发布数据。每条助手消息 memo 并只订阅自己的数据，Markdown 只重渲正在生成的那条；非当前会话的投影按 LRU 只保留少量，已淘汰视图的正文不触发 store 通知；停在旧历史时不反复重写“有新消息”标志。消息正文关掉了 markstream 的 `content-visibility: auto`：它按写死的占位尺寸估算离开视口的块，滚动高度会随视口位置抖动，连续区间的拼接锚定和跳转定位都做不准；区间本身有八页上限。【目标】消息流虚拟化，量到问题再做；不在传输层动手。

技能使用与可用范围配置分开：技能菜单中的勾选控制当前会话可以使用哪些技能；输入框开头的 `/` 补全以及菜单的“使用技能…”用于指定本次使用的技能。补全按名称和描述搜索，Enter/Tab 只插入命令，补充需求后再发送；路径和消息中间的斜杠不触发。菜单跳转保留已有草稿并把焦点交回输入框。运行中的会话从引擎 `skill/list` 取得实际可调用名称，新对话从包元数据取得命令名并应用草稿选择；内部技能与不可用技能不出现在补全中。入口、主菜单和子菜单共用模型选择器的按钮及菜单样式，不常驻显示保存说明。

## 4. 会话视图的组件分解

基础按钮与输入框统一复用 `@monkeyai/ui` 的 shadcn 组件。会话输入区使用 `InputGroup`、`InputGroupTextarea` 和 `InputGroupAddon` 组合，边框、圆角、禁用态和焦点提示由公共组件管理；业务 CSS 负责布局、截断和状态展示。侧栏快捷键直接使用 `Kbd` / `KbdGroup` 的默认样式。

Composer 底部工具栏保持单行，模型名称按剩余空间省略，发送按钮与上下文用量保留，停止位于上方状态行右端。窄栏先隐藏权限装饰图标和思考深度简写，更窄时权限入口仅显示图标；完整模式、模型名称和思考深度仍通过可访问名称、提示与模型菜单提供。

待发送列表位于输入框内部上沿，与输入框共用外边框，用一条弱分隔线区分。默认单行展示每条正文，悬停或键盘聚焦时出现编辑、删除图标，右侧保留低强调的立即发送图标；拖拽或聚焦后按 Alt + 上下键调整顺序。标题可折叠列表；有待发送消息且暂停时显示恢复按钮，空队列隐藏整个列表。停止后主输入框恢复发送含义：新消息等待取消收尾后独立开始一轮，旧队列保持暂停。运行中提交才表示加入待发送。编辑复用主输入框，暂存原稿与附件，保存更新原队列项，保存或取消后恢复原稿；失败、切换会话或原消息已发送时保留编辑内容。停止操作放在输入框上方状态行最右端，与输入框右边缘对齐，独立于草稿内容；右下角只负责发送消息或保存编辑。主输入框内 Esc 停止任务并保留草稿，编辑时优先取消编辑；提交只等待入队确认，不锁定整轮。

队列属于 runtime，切换会话或前端缓存淘汰不影响调度；每个顶层轮次正常结束后自动发送一条。停止先暂停队列，异常结束也暂停；恢复等待在途的取消完成。立即发送在运行中使用原生 steer，空闲时发送一轮，保持其它消息的暂停状态。steer 提交后保留等待接收的行，收到用户消息事件才移入聊天并定位；消息底部正常只显示“补充指令”，时间沿用原有消息时间；等待模型读取及本轮未应用仍显示对应提示。后台任务通知触发的继续回复在正文上方注明来源。完成提醒抑制自动续发的中间轮；历史刷新由结束通知驱动，迟到的提交响应不再修改轮次状态或清理审批/提问。会话状态更新在所有历史区间按序重放，队列使用同一视图序号独立合并。

开始编辑先由 runtime 确认占位，之后才将条目载入主输入框。该条显示“编辑中”，自动发送到队首时等待，后续消息不越过；保存成功后发送修改版，取消后沿用原版，失败则继续等待。编辑结束不改变队列暂停标志。切换会话保留编辑状态；编辑连接断开时暂停队列并释放断线占位，重连后重新确认后再允许保存。

会话正文与底部输入框共用阅读列：普通窗口以 48rem 为基础，较宽面板按可用宽度的 75% 扩展，最大 72rem。首页采用独立的任务输入宽度：默认 40rem（640px），标题、输入框与快捷操作居中聚拢；面板超过 80rem 后才逐步放大，最多 60rem（960px）。两种布局共用 `chat-column` 的留白和窄面板收缩规则，滚动条占位不改变会话正文与输入框的对齐。

会话能力属于低频配置：`ComposerMenu` 在输入框底栏提供一个“更多操作”文本下拉入口，主菜单收纳添加附件和 `ConversationCapabilities` 提供的规则、技能、工具分类，新对话额外显示专家分类，各自展开子菜单。支持悬停、点击和键盘进入，空间不足时调整展开方向并提供返回入口。选择数量只在面板内显示，描述默认单行省略并提供完整提示。点外部关闭整组菜单后可继续输入，Escape 或左方向键返回上一级。规则分为默认生效的团队规则和可多选的个人规则，团队项不提供关闭开关；个人选择用于下一次模型请求并随会话保存。技能用多选列表呈现名称和用途，专家自带技能独立标明；工具先展示内置工具组和服务连接，再按需展开操作；新对话的专家用单选列表呈现角色说明和自带技能。新建前的选择属于当前草稿，发送时提交；已有对话保存自己的规则、技能和工具选择，输入框不提供专家选择或更换入口。管理入口分别打开对应设置页。输入区默认两行并随文字增长，计划/运行状态位于输入框边框外；已完成计划收成一条低强调的可展开提示。

```
SessionView
├── SessionHeader        标题、项目 / 工作区、运行状态、工作区入口
├── Transcript           连续历史区间（两端哨兵自动拼接、锚定视口）+ use-stick-to-bottom，按消息分块渲染；离开最新时浮出“回到最新”
│   ├── UserMessage      文本 + 附件缩略
│   ├── AssistantMessage Markdown（markstream-react，流式安全）+ 代码块（stream-diffs，流结束后再高亮）+ 数学（KaTeX，懒加载）+ Mermaid（懒加载）
│   ├── ExecutionTrace   连续工具与思考默认折叠，工具详情按类型适配
│   ├── ReplyFiles       本轮成功改动摘要，展开文件列表，成果可直接预览
│   ├── PermissionCard   内联审批（与 PermissionSheet 同一数据源：投影里的 pendingAsks）
│   └── QuestionCard     引擎提问与回答
├── ConversationOutline  对话大纲导航轨：圆点标记轮次并跟随滚动，悬停弹出列表，点击跳转
├── Composer             TaskProgress 当前步骤、输入与附件、模型 / 思考、权限、发送与取消
└── WorkspacePanel       BrowserPane / TerminalPane / FilesPane / ChangesPane
```

Markdown 统一使用 `apps/web/src/shared/markdown` 的组件。

## 5. 技术栈落地

| 层 | 选型 | 备注 |
|---|---|---|
| 路由 | react-router 8（data router） | renderer 经自定义 `app://` 协议加载（`protocol.handle`，标准 scheme），标准 history 路由，与 Web 版同一套；不用 hash 路由 |
| 布局 | react-resizable-panels、shadcn Sidebar | |
| 组件 | shadcn（Base UI 底座）+ `@monkeyai/ui` | |
| 图标 | hugeicons | preset 决定 |
| 请求状态 | Zustand | 【目标】团队只读数据用 TanStack Query |
| 流式与偏好 | Zustand | |
| 表单 | shadcn Field 加手写状态 | 设置页；【目标】react-hook-form + zod |
| Markdown | markstream-react + stream-diffs（shiki）+ KaTeX + Mermaid | 后两者懒加载 |
| Diff | 自绘（`FileViewer`） | 【目标】@git-diff-view/react |
| 内置浏览器 | Electron WebContentsView | 原生页面、地址栏、前进后退、刷新、账号隔离 |
| 终端 | @xterm/xterm + node-pty | 真实 PTY，按会话保留，支持交互命令与本地服务 |
| 虚拟列表 | 无 | 【目标】@tanstack/react-virtual，消息流与会话列表 |
| 命令面板 | 无 | 【目标】cmdk |
| i18n | i18next + react-i18next | 命名空间都在 app 内；`@monkeyai/ui` 没有 i18n，公共组件的文案经 props 传入；语言列表与管理端对齐 |
| 主题 | shadcn token；ThemeProvider 支持 system / light / dark | 替换现在的 theme.ts 桩 |
| 测试 | Node.js test runner、JSDOM（store 与组件）、原生 Electron 冒烟脚本 | 使用临时目录、模拟账号和本地服务验证交互与隔离 |

## 6. 前端目录（apps/web）

前端是独立应用，不在 Electron 项目里。内部六层，依赖只能向下，features 之间不许互相 import，只有 services 允许做 I/O：

```
apps/web/src/
  app/          组合根：入口、路由、providers（Theme / I18n / Host）、AppShell；把各 feature 的回调接在一起
  pages/        路由级页面，薄，只组装 features
  widgets/      由多个 features 组合成的部件（需要跨切片时放这里，而不是让 features 互相 import）
  features/     业务切片：auth、projects、sessions、settings、updates、workspace
                每个切片内含自己的组件、store、hooks
  entities/     跨 feature 共享的领域状态与纯函数（账号、工具输出等），无 React 组件；可以经 services 做 I/O，不能依赖 features
  services/     与外界的适配层，前端唯一的 I/O 出口
    acp/        ACP client（官方 SDK）+ MessagePort 传输（【目标】WebSocket）
    host/       宿主能力：@monkeyai/host-bridge 的 HostApi，Electron 由 preload 注入，浏览器降级
  shared/       ui 二次封装、hooks、hotkeys、i18n、errors、utils；与 services 互为底层，可以经 services 做 I/O，但都不能依赖 features、pages、app
```

这些规则由 `scripts/check-layers.mjs` 在 CI 里检查（`pnpm check:layers`）；历史遗留的违规记录在 `scripts/layer-allowlist.json`，只能减少不能增加。

`packages/protocol` 放 ACP 扩展方法的类型、方法表与手写参数校验；`packages/host-bridge` 放 HostApi 接口；`packages/ui` 放组件与主题。

## 7. 两条协议面

**ACP（renderer ↔ 运行时）**，标准方法直接用，扩展方法统一 `_monkeyai/` 前缀：

| 方法 | 用途 |
|---|---|
| `session/new` `session/prompt` `session/cancel` `session/request_permission` | 标准 |
| `session/list` `session/delete`（标准）`_monkeyai/session/messages` | 会话索引与按记录边界游标向前或向后读的历史页 |
| `_monkeyai/session/outline` | 整个会话的用户轮次与定位游标，供对话大纲使用 |
| `_monkeyai/session/tool_output` | 工具输出全文 |
| `_monkeyai/config/get` `_monkeyai/resources/*` | 生效配置快照（模型、技能、专家、工具）与资源编辑 |
| 通知：`session/update`（标准）`_monkeyai/session/state` `_monkeyai/session/request_cancelled` `_monkeyai/config/changed` `_monkeyai/session/resources/changed` | 完整方法表见 `packages/protocol/src/methods.ts` |

**宿主能力（前端 ↔ main，经 `@monkeyai/host-bridge` 的 HostApi）**，只有宿主的事：

HostApi 的方法即通道，preload 实现，main 侧 `main/ipc.ts` 统一校验 sender 与参数：

| 类型 | 通道 |
|---|---|
| invoke | `app:info` `prefs:get` `prefs:set` `auth:*` `accounts:*` `dialog:*` `attachments:*` `acp:connect` |
| invoke | `workspace:*`（浏览器、HTML 预览、终端）`shell:openExternal` `shell:revealInFolder` `update:*` `session-notification:*` |
| event | `update:state` `session-notification:click` `acp:port` `acp:closed` |

会话相关的东西一个都不在这里。

## 8. 分期

1. **M1 骨架**：AppShell、路由、侧栏、主题与 i18n、设置页骨架、会话视图接一个**假运行时**（几十行的 ACP agent 脚本，按剧本吐 session/update）。页面和 store 不用等真运行时。
2. **M2 真实会话**：接 IPC 传输层、流式归约、工具卡、审批卡、Composer 完整能力。
3. **工作区**：浏览器、终端、文件树、Git 工作区变动与会话修改记录已接入；后续再扩展子代理可视化。
4. **M4 团队与运维**：设置页接配置快照与团队只读数据、更新提示、诊断页、托盘快捷面板。

假运行时是关键：它讲的是真 ACP，所以 M2 换成真运行时时 renderer 一行不改。
