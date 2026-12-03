# MonkeyAI Backend

[English](./README.en.md)

MonkeyAI 的统一 Go 后端，同时承接管理后台和 AI Work Agent 的请求。首期使用一个服务进程，两类调用方复用同一套业务逻辑和数据模型。

## 设计资源

`internal/designcatalog` 负责版本化发布包校验、逻辑源文件恢复、不可变快照及离线目录；`resourceimport` 负责分区发现、计划确认、回执与重试。资源 base 为 `/api/v1/design-resources`，JSON/ZIP 使用现有 Agent 认证，媒体使用独立短期 JWT。配置和管理员操作见 [设计资源导入指南](../design/design-resource-import.md)，接口定义见 `api/agent.yaml`、`api/admin.yaml`。

## 技术选型

| 领域 | 选型 |
| --- | --- |
| 语言 | Go 1.27 |
| HTTP | 标准库 `net/http` + `chi/v5` |
| API | REST、JSON、OpenAPI 3.1；模型流式响应透传上游 SSE |
| 数据库 | PostgreSQL、`pgx/v5`、`sqlc` |
| 数据迁移 | `golang-migrate/v4` 与显式 SQL |
| 配置 | 标准库 `os`、`flag`、`strconv` |
| 日志 | 标准库 `log/slog` |
| 性能分析 | 标准库 `net/http/pprof`，独立本机监听 |
| 鉴权 | 服务端 Session、可撤销 Opaque Token、Argon2id |
| 积分 | `shopspring/decimal` |
| 后台作业 | `context`、`time` 与 PostgreSQL 作业表 |
| 测试 | 标准库 `testing`、`httptest`，数据库集成测试按需使用 Testcontainers |

首期不引入 DI 容器、ORM、Redis、消息队列、ClickHouse 和独立向量数据库。知识检索优先使用 PostgreSQL 全文检索与 `pgvector`；双向实时通信确有需要时再引入 WebSocket。

## 目录结构

```text
backend/
├── api/                       # OpenAPI 等接口契约
├── cmd/
│   └── server/                # 唯一服务进程入口 main.go
├── docs/
│   └── adr/                   # 架构决策
├── internal/
│   ├── app/                   # 唯一集成点：启动、组装和生命周期
│   ├── httpapi/               # 公共路由、中间件和响应协议
│   ├── identity/              # 登录、用户、角色和分组
│   ├── apikey/                # Agent 调用密钥
│   ├── agentconfig/           # Agent 资源目录与专家依赖解析
│   ├── designcatalog/          # 设计快照、源文件、目录及媒体认证
│   ├── resource/              # 文件、标签、资源所有权和访问授权
│   ├── model/                 # 模型配置与调用入口
│   ├── proxy/                 # 模型协议代理与调用计费
│   ├── knowledge/             # 知识库与检索
│   ├── skill/                 # 技能包
│   ├── rule/                  # Agent 规则
│   ├── mcp/                   # MCP 服务与工具
│   ├── expert/                # 专家预设与资源组合
│   ├── session/               # 会话及模型、工具调用事实
│   ├── billing/               # 定价、额度、账户和流水
│   ├── audit/                 # 管理审计
│   ├── stats/                 # 实时状态和统计查询
│   ├── setting/               # 全局设置
│   ├── config/                # 配置加载
│   └── database/              # 数据库连接和事务基础能力
├── migrations/                # PostgreSQL 迁移
├── CONTEXT.md                 # 统一领域语言
└── go.mod
```

每个业务目录都是一个可独立分配给 AI 的工作单元，包含对应业务逻辑、HTTP handler、数据访问和测试。例如管理端创建模型与 Work Agent 获取模型都在 `model` 目录内实现。OpenAPI 契约按调用方集中维护为 `api/admin.yaml` 和 `api/agent.yaml`。

HTTP 路由按调用方使用两个稳定前缀：管理后台使用 `/api/admin/v1`，工作 Agent 使用 `/api/v1`；模型协议代理为兼容现有客户端保留 `/v1`。业务包分别向对应路由注册 handler，共享业务服务但不共享请求 DTO；`/healthz` 和 `/readyz` 位于 API 前缀之外，供部署平台探测。

