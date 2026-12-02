# 百智办公知识库技术设计（按当前实现整理）

> 整理日期：2026-12-02。本文维护总体架构、学习与检索机制；专题契约见 [知识库文档导航](knowledge-base-README.md)。按当前工作区整理不代表已发布或端到端验收通过。

MCP 相关设计、接口、权限与调用边界统一见 [知识库 MCP 设计](knowledge-base-mcp-design.md)。

## 1. 功能范围

视觉模型独立存于 `knowledge_base_models`，向量模型继续使用 `models`；配置入口统一在知识库页面，详见 [知识库专用模型](knowledge-base-models.md)。

知识库采用 PostgreSQL 持久化文档、分片和异步任务，提供独立于 embedding 的全文检索，并在具备向量能力时执行混合检索。客户端显式调用知识库接口，知识库模块不自动向模型上下文注入内容。

| 能力 | 当前实现 |
| --- | --- |
| 知识库管理 | 系统/个人知识库、授权、标签、启停、详情、文档统计和索引任务汇总 |
| 文档输入 | 直接创建文本或统一文件导入；文件保留原件，按格式生成正文，详见文件解析方案 |
| 文档学习 | PostgreSQL 持久化队列；切分、分词、全文索引、可选向量化；更新和重试重新入队 |
| 向量模型 | 知识库配置入口管理向量与视觉模型；绑定及索引维护见下文和模型配置方案 |
| 检索 | lexical / hybrid 自动选择、weighted RRF、向量失败降级、多知识库召回和文档去重限制 |
| 管理端查看文档 | 独立路由，Markdown 源码/预览/分屏，保存后重新学习；个人知识库只读 |
| 尚未提供 | 独立 rerank 和向量 ANN 索引 |

管理端批量操作栏在“全选”右侧提供“全选文件”：以当前搜索过滤后的文档树为范围，递归选择所有非文件夹节点（包含折叠目录内的文件），替换原有选择并排除文件夹；无文件或批量请求进行中时禁用。沿用已有批量操作权限和接口，不改变数据库及部署配置。

全文检索是基础能力：没有可用向量模型时，文档仍可学习并检索。`embedding_model_id` 和 `embedding_dimension` 是后端维护的索引元数据，当前管理端创建/编辑知识库不提供模型选择器。

```mermaid
flowchart LR
    A[选择有权限的知识库] --> B[创建文本或导入文件]
    B --> C[保存文档与学习任务]
    C --> D[查看学习状态]
    D --> E[检索与引用]
    E --> F[读取正文或原件]
    D --> G[按权限编辑或重新学习]
    G --> C
```

## 2. 模块与依赖

当前后端使用 chi、pgx 和 sqlc，知识库复用现有 `resource` 基础设施；没有新增 GoFrame controller / logic 层。本文记录仓库现状，不另行引入框架或服务分层。

```mermaid
flowchart LR
    Admin[管理端] --> AdminAPI[Admin REST]
    Client[客户端] --> AgentAPI[Agent REST]
    AdminAPI --> KB[internal/kb]
    AgentAPI --> KB
    KB --> Resource[internal/resource 授权与资源管理]
    KB --> Worker[Learning Worker]
    Worker --> PG[(PostgreSQL + pgvector)]
    KB --> PG
    Client --> MCP[MCP]
    MCP --> KB
    KB --> Import[文件导入]
    Import --> AnyDoc[AnyDoc slim]
    Import --> Storage[私有对象存储]
    Import --> Vision[知识库视觉模型]
    Worker --> Vision
    KB --> Model[internal/model EmbedText]
    Worker --> Model
    Model --> Upstream[Embedding 上游]
```

