# 输入框 @ 引用工作区文件：技术方案

状态：一期已实现，含第 3.4 节的气泡 chip。2026-09-28。方案按当时的 `main`（1a88377）写成，实现与方案的出入见文末“实现说明”。

目标：在会话页和首页的输入框里输入 `@` 就能搜索并引用当前工作区里的文件或目录。引用以 `@相对路径` 的形式留在消息正文里，模型按需自己读取；发送链路、待发送队列、编辑、复用、复制都不需要感知这个功能。文件正文是否内联进消息留到二期决定（第 6 节）。

沿用的既有约束：

- 扩展方法只能在 `packages/protocol/src/methods.ts` 的 `MONKEYAI_METHODS` 表里登记；运行时源码禁止出现 `_monkeyai/` 字面量，表里每个方法必须已注册并拒绝非法参数（`packages/runtime/src/server/methods.test.ts`）。
- renderer 没有持久状态，文件系统一律经运行时的 ACP 扩展方法访问，不走宿主 IPC；前端不能 import Node 内置模块（`scripts/check-layers.mjs`）。
- `apps/web/src` 里 features 之间不许互相 import，`features/sessions` 拿不到 `features/workspace` 的东西（[UI-ARCHITECTURE.md](UI-ARCHITECTURE.md) 第 6 节）。

---

## 1. 现状与根因

### 1.1 消息到模型之间没有任何“引用”语义

| 环节 | 位置 | 形态 |
|---|---|---|
| 输入框提交 | `apps/web/src/features/sessions/ConversationComposer.tsx:448` | `onSubmit(text, files)`，`text` 是纯字符串 |
| 页面 → store | `apps/web/src/features/sessions/store.ts:607` | `_monkeyai/session/queue` 的 `add`：`{ text, attachments: [{ name, uri }] }` |
| 运行时入队 | `packages/runtime/src/server/session-manager.ts:1337` | 附件复制到 `<cwd>/.monkeyai/uploads/attachment-*/`，队列只存正文和引用 |
| 运行时发送 | `session-manager.ts:1611`（新一轮）、`:1502`（steer） | `attachmentMessage()` 把正文和 `[文件] 路径` 行拼成一个字符串 |
| 引擎适配 | `packages/runtime/src/engines/ohmyagent/engine.ts:329` | `session/sendMessage { session_id, message }`；接口签名只有字符串（`engines/types.ts:199`） |
| 引擎 | `vendor/ohmyagent/internal/agent/loop.go:4521` | 按空白切词，能读到的图片路径变成 image block，其余原样进文本 |

所以用户今天在正文里写 `@src/foo.ts`，模型看到的就是这七个字符。引擎自己的 `@` 处理只用于 CLI 配置参数的 `@file:` 引用；integration-guide 里“用户消息中的路径会触发 skill 匹配”的说法与代码不符，`vendor/ohmyagent/doc/skills.md:146` 明确说用户消息里的路径不触发。

### 1.2 引擎有 mentions 参数，但项目有意不用

`session/sendMessage` 和 `session/steer` 都接受 `mentions: [{ type: 'file', path: 绝对路径 }]`（`vendor/ohmyagent/internal/transport/protocol.go:355`）。`expandMentions`（`transport/stdio.go:2589`）把每个文件正文以 `<file path="…">` 块拼在消息后面，单文件上限 100 KB，超出放 `[file too large]` 占位符，不存在的文件静默跳过。

不复用它的原因有三条：

1. 历史决定。附件链路曾经走 mentions，后来为了绕开文本展开和 100 KB 上限改成 `[文件] 路径` 行（[LOCAL-STORAGE.md](LOCAL-STORAGE.md) 附件段）；规则注入也从 mentions 迁到了原生 Rules，旧 mentions 历史读取分支已经删除（[OHMYAGENT-INTEGRATION-PLAN.md](OHMYAGENT-INTEGRATION-PLAN.md) 原生 Rules 段）。
2. steer 回显会带出全文。`stdio.go:1865` 在进入 loop 之前就把 `message` 替换成展开后的文本，steer 的 `user_message` 事件回显的正是这个 `raw`（`loop.go:2835`、`:2886`）。运行时靠 `attachmentMessage(...) === data.message` 把回显对回队列条目（`session-manager.ts:395`、`:512`），投影也用回显正文生成 steer 气泡（`packages/runtime/src/store/session-projector.ts:193`）。一旦展开，队列条目对不上，气泡里出现整个文件内容。普通新一轮的气泡来自出站 params（`session-projector.ts:104` 的 `beginInput`），不受影响。
3. 展开文本进入引擎持久化历史，每次恢复都带着；100 KB 以上的文件只剩占位符，模型仍要自己读。