## 包内组织

业务包先保持平铺，按职责拆文件：

```text
internal/model/
├── model.go                   # 业务对象
├── service.go                 # 业务逻辑
├── repository.go              # 数据访问接口
├── postgres.go                # PostgreSQL 实现
├── admin.go                   # 管理后台接口
├── agent.go                   # Work Agent 接口
├── query.sql                  # sqlc 查询
├── sqlc/                      # sqlc 生成的查询、参数和结果类型
└── service_test.go            # 就地测试
```

只有单个包已经过大且出现稳定子领域时才增加子目录，不预先创建 `domain/application/adapter` 等层级。

## AI 并行开发边界

一个业务任务默认只修改以下区域：

```text
internal/<feature>/**
migrations/<唯一版本>_<feature>_*.sql
```

- API 契约按调用方集中维护在 `api/admin.yaml` 和 `api/agent.yaml`，由集成任务统一修改和校验。
- SQL、sqlc 生成结果和测试留在对应业务目录，避免集中式 `repository`、`generated` 和 `test` 目录成为冲突热点。
- `go.mod`、`go.sum`、`internal/app`、`internal/httpapi`、`api/admin.yaml` 和 `api/agent.yaml` 是共享集成点，由单独的集成任务串行修改。
- 新业务包自行暴露路由注册入口，`app` 显式组装；禁止通过 `init` 隐式注册来规避集成步骤。
- 跨业务依赖的接口定义在使用方，接口保持最小；不得为了共享一个结构体就把业务类型移动到公共包。
- 并行任务不修改其他业务目录。确实需要跨目录变更时，拆成独立前置任务或交给集成任务。

## 依赖规则

- `cmd/server` 只负责启动和退出，依赖组装集中在 `app`。
- `httpapi` 只保存所有业务共用的路由、中间件和响应协议，具体处理器留在业务目录。
- Admin API 与 Agent API 只共享业务服务，不共享请求 DTO。
- 跨包调用通过使用方定义的小接口完成，禁止循环依赖。
- `proxy` 保留客户端兼容的 `/v1` 模型协议入口，通过自身定义的 `Resolver` 和 `UsageRecorder` 接口调用模型与会话能力。
- `database` 只提供连接与事务，具体 SQL 留在拥有该数据的业务包中。
- 后台定时作业先随 server 生命周期运行；只有出现独立扩缩容需求时再增加 worker。

## 工程约定

- API 契约按调用方维护两份 OpenAPI 源文档，并由集成任务统一校验。
- 路由使用 `chi/v5` 组织版本、调用方和中间件，处理器保持标准 `http.Handler` 接口。
- HTTP DTO 不直接充当业务对象。
- 测试与对应 Go 源码放在同一目录；暂不创建独立测试树。
- 首次部署从现有迁移历史升级时，主线历史保持原有 1–23 版本；当前工作树新增的远程执行结构统一由 `000024_remote_runtime` 和 `000025_remote_runtime_access_version` 执行。收敛前的旧迁移历史不能直接升级或通过 `force` 切换。详见 [迁移说明](migrations/README.md)。
- 后续迁移文件使用 `migrate create -ext sql -dir migrations -seq <feature>_<action>` 生成，采用默认六位递增序号。合并前必须检查序号未被其他分支占用；如有冲突，重新生成序号。已经发布的迁移不可改写。
- 不创建 `pkg`、`utils` 或 `common`；出现明确复用对象后再决定归属。

## Go 编码原则

