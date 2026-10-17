# docs/

> L2 | 父级: [guidelines.md](../guidelines.md)

成员清单：

此清单包含项目文档与方案草稿，实施状态以正文为准。

- `ARCHITECTURE.md`：项目全景、职责边界与跨进程数据流。
- `BACKEND-INTEGRATION-REQUIREMENTS.md`：技能库客户端与 MonkeyCode 后端的接口约定。
- `BROWSER-CONTROL-PLAN.md`：桌面控制浏览器的技术方案与扩展位置。
- `BROWSER-CONTROL.md`：浏览器控制的使用入口和能力边界。
- `BUILDING.md`：本地构建准备、发布文件白名单、引擎版本、macOS 图标兼容检查、WebDAV 产物上传配置与发布步骤。
- `CREDITS-INTEGRATION-PLAN.md`：积分及消费记录的接口与页面接入方案。
- `DATA-LOCATION-PLAN.md`：自定义数据存储位置、整体迁移与普通对话工作目录修正的方案。
- `DESIGN-CANVAS-ARCHITECTURE.md`：本地无限画布的目标、范围和架构。
- `FILE-MENTIONS-PLAN.md`：输入框引用工作区文件的实现方案。
- `LOCAL-STORAGE.md`：本机配置、存储路径和各文件的写入方。
- `MCP-TOOL-NAME-PLAN.md`：MCP 工具名的完整链路、服务身份拆分、偏好迁移与超长工具处理方案。
- `MEDIA-MCP.md`：媒体 MCP 的本地配置、启动与端到端验证。
- `MEDIA-MODEL-CONFIG-PLAN.md`：生图/生视频模型可配置、可选用、可分享的功能点与实现方案。
- `OHMYAGENT-INTEGRATION-PLAN.md`：OhMyAgent 接入原则、接口与资源模型。
- `PACKAGING-RELEASE-PLAN.md`：打包与发布流水线的根因分析、封闭发行方案、分阶段实施与验收。
- `PENDING-MESSAGES-PLAN.md`：待发送列表的行为与职责划分。
- `RELIABILITY.md`：Go 内核与独立设计进程的现状、剩余降级目标、监督及发布验证。
- `RESOURCE-CONFIG.md`：规则、技能、MCP 和专家的下发与通知约定。
- `RUNTIME-ARCHITECTURE.md`：内核、能力与宿主的进程协议；包含创建总预算、OAuth 回环登录和桌面返回路径。
- `SEARCH-PLAN.md`：Go runtime 的 SQLite 搜索选型、存储快照边界、并发与历史检索方案；尚未实现。
- `SESSION-REPORTING-PLAN.md`：会话上报和使用统计的方案决策。
- `SESSION-REPORTING-REVIEW.md`：会话上报方案的架构审查意见。
- `SESSION-REPORTING-SPEC.md`：会话上报的实施规格、常量和限制。
- `SESSION-STORAGE-AUDIT.md`：会话存储链路与长会话性能排查。
- `SESSION-UX-BACKLOG-PLAN.md`：会话和侧栏体验的待办方案与实施状态。
- `SKILL-LIBRARY-ON-DEMAND-PLAN.md`：技能库展示与按需准备的技术方案。
- `UI-ARCHITECTURE.md`：页面结构、布局与窗口职责。
- `WIN7-ACCEPTANCE.md`：兼容版工具包使用方式、W01–W15 人工清单与交付阻塞。
- `WIN7-COMPAT-PLAN.md`：Windows 7 SP1 x64 兼容版的范围、差距、设计、阶段与验收；取代 `feat-win7` 分支的实现；P1 已落地，P2–P5 与本机 G0 进度及审查修复见 4.10–4.20；真实 Win7 验收尚未执行。

`research/` 保存带日期的接口与存储调查材料。
方案文档中的实施状态以正文为准。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