### 1.3 工作区文件能力只有逐层列目录

`_monkeyai/workspace/list`（`packages/runtime/src/store/workspace-files.ts:51`）一次只读一层、每页 500 条、不认 `.gitignore`，右栏文件面板就是这样按目录点进去的（`apps/web/src/features/workspace/FilesPane.tsx:37`）。仓库里没有递归遍历、没有文件搜索、没有模糊匹配工具；现有的名字匹配都是“完全 → 前缀 → 包含”三档（`apps/web/src/features/sessions/skill-commands.ts:42`）。引擎只暴露了 `workspace/searchSymbols`，没有文件搜索，也没有桥接。

首页新建任务时还没有会话，`workspace/*` 方法全都要 `sessionId`，而首页只有用户选好的文件夹（`apps/web/src/pages/HomePage.tsx:75`，普通对话时为空串）。

同一份 `workspace-files.ts` 里有加固过的 git 运行器 `runGit`（`:90`）：清理环境变量、禁 hooks 和 fsmonitor、10 秒超时、输出上限。它是文件枚举的现成底座。

## 2. 确定的行为

| 操作或状态 | 结果 |
|---|---|
| 在行首或空白后输入 `@` | 弹出文件候选浮层，位置和样式同 `/` 技能菜单；空查询列出 git 变更文件和顶层条目 |
| 继续输入 | 以 `@` 到光标之间的内容做模糊搜索；路径里的 `/` 不关闭浮层；100 ms 防抖，迟到的结果丢弃 |
| `foo@bar.com`、`a@b` | `@` 前不是空白，不触发 |
| ↑ ↓ | 切换候选，循环 |
| Enter 或 Tab 选中文件 | 把 token 替换成 `@路径` 加一个空格，关闭浮层；这次 Enter 不发送 |
| Enter 或 Tab 选中目录 | 替换成 `@路径/`，浮层保持打开并列出该目录下的条目 |
| 路径含空白 | 插入 `@"a b/c d.txt"`；解析时 `@"` 开头的 token 到闭合引号为止 |
| Esc | 关闭浮层，正文不变；再改动正文才重新打开（与 `dismissedSlash` 同一机制） |
| IME 组合输入中 | 不处理任何按键（沿用 `isComposing` / keyCode 229 守卫） |
| 输入框失焦、`disabled` | 不显示浮层 |
| 没有搜索入口（普通对话没有文件夹） | `@` 只是普通字符，不弹浮层 |
| 搜索失败或超时 | 浮层显示错误和重试，正文照常可编辑、可发送 |
| 索引被截断 | 浮层底部提示“仅索引前 N 项” |
| 发送 | 正文原样进队列和引擎，`@路径` 不做任何转换；队列编辑、复用、复制、大纲都基于原文 |
| 首页新建任务 | 选了项目或文件夹时按文件夹搜索；首条消息里的相对路径在创建出的会话里同样有效，因为工作区就是这个文件夹 |
| 引用图片 | 作为文本引用。引擎只内联“裸”的图片路径（`loop.go:4531`），带 `@` 的不会自动变成 image block，模型可用 Read 读取 |
| “更多操作”菜单 | 增加“引用文件”一项，在光标处插入 `@` 并打开浮层，和“使用技能…”对称 |

`@` token 的语法定在一处：`@` 前为行首或空白；不带引号时到下一个空白为止，末尾的 `,;:)]}` 等标点不算路径的一部分；带引号时为 `@"…"`。补全产生的文本永远满足这条语法，手输的容错也按它来。

## 3. 方案

### 3.1 协议：新增 `_monkeyai/workspace/search`

`packages/protocol/src/methods.ts` 的 `MONKEYAI_METHODS` 表增加一行：

```ts
workspaceSearch: request<WorkspaceSearchRequest>('_monkeyai/workspace/search', '按模糊查询搜索工作区里的文件和目录；给会话 id，或首页选好的文件夹', shape({ sessionId: 'string?', cwd: 'string?', query: 'string', limit: 'number?' })),
```

`packages/protocol/src/sessions.ts` 增加类型并从 `index.ts` 导出：