- 以 Go 1.27 为最低语言版本；新特性能让归属更清晰、样板更少时优先使用，不为兼容旧版本保留冗余写法。
- 操作明确属于某个类型且需要额外类型参数时，优先使用泛型方法，而不是退回包级泛型辅助函数。
- 使用非指针匿名嵌入且字段唯一可访问时，结构体字面量直接初始化提升字段。
- 目标函数类型足以推断泛型实参时省略显式实例化，只有歧义或类型本身承载业务含义时才写出实参。
- 标准库已经覆盖需求时直接使用标准库，例如 `slices`、`maps`、`cmp`、`errors`、`net/http`、`encoding/json`、`log/slog`、`context` 和 `time`。
- 构造函数只接收必需依赖；可选配置统一使用返回接收者的链式 `WithXxx` 方法，不使用函数式 Option。
- 不创建只是转调、类型转换或重复标准库能力的小函数，也不为此引入工具函数库。
- 短函数如果封装了明确业务规则仍应保留；判断标准是有没有独立业务语义，而不是代码行数。
- 手写 Go 文件使用简短的连续小写名称，优先通过包边界消除冗长命名；下划线保留给 `_test.go`、GOOS/GOARCH 构建后缀及生成工具要求的文件名。

## 本地启动

启动前提供 PostgreSQL 连接地址，以及 `MONKEYAI_S3_ENDPOINT`、`MONKEYAI_S3_ACCESS_KEY` 和 `MONKEYAI_S3_SECRET_KEY`。服务在启动流程中检查并按需创建资源 Bucket，初始化限时 1 分钟，失败则退出；凭据需具备 Bucket 访问权限及首次建桶所需的 `s3:CreateBucket` 权限（详见上层 README）：

```bash
export MONKEYAI_DATABASE_URL='postgres://monkeyai:password@127.0.0.1:5432/monkeyai?sslmode=disable'
go run ./cmd/server
```

可选环境变量为 `MONKEYAI_HTTP_ADDR`、`MONKEYAI_PPROF_ADDR`、`MONKEYAI_SHUTDOWN_TIMEOUT`、`MONKEYAI_LOG_LEVEL` 和 `MONKEYAI_PUBLIC_URL`，对应命令行参数可通过 `go run ./cmd/server -h` 查看。安全日志、请求关联、去重参数、计数及容器日志轮转见[运行日志说明](docs/logging.md)，验证范围和性能数据见[验收记录](docs/logging-validation.md)。`MONKEYAI_PUBLIC_URL` 是管理页面和 API 共用的对外访问地址，统一用于 OAuth 回调、元数据和登录后的页面跳转，默认 `http://localhost:8080`，支持公网和内网 HTTP(S) 根地址。

前后端分别启动时，将后端的 `MONKEYAI_PUBLIC_URL` 设置为浏览器访问的 Vite 地址，例如 `http://localhost:5173`。Vite 将 `/api`、`/oauth`、`/mcp`、`/v1` 和 OAuth 元数据请求代理到后端；后端实际监听地址仍由 `MONKEYAI_HTTP_ADDR` 配置，开发代理目标由 `MONKEYAI_DEV_BACKEND_URL` 配置，默认 `http://localhost:8080`。

空数据库首次启动时，必须通过 `MONKEYAI_INITIAL_ADMIN_EMAIL` 和 `MONKEYAI_INITIAL_ADMIN_PASSWORD` 创建管理员账号，可选 `MONKEYAI_INITIAL_ADMIN_NAME` 设置显示名称。密码至少 12 个字符；未配置时服务会拒绝启动，避免产生无法管理的实例。服务只在用户表为空时创建账号，不会在后续启动时重置密码。创建完成后应移除密码环境变量。完整登录流程见 [`../design/agent-auth-settings.md`](../design/agent-auth-settings.md)。

忘记管理员密码时，在相同数据库配置下运行：

```bash
go run ./cmd/server reset
# 编译后的程序：./monkeyai-server reset
```

命令优先重置 `admin@baizhi.cloud`；未找到该管理员时，会提示填写一个现有管理员的邮箱。成功后输出账号邮箱和 16 位随机新密码，并撤销该账号的旧会话、OAuth 令牌、授权码及登录/重置验证码。只修改现有管理员的密码，不创建账号、不修改角色或启停状态。命令仅需 `MONKEYAI_DATABASE_URL`，也可通过 `reset --database-url 'postgres://...'` 指定，无需启动 HTTP、S3 或远程执行服务。供私有后端复用的 `server.Run` 同样支持此命令；自定义启动器应在日志控制 socket、License 等初始化之前调用 `server.Reset`，以便服务运行时也能执行恢复命令。