| 代码位置（相对 `monkeyai/`） | 职责 |
| --- | --- |
| `backend/internal/kb/service.go` | 资源定义、创建校验、自动选模、统计装饰、访问控制和知识库删除 |
| `backend/internal/kb/embedding.go` | 学习任务执行前同步模型绑定；变更绑定、清空旧向量、创建模型重建任务 |
| `backend/internal/kb/admin.go` / `agent.go` | 注册管理端/客户端 REST，接收参数、执行权限校验、返回响应 |
| `backend/internal/kb/documents.go` | 文档 CRUD、文档分页过滤、用户文档权限、检索入口和参数归一化 |
| `backend/internal/kb/learning.go` / `learning_worker.go` | 切分、索引生成、任务消费、失败处理和过期任务隔离 |
| `backend/internal/kb/maintenance.go` | 手动模型切换、全库索引重建、词索引和向量更新 |
| `backend/internal/kb/retrieval.go` / `search.go` | 分词、通道决策、召回、weighted RRF、结果限制和降级 |
| `backend/internal/kb/mcp.go` / `dto.go` | MCP 协议与工具 schema、客户端字段投影 |
| `backend/internal/kb/query.sql` / `repository.go` | SQL 与资源仓储适配；`sqlc/` 为生成代码 |
| `backend/internal/model/embedding*.go` | 向量模型约束、上游探测、测试和 `EmbedText` |
| `backend/internal/app/app.go` | 依赖装配、REST/MCP 路由注册、启动和停止知识库 worker |
| `web/src/pages/admin/kb-page.tsx` | 知识库列表与文档列表弹窗、添加内容、学习状态和分片查看 |
| `web/src/pages/admin/kb-document-page.tsx` | 独立文档加载、权限判断、草稿、保存及返回导航 |
| `web/src/components/markdown-editor.tsx` | `@ctzhian/tiptap` Markdown 编辑器、主题适配和保存回调 |

## 3. 所有权与权限

授权规则、有效权限合并、撤权及协作冲突统一见 [权限方案](knowledge-base-permissions-design.md)；REST/MCP 调用示例见 [Agent 接入](knowledge-base-agent-integration.md)。内容读写权限不授予库设置、授权或整库删除权限。格式可编辑性与当前用户写权限须同时成立。

管理端通常只写系统知识库；重新学习是明确例外，管理员可对系统和个人知识库文档执行。服务端逐次检查知识库权限、文档归属及版本；学习任务的 revision/租约检查用于阻止旧任务写回，不代替客户端协作写入的版本条件。

## 4. 数据结构与迁移

### 4.1 核心表

| 表 | 主要字段与约束 |
| --- | --- |
| `knowledge_bases` | UUID 主键；名称、描述、所有权、owner/creator、启停、revision；可空模型 ID/维度；JSONB `fusion_config`；时间戳 |
| `knowledge_base_documents` | UUID 主键、`kb_id`、标题、正文、`source_type`、文件名/MIME/大小；状态、错误、chunk 数、revision、学习时间；`file_type`、原件 `storage_key`、`content_sha256` |
| `knowledge_base_chunks` | UUID 主键、知识库/文档 ID、从 0 开始的 `chunk_index`、正文、近似 token 数；`search_tokens`、`search_tsv`；可空 `embedding` / 模型 ID；JSONB metadata 和引用字段 |
| `knowledge_base_learning_jobs` | UUID 主键、知识库 ID、可空文档 ID、operation、status、attempts/max_attempts、可执行时间、锁时间/worker、错误与完成时间；可空文档 revision、目标模型 ID 和维度快照 |

关键索引包括 `(kb_id, document_id, chunk_index)` 唯一索引、`search_tsv` GIN 索引、模型 ID 索引和任务领取索引。`embedding` 使用未固定维度的 `vector` 列；当前没有 HNSW / IVFFlat 索引。

表间没有声明外键级联。服务层显式删除关联任务、分片、文档、授权和标签。SQL 中名为 `SoftDeleteKbDocument` / `SoftDeleteKbDocumentsByKb` 的查询实际执行 `DELETE`，属于硬删除。

`storage_key` 与 `content_sha256` 用于原件保存与校验；格式字段及约束迁移见文件解析方案。页码等引用元数据不能仅凭字段存在推断已填充，不从普通 Markdown 猜测原件坐标。

