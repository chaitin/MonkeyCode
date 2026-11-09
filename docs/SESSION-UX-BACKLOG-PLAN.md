# 会话与侧栏体验待办：技术方案

状态：方案。第 2 项（压缩上下文指令）、第 5 项（批量删除对话）、第 6 项（归档、置顶与项目排序）已实施；第 3 项（图片预览）已实施用户附件的三处（输入框、待发送队列、已发送消息）和回复里的 Markdown 图片，工具结果里的图片未做。第 1 项（侧栏黄点）已实施，中断改为灰色圆点与请求的黄色区分。第 4 项已按“子代理是会话”的方向实施（见该节末尾的实施说明）。日期 2026-09-16。

覆盖看板"进行中"列的六项：侧栏黄点不消失、压缩上下文指令、图片预览、后台命令与任务展示、批量删除对话、对话归档与置顶及项目排序。每项按"现状与根因 → 方案（协议 / 运行时 / 前端 / 宿主）→ 取舍 → 测试"组织，文件位置以当前 `main`（e55e5b1）为准。

三条贯穿所有任务的既有约束：

- 扩展方法只能在 `packages/protocol/src/methods.ts` 的 `MONKEYAI_METHODS` 表里登记；运行时源码禁止出现 `_monkeyai/` 字面量，且表里每个方法必须已注册并拒绝非法参数（`packages/runtime/src/server/methods.test.ts`）。
- 会话本机状态只改 `meta.json`，经 `SessionStore.setState` 写入并用 `_monkeyai/session/state` 广播，不伪造引擎事件。新增 meta 字段必须同时加进 `packages/runtime/src/store/sessions.ts` 的 `infoFrom()` 白名单，否则加载时被静默丢弃。
- renderer 没有持久状态；会话相关数据一律走 ACP，不经宿主 IPC。

---

## 1. 侧栏黄点进去还不会消失（已实施）

### 现状与根因

侧栏每条会话的圆点由 `apps/web/src/app/shell/AppSidebar.tsx:284` 计算：

```ts
sessionDisplayStatus(s.status, !!views[s.id]?.ask, !!views[s.id]?.question, attention[s.id])
```

`apps/web/src/features/sessions/session-status.ts` 把结果映射到颜色，黄色（`degraded` / amber-500）对应三种来源：

| 来源 | 数据 | 谁负责清除 |
|---|---|---|
| `awaitingApproval` | `views[id].ask` | 用户回答审批 |
| `awaitingInput` | `views[id].question` | 用户回答提问 |
| `interrupted` | `sessions[].status === 'interrupted'` | **没有任何清除路径** |

`interrupted` 是运行时持久化在 meta.json 里的会话状态（`packages/runtime/src/store/sessions.ts:709` 在恢复时把 `running` 改成 `interrupted`，用户点停止、引擎断线、应用重启都会产生）。它只会在会话再次运行时改变。而前端唯一的"已读"逻辑 `acknowledge()`（`apps/web/src/features/sessions/store.ts:315`）只清 `attention`（绿点/红点），不碰 `status`；路由进入 `/sessions/:id` 也不调用它，全靠 `SessionNotifications.tsx:105` 的焦点 effect。更糟的是 `open()` 会用历史页里的 `status` 再刷一遍 summary（`transcript.ts:305`），黄点被重新坐实。

次要问题：会话停在历史中间时，`TranscriptView.tsx:202` 用 `atLatest` 门控审批卡与提问卡，用户点进去看不到卡片，黄点也无处可消。

### 方案

把"已中断"从持久状态降级为一次性的"未读提醒"，与已完成/出错同一套机制。

**前端**

1. `attention.ts`：`SessionNotice.kind` 增加 `'interrupted'`。`trackStatus()` 在轮次结束且 `status === 'interrupted'` 时 `notify(id, 'interrupted')`，不再 `clear`。`onDisconnect`（`store.ts:207`）把 running 改成 interrupted 时同样走 `trackStatus`，让断线导致的中断也进入提醒。
2. `session-status.ts` 拆成两个函数：
   - `sessionDisplayStatus()` 保持现有语义，供会话页头部显示"已中断"文字。
   - 新增 `sessionBadgeStatus()` 供侧栏：`error` → 待审批/待回复 → running → `attention.kind` 为 `error` / `interrupted` / `success` → 否则 `null`。持久化的 `status === 'interrupted'` 本身不再产生圆点。