服务提供 `/healthz` 存活检查和 `/readyz` 数据库及 RustFS Bucket 就绪检查。pprof 默认单独监听 `127.0.0.1:6060`，入口为 `/debug/pprof/`，不对业务端口暴露。

模型用量估算器仅引用原始请求，在缺少上游输入用量时才解析输入；可信的非流式用量不再构建无用的输出估算对象。SSE 的用量、估算和首 token 判断共用当前事件的字段视图；视图借用输入字节，不能修改输入或跨下一次事件读取复用。重名字段、大小写别名和异常事件保留原有解析、部分用量及错误诊断语义。

模型名重写保持原先 JSON 编码字节；资源及计费请求哈希使用标准库流式编码，但显式保留 v1 JSON 选项和编码失败行为，避免改变已保存的目录版本或计费幂等哈希。

## 端点桥接

`/api/v1/endpoints` 提供当前用户的端点管理，`/api/v1/endpoints/connect` 使用原生客户端 OAuth Bearer 升级为 WebSocket；不接受 Cookie、调用密钥或 URL token。完整协议见 [单进程端点桥接设计](../design/endpoint-bridge-design.md)，HTTP 契约见 `api/agent.yaml`。

多设备远程执行的增量改造见 [后端实现方案](../design/remote-runtime-backend-plan.md)，联调字段和签名规则见 [远程执行协议 v1](../design/remote-runtime-protocol.md)。设备证明、安装授权族、双通道隧道、目标票据和文件代理已实现，服务端默认开启；真实 Desktop 联合验收及外部发行状态以方案中的记录为准。以下先说明原有 JSON 桥接。

只支持一个后端进程：PostgreSQL 保存端点资料，在线连接、队列与路由仅在内存中；不引入 Redis。发布须先停止旧进程再启动新进程，禁止双进程滚动接入。进程重启不恢复在线状态和消息，客户端重新握手并查询业务状态；超时或断线的请求结果未知，不自动重发。

WebSocket 协议随 `MONKEYAI_PUBLIC_URL` 选择：HTTP 使用 WS，HTTPS 使用 WSS。非空 Origin 必须匹配 `MONKEYAI_PUBLIC_URL`，原生客户端可以省略。Nginx 和 Vite 已对桥接入口启用 Upgrade，代理空闲超时需大于心跳及等待窗口，默认 90 秒。应用退出时主动关闭桥接连接并使 `/readyz` 返回不可用。

`MONKEYAI_ENDPOINT_MAX_CONNECTIONS`（或 `-endpoint-max-connections`）默认 1000，包含等待 hello 的连接；每连接业务队列最多 64 条/2 MiB，需按内存预算下调连接数。每用户的设备数量不设上限，设备登记仍受频率限制。停用端点不是撤销设备登录授权；持有有效账号凭据可显式恢复。

access token 刷新后旧连接凭据失效，客户端应通过统一 OAuth 管理器轮换并重新连接。服务端每 30 秒复验一次，超时 5 秒；已知到期时间直接限制路由，数据库撤销或用户停用最多约 35 秒收敛。桥接不定义会话控制、文件操作等 Agent 业务方法。

纯协议测试运行 `go test ./internal/endpoint/...`；设置隔离的 `MONKEYAI_TEST_DATABASE_URL` 后，同一命令还覆盖真实数据库与 WebSocket，并可加 `-race` 验证并发路径。

## 远程执行中转

服务端默认开启，可用 `MONKEYAI_RUNTIME_RELAY=false` 显式关闭。未指定 `server_id` 或签名私钥时，首次启动在 `MONKEYAI_RUNTIME_STATE_DIR`（默认 `data/runtime`）原子生成 `identity.json`，之后复用同一标识和私钥；目录须可写并持久化，文件权限为 0600。损坏、不可读或无法保存时启动失败，不临时生成另一份身份。Compose 将项目目录的 `./data/runtime` 挂载到 `/app/runtime`，重启和容器重建保留身份。Backend 使用 UID 10001；直接使用 Compose 时先准备目录，安装器会自动处理：

