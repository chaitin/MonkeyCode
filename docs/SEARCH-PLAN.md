# 会话搜索技术方案

> 状态：设计稿，2026-10-10 按 Go runtime 修订。搜索模块和新增接口尚未实现。覆盖侧栏搜索、全局搜索面板、会话内查找，以及 agent 历史检索工具。语义检索只定义目标边界。

## 1. 目标与技术决策

### 1.1 现状

侧栏搜索只在前端做子串匹配，范围是会话标题和工作目录（`apps/web/src/app/shell/AppSidebar.tsx` 的 `filtered`），正文、工具调用、文件路径都搜不到，也没有跳到命中位置的能力。设置页各资源列表的搜索是另一回事，本文不动它们。

当前会话权威位于 `apps/runtime` 的 Go 进程。已完成消息写入 profile 下的 `runtime/sessions/<id>/replay.jsonl`，进行中的轮次保存在 store 的内存投影中。`ReplayRecord` 包含消息片段与工具调用记录。搜索读取展示投影，不扫描更大的原始 `events.jsonl`。

### 1.2 目标

- 搜标题、用户正文、助手正文、工具动作与文件路径；结果按会话分组，带命中片段，点一下跳到那条消息。
- 中文、英文、代码标识符、路径都按"子串"命中，与用户对现有搜索框的直觉一致。
- 三个入口：侧栏搜索框（即时）、全局搜索面板（`mod+k`）、会话内查找（`mod+f`，带 n/m 导航）。
- 增量索引，随会话写入实时更新；首次和升级时后台回填，不卡住任何会话请求。
- 搜索作为本地 MCP 工具暴露给引擎，agent 能回答"上次我们是怎么处理的"。
- 索引是派生数据：损坏就删掉重建，永远不影响会话本身。

### 1.3 非目标（第一期）

- 工具输出全文。噪声大、体积是正文的几十倍；先只索引工具标题、命令和路径，输出以后做成开关。
- 思考过程。同上，先不索引，字段留着。
- 语义检索、服务端索引。会话正文只在本机，不为了搜索上传；向量检索依赖网关的 embedding 能力，见第 9 节。
- 跨账号搜索。索引按 profile 存放，随账号目录删除。

### 1.4 技术决策

| 决策 | 选择 | 理由与验证 |
|---|---|---|
| 索引引擎 | Go `database/sql` + `modernc.org/sqlite`，使用 SQLite FTS5 | 驱动使用纯 Go；兼容现有 `CGO_ENABLED=0` 分发方向。实现时锁定与项目 Go 版本兼容的驱动版本，重新验证 FTS5 和目标平台 |
| 中文与代码分词 | FTS5 `trigram` 分词器 | 支持连续子串；中文、英文和代码标识符共用查询路径。行为需在锁定的 Go 驱动上验收 |
| 两字以内的查询 | 回退到有界 `LIKE` 扫描 | trigram 不匹配少于 3 个 Unicode 字符的查询；延迟以 Go 基准测试为准 |
| 索引落点 | Go runtime 内的 `internal/search`，数据库位于 `profiles/<accountId>/runtime/search.sqlite` | 与会话共用 profile 生命周期；Desktop、Web 和未来 Mobile 调同一协议 |
| 增量方式 | 复用 `Store.Outline` 的代次与字节边界语义 | `Store` 维护 `replay_generation` 和有效 replay 字节数；索引按代次失效 |
| 跳转 | 复用 `Store.Page` 的历史游标 | store 根据当前代次和记录字节位置产生游标；前端继续使用 `revealMessage` |
| 协议 | ACP 扩展方法 `_monkeyai/sessions/search`、`_monkeyai/session/find` | 与 outline、tool_output 同一条协议面；参数校验写在 `packages/protocol/src/methods.ts` |
| 排序 | `bm25()` 加标题权重与时间衰减，按会话聚合 | FTS5 自带；片段用 `snippet()` |