3. `SessionPage.tsx:58` 的进入 effect 里，在 `open(id)` 成功后显式 `acknowledge(id)`，不依赖窗口焦点。`SessionNotifications` 的焦点逻辑保留，用于"会话已打开、窗口在后台时完成"的场景。
4. `SessionNotifications.tsx`：`kind === 'interrupted'` 不弹 toast、不发系统通知，只留侧栏圆点。
5. `store.open()`：如果该会话 `views[id].ask` 或 `question` 非空且当前区间不在最新（`newerCursor !== null`），重置为最新页再进入，保证审批卡可见。

**运行时**：不改。

### 取舍

- 重启后 `interrupted` 会话不再显示黄点：与"已完成"绿点一致（内存态），用户没有丢失信息，会话页头部仍显示"已中断"。
- ~~不做"把已读写回 meta"的方案~~（已改）：跨端共享已读是产品要求，最终按会话 meta 的 `readAt` 实现——运行时持有事实、客户端只上报「看过」，不改变"客户端无持久状态"这条不变量。见 [ARCHITECTURE.md](ARCHITECTURE.md) 的「跨端已读」。

### 测试

- `apps/web/test/session-notifications.test.ts`：中断后侧栏为黄；打开会话后清除；`refresh()` 直接得到 `interrupted` 的会话不显示圆点；`interrupted` 不产生 toast。现有第 16 行对优先级的断言改为 `sessionBadgeStatus`。
- `apps/web/test/session-store.test.ts`：`acknowledge` 清除 `interrupted` 提醒；`open()` 对有待审批且停在历史中间的会话回到最新。
- `session-navigation.test.ts:39` 目前把 `SessionStatusBadge` mock 掉，补一条不 mock 的用例覆盖"点进去圆点消失"。

---

## 2. 支持压缩上下文指令（已实施）

### 现状

引擎已完整实现手动压缩，客户端一行没接：

- 引擎 RPC `session/compact`（`vendor/ohmyagent/internal/transport/stdio.go:2356`）：参数 `{session_id}`；会话运行中返回 `-32000 Session is busy`；执行 `ForceCompact`，期间标记 running 但**不发 `turn/started` / `turn/stopped`**；返回 `{context_used, context_window}`。上下文低于目标水位（60%）时发一条 `compaction` 事件 `{status:"skipped", kind:"manual", reason:"context_below_target"}` 并正常返回（`loop.go:1155`）。LLM 摘要失败回退本地截断（kind `local_fallback`）。
- 压缩完成发 `compaction` 事件（`kind, tokens_saved, before_tokens, after_tokens, …`）和 `usage` 事件（`context_used / context_window`）。
- 运行时 `engine-events.ts:161` 显式丢弃 `compaction`；`session-projector.ts` 无此分支；`usage` 已翻译成 `usage_update`，所以自动压缩今天只表现为环形图数字变小。
- 前端 `/` 补全只吃技能列表（`skill-commands.ts`、`ConversationComposer.tsx:117`），没有内置命令；`/compact` 会原样发给模型。引擎 stdio 模式也不解析斜杠命令。`ContextUsage`（`ConversationComposer.tsx:608`）是没有 onClick 的按钮。

### 方案

**协议**（`packages/protocol`）

- `methods.ts` 新增 `sessionCompact: request<{ sessionId }>('_monkeyai/session/compact', '手动压缩会话上下文', shape(session))`。返回 `{ context: { used, window }, skipped?: true, reason?: string, tokensSaved?: number }`。
- `sessions.ts` 的 `MessagePart` 新增 `{ type: 'compaction'; kind: string; skipped?: boolean; tokensSaved?: number; beforeTokens?: number; afterTokens?: number }`，作为消息流里的分隔条。不 bump `REPLAY_VERSION`，旧会话不需要重投影。

**运行时**（`packages/runtime`）