```sh
mkdir -p data/runtime
sudo chown 10001:10001 data/runtime
chmod 700 data/runtime
```

文件 origin 默认沿用 `MONKEYAI_PUBLIC_URL`，公网和内网均支持 HTTP/HTTPS。Desktop 业务代理默认允许部署 origin 和 `app://monkeyai`；开发版必须显式配置实际来源及端口，例如 `MONKEYAI_RUNTIME_DESKTOP_ORIGINS=http://localhost:5173,http://127.0.0.1:5173`，不自动放开全部回环端口。Compose 会将该变量传给后端。

配置公开根地址即可，HTTP 对应 `ws://`，HTTPS 对应 `wss://`；如需独立文件域名或由部署系统管理身份，可显式覆盖：

```text
MONKEYAI_PUBLIC_URL=https://control.example.com
MONKEYAI_RUNTIME_FILES_ORIGIN=https://files.example.com
MONKEYAI_RUNTIME_SERVER_ID=<稳定 UUIDv4>
MONKEYAI_RUNTIME_SIGNING_KEY_FILE=/run/secrets/runtime-access.pem
```

显式私钥使用 Ed25519 PKCS8 PEM，经受限文件或只读挂载提供；配置该文件后不会在缺失时静默回退自动密钥。独立启动时需持久保存状态目录，删除状态会改变控制面身份。

可选 `MONKEYAI_RUNTIME_VERIFICATION_KEYS_FILE` 指向 `{"keys":[{"kid":"...","algorithm":"Ed25519","public_key":"..."}]}` 公钥集合，当前签名公钥自动发布。轮换时先把新公钥加入集合并发布，再切换私钥，旧公钥继续保留覆盖客户端缓存和有效租约的重叠期；单节点重启仍会中断隧道。

新入口为 `/api/v1/endpoint-bridge`、`/api/v1/endpoints/{machine_id}/connections`、DELETE 设备登记、`proxy/*` 和独立文件 origin；设备目录通过 `X-MAI-Runtime-API: 1` 返回新形状。新代理使用目标票据，设备管理使用 OAuth，文件另校验限定签名授权，不能互相替代。

分进程部署时，server 接收会话上报、API 密钥管理、OAuth、设备配对和设备管理请求；proxy 保留模型及 MCP 调用、设备隧道、连接票据、预览与文件传输。server 通过受限的本机控制套接字查询在线目录并通知 proxy 断连。升级时需同时更新入口、server 和 proxy，否则分流清单不一致会导致接口返回 404。

执行设备主动建立控制和数据两条 WebSocket/yamux，协议沿用公开地址的 WS/WSS 配置。控制面只转发，关闭观察流不取消目标已经受理的任务。托管关闭远程保留 Desktop 登录、公钥、网关密钥和认证宿主补传；旧 restore 不恢复新远程访问。

独立 runtime 使用 `monkeyai-runtime` client 的 RFC8628 设备授权：申请 `/oauth/device/authorization`，用户在 `/device` 明确批准，再轮询 `/oauth/token` 的 device grant。申请设备和公钥冻结，证明后才能发布或上报；运行方式切为 standalone 时保留原 machine/session，替换旧专用执行授权，保留 Desktop 自身登录。独立调用密钥限定本设备和授权族，撤销或替换授权后立即失效。

本人会话目录位于 GET `/api/v1/sessions` 和 `/api/v1/sessions/{id}`，要求 session:read 并遵循会话上报策略；stats 级不返回标题。仅认证宿主摘要进入目录，离线、旧 boot/epoch 或实时报告超时标记 stale。`session_index` 能力随策略动态发布。

[Nginx 配置](../web/nginx/app.conf) 已增加所需 Upgrade 和流式转发，文件及目标代理入口关闭 access/error 原始路径日志，业务诊断使用后端脱敏路由模板。共享文件 origin 强制下载；HTTP 执行预览需额外配置独立泛域名与证书：

