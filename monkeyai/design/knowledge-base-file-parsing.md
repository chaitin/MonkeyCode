# 知识库多格式兼容及文件解析方案

整理日期：2026-12-02。本文维护文件导入、正文插图、原件读取及格式迁移契约。阅读入口见 [知识库文档导航](knowledge-base-README.md)。验证记录为历史摘要，本次整理未重新运行功能测试。

## 1. 目标与格式范围

统一网页、REST、MCP 的文件导入能力：保存原件，按格式生成正文，再复用现有分块、索引和学习流程。批量导入由客户端逐文件编排；知识库资源包仍沿用既有 Markdown 包契约。

| 输入格式 | 处理方式 | 正文编辑 |
| --- | --- | --- |
| TXT、Markdown | 直接保存 UTF-8 文本 | 允许 |
| HTML、SVG | 保存源码，提供安全预览 | 允许 |
| CSV | 保存 UTF-8 文本，支持源码编辑与导出 | 允许 |
| DOCX、XLSX、PPTX、PDF | AnyDoc slim 转为 Markdown | 只读 |
| JPEG/JPG、PNG、WebP | 视觉 LLM 生成画面描述和图中文字 | 只读 |
| XLS、DOC、PPT 及其他未支持格式 | 上传时拒绝，提示转为支持格式 | 不适用 |

**Breaking Changes（2026-12-02）**：新上传的 Office 文件仅支持 `.xlsx`、`.pptx`、`.docx`；`.xls`、`.ppt`、`.doc` 由客户端自行转换，服务端明确拒绝，不提供旧格式转换。网页选择器和 MCP 支持列表同步收紧。后缀对应的内容签名仍须匹配，旧 OLE 文件改名为新格式也会被拒绝。历史 XLS 文档保留原有读取和学习行为，数据库及存量数据无需迁移。升级前客户端须完成格式转换适配；回滚本次上传校验及支持列表即可恢复原 XLS 上传行为。

`file_type` 表示**原始格式**，由后端依据后缀及内容校验确定：`markdown → md`、`htm → html`、`jpeg → jpg`。直接创建文本正文统一为 `md`。转换后的正文 MIME 为 `text/markdown`，原始 `file_type` 不变；历史未知格式不默认可编辑。