- `engines/types.ts` 的 `Engine` 增加 `compact(sessionId): Promise<{ contextUsed?: number; contextWindow?: number }>`；`engines/ohmyagent/engine.ts` 实现，能力门 `capabilities.includes('session/compact')`，超时用新的 `COMPACT_TIMEOUT_MS = 180_000`，超时后调 `cancel` 解除引擎的 busy 占位。调用传 `sessionId` 让请求记进会话日志，因此 `store/sessions.ts:132` 的 `CONVERSATION_REQUESTS` 加 `'session/compact'`。
- `server/session-manager.ts` 新增 `compact(id)`：包在 `configureSession()` 里（会话运行中或有未完成轮次时抛 `session_running`，与换模型一致），成功后 `writeState(s, { context })`。压缩期间不改 `status`（避免触发完成提醒），前端用请求在途标志展示。
- `server/engine-events.ts`：`compaction` 从丢弃改为产出一条 `session/update`，用 ACP 已有的 `compaction_update`（SDK 1.4 已定义，标注 experimental；我们同时控制两端）并把数字放进 `_meta`。`store/session-projector.ts` 加 `case 'compaction'` 追加 `compaction` part。自动压缩（kind `auto` / `context_overflow` / `micro`）走同一条路，用户从此能看到自动压缩发生过；`micro` 频繁且小，投影时跳过。
- `runtime.ts` 注册 handler，模板照 `sessionModelSet`。
- `test-helpers/fake-engine.ts` 补 `session/compact` handler（现在只宣告能力，调用返回 -32601）。

**前端**（`apps/web`）

- 内置命令：`SkillCommand` 增加 `kind?: 'builtin'`，`useSessionSkillCommands` 在会话页前置一条 `{ name: 'compact', description: t('session.compact.description'), kind: 'builtin' }`（新对话页不提供）。`ConversationComposer.submit()` 在文本恰为 `/compact` 时调用 `onCompact` 而不是 `onSubmit`；带附加文字的 `/compact xxx` 不识别，照常发送。
- `ContextUsage` 按钮加点击菜单："压缩上下文"，运行中禁用并提示"请先停止当前任务"。两个入口调用同一个 `useSessions().compact(id)`。
- store：`compact(id)` 经 `configure()` 发请求；在途时 `views[id].compacting = true`（内存态），Composer 状态行显示"正在压缩上下文…"并禁用发送；返回 `skipped` 时 toast "上下文未达到压缩阈值"。
- `transcript.ts` 处理 `compaction_update` → `compaction` part；`TranscriptView` 渲染为低强调分隔条："上下文已压缩，约节省 N tokens"（`local_fallback` 时提示"模型摘要失败，已本地截断"）。
- `services/acp/index.ts:89` 的 `requestTimeout` 把 `_monkeyai/session/compact` 加入 180s 名单。

### 取舍

- 不让运行时拦截 `/compact` 文本：前端拦截不会在历史里留下一条假用户消息，且能给出即时反馈。
- 不实现引擎的 `ForceCompactRange`（部分压缩）：stdio 未暴露，需要改引擎。
- 压缩期间不可取消（v1）：引擎支持 `cancel` 让 ForceCompact 返回，但运行时的取消路径与轮次状态耦合，留作后续。
- 待发送队列：压缩要求会话空闲；队列暂停时可压缩，队列正在派发时视为运行中被拒绝。

### 测试

- 运行时：`session-manager` 测试覆盖运行中拒绝、成功回写 context 并广播、`compaction` 事件投影为 part、`skipped` 透传；`methods.test.ts` 自动覆盖注册。
- 前端：`skill-commands` 内置命令匹配与排序；composer 提交 `/compact` 路由到 `onCompact`；`transcript.test.ts` 处理 `compaction_update`。

---

## 3. 用户发的图片和对话中的图片无法预览（附件部分已实施）

### 现状与断点

附件链路没有 base64，也没有 ACP image block：宿主只返回 `{name, uri: file://…, size}`（`apps/desktop/src/main/attachments.ts`），运行时发送时把文件复制到 `<cwd>/.monkeyai/uploads/attachment-xxxx/N-name.ext`（`packages/runtime/src/store/attachments.ts:53`），在消息尾部拼一行 `[图片] 相对路径`，投影时还原成 `{ type: 'file', name, uri }` part。文件真实存在，路径准确到达前端。

四个断点：