```text
MONKEYAI_RUNTIME_PREVIEW_ORIGIN_TEMPLATE=https://{artifact}.preview.example.net
MONKEYAI_RUNTIME_PREVIEW_CERT_FILE=/run/secrets/preview/tls.crt
MONKEYAI_RUNTIME_PREVIEW_KEY_FILE=/run/secrets/preview/tls.key
```

将泛域名 DNS 指向预览入口，证书及私钥只读挂载到 admin；例如 Compose override 的 `services.admin.volumes` 添加 `./secrets/preview:/run/secrets/preview:ro`。内置 HTTP-01 ACME 不签发泛域名证书，需部署方提供或使用外部 TLS 网关。外部网关只将 `/preview/` 转发到后端，保持 Host 并关闭带 grant 路径的原始日志。

预览按 server/user/machine/session/artifact 派生独立域名，file grant 同时绑定 artifact 和 Host。HTTP 模式强制 opaque 无存储沙箱，禁止 Cookie、localStorage、IndexedDB、ServiceWorker、表单和外部网络，Desktop 自定义产物 origin 的持久存储语义保持独立。只有配置模板时发布预览能力。

服务端组件测试：`go test ./internal/relay/... ./internal/endpoint/... ./internal/session/...`，设置隔离 `MONKEYAI_TEST_DATABASE_URL` 后覆盖真实数据库和双通道；`MONKEYAI_TEST_NGINX_IMAGE=nginx:1.28-alpine` 额外启动并清理专用 Docker 容器验证 Nginx。应用组装测试还需配置隔离的 `MONKEYAI_S3_*`，执行 `go test ./internal/app -run '^TestRuntimeRelayApplication$'`。功能上线仍需真实 Mac/Win runtime 的操作恢复、权限、产物预览及代理验收。

## MCP 工具快照刷新

`/api/v1/resources/resolve` 始终只读数据库中的工具快照，不在未命中时回源。无认证按连接同步，集中认证只同步当前凭证，独立认证按凭证分别同步。后台按 ID 固定错峰，多实例只由一个 worker 调度。下列变量均可覆盖默认值：

~~~dotenv
MONKEYAI_MCP_TOOLS_REFRESH_INTERVAL=10m
MONKEYAI_MCP_TOOLS_REFRESH_SCAN_INTERVAL=10s
MONKEYAI_MCP_TOOLS_REFRESH_MAX_CONCURRENT=10
MONKEYAI_MCP_TOOLS_REFRESH_GLOBAL_MIN_START_INTERVAL=500ms
MONKEYAI_MCP_TOOLS_REFRESH_PER_UPSTREAM_MAX_CONCURRENT=1
MONKEYAI_MCP_TOOLS_REFRESH_PER_UPSTREAM_MIN_START_INTERVAL=1s
MONKEYAI_MCP_TOOLS_REFRESH_TIMEOUT=30s
~~~

限速只针对后台任务，以归一化后的上游 `host:port` 分组。积压时延后，同一目标不会补跑多次；10 分钟是刷新目标，不是快照失效时间。后台刷新不更新连接测试的 `last_checked_at`。升级时先执行数据库迁移，再预热活跃连接（可通过连接测试或新实例的后台刷新），确认后切流；未预热时旧客户端可能把空工具列表视为不可用。

## 资源功能验证

`go test ./...` 和 `go vet ./...` 运行常规检查。真实 PostgreSQL / RustFS 集成验证需要：

```bash
export MONKEYAI_TEST_DATABASE_URL='postgres://测试账号:测试密码@127.0.0.1:5432/测试库?sslmode=disable'
export MONKEYAI_S3_ENDPOINT='http://127.0.0.1:9000'
export MONKEYAI_S3_ACCESS_KEY='测试访问密钥'
export MONKEYAI_S3_SECRET_KEY='测试访问密钥密码'
go test ./... -count=1
```