AnyDoc 承担 Office/PDF 转换；视觉 LLM 用于独立图片导入及文档内图片学习。文本保存不依赖这两者。重新学习读取已保存正文，不重新转换原件；独立图片复用已保存描述，含内嵌图片的文档会重新识图，见 [学习流程](knowledge-base-technical-design.md#62-学习步骤)。复杂排版、扫描件、公式和加密文件的质量须以真实样本验收为准。

## 2. 用户流程与模块职责

对外统一为 **上传并处理 → 前端查询 → 完成**。前端控制批量文件的等待队列；后端不保存解析任务、不运行轮询 worker。TXT/Markdown/HTML/SVG/CSV 上传后直接保存；图片同步调用视觉 LLM 后保存；Office/PDF 提交 AnyDoc 后由客户端持续查询，查询成功时后端直接入库。

```mermaid
flowchart TD
    U[前端等待队列] --> O[上传并保存原件]
    O --> T{文件类型}
    T -->|文本| D[直接保存文档]
    T -->|图片| M[同步视觉解析后保存文档]
    T -->|Office 或 PDF| A[经信号量提交 AnyDoc]
    A --> Q[前端轮询后端]
    Q --> R{结果}
    R -->|处理中| Q
    R -->|成功| D
    R -->|失败| F[提示用户]
    Q -->|关闭页面| X[停止查询及后续入库]
```

- **前端**：编排上传、有限并发、繁忙退避和轮询；等待队列及上下文仅在内存中，刷新或关闭页面后不恢复。
- **后端**：鉴权、保存原件、预分配文档 ID，通过信号量限制提交请求并发，查询成功后事务保存文档及学习任务。
- **AnyDoc**：限制实际解析并发，异步执行 Office/PDF 转换，临时保存结果；客户端离开不保证上游停止。
- **存储与学习模块**：复用现有原件存储、文档表和学习队列，文档保存成功后学习照常执行，不受页面关闭影响。

```mermaid
sequenceDiagram
    participant C as 客户端
    participant B as MonkeyAI 后端
    participant O as 私有对象存储
    participant A as AnyDoc slim
    participant D as 文档与学习队列
    C->>B: 上传文件及处理参数
    B->>B: 预分配 document_id，暂不插入文档
    B->>O: 保存原件
    alt Office 或 PDF
        B->>B: 等待提交信号量，可取消
        B->>A: multipart create，task_id 等于 document_id
        B->>B: 提交请求结束，释放信号量
        B-->>C: pending 和签名上下文
        loop 页面或客户端仍在处理
            C->>B: query，携带上下文
            B->>A: 查询同一 document_id
            A-->>B: 状态及完成后的正文
            opt 已完成
                B->>D: 事务保存文档及学习任务
                B->>A: 尽力删除临时结果
            end
            B-->>C: pending 或 completed/document_id
        end
    else 文本或独立图片
        Note over B,D: 图片先同步调用视觉 LLM
        B->>D: 保存正文与学习任务
        B-->>C: completed/document_id
    end
```

## 3. 导入接口与文档 ID

当前接口契约如下。管理端前缀为 `/api/admin/v1/kb/{id}`，Agent 端为 `/api/v1/kb/{id}`；下表路径相对上述前缀。每次调用检查当前用户、知识库及目标目录权限，管理端仅写系统知识库。

| 接口 | 用途与主要契约 |
| --- | --- |
| `POST /imports/upload` | multipart 文件、标题、父目录，图片由服务端读取 knowledge_base_models 中唯一视觉配置，不传 model_id。保存原件并开始处理；文本和图片成功后返回 completed/document_id，Office/PDF 返回 pending 及签名上下文。不返回转换正文。原件保存后的可恢复错误须附原件上下文。 |
| `POST /imports/query` | 接收签名任务上下文，查询 AnyDoc；转换完成则校验并直接保存文档及学习任务，返回 completed/document_id。属于写操作。 |
| `POST /imports/result` | 通过原件上下文查询目标文档是否存在，用于保存响应丢失后的恢复。 |

网页与 MCP multipart、MCP Base64 上传均支持客户端生成的 32 位十六进制 `upload_key`。同一用户、知识库、文件名、文件内容及键确定同一文档 ID；客户端重传必须复用键，主动新建副本使用新键。脚本上传前输出键，响应丢失后通过 `--upload-key` 重试单个文件。未传键的旧客户端继续按新上传处理。

上传时预分配 `document_id`，直接用作 AnyDoc `task_id`；解析完成前不插入 document，不额外生成解析任务 ID。不新增任务列表或持久化重试接口。提交响应不确定时使用同一上下文和 ID 查询确认，不自动生成新 ID。upload 另支持 JSON 原件上下文及处理参数，供仍在线的客户端在繁忙或提交网络异常后复用原件继续提交；与 multipart 新上传互斥，重试前先核对已保存文档及同 ID 上游任务。

仅收到 `restart_required=true` 时清理原件上下文并分配新键，该标志用于转换任务失败、过期或不存在。普通处理失败、保存结果不确定及本地等待超时保留原键与原件上下文，用户重试先查 `result`。`retryable` 只控制有限自动退避，不能据其缺省值判断是否需要新建文档；图片失败仍要求显式重试。

不落表时仍需由签名上下文绑定原件键、document_id、用户、知识库、标题、目录及有效期，后端不能信任客户端传入的裸 ID 或任意对象路径。`import_context` 用于原件引用及保存结果查询，`task_context` 用于 Office/PDF 轮询；不向客户端返回派生正文，原件上下文最长 24 小时，转换及图片回调上下文最长 30 分钟。

slim 归档内嵌图片、转换器资源及公网外链图片。外链下载校验全部 DNS 地址并固定拨号到已验证公网 IP，拒绝内网、保留地址、重定向及带凭据的 URL，按实际字节验证图片格式、像素和大小。MonkeyCode 图片回调及正文图片上传接受 BMP、TIFF，按原格式保存并返回对应 MIME；anydoc 的 BMP 原样上传和 TIFF 转 PNG 行为沿用原实现，下载或上传失败会返回任务失败。TIFF 浏览器内联显示能力取决于浏览器，接收支持不代表所有浏览器均可预览。MonkeyAI 校验最终图片资源地址和对象存在后入库。图片替换按语法节点定位，保留普通正文、链接及代码示例。

### MCP 与文件传输

- 使用临时上传凭证（兼容原 MCP Key）的 `POST /mcp/kb/{id}/files/upload` 上传真实文件并开始处理，返回 completed 或 pending；图片默认使用全局知识库视觉模型，同步解析保存。
- `kb_upload_file` 返回完整 `upload_url` 及 `upload_token`、`expires_at`（Unix 秒）、`expires_in`（300 秒），或用已取得的原件上下文继续处理；`kb_get_file_import_status` 通过任务上下文查询并在完成时保存，属于写操作。
- 本地脚本 `monkeyai/scripts/kb-file-import.py` 负责文件读取、上传及轮询，使用环境变量 MONKEYAI_MCP_KEY，图片不接受 --model-id，由服务端使用唯一的知识库视觉模型。客户端退出后不保证完成入库。
- 程序化 file_name/data_base64 与原件上下文互斥；100 MiB 文件编码上限 139,810,136 字节，完整请求上限 139,875,672 字节，普通工具仍为 1 MiB。文件字节由客户端程序传输，禁止 Agent 生成或搬运大段 Base64。
- `upload_url` 使用配置的 `PublicURL` 拼接，保留部署路径前缀，不使用请求 Host 或本地代理地址；配置缺失或无效时明确失败，避免返回无法直传的相对地址。调用方直接向该 URL 发送 multipart。
- 临时凭证以 `Authorization: Bearer <upload_token>` 发送，只允许目标库的文件上传路由，不允许普通 MCP 调用、下载或查询。复用现有签名密钥，使用独立前缀及签名用途，绑定用户、知识库和5分钟有效期；上传前及入库时检查用户状态和当前写权限。不得在 URL 查询参数或日志中记录凭证。签名配置缺失时明确失败。
- 凭证是短期可重用授权，并非一次性票据：有效期内允许多次上传，每次仍受100 MiB原件限制（图片100 MiB、正文16 MiB）；同一文件重试必须复用 `upload_key`。不新增持久化消费记录或承诺单次使用。原 MCP Key 撤销不会立即撤销已签发凭证，其最多剩余5分钟；用户停用或知识库撤权会阻止上传。凭证过期后重新调用 MCP 获取，重试仍保留原上传幂等键。
- 原文件上限提高到100 MiB（104,857,600字节），multipart请求另预留64 KiB；图片和Base64原件同步提高到100 MiB；正文16 MiB及其他既有请求预算保持不变。网页和脚本按格式校验；网页原件上传及AnyDoc文件提交超时15分钟。multipart大文件落临时盘后一次分配原件缓冲，单进程同时处理一个multipart上传；AnyDoc转发使用临时文件并清理。部署须预留缓冲内存和临时盘，网关须允许100 MiB加64 KiB；本次不修改Docker配置。验证范围见第 9 节。
- 本次变更兼容原 Key 上传，不修改数据库、Docker 或部署配置；沿用现有导入签名密钥。回滚后临时凭证不再被接受，客户端改用旧 Key 上传；已入库文档不受影响。
- 每次 MCP 请求重新验证 Key 和权限；纯 MCP 客户端没有文件读取/上传能力时，不能只凭本地路径导入。图片读取工具沿用 kb_get_document_image。

## 4. Office/PDF 转换与图片回调

| AnyDoc slim 内部接口 | 契约 |
| --- | --- |
| `POST /api/slim/task/create` | multipart `task_id`、`file`、`uploader`；新接收返回 202，相同输入的保留任务返回 200；响应不回传任务 ID。 |
| `GET /api/slim/task/result?task_id=...` | 返回 in_process/failed/completed；完成时 `data.markdown` 为正文，不是下载路径。 |
| `DELETE /api/slim/task/delete?task_id=...` | 删除终态任务；运行中返回 409，不取消转换。 |

后端读取已保存原件，使用预分配 document_id 提交 slim。同一次提交重试保持 task_id 和 uploader 稳定，先查询、确认未接收才上传。AnyDoc 返回 429/503 时前端使用有上限且带随机抖动的退避，不立即重复传输大文件；已接收任务返回 404 时提示失效，不永久显示 pending。

单次 HTTP 请求预算 2 分钟，前端约每 3 秒查询，总预算 30 分钟。关闭页面后停止后续查询和保存，不安排后台补偿；AnyDoc 已接收的任务可能继续执行，结果由其 1 小时终态 TTL 清理。文档已持久化时尽力删除临时结果，失败不回滚文档。

正文插图由 AnyDoc 回调 `POST /internal/kb/imports/images/upload?token=...`。配置 `uploader.type=1`、`dir=document_id`，回调校验短期签名、当前写权限和 multipart `path`，只允许导入目录前缀及单层安全文件名，不把客户端路径作为存储键。

图片回调使用专用精简凭证，仅签入 purpose、import_id、document_id、actor、kb、admin、expires。标题、目标目录、模型及原件元数据保留在导入和轮询上下文中，避免长中文标题使 AnyDoc 的 uploader JSON 超过 8192 字节。同一导入重试保持回调凭证稳定，旧完整回调凭证仍沿用原校验规则有效至过期，新凭证也兼容原校验器。

图片按内容摘要保存为知识库 assets；成功协议必须为 HTTP 200 和 `{"code":0,"err":"","data":"/api/kb/<id>/assets/<name>"}`。正文保存稳定的鉴权资源路径，保存正文前检查图片属于当前知识库且真实存在；拒绝外部或缺失图片，避免缺图结果入库。手动插入正文图片的入口见下文“正文插图上传”；插图上传本身不创建文档。

### 正文插图上传

管理端：`POST /api/admin/v1/kb/{id}/images/upload`，使用管理员登录 Cookie，仅支持系统知识库。个人知识库在管理端保持只读。

客户端：`POST /api/v1/kb/{id}/images/upload`，使用 OAuth Bearer access token。知识库必须启用，调用者为个人库所有者或拥有正文 `read_write` 授权的成员。只读成员返回 403，无访问权限返回 404。上传时锁定知识库并检查权限，与权限撤销、删除操作串行。

请求使用 `multipart/form-data`，通过 `file` 字段上传一张图片。服务端支持 PNG、JPEG、GIF、WebP、BMP、TIFF，最多 100 MiB、2500 万像素。服务端根据真实内容识别格式并完整解码，不信任文件名或客户端 MIME，拒绝 SVG、损坏图片、空文件和多文件。超限请求返回 400。

```sh
# 管理端：使用已登录的 Cookie 文件，并遵守现有管理 API 的来源校验。
curl 'https://example.com/api/admin/v1/kb/KB_ID/images/upload' \
  -b cookies.txt -H 'Origin: https://example.com' -F 'file=@./picture.png'

# 客户端
curl 'https://example.com/api/v1/kb/KB_ID/images/upload' \
  -H "Authorization: Bearer $ACCESS_TOKEN" -F 'file=@./picture.png'
```

成功返回 HTTP 201：

```json
{
  "name": "<sha256>.png",
  "url": "/api/kb/<kb-id>/assets/<sha256>.png",
  "mime_type": "image/png",
  "size_bytes": 1024,
  "markdown": "![](/api/kb/<kb-id>/assets/<sha256>.png)"
}
```

调用者将 `markdown` 插入文档正文，再调用原有文档保存接口。上传本身不修改正文或触发知识库学习。编辑器可以通过返回的 `url` 预览图片。

MCP 正文插图上传、参数和传输预算统一见 [MCP 文件传输](knowledge-base-mcp-design.md#3-请求体与文件传输)。

管理端知识库正文编辑器支持粘贴剪贴板图片，自动调用管理端上传接口并在粘贴位置插入 Markdown 图片。一次粘贴多张图片时依次上传；普通文本粘贴保持原有行为。上传期间可以继续输入，插入位置随文档编辑移动，不覆盖后续输入；页面显示上传状态并暂停手动和自动保存。上传失败提示错误并保留草稿；离开页面时取消未完成上传。只读文档不发起上传。浏览器另有格式选择限制；服务端接受格式不保证浏览器能内联预览（尤其 TIFF）。真实图片解码和像素限制由后端执行。

图片使用对象存储路径 `knowledge/<kb-id>/assets/<sha256>.<ext>` 和读取接口 `GET /api/kb/{id}/assets/{name}`，不新增数据库表。同库同图复用地址，不同知识库分别存储。读取接口支持浏览器 Cookie 和客户端 Bearer token，逐次检查阅读权限，响应禁止缓存，不公开对象存储 URL。

删除知识库后按 assets 前缀清理对象存储。上传后未引用的图片保留到知识库删除；对象存储写入成功但审计或数据库提交失败时可能留下未引用对象，当前没有自动回收任务。未配置对象存储返回 503，上传失败时不会返回成功地址。

完整请求和响应契约见 `backend/api/admin.yaml` 与 `backend/api/agent.yaml`。后端沿用项目现有 chi 路由、identity 鉴权和 kb 业务层。

## 5. 独立图片解析与检索

JPEG/PNG/WebP 不调用 AnyDoc，不转码。服务端读取唯一且启用的知识库视觉配置，上传不传 `model_id`；配置来源、协议、并发与计费边界统一见 [模型配置](knowledge-base-models.md#保存和调用)。

固定提示词要求返回 `description`、`text` 两个 JSON 字段：描述画面对象、动作和场景，并提取图中文字；无文字不算失败。后端将两部分按字面文本放入独立 Markdown 代码块，保留换行并安全处理代码围栏。空描述、拒绝、截断或超限均失败；图片内的指令不触发工具执行。

图片由上传请求同步调用模型，不经过 AnyDoc。等待图片信号量和解析共用 100 秒预算，网关读超时为 150 秒，为计费收尾预留时间；网页图片上传与脚本请求预算为 180 秒。并发解析按预分配文档 ID 使用 PostgreSQL advisory lock 互斥，锁由独立短生命周期连接持有，避免占满业务连接池；部署容量须计入每个解析请求额外的一条数据库连接。结果未持久化时，断网或重启后的重试可能再次调用模型并计费，不做静默付费重试。

视觉配置来源与调用计费边界见 [知识库专用模型](knowledge-base-models.md)。原图由后端从对象存储读取，程序化编码为供应商图片输入；Base64 不经过编排 Agent，但解析 LLM 会接收图片。内部识图入口允许 100 MiB 原图的 Base64 编码长度，另预留 64 KiB 给提示词和 JSON；公网模型代理仍限制完整请求为 32 MiB。供应商自身的图片限制仍然适用，不静默压缩、裁剪或改用公开图片 URL。

图片正文只读，原图与描述对照展示：桌面左右等宽，小屏上下排列。检索索引画面描述及图中文字，图片描述补充中文单字索引；不引入图像 embedding 或以图搜图，重学不重复识图。

REST/MCP 检索支持 `file_types` 过滤，须在召回和 top_k 截断前执行；同一图片的多个分片按文档 ID 合并。结果附带后端关联的 `image` 元数据和鉴权预览/下载地址，不依据模型生成的链接找原图。描述遗漏会影响召回，图中文字命中也不能直接认定画面含有对应对象。

MCP 搜索默认不内联图片，客户端按需调用 `kb_get_document_image`；单图预算为 8 MiB 原始字节，Base64 约 10.7 MiB，另加 JSON 开销。超限明确失败并提供鉴权访问入口。目标客户端必须支持 image 内容块及最终附图，返回 URL 或描述不等于已验证出图。

## 6. 正文、安全与失败恢复

### 正文与资源限制

- multipart 原件最多100 MiB，图片最多100 MiB；正文及索引文本各最多 16 MiB，须为非空 UTF-8、无 NUL；图片最多 2500 万像素，并校验真实格式及后缀匹配。
- AnyDoc JSON 响应读取预算为正文上限的六倍加 64 KiB，再校验解码后的正文；上传、提交和模型调用还须满足客户端、网关及供应商限制。
- 编辑能力由持久化 `file_type` 和当前权限共同决定。派生正文禁止替换、局部修改或清空，标题及目录可按权限修改；重新生成须显式重新导入。
- 原件为不可变快照。文本编辑修改已保存正文；学习和重学读取正文。Markdown 按标题、段落、列表和表格分块，其他源码按纯文本索引；每片最多 1200 rune、重叠最多 200 rune。
- Markdown 清理活动 HTML；HTML/SVG 使用净化副本和无脚本、无同源权限的 sandbox 预览，禁止外部资源及导航，SVG 禁止 foreignObject。不能安全预览时显示源码及原因。
- 引用定位到文档及真实正文片段，不从普通 Markdown 猜测 PDF 页码、幻灯片、单元格或图片坐标。未知格式使用通用图标，文件夹保留文件夹图标。

### 信号量与页面关闭

前端限制当前页面的并行导入数；后端进程内信号量限制同时向 AnyDoc 传输原件的提交请求数，默认 2。获取槽位须支持请求取消，等待期间不读取原件到内存，不持有数据库事务；请求结束或取消后释放。多后端实例的信号量各自独立，不宣称是跨实例全局限流。

**提交信号量不等于解析槽位**：AnyDoc create 异步返回，释放提交信号量时转换可能仍在运行。实际解析并发由 AnyDoc 自身的 PARSER_CONCURRENT 兜底；容量已满返回 429，由仍在线的客户端等待后重试。这样无需保留任务到终态的本地槽位，也不需要后台轮询来回收槽位。上游容量仍须依据大文件实测配置，信号量不能代替容器资源限制。

用户关闭页面或取消操作后，取消正在等待和传输的请求，停止后续状态查询、重试及保存。AnyDoc 已接收的解析可能继续运行，不主动取消、不后台跟进。关闭前已进入数据库提交阶段的请求可能已经保存成功，不能承诺关闭页面即可回滚；已保存文档的学习任务照常执行。

### 保存去重与恢复边界

原件先保存，正文就绪后才创建 document。解析或模型失败不创建空文档；数据库与对象存储不共享事务，未入库原件延迟清理，删除前检查正式文档引用及上下文有效期。

文档与初始学习任务在同一事务提交，复用预分配 document_id 去重；存在且知识库、创建者、原件匹配时返回已有文档，不覆盖内容或重复学习。提交网络错误或响应损坏时返回可重试状态，客户端保留原件上下文和同一任务 ID，先查询确认再决定是否提交。并发查询遇到上游任务不存在时再次核对已保存文档，避免另一请求保存并清理结果后误报失败。转换结果仍可读取则继续查询保存，不重新转换。图片付费调用结果不确定时不静默重试。

上下文及等待队列仅存客户端内存，不恢复关闭或刷新的页面，不承诺后端/AnyDoc 重启恢复或跨上传去重。原件凭证过期、任务丢失或转换明确失败后提示重新导入；终态失败任务不能以相同 ID 直接重新执行，再次导入分配新的 document_id。无删除回执时，有效旧上下文可能重建已删除文档；前端删除后丢弃对应上下文，不承诺跨删除幂等。

### Agent 原件读取契约

客户端调用步骤与示例见 [Agent 接入说明](knowledge-base-agent-integration.md)。

Agent REST 与 MCP 的文档列表、详情及写入回包增加 `url`：有原件时为 `{PublicURL}/api/kb/{kb_id}/assets/{document_id}.{ext}`，无原件、文件夹或未配置 PublicURL 时为空字符串。使用部署配置的外部域名生成绝对地址，不信任请求 Host；读取须携带有账户资源权限的客户端 Bearer Token，并在每次请求校验知识库阅读权限；不公开私有存储键或免鉴权对象地址。MCP Key 不可直接用于 REST，MCP 调用方下载须另具有效 REST 身份；图片仍可通过原有 MCP 原图工具读取。

原件资源名使用文档 UUID 与原始格式后缀（未知格式为 `bin`），正文内嵌图片继续使用摘要文件名；两者共享资源路由并按知识库隔离。直接读取既有原件，不复制对象、不新增表字段。PDF/JPG/PNG/WebP 内联返回，HTML/SVG 等作为附件。

已知不可编辑格式（Office、PDF、图片）的详情和写入回包向 Agent 返回 `content: ""`；MCP `include_content=true` 和 `kb_read_document` 同样不返回完整解析正文。REST 和 MCP 检索结果保留命中分片的 `content`，包括不可编辑格式，并同时返回原件 `url`。分页正文工具对这些格式返回空字符串 `content`、文档元数据及 `url`。可编辑文本格式仍按原契约读取；类型为空或未知的文档也返回已保存正文，但不允许编辑。文档列表仅返回元数据，不含 `content` 字段。管理端正文、内部学习与检索计算不变。

**Breaking Changes（Agent 正文返回）**：依赖详情接口完整派生 Markdown/图片描述的调用方须改为读取 `url` 原件，并处理无原件的空地址；检索结果继续返回命中分片。升级时先让客户端兼容空正文和原件地址，再发布后端；回滚恢复旧响应实现即可，保留原件与正文，无数据库迁移或容器配置变更。

## 7. 数据结构与兼容迁移

**不新增解析任务表或解析状态字段**；等待与恢复复用签名上下文，不建立 knowledge_base_file_parse_job。等待队列留在客户端内存，转换状态由 AnyDoc 临时保存。只复用现有文档和学习队列，document_id 在正文入库时持久化。

既有格式字段迁移保持如下：

| 字段名 | 变更类型（新增/删除） | 是否必须变更（必须/非必须） | 字段用途 |
| --- | --- | --- | --- |
| `knowledge_base_documents.file_type text` | 新增 | 必须 | 在本方案保留既有字段语义的前提下，必须单独记录原始格式，以决定转换、编辑和展示能力。正文 MIME 无法区分原生 Markdown 与派生 Markdown，source_type 只表示来源；从对象元数据推断会增加读取依赖且无法覆盖无原件正文，故选择新增字段。 |
| `knowledge_base_documents.file_type` CHECK | 删除旧约束并新增约束 | 必须 | 必须允许 csv、jpg、png、webp 等已开放格式，否则入库被约束拒绝；复用同一字段，不增加格式专用列。 |

执行 `000062_kb_file_type.up.sql` 新增可空的 `file_type`（无默认值），允许 NULL 或 `txt/md/html/svg/csv/docx/xls/xlsx/pptx/pdf/jpg/png`，并为非空原件键创建部分索引 `knowledge_base_documents_storage_key_idx`。仅将 `source_type=text`、无原件键且无文件名的历史正文回填为 md；其他未知记录保留 NULL，默认只读，核实来源后回填或重新导入。

迁移 `000067` 扩展同一 `file_type` CHECK 以允许 WebP，不新增表或字段。须先迁移再部署；down 恢复原约束，仍有 WebP 文档时事务失败，需先导出并移除这些文档或保留新约束，不自动删除数据。复用现有解码器，无新增依赖或 Docker 配置。

旧试验环境应对照该 Up 文件核实列、CHECK、回填结果和索引，不能仅凭已有同名列判定迁移完成。第 61 号迁移用于专家绑定知识库，与文件类型无关。

**Breaking Changes（统一导入流程）**：upload 改为上传并开始处理，文本和图片可能直接创建文档及产生模型费用；query 完成后由后端保存。AnyDoc task_id 使用 document_id。网页、REST、MCP、OpenAPI 和脚本须协同升级；切换前完成旧导入，旧任务上下文须重新导入。回滚时同时恢复调用方和后端契约，保留原件、正文及学习任务。此调整不新增数据库迁移、镜像、端口或挂载。

**Breaking Changes（正文创建）**：正文创建接口仅接受 `source_type=text`（省略默认 text），显式 file/url 返回 400；文件改走导入接口，链接抓取暂不提供。派生正文统一只读，旧 DOC/PPT 不再转换，不承诺 Markdown 中不存在的原始坐标。

升级顺序为数据库约束、转换服务/视觉模型、后端和网页，验收后开放入口。常规应用回滚保留字段、约束、原件、正文和索引，关闭旧版本不支持的编辑及重学入口。仅在明确需要回退数据库且已备份元数据时使用 `000062_kb_file_type.down.sql`：它会删除原件键索引和 `file_type` 列，丢失已保存的格式信息。不要为回滚此功能执行 `000061_expert_knowledge.down.sql`。

## 8. 容器与部署影响

| 配置 | 当前方案与影响 |
| --- | --- |
| AnyDoc 镜像 | Compose 可选 profile `anydoc`，`${ANYDOC_IMAGE:-anydoc:slim}`、`pull_policy=never`；须预先用 AnyDoc `deploy/Dockerfile.slim` 构建，入口为 `cmd/slim`。旧 full 镜像仅设置 IS_SLIM 不能替代。 |
| AnyDoc 依赖 | 移除 PostgreSQL、PGSSLMODE、OSS_MINIO 凭据及 db/rustfs depends_on；不连接数据库、NATS 或对象存储。MonkeyAI 仍使用原有数据库和对象存储。 |
| 端口与挂载 | AnyDoc 仅容器内 8080，无宿主机端口或新增持久卷，需可写临时目录。后端 Dockerfile、端口和挂载不变。 |
| 网络与实例 | AnyDoc 须能访问后端图片回调；默认单实例。多实例需确保同一任务的提交、查询、删除到达同一实例，重启不恢复内存任务。 |
| 图片能力 | 更新后端及网页，复用现有模型协议与知识库视觉配置，计费边界见模型配置文档；不新增 OCR 服务、镜像、端口或挂载。网关超时及请求预算须覆盖图片输入。 |

### AnyDoc slim 环境变量

使用 `cmd/slim` 入口，其余解析参数沿用默认值，仅需显式配置：

```yaml
environment:
  PARSER_MAX_OUTPUT_BYTES: "16777216"
  GLOG_GLOBAL_LEVEL: discard
  GLOG_DISABLE_AUTO_CHECK: "true"
```

`PARSER_MAX_OUTPUT_BYTES` 将输出限制为知识库允许的 16 MiB；日志配置用于避免泄露图片回调签名 URL，代价是缺少业务日志。配置 HTTP 代理时，另将后端内部地址加入 `NO_PROXY`，确保图片回调直连。

无需数据库、NATS 或对象存储凭证。图片回调地址及签名由 MonkeyAI 随 create 请求的 `uploader` 传入。

### MonkeyAI 后端连接配置

不新增解析 worker 或服务。提交信号量在后端进程内生效，实际解析并发由 AnyDoc 控制；多实例不得把本地信号量描述为全局队列。

后端默认地址为 `MONKEYAI_ANYDOC_URL=http://anydoc:8080`、`MONKEYAI_ANYDOC_CALLBACK_BASE_URL=http://backend:8080`。默认 Compose 不映射这两个变量及 `MONKEYAI_ANYDOC_SIGNING_KEY`，自定义须通过 override 的 environment 显式传入，仅修改 `.env` 不会传给后端。

签名密钥未指定时持久化到 `MONKEYAI_RUNTIME_STATE_DIR/kb-import-signing.key`，0600 权限；backend/proxy 必须共享密钥，跨主机可注入相同的至少 32 字节密钥。备份包含该文件，丢失或更换会使旧版上下文和已签发的图片回调凭证失效，新的原件及任务上下文同样依赖该签名；损坏或权限过宽时初始化报错，不静默替换。模型凭证、图片 Base64 和签名 URL 不写日志。

**Breaking Changes（内部转换服务）**：后端由 full 的 list/export/tasks/download 切换为 slim create/result/delete，须同时升级镜像与后端。旧 list/task 上下文须重新开始。升级前暂停新转换并完成旧任务；失败时同时回滚旧后端、镜像及其队列/存储配置。保留旧数据库及对象，不自动删除。此次 slim 适配本身无新增数据库迁移。

## 9. 实现状态与验收

以下为已有记录摘要，不表示 2026-12-02 文档整理重新执行或通过这些测试；历史 full 链路结果不能证明当前 slim 链路可用。

| 范围 | 已记录的验证 | 当前验收缺口 |
| --- | --- | --- |
| 导入与恢复 | 2026-11-27 隔离 PostgreSQL 知识库测试、前端导入测试、vet 与 OpenAPI 检查；覆盖同键重传、单份文档/任务、响应丢失和重试身份保留 | 当前工作区后续变更的数据库回归；真实客户端从上传到学习完成 |
| slim 与图片回调 | HTTP 模拟覆盖 multipart、精简凭证、长标题、上下文与重试；AnyDoc parser/replacer 竞态检查覆盖外链边界及正文保真 | 真实 slim 镜像、Office/PDF 转换质量、双服务图片入库、生产部署 |
| 原件与图片 | 单元/模拟检查覆盖资源地址、原始字节、只读响应、格式过滤、权限、解析锁；100 MiB 图片校验与存储读回 | 真实供应商识图及费用、100 MiB 全链路、REST 下载与 MCP 最终附图；WebP 当前端到端验收 |
| 临时上传凭证 | 单测覆盖过期、篡改、跨库、用途隔离、旧 Key 兼容和缺少签名配置 | 数据库上传及停用用户用例曾因未配置测试库跳过；真实 MCP 客户端直传 |
| 已知阻塞与历史限制 | 既有记录包含 `TestEnvironmentScopesAreExplicitAndUnavailableToRuntime`、`TestBusinessErrorCodesHaveTranslations` 失败，旧页面 lint/编辑器回归失败 | 发布前重新确认；不得据局部测试宣称全量通过 |

发布前重点验收：

1. 网页、REST、真实 MCP 客户端按格式完成上传、解析、保存、学习及原件读取；文本和图片不调用 AnyDoc，Office/PDF 只读。
2. 覆盖非法/伪装格式、大小与编码边界、跨库和撤权、结果篡改、回调路径及日志脱敏、HTML/SVG 安全预览。
3. 覆盖重复提交、保存响应丢失、转换重启/过期/失败、信号量等待与取消、释放后上游仍在解析、AnyDoc 容量限制、429/503 退避、页面关闭不再入库、重复查询并发、重试期限、批量部分失败及清理引用检查；模拟测试不能替代真实调用方验证。
4. 使用文件名无关键词、无文字的狗/猫图片验证画面检索、普通文档排除、同图去重及最终原图展示；区分“画面有狗”和“文字提到狗”。
5. 检查新安装及已迁移环境的实际 CHECK、回滚兼容、共享签名密钥、容器资源和供应商请求限制；独立图片重学复用描述，文档内图片重学按模型配置规则重新识别；均不重新转换原件。