| 断点 | 位置 | 说明 |
|---|---|---|
| A 前端不渲染 | `TranscriptView.tsx:283` | `file` part 只画图标加文件名，无 `<img>`、无点击 |
| B CSP 与协议 | `apps/web/index.html:9` `img-src 'self' data:` | `file://` 与 `https://` 都被拦；`app://` 页面也不能直接加载 `file://` |
| C Markdown 图片 | `shared/markdown/Markdown.tsx:27` | 未注册 `image` 自定义组件；模型输出的本地路径无法解析，远程图片裂图 |
| D 工具结果图片 | 引擎 `loop.go:3528` | `tool_result` 事件只带 500 字符文本，图片根本不进事件流 |

可复用能力：`_monkeyai/workspace/read`（`store/workspace-files.ts:54`）对工作区内路径返回 `SessionFilePreview { kind: 'image', imageUrl: data URL }`，2MB 上限，符号链接与越界都拒绝；右栏文件面板已经靠它显示图片。`MermaidBlock.tsx` 有现成的 Dialog 加缩放/平移/键盘查看器与 `diagram.*` 文案。

### 方案

**运行时**

- `store/file-preview.ts`：图片单独上限 `MAX_IMAGE_PREVIEW_BYTES = 8MB`（手机截图常超 2MB），文本仍 2MB。
- `workspace/read` 不需要新方法。附件目录 `.monkeyai/uploads` 在 cwd 内，天然通过 `workspacePath` 校验。
- 允许读取本会话工具改动过的工作区外文件（`info.files`）：`_monkeyai/session/files/preview` 已经有这个授权模型，前端按来源选用。其他工作区外路径一律不读。

**前端**

- 新建 `entities/image-preview/`：`useWorkspaceImage(sessionId, path)` 按 `accountId:sessionId:path` 做 LRU 缓存（上限约 32 张或 64MB），不写入 sessions store，与工具输出全文同样的"按需读、不进 store"规则；只在元素进入视口时请求。
- 新建 `shared/ui/ImageLightbox`：从 `MermaidBlock` 抽出 Dialog 加 `DiagramViewer`，文案 `diagram.*` 泛化为 `viewer.*`；支持左右键切换同一条消息内的多张图，工具栏提供"在文件夹中显示"（`host.revealInFolder`）。
- `TranscriptView` 的 `file` part：按扩展名判断图片（与运行时 `IMAGE_TYPES` 同一份列表放到 protocol 导出），图片渲染为固定高度缩略图，加载中占位、失败回退成现有 chip；点击开 Lightbox。非图片 chip 点击 `revealInFolder`。
- Markdown：`Markdown.tsx` 注册 `image` 组件，通过 props 注入 `resolveImage(src)` 回调（`shared/markdown` 不能依赖 features，由 `AssistantMessage` 传入）：`data:` 直接显示；`http(s)` 不自动加载，显示占位与"在浏览器打开"（`shell:openExternal` 只放行 https）；其它视为路径，相对路径按会话 cwd 解析后走 `useWorkspaceImage`，越界或缺失显示路径文本。
- 工具卡：`Read` / `Write` 的输入路径是图片时在 `ToolDetails` 显示缩略图（同一 hook），覆盖"模型读了一张图"的场景。
- Composer 发送前的附件 chip 缩略图：需要新增 `attachments:thumbnail` IPC 由 main 读文件生成 data URL，属于宿主能力扩展，列为第二阶段。

**CSP**：不改。data URL 已放行；不放开 `https:`，避免模型输出里的远程图片在用户无感知时向外请求。

### 取舍

- 不新增 `app://` 图片路由：main 不在会话数据路径上，且要在 main 再实现一遍工作区边界校验。
- 断点 D 不在本次范围：引擎的 `tool_result` 事件不携带图片，MCP 截图类工具的结果要看到需要引擎改事件结构，单独立项。

### 测试

- 运行时 `workspace-files` 测试：`.monkeyai/uploads` 下图片可读；8MB 上限；越界拒绝不变。
- 前端：`file` part 对图片扩展名渲染缩略图并可打开 Lightbox；非图片保持 chip；Markdown `image` 对 data / http / 相对路径 / 越界四种 src 的分支；缓存淘汰。

---

## 4. 后台命令和任务的展示（已实施，方案有调整）