驱动的纯 Go 属性见 [modernc.org/sqlite 文档](https://pkg.go.dev/modernc.org/sqlite)。分词与查询限制见 [SQLite FTS5 文档](https://www.sqlite.org/fts5.html#the_trigram_tokenizer)。本次修订不新增运行时依赖；实施阶段先用项目 Go 版本验证驱动，再将确切版本写入 `apps/runtime/go.mod` 和 `go.sum`。

索引串行写入由一个 goroutine 承担，查询通过独立的有界连接执行。store 只发布变化提示和只读快照，不依赖 SQL 驱动。组合根 `internal/app` 连接两者，关闭账号时取消索引任务并关闭连接。

不采用的方案：

- 前端内存索引（MiniSearch、FlexSearch）：要把全部正文送进 renderer，违反不变量 3，启动时加载重，中文分词仍要自己做。
- ripgrep 扫 JSONL：无排序、要处理 JSON 转义、要按平台打包二进制。
- 仅用词典分词再交给 `unicode61`：分词边界会漏掉半个词和代码片段。短词优化见 5.3。

## 2. 现有代码与扩展位置

| 位置 | 现状 | 改动 |
|---|---|---|
| `apps/runtime/internal/store/sessions.go` | `Record`、`SetState`、`Create`、`Delete`、`Prepare`；内部 `appendReplay` 和 `load`；`Outline` 与 `Page` | 新增变化订阅和只读搜索快照；不在存储锁内执行 SQL |
| `apps/runtime/internal/store/jsonl.go` | 包内 `readLines` 返回 `Line.Start/End/Raw`，已有完整记录边界校验 | 经 store 的新增批量读取接口复用，不直接导出任意文件读取 |
| `apps/runtime/internal/store/projector.go`、`types.go` | 投影、`ReplayRecord` 与 `ReplayVersion` | 索引绑定当前投影版本，版本变化后回填 |
| `apps/runtime/internal/app/app.go`、`sessions.go` | 组合根与会话读请求路由 | 创建和关闭索引；注册搜索方法，使用既有 JSON-RPC 错误 |
| `apps/runtime/internal/search/`（新增） | 尚无实现 | 查询、单写入者、回填和索引损坏恢复 |
| `apps/runtime/internal/httpserver/server.go`、`capability/registry.go` | 本机鉴权、MCP 转发与能力注册 | 第三期把搜索注册为受 profile 和会话约束的只读 MCP 能力 |
| `packages/protocol/src/methods.ts`、`sessions.ts`、`index.ts` | `request<T>(name, desc, shape(...))` | 新增方法与类型 |
| `apps/web/src/features/sessions/store.ts` | `revealMessage` 只对已打开的视图生效；`open(id)` 由 `SessionPage` 挂载时调用；`revealQueued` 是"事件到了再定位"的先例 | 新增 `revealAfterOpen`，跨会话跳转走它；搜索 store 单独放 `search.ts` |
| `apps/web/src/features/sessions/TranscriptView.tsx` | 按 `scrollTarget` 滚到消息并等待 `view.loading` 结束；消息行带 `data-message-id` | 命中词高亮 |
| `apps/web/src/features/sessions/ConversationOutline.tsx` | 跳转到某一轮的参考实现 | 搜索面板与查找条照抄跳转方式 |
| `apps/web/src/app/shell/AppSidebar.tsx` | 本地过滤 | 保留即时过滤，追加"消息"命中组 |
| `apps/web/src/shared/hotkeys/registry.ts` | `HOTKEYS` 表 | 加 `search`、`find` |
| `docs/ARCHITECTURE.md` 3.2、`docs/UI-ARCHITECTURE.md` 7、`docs/LOCAL-STORAGE.md` | 方法表与文件树 | 补两个方法和 `search.sqlite` |

## 3. 索引数据模型

### 3.1 文件

```text
profiles/<accountId>/runtime/
  search.sqlite        runtime：搜索索引（派生数据，可随时删除重建）
  search.sqlite-wal
  search.sqlite-shm
```

使用 WAL 与 `synchronous=NORMAL`。每个数据库连接启用 `foreign_keys=ON`，保证删除会话时级联删除段及 FTS 记录。数据库连接配置必须覆盖重连后的新连接。索引尾部丢失由启动对账修复（4.2）。

### 3.2 表

```sql
CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
-- index_version：本文件的 schema 版本；replay_version：建索引时的 ReplayVersion。任一不符整库重建。

CREATE TABLE sessions (
  id            TEXT PRIMARY KEY,
  generation    TEXT NOT NULL,           -- meta.json 的 replay_generation
  indexed_bytes INTEGER NOT NULL,        -- replay 已索引到的字节位置
  title         TEXT NOT NULL DEFAULT '',
  cwd           TEXT NOT NULL DEFAULT '',
  project_id    TEXT,
  parent_id     TEXT,                    -- 子会话记父会话；第一期不索引子会话，字段先留
  archived      INTEGER NOT NULL DEFAULT 0,
  pinned        INTEGER NOT NULL DEFAULT 0,
  updated_at    INTEGER NOT NULL         -- 毫秒时间戳，做时间衰减
);

-- 一条"段"是一次可独立命中、可独立出片段的文本
CREATE TABLE segments (
  id           INTEGER PRIMARY KEY,
  session_id   TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  message_id   TEXT NOT NULL,            -- 标题段为 ''
  role         TEXT NOT NULL,            -- user | assistant | tool | title
  kind         TEXT NOT NULL,            -- text | tool | file | title
  at           INTEGER NOT NULL,
  offset       INTEGER NOT NULL,         -- 所属 replay 记录的起始字节，编码成历史游标
  tool_call_id TEXT,
  text         TEXT NOT NULL
);
CREATE INDEX segments_session ON segments(session_id, offset);
CREATE INDEX segments_message ON segments(session_id, message_id);

-- 外部内容表模式：正文只存一份在 segments，FTS 只存倒排；snippet()/highlight() 仍可用
CREATE VIRTUAL TABLE segments_fts USING fts5(
  text,
  content = 'segments', content_rowid = 'id',
  tokenize = 'trigram case_sensitive 0'
);
CREATE TRIGGER segments_ai AFTER INSERT ON segments BEGIN
  INSERT INTO segments_fts(rowid, text) VALUES (new.id, new.text);
END;
CREATE TRIGGER segments_ad AFTER DELETE ON segments BEGIN
  INSERT INTO segments_fts(segments_fts, rowid, text) VALUES ('delete', old.id, old.text);
END;
CREATE TRIGGER segments_au AFTER UPDATE OF text ON segments BEGIN
  INSERT INTO segments_fts(segments_fts, rowid, text) VALUES ('delete', old.id, old.text);
  INSERT INTO segments_fts(rowid, text) VALUES (new.id, new.text);
END;
```

标题作为 `role='title'` 的一段进同一张表，改名就更新这一行；这样标题命中与正文命中走同一条查询和同一套打分。

### 3.3 一条 replay 记录拆成哪些段

| `MessagePart` / 工具 | 段 | 文本 |
|---|---|---|
| `text`（user / assistant） | 同一条消息内相邻 text 合并成一段，`kind='text'` | 原文，去掉附件行尾的制表符 JSON 文件名 |
| `file` | `kind='file'` | 附件文件名 |
| `tool_call` → `toolCalls[id]` | 每次调用一段，`role='tool'`，`kind='tool'`，记 `tool_call_id` | 优先使用 Go 投影保存的工具标题；需要补充时复用 `store/display.go` 的展示规则，最多 120 个 Unicode 字符；文件修改另加 `files` 中的路径 |
| `thought` | 不索引 | 第二期做成开关 |
| `compaction`、`error`、`canvas_node` | 不索引 | |
| `origin.type === 'notification'` 的用户消息 | 不索引 | 是后台任务回报，不是用户写的 |

一段的长度上限 16 KB，超出截断。工具输出（`output`）不进索引。

### 3.4 子会话

侧栏不显示带 `parent` 的会话（`session-groups.ts` 已过滤），第一期索引也跳过它们。第二期可以索引并在结果里折叠到父会话下，跳转打开父会话的子代理弹窗。

### 3.5 容量估算

容量与延迟需要在 Go 驱动上测量。基准数据覆盖普通对话、长代码、中文与大量工具调用；第 10 节是验收预算，不是当前实测结果。

## 4. 索引维护

`search.Index` 消费 store 的变化提示，不参与会话提交事务。store 的变化订阅和搜索快照接口需要新增；当前 `NewStore` 的第二个参数是错误回调，不能将其当成变化订阅。

存储写入完成后，只在有界脏会话集合中标记 ID。标记不得等待 SQL 或磁盘扫描；消费者按最新快照合并重复变更。溢出时安排全量对账，不丢失恢复入口。任何 SQL 错误只让索引不可用，会话继续读写。

### 4.1 事件

| store 事件 | 触发点 | 索引动作 |
|---|---|---|
| replay 变化 | `Record` 成功提交投影后 | 标记会话；消费者按当前代次和有效字节位置读取并更新索引 |
| 元信息变化 | `SetState` 成功更新标题、归档、置顶或项目后 | 更新 `sessions` 行与标题段 |
| 创建 | `Create` 成功后 | 插入 `sessions` 行与标题段 |
| 删除 | `Delete` 成功后 | 记录删除状态，级联删除段；拒绝迟到的旧代次写入 |
| 投影重建 | `Prepare/load` 发布新投影后 | 代次不同或文件缩短时清空旧段并回填 |

`appendReplay` 也用于临时文件重建；只有新投影正式发布后才通知。新增快照接口在 store 锁下复制代次、有效字节数、元信息和 pending 消息。文件批次在锁外读取；提交 SQL 前再次确认代次和删除状态，不能索引重建前的旧文件。

### 4.2 启动对账与回填

运行时启动后、第一次搜索前，索引对账一次：

1. 读 `meta`，`index_version` 或 `replay_version` 不符则删库重建。
2. 用 `Store.List` 发现会话，再经新增快照接口取得代次和有效字节数。与索引比较，不一致则入队；已删除会话从索引删除。
3. 单写入 goroutine 按 `updatedAt` 倒序回填。每批同时限制记录数和字节数；批次之间检查 context、优先处理在线变更。整个回填过程不持有 store 锁。
4. 队列非空时搜索照常可用，响应里带 `index.pending` 让 UI 显示"索引更新中"。

写入队列只由一个 goroutine 消费；查询使用 `QueryContext` 并设置等待上限。关闭时先取消任务，再等待写入者退出并关闭数据库。Go 调度器不会替代应用的批次、内存和锁预算。

### 4.3 进行中的轮次

未结束轮次在 store 的内存投影中。搜索通过新增快照接口复制 pending 消息后拆段和匹配，不直接遍历 store 的可变 cache。合并时按消息 ID 去重，游标为 `null`；轮次提交后由持久索引接替。

### 4.4 损坏与恢复

遇到 `SQLITE_CORRUPT` 或 `SQLITE_NOTADB` 时，停止新查询，取消并等待写入者和在途查询结束，再关闭全部连接并删除数据库、WAL 和 SHM 文件。重新打开后安排全量回填。期间返回 `index.ready = false`，UI 只做标题过滤；普通磁盘错误不能一律触发删库循环。

## 5. 查询

### 5.1 解析

输入去首尾空白，长度上限 200 字节。按空白拆词，双引号包住的当一个词。每个词做成 FTS 短语 `"..."`（内部双引号翻倍转义），词之间隐式 AND。不开放 FTS 的 `OR`、`NOT`、`NEAR` 语法给用户，避免语法错误变成空结果。

trigram 按 Unicode 字符计数。任一词短于 3 个字符时整条查询走 LIKE 路径，使用绑定参数并转义 `%`、`_` 和转义符，逐词 AND。ASCII 不区分大小写，中文按字面匹配。扫描设行数和 context 预算；达到上限时返回 `truncated`。

### 5.2 主查询

```sql
SELECT s.session_id, s.message_id, s.role, s.kind, s.at, s.offset, s.tool_call_id,
       snippet(segments_fts, 0, char(1), char(2), '…', 24) AS snippet,
       bm25(segments_fts) AS score
FROM segments_fts
JOIN segments s  ON s.id = segments_fts.rowid
JOIN sessions ss ON ss.id = s.session_id
WHERE segments_fts MATCH ?1
  AND (?2 IS NULL OR ss.project_id = ?2)
  AND (?3 = 1 OR ss.archived = 0)
  AND (?4 IS NULL OR s.role = ?4)
  AND ss.parent_id IS NULL
ORDER BY score
LIMIT 1000;
```

`char(1)`、`char(2)` 是示意用高亮标记。实现必须处理原文含同值字符的情况，不能直接按分隔符切割。Go 输出的 `ranges` 按 UTF-16 code unit 计数；字节偏移和 rune 索引都不能直接交给前端。补充中文、emoji 和标记冲突测试。

### 5.3 打分与聚合

一段的分数 `s = -bm25`（bm25 越小越好，取负便于相加）。

- 标题段乘 2.0；用户正文乘 1.2；工具段乘 0.8。
- 会话分 = 该会话最高段分 × 时间衰减，`decay = 1 / (1 + days_since_update / 30)`；置顶再乘 1.1。
- 按会话分排序取前 `limit` 个会话（默认 20，上限 50），每个会话保留分数最高的 `hitsPerSession` 段（默认 3，上限 10）并按 `offset` 排回时间顺序，另给该会话的命中总数。

第二期仅在短词扫描超出预算时增加两字 n-gram 索引。分词在 Go 侧完成；先比较索引体积与查询收益，再决定是否增加第二张 FTS 表。

### 5.4 会话内查找

`_monkeyai/session/find` 只查一个会话，返回全部命中按 `offset` 升序，上限 500 条，每条给 `messageId`、`cursor`、`role` 和该消息内的命中次数。不出片段，前端拿到后自己做 n/m 导航和消息内高亮。进行中的轮次按 4.3 合并，`cursor` 为 `null`。

## 6. 协议

`packages/protocol/src/sessions.ts` 新增类型：

```ts
export interface SearchScope {
  projectId?: string
  includeArchived?: boolean          // 默认 true，与侧栏搜索时自动展开归档组一致
  role?: 'user' | 'assistant' | 'tool'
}
export interface SearchRequest { q: string; scope?: SearchScope; limit?: number; hitsPerSession?: number }
export interface SearchHit {
  messageId: string
  role: 'user' | 'assistant' | 'tool' | 'title'
  kind: 'text' | 'tool' | 'file' | 'title'
  at: number
  toolCallId?: string
  snippet: string
  ranges: [number, number][]          // snippet 内的高亮区间，UTF-16 偏移
  cursor: string | null               // 与 SessionOutlineEntry.cursor 同格式；进行中的轮次为 null
}
export interface SearchSessionResult { session: SessionSummary; total: number; hits: SearchHit[] }
export interface SearchResponse {
  results: SearchSessionResult[]
  truncated: boolean
  index: { ready: boolean; pending: number }
}

export interface FindRequest { sessionId: string; q: string }
export interface FindHit { messageId: string; role: 'user' | 'assistant' | 'tool'; count: number; cursor: string | null }
export interface FindResponse { eventSeq: number; hits: FindHit[]; truncated: boolean }
```

`packages/protocol/src/methods.ts`：

```ts
sessionsSearch: request<SearchRequest>('_monkeyai/sessions/search', '按标题、正文、工具动作全文搜索会话，结果按会话分组并带定位游标', searchParams),
sessionFind:    request<FindRequest>('_monkeyai/session/find', '在一个会话内查找，按位置返回全部命中，供 n/m 导航', shape({ ...session, q: 'string' })),
```

`searchParams` 校验：`q` 非空且不超过 200 字节；`limit` 1 到 50；`hitsPerSession` 1 到 10；`scope.role` 枚举；未知字段忽略。

Go 路由在 `internal/app/sessions.go` 注册。`sessionFind` 复用 `Store.Prepare`，不存在时返回既有 `jsonrpc.ResourceNotFound`。全局搜索不逐会话同步重建投影；索引就绪情况随响应返回。修改协议方法表后运行 `scripts/gen-go-methods.mjs`，同步 Go 参数校验表。

## 7. 前端

### 7.1 分层

搜索属于会话切片，放在 `features/sessions/`：`search.ts`（store）、`SearchPalette.tsx`、`FindBar.tsx`、`search.css`。侧栏在 `app/shell`，可以 import features；`SessionPage` 组装查找条。features 之间不互相 import 的规则不受影响。

### 7.2 侧栏

- 输入即时做现有的标题与目录过滤，行为不变。
- 输入达到 2 个字符后，150 ms 防抖调用 `sessionsSearch`，`scope.includeArchived = true`。响应按请求序号丢弃过期结果。
- 会话列表下方追加"消息"组：每个命中会话一行，标题下显示最高分的那条片段，命中词加粗；标题已经在上方列表里出现的会话不重复列出，只把片段挂到那一行下面。
- 点击片段：`revealMessage` 在视图不存在时直接返回，而视图由 `SessionPage` 挂载时的 `open(id)` 创建，所以跨会话跳转不能直接调它。store 新增 `revealAfterOpen(id, messageId, cursor)`：视图已存在就等价于 `revealMessage`；不存在就记到待定表，`open(id)` 装好首页后消费。这与现有 `revealQueued`（发送后定位到自己的消息）是同一种模式。侧栏和面板都是先 `navigate('/sessions/' + id)` 再 `revealAfterOpen`。
- `index.ready === false` 或 `pending > 0` 时在组标题旁显示"索引更新中"。
- 没有任何命中且索引就绪时显示现有的 `nav.noMatch`。

### 7.3 全局搜索面板

- 快捷键 `mod+k`，注册表加 `{ id: 'search', combo: 'mod+k' }`；侧栏搜索框右侧显示 `HotkeyHint`。
- 对话框：顶部输入框；空查询时列最近 10 个会话；有结果时按会话分组，组头是标题、项目名、相对时间，组内是片段行。上下键在片段间移动，回车跳转，`mod+回车` 只打开会话不定位，Esc 关闭。
- 过滤条：项目下拉、"含归档"开关、角色三选。第二期再加 `project:`、`role:`、`before:`、`after:` 的文字语法，解析在前端做，落到 `scope`。
- 结果最多 20 个会话，每会话 3 条片段，底部提示"结果已截断，补充关键词"。

### 7.4 会话内查找

- 快捷键 `mod+f`，注册 `{ id: 'find', combo: 'mod+f' }`，只在会话页启用，接管浏览器查找。理由：转录是分页的，最多保留 8 页，浏览器自带查找找不到没加载的消息。
- 查找条固定在转录顶部：输入框、`n / m`、上一条、下一条、关闭。输入 150 ms 防抖调用 `sessionFind`，命中数按 `hits` 的 `count` 求和。
- 上下导航在 `hits` 数组上走，到某条时 `revealMessage(sessionId, messageId, cursor)`。
- 命中词高亮用 CSS Custom Highlight API：消息滚到位后，在 `data-message-id` 那一行的文本节点上按查询建 `Range` 并注册到 `CSS.highlights`，不改 DOM，Markdown 渲染不受影响。Chromium 支持，浏览器降级时只做行高亮。
- 会话有新消息时重新查找一次，保持计数正确；输入框失焦不关闭。

### 7.5 文案

`nav.search` 改为"搜索会话与消息"。新增 `search.*`：面板标题、过滤项、"索引更新中"、"结果已截断"、"第 {{n}} 条，共 {{m}} 条"、空态。`hotkeys.search`、`hotkeys.find` 供设置页快捷键列表。中英各一份。

## 8. 给 agent 的检索工具（第三期）

新增 Go MCP 适配器 `internal/search/mcp.go`，复用同一 `search.Index`。由 `internal/app` 装配受鉴权的本机入口，再通过能力登记与会话资源配置向引擎提供 `monkeyai-search`。复用现有 MCP 协议和会话凭据约束；具体 handler 适配作为第三期实现，不依赖已删除的画布服务实现。

工具：

| 工具 | 输入 | 输出 | 限制 |
|---|---|---|---|
| `search_sessions` | `query`，可选 `project_id`、`include_archived`、`limit` | 会话列表：id、标题、更新时间、每会话至多 3 条片段 | 最多 20 个会话；排除当前会话和子会话；片段 200 字 |
| `read_session` | `session_id`、可选 `cursor`、`limit` | 用户与助手正文、工具标题，按时间顺序，带下一页游标 | 每页 32 KB；不返回工具输出、思考和附件内容 |

边界：

- 只能读同一账号、同一机器的会话，这是 profile 目录天然的边界。
- 工具是只读的，权限模式里归为无需确认；团队策略以后可以整体禁用（对应 ARCHITECTURE 里"组织策略作为数据下发"的【目标】）。
- 其它会话的正文经这个工具进入模型上下文并发往网关，与用户手工粘贴无异，但要在设置页开关旁写明。
- 默认关闭还是开启由产品定；建议默认开启，在"设置 → 会话"里可关。

## 9. 语义检索（【目标】，本期不实现）

- 前提是团队网关提供 embedding 模型，费用走积分。没有这个能力时整节不启用，UI 不出现相关选项。
- 切块：用户与助手正文按约 300 token 切块，块记 `session_id`、`message_id`、`offset`，与段共用游标。
- 存储候选为 `chunks(id, segment_id, vector BLOB)`，float32 小端。相似度查询在 Go 侧独立做基准，再决定暴力扫描或向量索引；不预设吞吐，也不依赖 Electron 的 SQLite 扩展加载能力。
- 混合：FTS 前 200 与向量前 200 做 RRF 融合，`k = 60`。
- 只在空闲时向量化，失败不重试超过 3 次，网关不可用时只用 FTS。

## 10. 性能预算

| 项 | 预算 | 手段 |
|---|---|---|
| 一次搜索 | 目标 30 ms 内返回 | FTS 命中上限 1000 段，Go 聚合；LIKE 设行数和 context 上限 |
| 一轮结束的增量写入 | 5 ms 内 | 一个事务，只处理这轮的记录 |
| 回填 | 目标每批 10 ms 内 | 单写入者；批次同时限制记录数和字节数 |
| 启动对账 | 100 ms 内 | 只读 `meta.json` 与一张表，不读 replay |
| 索引文件 | 正文的 4 倍以内 | 不索引工具输出与思考 |

以上均为待验证预算。使用 Go benchmark 与 race 测试同时记录查询、锁等待和会话写入延迟；超预算先缩短事务并降低回填优先级，不占用会话的存储锁。

## 11. 安全与隐私

- 索引位于会话所属 profile 的 `runtime/` 目录，执行同一平台权限策略；POSIX 文件权限为 0o600，WAL 与 SHM 也必须受保护。将来若给日志加密，索引必须同批加密或改成不落盘。
- 凭据不得由应用注入正文或索引。用户输入可能包含敏感内容；索引与会话执行同一访问控制，不将“不索引工具输出”当作脱敏保证。
- 删除会话删段，删除账号删目录，都不需要额外清理；`search.sqlite` 加进 LOCAL-STORAGE 的文件树。
- 索引和回填留在目标 runtime，不上传到控制面用于检索或分析。客户端查询仅发送到所选 runtime；未来远程中转按 Remote Runtime 的信任边界保护传输。查询词不写事件日志。
- 第三期 agent 工具返回的正文会进入模型上下文，见第 8 节。

## 12. 测试

运行时（新增 `apps/runtime/internal/search/*_test.go`，运行 `go test -race ./internal/search ./internal/store`）：

- 创建、追加一轮、改名、归档、删除后表里的行与 `indexed_bytes` 正确。
- 重建投影（改 `ReplayVersion` 或截短 replay）后代次变化，旧段清空并回填。
- `index_version` 升版整库重建；文件损坏时删库重建，期间 `ready = false`。
- 中文 3 字、2 字、英文子串、代码标识符大小写、路径片段各一组命中；工具段来自 `toolTitle`；通知来源的用户消息不入索引。
- 打分：标题命中排在正文命中前；同分时更新时间近的在前；`scope` 三个过滤各一组。
- 进行中的轮次能被搜到且 `cursor` 为 `null`。
- 回填 2000 条记录期间，另一个会话的 `Store.Page` 与 `Record` 不被 SQL 写入阻塞；并发删除、重建、查询无数据竞争。
- context 取消、数据库关闭、磁盘错误和损坏恢复不会留下写入 goroutine 或删除仍被使用的 WAL 文件。

协议：更新 `packages/protocol` 方法表和生成的 Go 校验表；`packages/contract` 经真实 Go runtime 验证 `q` 为空、超长、`limit` 越界及非法 `role`。

前端（`apps/web/test`）：搜索 store 的防抖与过期响应丢弃；侧栏在有命中时渲染"消息"组并去重；查找条的 n/m 计数与导航；快捷键注册不与现有冲突。

实现选型门禁：锁定驱动后，在 macOS arm64/x64、Windows x64、Linux x64 上以 `CGO_ENABLED=0` 构建，并实际执行 FTS5/trigram、中文短词回退和 context 取消测试。手工验收 100 会话 profile 的冷启动、搜索、跳转与归档过滤。

## 13. 分期与文件级实施清单

### 阶段 1：索引与侧栏

| 文件 | 改动 |
|---|---|
| `apps/runtime/internal/search/index.go`（新增） | `Index`、单写入者、查询与关闭；同目录拆分 SQL schema、回填和恢复职责 |
| `apps/runtime/internal/search/segments.go`（新增） | `ReplayRecord` 到搜索段的纯转换；复用现有投影标题与附件规则 |
| `apps/runtime/internal/store/search.go`（新增）、`sessions.go` | 变化订阅、不可变快照和按代次批量读取；不导出 cache 指针 |
| `apps/runtime/internal/app/app.go`、`sessions.go` | 组合索引、路由、取消与关停 |
| `apps/runtime/go.mod`、`go.sum` | 锁定经过四平台验证的 SQLite 驱动及传递依赖 |
| `packages/protocol/src/sessions.ts`、`methods.ts`、`index.ts` | 类型、方法、校验 |
| `apps/web/src/features/sessions/search.ts` | store：查询、防抖、序号、结果、索引状态 |
| `apps/web/src/features/sessions/store.ts` | `revealAfterOpen` 与待定表，`open()` 末尾消费 |
| `apps/web/src/app/shell/AppSidebar.tsx`、`sidebar.css` | "消息"组、跳转、索引状态提示 |
| `apps/web/src/shared/i18n/locales/*.ts` | 文案 |
| `docs/ARCHITECTURE.md`、`docs/UI-ARCHITECTURE.md`、`docs/LOCAL-STORAGE.md` | 方法表与文件树 |

### 阶段 2：面板与会话内查找

| 文件 | 改动 |
|---|---|
| `apps/web/src/features/sessions/SearchPalette.tsx`、`search.css` | 全局面板、键盘导航、过滤条 |
| `apps/web/src/features/sessions/FindBar.tsx` | 查找条、n/m、Custom Highlight |
| `apps/web/src/features/sessions/TranscriptView.tsx` | 暴露"滚到位后"的回调给高亮用 |
| `apps/web/src/pages/SessionPage.tsx` | 组装查找条 |
| `apps/web/src/shared/hotkeys/registry.ts` | `search`、`find` |
| `apps/web/src/app/shell/AppShell.tsx` | 挂载面板 |
| 第二期可选 | 文字过滤语法、子会话折叠、思考与工具输出开关；Go `store.LocalConfig` 保存偏好 |

### 阶段 3：agent 工具

| 文件 | 改动 |
|---|---|
| `apps/runtime/internal/search/mcp.go`（新增） | `monkeyai-search` 的 MCP 适配与两个只读工具 |
| `apps/runtime/internal/app/app.go`、`session/capabilities.go` | 装配能力登记与会话资源配置，受偏好控制 |
| `apps/runtime/internal/store/localconfig.go` | `search.agent_tool` 偏好 |
| 设置页 | 开关与说明 |

### 阶段 4：语义检索（【目标】）

依赖网关 embedding 能力，先在 `BACKEND-INTEGRATION-REQUIREMENTS.md` 登记需求。

## 14. 风险与开放问题

- **跳转后的页面里没有那条消息**：`TranscriptView` 在加载结束后找不到 `data-message-id` 行就清掉目标。`jump` 模式按游标读页，正常能包含它；但索引里的 `offset` 来自旧代次时游标会被运行时拒绝。所以搜索响应里的 `cursor` 必须用当前代次现算，不能存编码后的字符串。
- **trigram 对短词无能为力**：LIKE 兜底在当前量级够用；重度用户需要 5.3 的第二列方案，指标是 LIKE 路径 p95 超过 100 ms。
- **SQL 与会话锁互相等待**：store 的通知只标记脏会话；快照、文件读取与数据库事务分别执行，并用 race 与并发延迟测试守住边界。
- **Web 版与手机**：运行时以后跑在容器里时索引跟着运行时走，协议不变；只是 Custom Highlight API 在非 Chromium 浏览器需要降级。
- **删除后迟到写入**：索引提交前核对会话存在性与代次；删除状态优先于旧队列项。重新创建同 ID 时按新代次重建，不能复活旧段。