集成测试创建独立随机 schema，测试结束后删除该 schema，不重置其他 schema；必须使用测试数据库和测试 Bucket。测试包括版本 1 的完整初始化及带业务数据的 down/up、计费账户与不可变流水、连接多凭证约束、虚拟团队根节点及分组操作、Cookie 管理员身份与 Agent Bearer 身份、权限差异、独立资源目录 ETag、技能字节上传/重建/下载、专家委托、撤权、真实 MCP HTTP 协议、用户目录隔离及本地 OAuth state/PKCE 回调防重放。测试可能留下不可变技能对象，仅位于测试 Bucket。

业务标识统一由后端通过 Go 标准库 `uuid.New()` 生成。MCP 连接模板的内部 `identifier` 不接受客户端指定，管理端与 Agent API 均不返回该字段或 `provider_identifier`，调用方使用资源 `id` 关联。保存 `authentication` 设置时，新 OAuth 连接省略 `id`，后端生成并通过保存响应返回，后续编辑和删除使用返回的 `id`。管理员额度调整提交当前账户返回的 `version`；后端在事务中检查账本版本，相同版本和内容的重试不会重复记账，版本过期或已用于不同调整时须刷新账户再确认。

各业务服务显式注册到 `internal/app`。`resource.CRUD` 接收各业务包的 sqlc Repository 和字段白名单，业务约束及关系事务由 `rule`、`skill`、`expert`、`mcp` 提供。Agent 按设置、模型、规则、技能、专家和连接器分别读取，各接口独立计算版本与 ETag。规则、技能、专家和连接器目录分别在 PostgreSQL Repeatable Read 视图中读取；某类资源读取失败只影响依赖它的请求，不返回伪造的空目录。

资源列表先在 SQL 中确定可见、匹配筛选的分页 ID，再读取本页字段及专家关联资源；标签和独立凭证工具批量查询，共享连接器只在单个请求内复用，专家工具过滤不修改复用结果。

列表和标签接口在同一只读 Repeatable Read 事务中读取当前用户可见的数据，再按响应内容生成 ETag；条件请求匹配时返回 304，不传输响应体。不再维护跨请求的 ETag 内存映射，也不扫描依赖表的 MVCC 行版本生成全表指纹。每次请求均重新执行权限过滤和凭证状态判断，资源、授权、分组或凭证过期导致公开内容变化时返回新的响应与 ETag。

## SQL 查询与代码生成

生产查询维护在各业务包的 `query.sql` 中，使用 sqlc v1.30.0 生成 pgx/v5 的类型化调用。MCP 的 Provider 和 Connector CRUD 分别维护在 `provider.sql`、`connector.sql`，生成各自的 Repository。业务代码通过 `sqlc.New(pool)` 或 `sqlc.New(tx)` 使用查询；需要快照的读取继续使用 `database.Reader(ctx, pool)`。

```bash
make generate     # 从迁移提取结构，重新生成全部查询代码
make sqlc-check   # 检查结构与迁移一致，并检查生成结果没有漂移
make check        # 生成结果检查、全量测试、go vet
```

默认命令使用固定版本的 `go run`，不修改服务的运行时依赖。已安装同版本 sqlc 时，可设置 `SQLC=sqlc`。修改查询或迁移后运行 `make generate`，将 SQL 源文件、`schema/schema.sql` 和生成的 Go 文件一起提交；不要手工修改生成结果。

`migrations` 是结构定义的唯一来源。`tools/sqlcschema` 按迁移顺序提取持久表、类型、域和序列的 DDL，跳过数据搬迁及临时表，避免 sqlc 对迁移中 `jsonb_each` 临时表推断的限制。`schema/schema.sql` 仅供代码生成，部署仍执行完整迁移。

可空参数使用 `sqlc.narg`，数组显式声明 PostgreSQL 类型。通用资源的固定 CRUD 查询通过 JSON 参数区分未传字段与显式 `null`，保留数据库默认值、字段白名单及事务内版本校验。生产代码不拼接或执行 SQL 字符串；迁移脚本和集成测试中的建库、数据准备及独立数据库断言不经过业务查询层。