> 实施说明：最终没有采用下文的“任务面板迷你轨迹单独存 `tasks/<id>.jsonl`”方案，而是把子代理做成会话：子代理的事件以引擎给的子会话 id 记成独立会话（`SessionInfo.parent` / `agent`），过程记录、投影、历史分页和转录视图全部复用；父会话的 `tasks` 只记身份、状态和到子会话的链接，后台命令仍是父会话上的任务。前端三层：Agent 步骤内嵌迷你轨迹（读子会话视图）、右栏任务页签、子会话弹窗（不换页面）。`_monkeyai/session/task` 只用于后台命令的输出与停止，子代理经标准 `session/cancel` 停止。细节见 ARCHITECTURE.md“子代理与后台任务”和 UI-ARCHITECTURE.md。

### 现状

引擎有完整的后台任务模型，客户端几乎全部丢弃：

- 后台 Bash（`run_in_background`，`tools/process_task.go`）和后台 Agent（`tools/subagent.go`）启动时的 `tool_result` 内容是 `{"status":"running","task_id":…,"task_type":"process"|"agent"}`；完成、出错、停止、就绪匹配时发 `task_notification` 事件，带 `task_id / task_type / status / exit_code / pattern / output_file / description`；之后引擎以 `turn/started{source:"notification"}` 自己续跑一轮。
- 引擎 RPC：`task/list`、`task/get`（带实时输出 `result` 和 `exit_code`）、`task/cancel`、`subagent/list|cancel`、`session/quiescence`（`stdio.go:795`），能力位 `taskControl` / `subagentControl`。运行时 `Engine` 接口一个都没接。
- 子代理事件流（带 `parent_session_id`）在 `session-manager.ts:261` 与 `session-projector.ts:100` 两处整段丢弃。
- 运行时把 `task_notification` 压成一行中文思考文本（`engines/ohmyagent/task-notification.ts`），所有结构化字段丢失；前端唯一痕迹是工具卡标签"后台运行命令 / 后台委派任务"（`entities/tool-call/presentation.ts:71`）和消息顶部的"后台任务通知触发的继续执行"。
- 现有缺陷：后台启动的工具卡在 `tool_result` 到达时被标成 `completed`（`engine-events.ts:109`），进程还在跑却显示已完成；轮次结束后会话状态是 idle，用户完全看不到后台还有东西在跑。

### 方案

以"会话任务列表"为核心，事件驱动投影加按需查询。

**协议**

- `sessions.ts` 新增

```ts
export interface SessionTask {
  id: string
  type: 'process' | 'agent'
  status: 'running' | 'completed' | 'error' | 'stopped'
  ready?: boolean            // 进程匹配到 ready_pattern
  subject: string            // 描述，缺省用命令或 agent 类型
  command?: string
  agentType?: string
  toolCallId: string         // 发起它的工具调用
  startedAt: number
  finishedAt?: number
  exitCode?: number
}
```

  `SessionInfo.tasks?: SessionTask[]`（meta 持久化，随 `_monkeyai/session/state` 广播）；`StoredToolCall.taskId?: string`；`MessagePart` 新增 `{ type: 'task_event'; taskId: string; status: SessionTask['status'] | 'ready'; exitCode?: number }` 替代现在的一行思考文本。
- `methods.ts` 新增 `sessionTask: request<{ sessionId; action: 'get' | 'cancel' | 'list'; taskId? }>('_monkeyai/session/task', …)`：`get` 返回 `{ task, output, outputTruncated }`（运行中为已捕获输出，终态为完整结果，套用 `TOOL_OUTPUT_PREVIEW_CHARS`）；`cancel` 返回 `{ stopped }`；`list` 与引擎对账后返回最新 `tasks`。

**运行时**

- `Engine` 接口增加 `listTasks / getTask / cancelTask`，能力门 `taskControl`；不传 `sessionId`（不是对话请求，不记日志）。
- `session-projector.ts`：工具输入 `run_in_background === true` 且 `tool_result` 内容可解析出 `task_id` 时，写入 `state.info.tasks` 并给工具记录 `taskId`；`task_notification` 按 `task_id` 更新状态、退出码、`ready`，同时追加 `task_event` part。`engine-events.ts` 实时路径做同样翻译，用 `_meta.tasks` 携带最新列表。工具本身的 `status` 保持 `completed`（启动成功），展示层按 `taskId` 关联任务状态。
- `session-manager.ts`：`loadSession` 恢复和引擎重启后调用 `task/list` 对账，meta 里 `running` 但引擎没有的任务标记为 `stopped`（原因 `engine_restarted`）；`deleteSession` 前若有运行中任务先 `task/cancel`。
- `task_notification` 的旧文案函数保留给 `task_event` 的默认文本。