```ts
export interface WorkspaceSearchRequest { sessionId?: string; cwd?: string; query: string; limit?: number }
/** path 是工作区相对的 POSIX 路径；目录不带末尾斜杠，由前端在补全时加 */
export interface WorkspaceSearchEntry { path: string; kind: 'file' | 'directory' }
export interface WorkspaceSearchResult { entries: WorkspaceSearchEntry[]; indexed: number; truncated: boolean }
```

约束：`sessionId` 和 `cwd` 必须恰好给一个；`query` 去空后不超过 256 字符，含 `\0` 拒绝；`limit` 默认 50，范围 1–200。违反的按 `RequestError.invalidParams` 报 `-32602`。

`cwd` 变体只给首页用：校验和 `session/new` 一致，必须是绝对路径且 `folderAvailable()`（`packages/runtime/src/store/projects.ts:12`；`session-manager.ts:1028` 是同一条规则），根为 `realpath(cwd)`。它不比 `session/new` 多暴露任何东西：用户能选进来的文件夹，本来就会成为会话工作区。

### 3.2 运行时：索引、缓存、匹配

新文件 `packages/runtime/src/store/workspace-search.ts`，复用 `workspace-files.ts` 的 `workspaceRoot`、`inside` 和 `runGit`（后两个需要导出）。在 `packages/runtime/src/runtime.ts` 的 workspace 方法旁注册（`:450` 附近）。

**枚举。** 优先 `git ls-files -co --exclude-standard -z`：一条命令拿到已跟踪和未忽略的未跟踪文件，天然遵守 `.gitignore`、`.git/info/exclude` 和全局 excludes；`.monkeyai/uploads` 自带的 `.gitignore` 也会把附件副本排除掉。本仓库 795 个文件耗时约 30 ms。输出上限放宽到 16 MiB，撞上限按“索引截断”处理而不是报错。git 返回非零（不是仓库、没有 git 二进制、`.git` 损坏）时回退到有界的 `readdir` 迭代遍历：跳过引擎 Glob 工具同一套默认忽略目录（`.git`、`node_modules`、`vendor`、`.venv`、`__pycache__`、`.next`、`dist`、`build`、`.idea`、`.vscode`，见 `vendor/ohmyagent/internal/tools/glob.go:62`）再加 `.monkeyai`；不跟随符号链接，与 `workspacePath` 拒绝符号链接一致；条目超过 20000 停下并标 `truncated`。git 结果也过一遍这套忽略目录名，防止没被忽略的 `node_modules` 把索引撑爆。子模块在 `git ls-files` 里只是一个条目，内部文件一期不索引。

路径统一成相对根的 POSIX 形式（Windows 下把 `sep` 换成 `/`），目录集合从文件路径推导。

**缓存。** 模块级 `Map<root, { entries, directories, changed, at, truncated }>`，TTL 10 秒。`SessionManager` 在会话 `turn/stopped` 时调用导出的 `forgetWorkspaceIndex(cwd)`，让下一次搜索重建，这样模型改完文件立刻能搜到。首页 `cwd` 变体共用同一份缓存。TTL 内一次敲字只有内存匹配，没有磁盘访问。