视觉配置独立表及字段用途见 [模型配置](knowledge-base-models.md#数据库变更)；协作权限元数据见 [权限迁移](knowledge-base-permissions-design.md#8-表结构调整记录)。这些专题是各自数据库变更、升级与回滚的维护位置。

### 4.2 迁移与部署

- `000038_embedding_model` 扩展模型类型和 embedding 配置。
- `000039_create_kb_tables` 一次建立四张知识库表、全文/向量字段、学习任务生命周期快照和索引，并扩展资源标签和授权类型约束。
- 迁移由外部 `migrate` CLI / Compose `migrate` 服务执行；后端在迁移服务成功后启动，不在业务启动过程中自动跑这些建表 SQL。
- `000039` 使用事务执行，失败时回滚；迁移版本统一由迁移工具的 `schema_migrations` 管理。
- 重复执行保护来自 `schema_migrations` 版本状态；应通过 `migrate up` 执行，不应直接重复执行建表 SQL。
- 数据库必须安装 pgvector 扩展，即使当前没有配置向量模型，迁移仍执行 `CREATE EXTENSION IF NOT EXISTS vector`。

从 `monkeyai/backend/` 执行迁移：

```sh
migrate -path migrations -database "$MONKEYAI_DATABASE_URL" up
migrate -path migrations -database "$MONKEYAI_DATABASE_URL" version
```

`000039` 的 down 会删除知识库相关表及全部知识库授权、标签；不是保留业务数据的回滚。

## 5. 向量模型选择与维护

### 5.1 模型能力

配置入口、上游协议、保存探测、模型变更影响及回滚统一见 [模型配置](knowledge-base-models.md)。本节仅维护知识库自动绑定及索引维护机制。

### 5.2 自动绑定

创建知识库时，`Service.validate` 调用 `SelectKbEmbeddingModel`，选择已启用、未删除、维度大于 0 的**系统** embedding 模型；没有可用模型则模型与维度为空。

不保存额外的自动绑定开关：`embedding_model_id IS NULL` 即表示未绑定，任何未绑定知识库都使用当前可用的系统 embedding 模型。

`SyncEmbeddingModels` 在 embedding 模型创建、更新、启停、删除后由模型服务 hook 主动触发，并在服务启动及每 5 秒周期扫描中补偿。同步只处理需要变化的候选知识库；每个学习任务执行前仍会调用单库 `syncEmbeddingModel` 复核。

1. 尚未绑定模型时，按 `created_at` 升序、ID 排序选择可用模型，并清空旧向量、逐文档排队补建。
2. 已绑定模型仍可用且维度一致时不重复排队。
3. 模型配置维度变化时保留模型 ID，更新维度、取消旧任务、清空全库向量，并逐文档重建。
4. 模型被禁用或删除时保留原模型 ID，但将有效维度置空、清空向量并取消任务。全文索引继续可检索，不自动切换到其他模型；重新启用同一模型后恢复绑定。

任务入队、文档状态和模型绑定在同一事务中完成。逐文档任务避免单篇失败阻塞整库，服务重启后继续消费持久化队列。

## 6. 文档与异步学习

### 6.0 统一学习状态与向量模型生命周期

“学习”指文档切分和检索索引生成，不会训练或修改向量模型。

顶部“已学习”数量仅统计文档节点中 `status = learned` 的记录，总数排除文件夹；待学习、学习中和失败不计入完成数。检索资格仍按已有分块判断，向量补建或失败时保留全文检索能力。

界面继续使用待学习、学习中、已学习、失败，不增加独立向量化状态；排队中的向量任务也显示“学习中”。没有绑定向量模型时，全文索引完成即为已学习；绑定了向量模型时，全文索引与当前模型对应的向量全部完成才为已学习。

| 场景 | 目标处理 | 文档展示 |
| --- | --- | --- |
| 未配置向量模型，新增或修改文档 | 切分并建立全文索引 | 待学习 → 学习中 → 已学习 |
| 已配置向量模型，新增或修改文档 | 建立全文索引，并生成当前模型对应的向量 | 待学习 → 学习中 → 已学习 |
| 历史文档已完成全文学习后，首次新增或启用可用向量模型 | 自动绑定受影响知识库，全部历史文档排队补建向量；复用已有分片与全文索引 | 入队即显示学习中，逐篇完成后恢复已学习 |
| 切换知识库绑定的向量模型 | 取消旧任务，停用旧向量，全部文档使用新模型重新向量化 | 学习中 → 已学习 |
| 删除或禁用当前向量模型 | 取消相关向量任务，停用旧向量，退回全文检索；不静默切换到其他模型 | 全文索引已完成的文档显示已学习；全文学习未完成或失败的文档保留对应状态 |
| 显式解绑且存在可用模型 | 清空绑定和旧向量，下一次同步自动选择可用模型并逐文档补建向量 | 短暂仅全文检索 → 学习中 → 已学习 |
| 删除或禁用后重新启用同一模型、显式重新配置模型 | 为受影响知识库恢复绑定，全部文档排队生成新向量 | 学习中 → 已学习 |
| 学习或向量化失败 | 记录错误并显示失败，允许按既有权限重试；显式重新学习会从原始正文重新切片并生成全部向量 | 失败 → 待学习 → 学习中 → 已学习 |

执行与一致性要求：

- 模型新增、重新启用等可用性变化由模型服务 hook 主动触发历史知识库同步，并在服务启动及每 5 秒后台扫描中补偿；事务内先取消该知识库旧活跃任务，再按文档创建新任务，避免重复触发产生重叠队列。
- 任何 `embedding_model_id IS NULL` 的知识库都自动选择可用模型；显式解绑不会关闭该行为。已绑定模型被删除或禁用时保留原模型 ID，保持全文检索且不自动选择另一个现存模型；重新启用同一模型或显式重新配置后再触发学习。
- 配置模型后，所有受影响文档在任务入队时即展示学习中；已有分片的文档仅补建向量，不重复切分和重建全文索引。此前尚未完成全文学习的文档仍执行完整学习。
- 向量学习或失败期间，已存在的全文分片继续参与检索，文档展示状态不单独决定分片是否可检索。模型切换时在事务内清空旧向量，旧模型结果不能继续参与召回。
- 配置了向量模型后，任一分片向量化失败都不能把文档标记为已学习；保留有效全文索引并显示失败，重试成功后才恢复已学习。
- 学习任务记录 `document_revision`、目标 `embedding_model_id` 和 `embedding_dimension`，写回前复核任务租约、文档版本和当前模型绑定。文档修改、模型切换、删除或解绑后，旧任务结果不得覆盖当前内容、恢复旧向量或重新绑定已移除的模型。
- 模型绑定、文档状态变化和任务入队应保持事务一致性；服务重启后继续处理持久化队列。

### 6.1 文档输入与更新

直接创建正文仅接受 `source_type=text`（省略默认）；文件使用统一导入入口，格式与大小限制见 [文件解析方案](knowledge-base-file-parsing.md)。直接创建要求标题及非空正文，文档与初始学习任务在同一事务提交。REST 完整 JSON 请求预算及 MCP 传输预算见 [请求体与文件传输](knowledge-base-mcp-design.md#3-请求体与文件传输)。

正文实际变化时，更新文档会在同一事务取消旧活跃任务、删除该文档的全部分片并创建 `relearn`，正文保存在 `content`；学习完成前全文和向量都不可检索，旧内容不会被召回。仅更新标题、文件名等元数据时直接保存，不使现有索引失效。空标题/正文会沿用旧值，不能通过传空串清空正文。文件来源不能改为文本来源，原文件名和 MIME 可以保留。显式“重新学习”（单篇、批量、REST/MCP）在同一事务取消旧任务、删除旧分片、递增 revision 并创建 `relearn`，无论此前是否已有分片、是否绑定向量模型，都从原始 `content` 重新进行内容提取、切片和索引构建（文档内图片重新识别，独立图片复用描述）；期间不召回旧分片，失败后可再次重新学习。模型配置变化触发的 `rebuild_vector` 仍复用分片。

### 6.2 学习步骤

```mermaid
sequenceDiagram
    participant C as 调用方
    participant API as 文档 API
    participant DB as PostgreSQL
    participant W as Learning Worker
    participant M as Model Service
    C->>API: 提交文档正文
    API->>DB: 事务写入文档 pending 与学习任务
    API-->>C: 返回 202
    W->>DB: 领取任务，递增 attempts 并记录 worker
    W->>DB: 同步知识库模型绑定
    W->>DB: 锁定文档，检查任务，将文档置 learning
    opt 文档含 Base64 图片或 Office/PDF 存储图片
        W->>W: 校验并转存 Base64 图片，或读取当前库图片资产
        W->>M: 视觉模型生成图片描述
        M-->>W: 描述文本
        W->>W: 在原图片位置替换为转义后的描述
    end
    opt HTML 文档
        W->>W: 学习副本提取正文，去除标签、CSS 和脚本
    end
    W->>W: 从学习副本切分与分词
    opt 具备向量能力
        W->>M: 逐片 EmbedText
        M-->>W: 向量或错误
    end
    W->>DB: 事务复核任务、文档 revision 与模型绑定
    W->>DB: 原子替换分片，文档置 learned
    W->>DB: 任务置 succeeded
```

- 新上传 PDF、DOCX、PPTX、XLSX 由 AnyDoc 转换为 Markdown 并将图片保存到知识库存储；学习和重新学习时，从转换正文中的 Markdown 行内/引用式图片与 HTML img 提取当前库资产，在原位置替换视觉描述后再切片、分词和向量化。历史 XLS 继续支持此学习路径。原始文件和已保存的 `content` 不变。只读取 `/api/kb/{当前库}/assets/{合法哈希文件名}`，复用访问权限、对象哈希、大小、真实格式和像素校验，不发起外链下载。跨库、非法引用保留失败占位；失败处理遵循模型配置规则，保留失败占位后继续学习。普通链接和代码示例不触发识图。历史文档重新学习即可应用，无需重新导入。
- 图片去重、并发、超时、重试及失败占位统一见 [模型调用规则](knowledge-base-models.md#保存和调用)。存储图片按 worker 逐张读取，不一次加载整篇所有图片字节。
- HTML、SVG、Markdown 学习的第一步是提取并校验 Base64 图片，转存后调用全局知识库视觉模型，在原图片位置替换为描述，再切片、分词和向量化。替换仅发生在内存中的学习副本；文档 `content` 始终保留原始内容，分片和向量使用描述文本，写回仍复核任务、revision 和模型绑定。
- 支持 HTML `img src`、SVG `image href/xlink:href`、Markdown 行内/引用式图片及内嵌 HTML 图片。 Markdown 与内嵌 HTML 图片统一基于原文定位后替换，生成的描述不参与后续图片扫描，避免描述中的代码围栏导致漏识别；代码示例仍不触发识图。引用定义中的图片数据也从学习副本移除。外链不下载；CSS/srcset 等不支持的内嵌位置明确失败，避免 Base64 进入索引。
- 复用正文图片校验及内容哈希存储；显式重学含内嵌图片的文档会重新识别，可能产生供应商费用。独立图片文档复用导入时保存的描述。原始正文不变，回滚学习代码后可重新学习重建索引；此学习调整无需数据库或 Docker 变更。验证摘要见 [模型配置验证](knowledge-base-models.md#验证)。
- 按 Unicode rune 切分，每片最多 1200 字符，重叠 200；切片前后去空白。
- `token_count` 是 `max(1, rune_count / 4)` 估算值，不是实际模型 tokenizer 结果。
- HTML 在图片描述替换后进行正文提取，再切片：移除标签和属性、注释、head/style/script/template/noscript/iframe/object/embed 内容，以及 hidden、aria-hidden=true 子树；保留正文和图片描述，解码实体，段落、换行和表格单元格保留文本边界。CSS 源码不进入分片、词索引或向量输入。此过程不运行浏览器、不下载资源、不计算 CSS 可见性；原始 `content` 不变。历史索引需要显式重新学习才生效，无数据库或部署配置变更。
- 每片始终生成词索引；未绑定可用模型时不调用向量服务。已绑定模型但 Embedder 不可用按向量失败处理。
- 普通学习中，单片 embedding 调用失败、维度不匹配或非有限数值时，该片保留正文和全文索引，向量为空，错误写入 `metadata.vector_error`（最多 500 字符）；其余成功分片保留向量，文档置 `failed` 并记录错误。
- 学习时跳过无法生成检索词的分片，不调用向量模型；有效分片连续编号。整篇为空或全部分片无检索词时仍学习成功，状态为 `learned`、分片数为 0，并清除旧分片和错误信息。词索引重建对历史无检索词分片写入空索引，不因此失败。正文更新会先删除旧分片，学习成功后在同一事务原子写入新分片；重新学习完成前不会召回旧分片。
- 文档删除会取消活跃任务并硬删除分片和文档；成功写回前检查当前任务、revision 和模型绑定，防止被删除/更新的数据被旧任务写回。

模型调用失败的 `error_message` 标明“视觉模型”或“向量模型”及已解析的模型名称。服务端日志记录 `model_kind`（`vision` / `embedding`）、模型 ID/名称、协议、HTTP 状态和上游错误响应体（含 HTTP 200 下的空向量、维度不一致或越界等响应校验失败）；响应体与错误文本各限制为 4096 字节（保持 UTF-8 完整），响应体超限标记 `upstream_body_truncated`。不主动记录请求正文、图片或认证头；上游回显的配置密钥先脱敏再截断。历史错误信息不回填，无数据库及部署配置变更。

### 6.3 队列与并发

| 项目 | 当前值/语义 |
| --- | --- |
| 每个服务实例 | 一个串行 worker；chunk embedding 也串行执行 |
| 空闲轮询 | 1 秒；执行过任务后立即尝试领取下一条 |
| 任务领取 | `FOR UPDATE SKIP LOCKED`，按创建时间、ID 排序 |
| 过期锁 | `running` 且 `locked_at` 超过 5 分钟可重新领取 |
| 重试 | 学习任务整体共用执行次数，包含视觉及向量失败；默认最多执行 3 次（首次 + 2 次重试），间隔 15 秒，耗尽后为 `failed` |
| 写回隔离 | 同时核对任务 ID、`attempts`、`locked_by` 和 `running` 状态 |
| 文档状态 | `pending`、`learning`、`learned`、`failed` |
| 任务状态 | `pending`、`running`、`succeeded`、`failed`、`canceled` |

任务每 30 秒续租，续期失败或租约失效时取消执行；完成写回前停止并等待心跳退出。过期任务仍可被其他实例领取，写回检查隔离旧尝试；取消不能保证上游已停止或未计费。文档失败与任务待重试是不同维度：任务重新入队时，文档可能先保持 `failed`，下次开始执行才再次变为 `learning`。

列表与详情的 `index_job_summary.failed` 统计当前 `status=failed` 且无待执行或执行中重试任务的文档，每篇只计一次；学习成功、删除或进入重试后不再计入，历史向量失败但任务成功结束的文档仍计入。历史失败任务保留用于排查，不参与此计数。`by_operation` 的失败数采用同一口径，归入最近关联任务的操作（无记录时为 `learn`）；`pending` / `running` 仍统计任务数。无需数据库迁移。

### 6.4 索引重建

| operation | 实际处理 |
| --- | --- |
| `learn` / `relearn` / `rebuild_parse` | 对保存的正文重新切分，重建词索引及可选向量；`rebuild_parse` 当前不调用外部文件解析器 |
| `rebuild_lexical` | 对已有分片的文档重新分词；同时把未完成全文学习的文档重新排队 |
| `rebuild_vector` | 清空当前向量后按文档创建补建任务；已有分片的文档只处理缺失或模型不匹配的分片 |
| `rebuild_model` | 切换模型后按文档重建向量；任务记录目标模型与维度，经维护接口使用该 operation 时要求 `model_id` |

维护接口按知识库调度，没有按 `document_ids` 选择重建的实现。词索引/向量重建与手动切模会恢复未完成全文学习的文档；已有分片的文档不会重复切分。

向量生成失败时保留已成功分片和全文索引，文档记录 `failed` 和失败原因；在同一事务同步当前任务的文档版本快照，避免本次失败写回递增 revision 导致重试被误判为过期。随后将错误返回 worker，按 6.3 节对同一学习任务重试，不单独给向量调用额外重试次数。普通学习/重新学习再次执行完整学习流程；向量补建仍只处理缺失或模型不匹配的分片。用户编辑、删除或取消任务仍受原有版本及租约校验保护。成功后文档恢复 `learned`，任务为 `succeeded`。不改写历史任务，无数据库迁移；回滚代码将恢复旧版本的向量失败处理行为。

## 7. 检索设计

```mermaid
flowchart TD
    Q["查询 query / kb_ids / top_k"] --> A["校验权限与参数<br/>最多 50 个知识库"]
    A --> T["分词：汉字双字、英文数字词<br/>最多 2048 个词"]
    T --> L["全文检索<br/>每库最多 50 片"]
    T --> D{"当前是否绑定<br/>可用向量模型"}
    D -- 否 --> F["weighted RRF 融合"]
    D -- 是 --> E["生成查询向量<br/>同模型单次请求复用"]
    E --> V{"向量通道可用"}
    V -- 是 --> C["向量检索<br/>每库最多 50 片"]
    V -- 否 --> X["标记降级<br/>degraded=true"]
    L --> F
    C --> F
    X --> F
    F --> S["按分数和 chunk ID 排序<br/>每文档最多 2 片，再取 top_k"]
    S --> R["返回 items、channels_used、fusion、warnings"]
```

### 7.1 输入和可见性

输入为 `{query, kb_ids?, top_k?, file_types?, filters?}`：

- `query` 去首尾空白，必填，最多 4000 个 Unicode 字符。
- `top_k <= 0` 使用默认 8，大于 20 拒绝；最终每个文档最多返回 2 个分片。
- 未指定 `kb_ids` 时搜索入口确定的可访问集合，最多 50 个 ID；显式包含无权限 ID 返回未找到。
- Agent REST 使用 `SearchLearnedWithResponse`，先限制到至少有一篇存在分片文档的知识库；管理端检索使用 `SearchWithResponse`，不做这个集合预筛选。两处 SQL 都直接按分片检索，不依赖文档展示状态。
- 图片 `file_types` 在召回前过滤，图片按文档去重，具体规则见 [独立图片检索](knowledge-base-file-parsing.md#5-独立图片解析与检索)。
- `filters` 尚未应用，存在候选通道的正常返回路径会附带 `filters_not_applied`。不要把它作为已生效的业务过滤器。
- 不定义 `search_mode`、`channels`、`disable_vector` 控制项；未实现严格拒绝这些未知 JSON 字段，不能宣称传入后必然报错。

### 7.2 分词与两路召回

分词先转小写，连续汉字使用相邻双字 bigram，单汉字保留单字，其他连续字母/数字作为词；去重后最多保留 2048 个词。不依赖外部分词服务。

lexical 将查询词用 `|` 连接为 OR 表达式，用 `to_tsquery('simple', ...)` 匹配 GIN 全文索引，按 `ts_rank_cd` 排序。vector 使用 pgvector cosine 距离 `<=>` 排序，只匹配当前绑定模型 ID 的非空向量。每个知识库的每个通道最多召回 50 个候选。

检索按知识库当前是否绑定可用向量模型选择通道：模型 ID 非空且维度大于 0 时使用 lexical + vector，否则只使用 lexical。这个判断读取已同步到知识库上的绑定状态，不在每次检索时重新扫描模型表；模型启用、禁用或删除后的绑定变化由后台同步维护。能力装饰本身不实时校验模型服务健康，上游调用失败时再降级。查询向量按模型 ID 在单次请求中复用成功结果，不跨请求缓存。

### 7.3 融合与降级

默认配置：

```json
{"type":"weighted_rrf","k":60,"weights":{"lexical":0.3,"vector":0.7}}
```

每个分片分数按其所属知识库的配置计算：

```text
score(chunk) = Σ weight(channel) / (k + rank(channel, chunk))
```

各通道排名从 1 开始，按 `chunk_id` 聚合，分数相同时按 chunk ID 排序，然后执行每文档最多 2 片和 `top_k` 截断。多库结果共同排序，不直接比较不同模型的原始 cosine 相似度。仅 lexical 时仍使用 RRF 分数，不将向量权重重新分配到词通道。

query embedding 或向量 SQL 失败时，相关知识库保留 lexical，响应 `degraded=true`、`warnings` 包含 `vector_channel_failed`。lexical SQL 失败直接返回错误。有向量能力但没有任何向量命中不等于通道异常，不自动标记降级。

响应包含 `query`、`retrieval_mode`、`channels_used`、`fusion`、`degraded`、`warnings` 和 `items`；结果包含知识库/文档/分片 ID、序号、正文、标题、RRF 分数、`retrieval_source=lexical|vector|both` 和 citation。citation 三个字段目前可能为空。

`fusion_config` 按当前归一化逻辑处理：负权重先归零，非正 `k` 回落默认值，再检查类型及权重是否同时为零。原文“所有非法负权重、非正 k 都直接拒绝”与代码不符。

## 8. REST 契约

完整接口、字段及状态码维护在 [管理端 OpenAPI](../backend/api/admin.yaml) 和 [Agent OpenAPI](../backend/api/agent.yaml)；客户端工作流见 [Agent 接入说明](knowledge-base-agent-integration.md)。沿用既有资源式路由，不为文档命名规则重写接口。

管理端前缀 `/api/admin/v1`，客户端前缀 `/api/v1`。资源 CRUD、文档读写、文件导入、正文插图、授权及索引维护按对应入口校验权限；客户端 DTO 不暴露私有存储键，完整授权仅向相应所有者提供。正文投影和原件 URL 见 [原件读取契约](knowledge-base-file-parsing.md#agent-原件读取契约)。

删除、移动、重新学习使用原生操作接口 body `ids`，单条也用数组，去重后最多 200 项，逐项检查 `succeeded/failed`。删除和移动使用 `/kb/{id}/documents/delete`、`/kb/{id}/documents/move`；管理端重学使用 `/kb/{id}/documents/restudy`，用户端使用 `/kb/documents/restudy` 并传 `kb_id`。协作删除/移动提供 `expected_revisions`；`prev_id/next_id` 仅用于单条排序。不存在 `/documents/batch` 或带文档 ID 路径的 REST 删除/重学入口。

## 9. 管理端文档页面

知识库主路由为 `/admin/resources/kb`。点击知识库仍以弹窗展示文档列表；“预览”和文本菜单中的“修改文本”进入独立路由：

```text
/admin/resources/kb/:kbId/documents/:documentId
```

- 页面并行加载文档详情和知识库详情，刷新或直接访问 URL 均可重新加载，加载失败显示错误，不挂载空编辑器。
- 复用 ragcloud 使用的 `@ctzhian/tiptap@3.0.4`，提供 Markdown 编辑、预览及分屏、工具栏和行号；页面通过 React lazy 按路由加载，编辑器主题随管理端明暗切换。
- 系统知识库按格式决定正文可编辑性，派生正文只读；个人知识库只读，默认预览并隐藏编辑工具栏及保存按钮。服务端仍执行独立权限检查。
- 保存调用既有文档 PUT，保留来源类型、文件名和 MIME，以 UTF-8 字节数填写大小；成功提示已保存并开始重新学习。
- 通过标题/正文与已加载文档比较显示未保存状态；保存期间禁用编辑，失败保留草稿。页面返回按钮遇到未保存修改时要求确认，刷新/关闭通过 `beforeunload` 提示；没有通用 SPA 导航拦截或草稿持久化。
- 返回 `/admin/resources/kb?kb=<id>`，列表页重新加载目标知识库与文档，恢复原知识库弹窗，包括个人知识库和不在当前列表页中的知识库。
- 文档处于 `pending` / `learning` 时，列表每 2.5 秒刷新；UI 将 pending 合并显示为“学习中”。

当前没有搜索测试 UI、融合参数编辑器、模型切换/解绑 UI、索引任务汇总面板和向量降级提示面板。后端返回字段不等于管理端已经展示对应功能。

## 10. 已知边界与验证

- 全文检索不依赖向量；模型绑定同步和上游健康检查不是实时一致，向量请求失败时按检索规则降级。
- 显式解绑仍会被自动绑定机制重新选择模型，不是长期关闭向量检索的开关。全库维护没有按 `document_ids` 筛选重建的能力。
- 历史记录指出索引重建 OpenAPI 的 `If-Match` 声明与非 `rebuild_model` 分支校验存在差异；本次未重新验证该接口，发布前需复核契约和实现。
- `filters` 不执行通用过滤；没有独立 rerank、query rewrite、Graph/Wiki 或 ANN 索引。
- 导入解析由在线客户端查询推进，学习由持久化队列执行，两者生命周期不同；恢复边界见文件解析方案。
- 当前不提供回收站和正文历史版本，删除后不能通过知识库恢复。

本次仅整理文档并核对相关源码，未重跑业务测试。文件导入及真实客户端验收见 [解析验收](knowledge-base-file-parsing.md#9-实现状态与验收)，模型与图片学习验证见 [模型配置](knowledge-base-models.md#验证)，MCP 验证见 [MCP 设计](knowledge-base-mcp-design.md#5-验证与兼容性)。历史局部通过记录不代表当前工作区全量或线上链路通过。