**前端**

- 右栏新增"任务"入口（`WorkspacePanel.tsx:17` 的 `TABS` 加 `tasks`，`WorkspaceTab` 类型与 i18n 同步）。`TasksPane` 按运行中 / 已结束分组，每行显示类型图标、subject、状态、耗时、退出码；运行中可"停止"；点开查看输出，运行中时每 2s 调 `get` 刷新，终态读一次。角标显示运行中数量，与"变更"角标同一模式。
- Composer 状态行：会话空闲但有运行中任务时显示"N 个后台任务运行中"，点击切到任务入口。
- 工具卡：带 `taskId` 的启动卡片显示任务实时状态而不是"已完成"；`task_event` part 渲染为一行系统样式文本并可跳到任务面板。
- 侧栏不改。

**第二阶段**：子代理活动流。把带 `parent_tool_call_id` 的子代理 `tool_call / tool_result` 投影到任务面板中该任务的迷你轨迹（单独文件 `tasks/<id>.jsonl`，不混进主 replay），并处理引擎并发时只转发 atomic 事件的降级。

### 取舍

- 任务列表以事件投影为主而不是轮询 `task/list`：与 `plan`、`files` 的投影方式一致，重启后仍能看到历史任务；对账只在恢复时做一次。
- 不在 v1 展示子代理内部过程：数据量和 UI 复杂度都高，先把"有什么在跑、结果是什么、能不能停"做实。

### 测试

- 运行时：projector 对后台 Bash 与 Agent 的启动、就绪、完成、出错、停止全生命周期；恢复对账；fake-engine 补 `task/*` handler。
- 前端：`TasksPane` 渲染分组与操作；工具卡关联任务状态；状态行计数。

---

## 5. 批量删除对话（已实施）

### 现状

- 单个删除：侧栏行的下拉菜单（`AppSidebar.tsx:317`，运行中禁用）→ 内联 `AlertDialog` → `store.remove(id)` 调 ACP 标准 `session/delete` → 运行时 `closeSession`（暂停队列、取消轮次、destroy）→ 引擎 `session/delete`（失败只记日志）→ 删本地目录 → 广播 `_monkeyai/session/deleted`，main 的能力连接收到后释放浏览器视图、终端、预览（`workspace-host.ts:48`）。当前会话被删的跳转逻辑写在组件里。
- 运行时不拒绝删除运行中会话，只有 UI 禁用。没有批量方法，`session/delete` 是 SDK 方法，参数不可扩展。侧栏没有任何多选雏形；行的 NavLink 刻意把修饰键点击留给原生链接行为（`AppSidebar.tsx:288`）。
- `remove()` 的既有小问题：不清草稿（`drafts.ts:30` 有按前缀清的能力）；没有连接 epoch 守卫，删除期间重连触发的 `refresh()` 会把已删会话塞回列表。
- 前端请求默认 30s 超时；每个会话的引擎侧删除最长 5s 加 30s。

### 方案

**协议**

- `methods.ts` 新增 `sessionsDelete: request<{ sessionIds: string[] }>('_monkeyai/sessions/delete', '批量删除会话', …)`，校验非空、去重、上限 200。返回 `{ deleted: string[]; failed: { sessionId: string; reason: string }[] }`。
- 新增通知 `sessionDeleted: notify<{ sessionId }>('_monkeyai/session/deleted')`，单删与批删都逐个广播。这同时修掉多客户端下第二个连接不知道会话已删的问题。

**运行时**

- `runtime.ts` 注册 handler：并发上限 4，对每个 id 顺序执行 `sessions.deleteSession → store.delete → onSessionDeleted → broadcast(sessionDeleted)`，任何一个 id 失败不影响其余；`store.delete` 一旦执行必须发出宿主通知，避免原生资源泄漏。单删 handler 也补广播。
- 不引入锁；同一 id 重复提交时 `closeSession` 早退、`rmSync` 幂等，现状安全。

**前端**