**匹配。** 查询先规范化：去首尾空白、`\` 换成 `/`、去掉开头的 `./`。三种模式：

- 空查询：先列 `git status --porcelain -z` 的变更文件（复用 `workspaceChanges` 的解析，缓存在同一条目里），再列顶层条目，目录在前、按名字排序。
- 以 `/` 结尾：目录前缀列表，只返回该目录的直接子项，目录在前。这是目录补全后“继续往下钻”的数据来源。
- 其它：大小写不敏感的子序列匹配，只对相对路径。评分：文件名开头命中加分、`/` 之后命中加分、连续命中加分、间隔按长度扣分、路径越深略扣；同分短路径优先。目录参与匹配，得分乘一个小于 1 的系数让同名文件排前面。取前 `limit` 条。

匹配器是纯函数，单独放 `workspace-search-match.ts` 便于测试；不引入 fzf 之类的依赖，几万条路径的子序列打分在毫秒级。

### 3.3 前端

**纯函数 `apps/web/src/features/sessions/mention-query.ts`**，对应 `skill-commands.ts`：

```ts
export interface MentionQuery { start: number; end: number; query: string; quoted: boolean }
/** 光标所在的 @ token；@ 前必须是行首或空白，光标必须在 token 末尾且没有选区，否则返回 null */
export function mentionQuery(text: string, caret: number, selectionEnd?: number): MentionQuery | null
/** 在光标处插入 @，前面不是空白就先补一个空格；已经在 @ token 里则原地返回 */
export function beginMention(text: string, caret: number): { text: string; caret: number }
/** 文件：`@path ` 并把光标放到空格后；目录：`@path/` 光标停在斜杠后。含空白的路径加引号 */
export function completeMention(text: string, query: MentionQuery, entry: WorkspaceSearchEntry): { text: string; caret: number }
/** 把正文切成文本和引用两种片段，供气泡渲染 chip；只认语法，不校验文件存在 */
export function mentionSegments(text: string): ({ type: 'text'; text: string } | { type: 'mention'; path: string; raw: string })[]
```

和 `slashQuery` 的区别：`/` 只认整条输入的第一个 token，`@` 可以在任何位置。两者互斥来自各自的触发条件，不需要额外协调。

**数据入口 `apps/web/src/entities/workspace-search/search.ts`**：

```ts
export type WorkspaceSearchScope = { sessionId: string } | { cwd: string }
export async function searchWorkspaceFiles(scope: WorkspaceSearchScope, query: string, signal?: AbortSignal): Promise<WorkspaceSearchResult>
```

内部 `connect()` 后 `agent.request(M.workspaceSearch.name, …)`，方法名从 `MONKEYAI_METHODS` 取。放在 entities 层是因为 `features/sessions` 不能碰 `features/workspace`，而 entities 可以依赖 `services/acp`（`apps/web/src/features/design-canvas/DesignCanvas.tsx:51` 是同样的用法）。

**浮层 `apps/web/src/features/sessions/FileMentionMenu.tsx`**：结构照 `SkillCommandMenu.tsx`，`role="listbox"` 加 `role="option"`，`onMouseDown` 阻止输入框失焦，选中项 `scrollIntoView`。每行左侧是目录或文件图标，主文案是文件名，右侧灰色显示所在目录，整行 `title` 是完整路径；底部按状态显示“加载中”“没有匹配的文件”“仅索引前 N 项”或错误加重试。样式复用 `composer.css` 里 `.composer-skill-menu*` 那组类，只加图标和目录文案两条规则。

**`ConversationComposer.tsx`** 新增 prop：

```ts
/** 工作区文件搜索；不传时 @ 只是普通字符。会话页传 sessionId 作用域，首页有文件夹时传 cwd 作用域 */
searchFiles?(query: string, signal: AbortSignal): Promise<WorkspaceSearchResult>
```

内部镜像 slash 那套状态机：`:135` 的 query 派生、`:217` 的 `chooseSkill` 与 `:222` 的 `useSkill`、`:229` 的浮层定位、`:466` 的按键分支、`:505` 的渲染、`:520` 的 aria 属性、`:524` 的光标跟踪。

- `mentionQuery(draft.text, caret, selectionEnd)` 派生 `mentionKey`；`mentionMenuOpen = focused && !disabled && searchFiles && query && dismissedMention !== mentionKey`。
- 一个 `useEffect` 按 `mentionKey` 防抖 100 ms 发请求，用 `AbortController` 取消上一个；结果按 `mentionKey` 缓存在 `useRef` 的 Map 里，同一草稿内回退删字不重复请求；加载期间继续显示上一次结果，避免闪空。
- 键盘：浮层开着时 ↑ ↓ 换选中，Enter/Tab 补全，Esc 记 `dismissedMention`。这些分支放在 slash 分支之后、发送判断之前。加载中按 Enter 不发送也不补全，与技能菜单 `skillsLoading` 的处理一致。
- `aria-controls` 和 `aria-activedescendant` 指向当前打开的那个浮层。
- `ComposerMenu`（`:582`）增加“引用文件”菜单项：`onMention` 调 `beginMention` 后 `positionInput`（`:211`）；`searchFiles` 缺失时不渲染这一项。
- 占位文案改为“描述任务，输入 / 使用技能，@ 引用文件…”。

**页面接线**：`apps/web/src/pages/SessionPage.tsx:156` 附近传 `searchFiles={(query, signal) => searchWorkspaceFiles({ sessionId: view.id }, query, signal)}`；`HomePage.tsx:153` 附近在 `cwd` 非空且 `!folderMissing` 时传 `{ cwd }` 作用域，普通对话不传。

**i18n**：`zh-CN.ts` 和 `en-US.ts` 的 `composer` 段增加：

```ts
mention: { title: '引用文件', pickHint: '↑↓ 选择 · Enter 插入 · 目录可继续进入', empty: '没有匹配的文件', truncated: '工作区太大，仅索引了前 {{count}} 项', failed: '搜索失败', menuItem: '引用文件' },
```

### 3.4 消息里的展示（可选，一期末尾）

`apps/web/src/features/sessions/TranscriptView.tsx:318` 的用户气泡把 text part 整段放进一个 `span`。用 `mentionSegments()` 切开后，引用片段渲染成和附件同款的 chip（`:323` 的样式），点击调用 `useContextPanel().openWorkspaceFile(path)` 在右栏打开预览。需要 `TranscriptView` 新增 `onOpenWorkspaceFile` prop，`SessionPage.tsx:134` 传 `workspace.openWorkspaceFile`。复制（`MessageMetadata.tsx:52`）、复用（`SessionPage.tsx:81` 的 `insertMessage`）和大纲继续用原文，不受影响。chip 只认语法、不校验文件存在，所以手写的 `@你好` 也会变 chip；要收紧就只对含 `/` 或 `.` 的 token 渲染。

## 4. 取舍

- **只引用，不内联。** 模型多一次 Read 调用，换来发送链路零改动、没有 100 KB 边界、不改变 steer 语义、不重开已经关掉的 mentions 路径。用户反馈“模型不看文件”再按第 6 节升级。
- **git ls-files 为主。** 被 `.gitignore` 忽略的文件搜不到，`dist` 产物、`.env` 会缺席；这和右栏“变更”页的口径一致，也避免索引撑爆。需要时二期加“包含被忽略的文件”开关。
- **首页支持 cwd 作用域。** 多一个参数分支，换来第一条消息就能 @；不做的话用户得先发一句再引用。
- **目录可以被 @。** 只是文本，模型可以自己列目录；同时目录是浮层里逐级往下钻的必要条目。
- **不做符号引用。** 引擎的 `workspace/searchSymbols` 是启发式的、只覆盖部分语言，一期不桥接；`@` 语法留出 `@符号名` 的空间即可。
- **Enter 选目录后保持浮层打开。** 与 Claude Code 一致；想直接引用整个目录的用户再按一次空格即可。

## 5. 测试

**协议与运行时**（`packages/runtime`，`node --test`）：

- `methods.test.ts` 自动覆盖新方法的登记和 `-32602`：缺 `query`、`sessionId` 与 `cwd` 同时给或都不给、`limit` 越界、相对路径的 `cwd`、不存在的目录。
- 新增 `workspace-search.test.ts`，沿用 `workspace-files.test.ts` 的 fixture（临时目录、`SessionStore`、含空格和中文的目录名、`git` helper）：git 仓库里被忽略的文件不出现、未跟踪文件出现、`node_modules` 下没被忽略的文件被剔除；非 git 目录走回退遍历并跳过默认忽略目录、不跟随符号链接、超过上限标 `truncated`；空查询先列变更文件；`src/` 前缀只返回直接子项；模糊查询的排序（文件名命中优先于路径中段、短路径优先、目录靠后）；`turn/stopped` 后索引重建；Windows 路径分隔符规范化。
- 匹配器 `workspace-search-match.test.ts` 纯函数用例。
- 顺手修 `workspace-files.test.ts:182`：图片上限已提到 12 MB，这条断言在 `main` 上已经失败。

**前端**（`apps/web`，`node --test test/*.test.ts`）：

- `mention-query.test.ts`：触发条件（行首、空白后、邮箱不触发、光标不在末尾不触发、有选区不触发）、`/` 不关闭、引号 token、末尾标点、`completeMention` 对文件和目录、`beginMention` 补空格、`mentionSegments` 切分。
- `composer.test.ts`：夹具的 `dependencies` 要为 `./mention-query`、`./FileMentionMenu` 登记 stub，`searchFiles` 用可控的 Promise 注入。用例照 `:577` 到 `:622` 的 slash 用例：输入 `@` 打开浮层并调用 `searchFiles`；↓ 加 Enter 得到 `@src/app.ts ` 且没有触发 `onSubmit`；选目录后正文是 `@src/` 且浮层仍开；Esc 后不再显示、改动正文后恢复；IME 组合期间按键无效；`foo@bar` 不弹；不传 `searchFiles` 时 `@` 不弹；`/` 菜单行为不变；加载中 Enter 不发送。
- `transcript-render.test.ts`（若做 3.4）：`@src/a.ts` 渲染为 chip，点击调用 `onOpenWorkspaceFile`，复制文案仍是原文。

**手工验证**（真实 Electron）：几万文件的仓库首个 `@` 的响应时间和缓存后的敲字体感；含空格、中文的路径插入和发送；Windows 路径；首页选文件夹后 `@` 再发送，进入会话后引用仍能打开；普通对话 `@` 无反应；深浅色和 400px 宽度下浮层不越界。

## 6. 二期：内联正文（备选）

只有在“模型不主动读文件”成为反馈时才做，三条路按代价排序：

1. **引擎侧修回显。** `stdio.go` 的 sendMessage 与 steer 处理里保留展开前的 `message` 用于 `user_message` 事件（loop 的 `raw` 字段），展开后的只进模型历史。引擎是本组织的 `github.com/chaitin/ohmyagent` 子模块，改动在十行以内。之后运行时在 `attachmentMessage()` 旁加 `mentionsOf(text, cwd)`：按第 2 节语法解析、经 `workspacePath` 校验、只取不超过 100 KB 且非二进制（复用 `file-preview.ts` 的判定）的普通文件，转成绝对路径传给 `sendMessage`/`steer` 的 `mentions`；`engines/types.ts:199` 的签名加可选参数；`session-events.test.ts:753` 那条“`mentions` 为 undefined”的断言改成校验内容。
2. **只在新一轮用 mentions、steer 不用。** 不改引擎，但同一条消息在两种发送方式下语义不同，需要在界面上说明。
3. **运行时自己拼正文。** 出站 params 会进气泡（`beginInput`），必须同时改投影去掉拼接部分，得不偿失，不采用。

## 7. 实施顺序

1. 协议类型和方法登记，运行时索引、缓存、匹配器与测试。可以独立合入，右栏文件面板日后也能用它做搜索。
2. `mention-query.ts` 与单测。
3. `FileMentionMenu` 与 Composer 状态机，`ComposerMenu` 菜单项，i18n，页面接线，`composer.test.ts` 用例。
4. 气泡 chip（可选）。
5. 更新 [UI-ARCHITECTURE.md](UI-ARCHITECTURE.md) 第 4 节的 Composer 描述和 [LOCAL-STORAGE.md](LOCAL-STORAGE.md) 附件段，说明 `@路径` 是纯文本引用。

## 8. 实现说明（2026-09-28）

新增文件：`packages/runtime/src/store/workspace-search.ts`、`workspace-search-match.ts`；`apps/web/src/entities/workspace-search/search.ts`；`apps/web/src/features/sessions/mention-query.ts`、`mention-search.ts`、`FileMentionMenu.tsx`。改动：协议表与类型、`workspace-files.ts` 导出 git 运行器并拆出 `gitWorkspaceChanges()`、`runtime.ts` 注册、`session-manager.ts` 在 `finishTurn` 里让索引失效、Composer 与 `ComposerMenu`、`TranscriptView` 的 chip、两个页面的接线、i18n 与样式。

与方案的出入：

- 搜索不用 effect 触发，而是在输入、光标移动、聚焦和程序插入这几个入口直接调 `syncMentionSearch()`；防抖、缓存和丢弃迟到结果收在 `mention-search.ts` 的控制器里。原因是 `composer.test.ts` 的夹具不跑 effect，这样两条路径的行为都能在测试里驱动。
- `git ls-files` 加了 `-t`：已跟踪的条目一律索引，默认忽略目录名只剔除未跟踪的条目，所以提交进仓库的 `vendor/`、`build/` 照常能搜到，没被忽略的 `node_modules` 仍然进不来。
- 浮层关掉（失焦、Esc、选中文件）时清掉客户端缓存，下次打开重新搜；同一次打开里回退删字才命中缓存。
- 空查询的“变更文件”取 git status 与索引的交集，删除的文件不出现。
- 没有候选且不在加载时 Enter 照常发送，与技能菜单一致；加载中 Enter 等待。
- chip 只对含 `/` 或 `.` 的 token 渲染，目录 chip 不可点；已发送、待发送和 steer 气泡都能点开右栏预览，没有打开入口时只画标记。

验证：runtime 全量 533 项中 529 通过，2 项失败是需要真实引擎的集成用例，在改动前同样超时；web 全量中 71 项失败与干净 `main` 上的失败集合完全一致（`window is not defined`，与本次无关），新增的 mention-query、mention-search、composer、transcript 用例全部通过；`pnpm typecheck`、`check:layers`、eslint 通过。真实 Electron 里的大仓库体感、Windows 路径与 400px 布局尚未手工验证。
