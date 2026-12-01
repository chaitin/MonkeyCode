# docs/

> L2 | 父级: [guidelines.md](../guidelines.md)

成员清单：

- [CLIENT-THEME.md](CLIENT-THEME.md)：服务端皮肤 v1 的下发格式、颜色角色和客户端回退约定。
- `MOBILE.md`：手机端结构、共享类型、统一版本与鸿蒙双 HAP 合包边界。

- `CLOUD-COMPUTERS.md`：云电脑账号接口、规格、系统镜像与宿主选择、整小时预付、停机升级及跨版本申请恢复。记录首次发布后签票被拒的服务端条件与恢复路径。
- `RUNTIME-AI-RESOURCE-ACCESS.md`：账号 AI 资源的后端主线契约、旧设备兼容、固定授权回执与会话选库验收。

此清单包含项目文档与方案草稿，实施状态以正文为准。

- `PRIVATE-DEPLOYMENT-READINESS.md`：供售前、后端与交付共同评审的私有化清单，记录代码依据、交付缺口与待执行的验收条件。
- `TASK-EXPERT-SWITCHING.md`：统一任务内手动执行专家切换的实现与验收证据；列明自动切换未实现、资源生命周期取舍和全量测试未通过项。

- `ARCHITECTURE.md`：项目全景、职责边界与跨进程数据流。
- `BACKEND-INTEGRATION-REQUIREMENTS.md`：技能库客户端与 MonkeyCode 后端的接口约定。
- `BROWSER-CONTROL-PLAN.md`：内置与扩展浏览器的现行架构；协议 4、页面引用、密码/文件/脚本、弹窗权限、未知结果恢复与验收入口。
- `EMBEDDED-BROWSER-ANNOTATION-DESIGN.md`：内置浏览器单入口点选/拖动批注、固定画面分组、草稿与历史规则，以及 D01–D24 验收标准；主链路已实现，完整验收仍有待验证项。
- `EMBEDDED-BROWSER-ANNOTATION-IMPLEMENTATION.md`：截图加批注文字的方案与落地记录；第 15 节说明实时网页与独立可信输入条/工具条、持久附件、队列投影、两代 Electron 证据及未验证边界；15.4 记录草稿/空格/目标消失补漏及系统焦点阻塞；15.5 记录加载误报、独立编号与附件并排修复、两代显示回归和兼容构建证据；15.6 记录截图提醒高度修复、两代按钮验证及未保存内容保护，不以显示回归代替系统焦点或 Win7 实机验收。
- `BROWSER-CONTROL.md`：浏览器控制的使用入口、父子代理授权与记录隔离、能力边界及辅助进程重启、停用生命周期。
- `BUILDING.md`：本地构建准备、发布文件白名单、引擎版本与平台核验；包含打 tag 前的 Web 测试与 Win7 构建检查、发行必填配置、runtime x64/arm64 构建和 WebDAV 上传步骤。
- `BUILD-ENV.md`：打包相关环境变量总表。按通用 / 桌面端（Windows 签名平台、macOS 证书与公证）/ 手机端（Android、iOS、鸿蒙 HAP）/ 上传与更新分组，列出本地变量名与 CI Secret 的对应关系、tag 才读签名材料的触发规则，以及降级与装机相关的错误码。
- `CREATIVE-WORKFLOW-DECOUPLING.md`：文稿、分镜、视频与工程的独立操作设计；已确认产品方向，分批实施中（进度见第12节），规定来源版本、局部任务、授权恢复与开发验收；不承担旧制作模型兼容，要求删除被替代实现与死代码。
- `CREDITS-INTEGRATION-PLAN.md`：积分及消费记录的接口与页面接入方案。
- `DATA-LOCATION-PLAN.md`：自定义数据存储位置、整体迁移与普通对话工作目录修正的方案。
- `DESIGN-CANVAS-ARCHITECTURE.md`：本地无限画布的目标、范围和架构。
- `DESIGN-RESOURCES-INTEGRATION.md`：Desktop 设计资源接入的实施说明，含接口契约、目录命名、改造点、测试与验收；第 16 节记匿名公开目录兜底，来源选择区分签发拒绝和 hub 故障。
- [DESKTOP-I18N-PLAN.md](DESKTOP-I18N-PLAN.md) 按术语试点、高频流程、画布与原生界面、装机验收安排桌面十语改造。首个工程样例区分本机登录过期、远程设备授权与暂时断线，记录十语通知、双向混排和保留授权请求的回归。包含桌面配对、启动恢复、文件预览、PPTX 报告、审批、反馈、更新及各平台验收进度。
- `DESIGN-RESPUB-LOCAL.md`：通过临时 Node 环境配置本地 JWT 验证设计资源，包含 Desktop/独立 provider 启动、单样本烟测、签发拒绝与凭据清除。
- `DESIGN-RESPUB-PERFORMANCE.md`：Desktop 设计资源代理、目录合并与搜索防抖的修复、fixture 性能证据及取消边界。
- `DEVICE-RUNTIME-DEFINITIONS.md`：设备目标、工作台、窗口、runtime 与连接的定义；区分设备来源、运行方式和后续云资源生命周期。
- `FILE-MENTIONS-PLAN.md`：输入框引用工作区文件的实现方案。
- `LOCAL-STORAGE.md`：列出账号级模型请求日志偏好与按会话落盘的目录。本机配置、存储路径和各文件的写入方；定义混合事件格式的读取兼容、坏行缓存失效和会话隔离边界，检查点版本 7 补回助手附件，版本 12 可从核实的旧回放恢复检查点；说明设备身份与连接地址分离、离线关闭和旧回执隔离、状态失败阶段、失钥但留有密文时的初始化与迁移清理保护，以及原设备密钥恢复和删除整个账号目录后重新登记的边界。区分托管凭据交接与独立设备码登录的开关语义。
- `MCP-TOOL-NAME-PLAN.md`：MCP 工具名的完整链路、服务身份拆分、偏好迁移与超长工具处理方案。
- `KNOWLEDGE-MCP-PROXY.md`：既有 MCP 入口的本地范围检查、动态工具约定、选库规则、工作区图片与原件上传、账号正文图片展示、REST 原生操作映射和验收边界。
- `MEDIA-MCP.md`：媒体 MCP 的本地配置、启动与端到端验证。
- `MEDIA-MODEL-CONFIG-PLAN.md`：生图/生视频模型可配置、可选用、可分享的功能点与实现方案。
- `MEDIA-PROJECT-MIGRATION-BACKLOG.md`：媒体工程高级功能暂缓清单、已完成基础范围和后续恢复迁移的约束；目前不纳入迭代。
- `BUSINESS-BID-EXPERT-RULE-AUDIT-2026-11-04.md`：商务投标专家附件与会话规则的静态对照；区分版本差异、过程字段混入、旧口径残留、测算假设、模板依赖和执行错误，未修改专家包。
- `OHMYAGENT-BID-SESSION-AUDIT-2026-11-04.md`：投标会话的 OMA 执行链路核查；记录三个本地复现的读取/压缩恢复问题、原会话现象、版本边界与尚未实施的修复方向。
- `OHMYAGENT-INTEGRATION-PLAN.md`：OhMyAgent 接入原则、接口与资源模型。
- `OHMYAGENT-CANCEL-EXECUTION-REQUIREMENTS.md`：远端停止的引擎契约；上游已合入，当前锁定版本通过真实引擎和远程 ACP 接入回归，执行设备安装包与双机 UI 仍待验收。
- `OHMYAGENT-MCP-INSECURE-REQUIREMENTS.md`：已交付的 MCP insecure 契约；明确 resource_config 的 stdio RPC 字段位置、HTTP/SSE 接线和真实引擎验证边界。
- `OHOS-HAP-PACKAGING.md`：鸿蒙双端 HAP 的完整打包流程；工具链锁定关系、镜像内的本地手动打包、按端增量重打、签名模式与材料布局、main 与 tag 两条 CI 路径、验证清单与排错。
- `PACKAGING-RELEASE-PLAN.md`：打包与发布流水线的根因分析、封闭发行方案、分阶段实施与验收。
- `PENDING-MESSAGES-PLAN.md`：待发送列表的行为与职责划分。
- `PPTX-VISUAL-RELEVANCE-BACKLOG.md`：PPTX 配图与官方页面、真实产品相关性的待改进项；记录已验证的规则冲突、来源校验缺口、改进方向和验收标准，尚未实施。
- `RELIABILITY.md`：Go 内核与独立设计进程的现状、剩余降级目标、监督及发布验证。
- `SHARP-OPTIONAL-CAPABILITY-PLAN.md`：已实现的图像能力隔离与尚待执行的实机验收；定义一次隔离加载检测、执行端独立状态、按任务阶段准入、画布产物检查点、Agent 恢复范围和完整错误链路。
- `REMOTE-RUNTIME-PLAN.md`：跨设备任务方案；从设备入口接入自有环境及后续云电脑，定义互控、独立运行、Mobile 和状态归属。
- `REMOTE-DESIGN-PLAN.md`：桌面互连设计的实现与验收边界；第 14 节给出云电脑设计入口误判、执行组件、存量升级及真机验收方案。覆盖双架构单文件构建、共享设计实现和旧镜像的更新验收。第 14.6 节说明离线操作、素材授权和签发失败提示。
- `REMOTE-RUNTIME-BACKEND.md`：按设备键约定五类入口、带版本的 items 平铺目录、发布与只认证握手、同代次数据附着的等待与复核、设备码权限、授权族绑定、租约、文件代理及会话宿主；在线能力变化重新协商，传输协议跟随 server 的 HTTP/HTTPS 配置。
- `REMOTE-RUNTIME-BACKEND-FIXES.md`：PR #1401 的当前联调状态；记录五组关键回归、开发来源及双机会话和文件读取通过，记录控制探测对短暂停顿的兼容缺口及待验收范围。
- `REMOTE-RUNTIME-RELAY-HEARTBEAT.md`：控制隧道失联窗口、关闭原因日志和故障隔离验收。记录新旧 runtime 与 relay 独立升级时的连接与恢复结果。
- `REMOTE-RUNTIME-MILESTONES.md`：按用户交付结果安排互控、独立运行、Mobile 和更新；一期收尾区分用户已确认问题、部署缺口、待验收流程与暂缓项。
- `REMOTE-RUNTIME-SCENARIOS.md`：Mac、Win、Headless、Mobile 的操作与故障验收；覆盖旧会话、数据归属、审批、文件和身份隔离。
- `REMOTE-RUNTIME-TESTING.md`：设备工作台、两版 Electron、双机联调、独立 runtime 的 root 安装验收与 115 历史证据；记录 rebase 后的授权合并、构建和回归，以及能力协商、发现恢复、文件域名刷新和测试包边界；区分桌面连接、执行端控制与数据断线，说明会话读取日志的版本要求、请求关联与阶段边界。
- `REMOTE-TERMINAL-PLAN.md`：统一终端方案与验收边界；v2 实现已合入且有 Windows 测试包，服务端终端能力和 Windows 原生行为仍待部署验收。
- `REMOTE-TERMINAL-BACKEND.md`：交给服务端团队的终端实施契约；定义代理、鉴权、子协议、候选预算、生命周期、错误和真实后端验收，不依赖本地后端草稿。
- `RUNTIME-INSTALLATION-PLAN.md`：Linux x64/arm64 单文件安装与发布；首次选择并记录 systemd/manual，复用系统路径并记录 Linux 运行账号；区分服务自动启停、前台 run 及停机维护，测试证据另行记录。
- `STANDALONE-RUNTIME.md`：独立 runtime 的开发构建与手动联调；区分系统安装的 run 和源码 serve，说明手动托管的环境、生命周期、设备页新版标签及终端升级步骤。
- `RESOURCE-CONFIG.md`：规则、技能、MCP 和专家的下发与通知约定；含连接器发现目录、元数据脱敏与热更新边界。
- `RUNTIME-ARCHITECTURE.md`：内核、能力与宿主的进程协议；包含创建预算、OAuth 归属、回环登录及独立运行的安装身份、凭据路径与生命周期，以及文件根句柄与身份复核。
- `SEARCH-PLAN.md`：Go runtime 的 SQLite 搜索选型、存储快照边界、并发与历史检索方案；尚未实现。
- [SCHEDULED-PLANS-DESIGN.md](SCHEDULED-PLANS-DESIGN.md)：本机、远程桌面与云电脑各自的计划管理、错过策略、结果回看及旧提醒兼容，区分当前功能与早期设想。
- [SCHEDULED-PLANS-IMPLEMENTATION.md](SCHEDULED-PLANS-IMPLEMENTATION.md)：SQLite 计划库、并发领取、进程恢复、远程工作台权限和数据通道。
- `SESSION-REPORTING-PLAN.md`：会话上报和使用统计的方案决策。
- `SESSION-REPORTING-REVIEW.md`：会话上报方案的架构审查意见。
- `SESSION-REPORTING-SPEC.md`：会话上报规格、设备绑定后的重试、常量和限制；记录轮次专家的字符串、null 与历史缺字段语义，以及后端接收和统计尚未接入的边界；历史设计状态以正文说明为准。
- `SESSION-STORAGE-AUDIT.md`：会话存储链路与长会话性能排查；记录旧原生事件混存导致升级重建失败的根因和真实副本验证。
- `SESSION-DELIVERABLES-PLAN.md`：首版已实现的产物交付与受控预览；记录单 MCP 工具、独立事实、真实轮次与窗口归属、保守队列和远程限制、自动化证据及待实机验收边界。
- `SESSION-UX-BACKLOG-PLAN.md`：会话和侧栏体验的待办方案与实施状态。
- `SKILL-LIBRARY-ON-DEMAND-PLAN.md`：技能库展示与按需准备的技术方案。
- `UI-ARCHITECTURE.md`：应用级页面、设备工作台和添加向导；保留侧栏默认独立窗口及宿主同窗口显示能力，区分现状与后续接入。
- `WIN7-ACCEPTANCE.md`：兼容版工具包、注入 Openat/目录查询失败的 Root 探针、指定卷和共享目录验收、Go 终端套件、包内 runtime 探针与 W01–W15 人工清单。
- `WIN7-COMPAT-PLAN.md`：Windows 7 SP1 x64 兼容版的范围、设计与验收；4.5 固定 Librazy Go SDK，4.11 补充壁纸动态混色及实际浏览器对照；保留分阶段实施、试装修复和客户端验签移除的历史记录。
- `WINDOWS-UPDATE-HARDENING-PLAN.md`：Windows 半更新的根因与加固实施；第 10、11 节记录历史审查，第 12 节定义当前主动安装、取消重试与缓存恢复策略及验证边界；Windows 原生验证待执行。

`research/` 保存带日期的接口、存储调查与跨仓协议补丁，见 [research/guidelines.md](research/guidelines.md)。
方案文档中的实施状态以正文为准。

- `REMOTE-DESIGN-RELAY-CONTRACT.md`：正式后端依赖审计与交接；本仓已移除旧四项新增要求，记录既有接口与尚待执行的部署联调。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