- 侧栏"选择模式"：会话分组标题右侧的 `SidebarGroupAction` 进入；每行左侧出现 `Checkbox`，点击行切换选中而不导航，Shift 点击按当前可见的扁平顺序做区间选择，Esc 退出；底部固定操作条显示"已选 N · 全选 · 删除 · 取消"。运行中的会话不可选（与单删的禁用规则一致，复选框禁用并给提示）。搜索词变化时丢弃不再可见的已选项。
- 确认弹窗复用现有 `AlertDialog`，文案带 `{{count}}`；确认前记下当前路由的会话 id，若在删除集合中则先 `navigate('/')`。
- store 新增 `removeMany(ids)`：一次请求；按返回的 `deleted` 一次 `set()` 移除 `sessions` / `views`，逐个 `attention.clear`、`forgetView`、`clearDrafts`；加 `connection.current(epoch)` 守卫；`failed` 非空时提示"N 个已删除，M 个失败"。`remove()` 顺手修草稿与 epoch 两个问题。订阅 `_monkeyai/session/deleted`，收到即从列表移除（批量进行中列表逐条消失，也覆盖超时后仍在继续的情况）。
- `requestTimeout` 把 `_monkeyai/sessions/delete` 加入 180s 名单。
- 与第 6 项配合：归档区提供"删除全部已归档"入口。

### 取舍

- 选择批量方法而不是前端循环单删：一次往返、运行时控制并发、部分成功可回报。
- 运行中会话不纳入批删：沿用现有禁用规则；如需允许，改为确认框提示"其中 N 个正在运行，将先停止"，运行时已能处理。

### 测试

- 运行时：批量删除并发与部分失败；每个 id 都发出 `onSessionDeleted` 与广播；`methods.test.ts` 自动覆盖。
- 前端：`removeMany` 的列表、视图、草稿清理；`session-navigation.test.ts` 补选择模式下点击不导航、当前会话被删跳首页；`:47` 的组件 Proxy 列表加 `checkbox`。

---

## 6. 对话归档与置顶，项目排序（已实施）

### 现状

- 会话 meta：`SessionInfo`（`protocol/src/sessions.ts:124`）无 pinned / archived；`SessionStore.list()`（`store/sessions.ts:714`）读全部 meta 按 `updatedAt` 倒序，无过滤；`session/list` 是 ACP 标准方法，自定义字段走 `_meta`（`runtime.ts:197`，`projectId` 与 `isDefaultWorkspace` 已这么做）。`_monkeyai/session/rename`（`runtime.ts:263`）是"改 meta 并广播"的模板。前端 `summaryFromState()`（`transcript.ts:187`）是白名单，新字段必须加。
- 项目存在 `<profile>/projects.json`，就是一个有序 `Project[]`，`create` 前插、`list` 不排序（`store/projects.ts`），数组顺序已经是事实上的排序载体。方法只有 list / create / update(expanded)。
- 侧栏 `groupSessions()`（`AppSidebar.tsx:62`）按时间分桶，组内保持数组顺序；`sessions` 数组在 `refresh()` 之后从不重排，`updatedAt` 变化不会上浮。没有拖拽库；待发送队列用原生 HTML5 DnD 加 Alt+方向键实现了排序（`PendingMessages.tsx:49`），运行时 `move/beforeId` 语义在 `session-manager.ts:858`。
- 宿主 `prefs.json` 是设备级、不按账号隔离且有键白名单，不适合放项目顺序。

### 方案

**A. 会话置顶与归档**

协议：

- `SessionInfo` 增加 `pinned?: boolean`、`archivedAt?: string`。取消时置 `undefined`，落盘时被省略，与旧会话表示一致；不 bump schema 或 replay 版本。
- `methods.ts` 新增 `sessionFlags: request<{ sessionId; pinned?: boolean; archived?: boolean }>('_monkeyai/session/flags', '置顶或归档会话', shape({ ...session, pinned: 'boolean?', archived: 'boolean?' }))`，只改给出的字段。

运行时：

- `store/sessions.ts`：`infoFrom()` 加两字段；`SessionSummary` 的 Pick 加两字段；`summary()` 输出；`list()` 排序改为置顶优先、其次 `updatedAt` 倒序，**不过滤归档**（前端分区渲染，搜索才能覆盖归档）。
- `runtime.ts`：`session/list` 的 `_meta` 在为真时携带 `pinned: true` / `archivedAt`；新 handler 照 rename 三步：`store.get` → `setState(patch)` → `broadcast(sessionState)`。归档时同时清 `pinned`。
- 自动取消归档：`session-manager` 在队列 `add` / `sendNow` / steer 成功入队时，若 `archivedAt` 存在则清除并广播。

前端：

- `types.ts` 的 `SessionSummary` 与 `store.refresh()` 读取 `_meta`；`summaryFromState()` 透传；store 新增 `setPinned` / `setArchived`（乐观 `patchSummary`，失败回滚）。
- 侧栏：把 `groupSessions` 抽成导出的纯函数并扩展：顶部"置顶"组（全局，不分项目，归档的不显示）→ 项目 → 时间分组（排除置顶与归档）→ 底部"已归档 (N)"折叠组，默认收起、展开时才渲染。组内按 `updatedAt` 倒序，顺带修掉"更新后不上浮"的问题。会话行菜单增加"置顶 / 取消置顶"、"归档 / 取消归档"（运行中禁用归档）。搜索结果里归档项带"已归档"标签。
- 会话页头部菜单同样提供这两个操作。

**B. 项目排序**

- 协议：`projects.ts` 新增 `ProjectMove { id: string; beforeId: string | null }`；`methods.ts` 新增 `projectsMove: request<ProjectMove>('_monkeyai/projects/move', '调整项目顺序', shape({ ...byId, beforeId: 'string|null' }))`，返回完整 `Project[]`。
- 运行时：`ProjectStore.move(id, beforeId)` 照队列 `move` 实现（filter 出去、按 `beforeId` 找位置、splice、`writeJson`）；`runtime.ts` 一行注册。
- 前端：`projects/store.ts` 加 `move()`（乐观 splice，用返回数组覆盖，沿用 `generation` 防账号切换）；侧栏项目行加抓手、`draggable`、`onDragOver/onDrop`、`tabIndex` 与 Alt+↑/↓，整段照 `PendingMessages.tsx:49-70`；新增每个项目的操作菜单收纳"上移 / 下移"，也为以后"重命名 / 删除项目"留位。拖拽结束后吞掉一次 click，避免误触展开/收起。
- 不动宿主 prefs 与 host-bridge。

### 取舍

- 置顶用全局组而不是"在各自项目内置顶"：用户置顶的目的是不用展开项目就能看到；如果后续需要项目内置顶，字段不变，只改分组函数。
- 归档不在运行时过滤：`list()` 一次返回，前端分区，避免为归档区再加一个列表方法；会话数量到需要分页时再一起考虑。
- 不引入拖拽库：队列排序已经证明原生 DnD 加键盘足够。

### 测试

- 运行时：`sessions.test.ts` 置顶排序与归档字段持久化、取消后 meta 不留键、旧 meta 无字段正常加载；`projects.test.ts` `move` 到头、到尾、目标不存在；`session-events.test.ts` flags 广播与自动取消归档。
- 前端：`groupSessions` 纯函数单测（置顶、归档、项目互斥）；`projects-store.test.ts` 乐观移动与回滚；侧栏 Alt+方向键与拖拽。

---

## 实施顺序与共享基础

按依赖和收益排序：

| 顺序 | 任务 | 理由 | 规模 |
|---|---|---|---|
| 1 | 侧栏黄点 | 纯前端，独立，用户可感知的 bug | 小 |
| 2 | 归档 / 置顶 / 项目排序 | 协议与运行时改动小，侧栏分组函数是第 5 项的基础 | 中 |
| 3 | 批量删除 | 复用第 2 项的侧栏重构与 `sessionDeleted` 通知 | 中 |
| 4 | 压缩上下文 | 引擎已就绪，三层各加一个方法与一个事件分支 | 中 |
| 5 | 图片预览 | 前端为主，Lightbox 与图片缓存可被第 4 项的工具卡复用 | 中 |
| 6 | 后台任务展示 | 协议面最大，需要新面板与对账逻辑，独立迭代 | 大 |

共享的基础工作先做：`groupSessions` 抽成纯函数并补测（第 2、5 项）；`sessionDeleted` 通知（第 5 项，单删也受益）；`ImageLightbox` 与 `useWorkspaceImage`（第 5、6 项）。

每项完成后同步更新 `docs/ARCHITECTURE.md` 第 3.2 节的方法族表与 `docs/UI-ARCHITECTURE.md` 的侧栏 / 会话视图描述。
