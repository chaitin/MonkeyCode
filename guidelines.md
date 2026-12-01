# MonkeyAI - 本机 Agent 运行时与多端客户端

Go 1.26 + TypeScript 6.0 + React 19 + Electron + pnpm 11

## Agent 修改边界

- 本仓库任务默认只修改当前 MonkeyAI 工作树自身的代码、测试、文档和配置，包括 `apps/runtime`。
- MonkeyCode 服务端（含 `MonkeyCode/monkeyai`）、OhMyAgent 独立仓库及 `vendor/ohmyagent` 子模块默认只读。可以读取源码核对接口，不得主动写入。
- 需要跨仓库或修改引擎子模块时，先完成本仓库内可独立完成的工作，再说明修改原因、目标仓库和具体文件范围。取得用户明确授权后，才可执行范围内的修改。
- 不得仅凭“实现功能”“修复问题”“继续”推断跨仓授权。已取得的明确授权在约定任务和范围内持续有效，无需重复确认；扩大范围须另行授权。
- 写入限制同样适用于脚本、格式化、代码生成、测试写入、其他 worktree 和子模块指针更新。不得用间接操作绕过边界，也不得以补齐 GEB 文档为由修改受限仓库。
- 外部仓库缺少所需能力时，在本仓库记录接口缺口和建议改动，交由用户决定。架构文档中的职责归属、联调建议或构建步骤不构成跨仓修改授权。

<directory>
.github/ - 日常 CI 与多平台 tag 发行工作流。
apps/ - 可执行应用；runtime、desktop、web、design-provider 和浏览器桥接。
mobile/ - 独立 React Native 手机控制端，Android/iOS/HarmonyOS；不承载 runtime。
harmony/ - 鸿蒙（HarmonyOS）工程源码与依赖补丁；构建入口是 scripts/package-ohos.mjs。
packages/ - 共享协议、宿主桥接、能力工具包、UI 与契约测试。
docs/ - 架构、存储和功能规格。
scripts/ - 构建、发布、协议生成与兼容检查。
build/ - 固定的兼容工具链、摘要与补丁。
vendor/ - 本仓随包构建的 Office 预览服务与独立维护的 OhMyAgent 子模块。见[依赖地图](vendor/guidelines.md)。
patches/ - 依赖补丁。
release-notes/ - 发布说明。
</directory>

<config>
.gitattributes - 跨平台文本行尾与锁定 patch 的空白规则。
package.json - 工作区命令与工具版本；dev 先编译引擎再编译 runtime，避免复用其他版本的二进制；lint 显式预留 8192 MiB 堆上限，避免全量类型信息耗尽默认堆。
pnpm-workspace.yaml - 工作区成员。
turbo.json - 构建任务依赖。
eslint.config.mjs - Promise 类型规则；同一项目复用类型缓存，生成目录不参与扫描。
tsconfig.base.json - TypeScript 共享配置。
apps/runtime/go.mod - Go 运行时依赖。
</config>

定时任务由执行设备上的 runtime 保存、调度并记录结果。本机、获授权的远程桌面和云电脑窗口均读写当前设备的计划。

架构边界以 [ARCHITECTURE.md](docs/ARCHITECTURE.md) 为准。
存储布局以 [LOCAL-STORAGE.md](docs/LOCAL-STORAGE.md) 为准。

模块地图：
- [手机端](mobile/guidelines.md)：原生适配、共享协议与 prod/release 打包；使用入口见 [README](mobile/README.md)。
- [手机 OTA 分发](mobile/docs/OTA.md)：独立移动端发布日志、tag-only 更新入口、WebDAV 候选及阿里云 OSS 人工发布与平台状态。
- [GitHub Actions](.github/guidelines.md)：校验入口、发行预检与安装包构建。
- [架构与方案](docs/guidelines.md)：职责边界、存储协议和实施规格。
- [Go runtime](apps/runtime/guidelines.md)：会话、持久操作、设备身份、控制面和可靠上报。
- [桌面宿主](apps/desktop/guidelines.md)：托管设备身份与进程监督。新账号目录保存独立设备 ID，旧目录沿用原安装 ID。
- [Win7 宿主](apps/desktop-win7/guidelines.md)：Electron 22 入口与兼容实现，复用桌面业务。
- [浏览器扩展](apps/browser-extension/guidelines.md)：页面控制、frame 与文件传输。
- [浏览器本机桥接](apps/browser-native-host/guidelines.md)：Native Messaging 与每用户本地传输。
- [Web 客户端](apps/web/guidelines.md)：ACP 查询与界面。
- [设计能力](apps/design-provider/guidelines.md)：画布和媒体调用。
- [鸿蒙工程](harmony/docs/guidelines.md)：HAP 结构、随包二进制来源与依赖补丁。
- [协议](packages/protocol/guidelines.md)：共享类型、方法表，以及桌面与浏览器扩展共用的语言契约。
- [共享 UI](packages/ui/guidelines.md)：组件、主题与浏览器兼容样式。
- [能力工具包](packages/capability-kit/guidelines.md)：注入传输的能力连接与回环 MCP 服务。
- [宿主桥](packages/host-bridge/guidelines.md)：宿主契约与登录前的公开品牌查询。
- [契约测试](packages/contract/guidelines.md)：真实进程的黑盒验证。
- [脚本](scripts/guidelines.md)：协议生成与构建。
- [兼容工具链](build/guidelines.md)：锁定下载、补丁与构建来源。

账号资源归服务端，执行状态归目标 runtime。桌面远程工作台通过控制端读取账号图片、标签、资源与个人模型详情，以及技能清单。
运行时区分账号授权失效和暂时连接故障。新建会话与设置共用账号恢复通知，同账号重新授权后重读目录。
云电脑按版本化规格申请，可选系统镜像和授权宿主。旧服务端沿用默认镜像。预付账务、启停删除与停机更新走账号控制面；就绪后复用设备工作台。
客户端预存幂等请求，未知结果保留原键；删除实例仍保留持久数据。
runtime 支持 Desktop 托管和独立状态根启动；独立授权与执行数据使用不同目录。
Linux x64/arm64 独立发行内嵌 OMA 与整图设计组件，安装后仍使用子进程执行；任务使用安装记录中的 Linux 账号。首次直接以 root 安装时默认使用 root，经 sudo 安装时默认使用发起者。首次安装按环境记录 systemd 或 manual 模式；无 systemd 时由 run 前台启动，外部托管自行负责常驻。系统级安装路径保持一致。
设备页按签名清单生成安装命令，下载信任根随包内嵌。「其他设备」按架构比对桌面下载源的版本与独立 Linux runtime 上报的版本。新版标签提供目标设备的升级步骤。upgrade 复用安装记录；systemd 模式保留自动停启，manual 模式须先停止运行进程，维护后不自启动。
设备工作台固定执行目标，可在同一窗口切换或独立显示。设备配置在当前工作台打开；账号和设备目录由本机窗口承载。
知识库目录通过账号通道导入原件并查询转换结果。阅读页按格式显示正文，用户选择预览或下载时才读取原件。SVG 通过图片解码器展示，单文件 HTML 默认静态排版。两者均可查看源码，大文件先展示封面。读者可为当前 HTML 显式运行脚本。
知识库内容写入按服务端有效权限执行；整库修改、分享和删除独立校验，协作修改保留读取版本。
知识库归账号控制面；桌面以独立原生窗口展示目录与正文，同一账号的同一库复用窗口，切账号关闭旧窗口。
客户端保留界面偏好与未确认操作的恢复依据。
产品 CA 公共证书唯一存放于 runtime 的 serverhttp 模块。
runtime、桌面与设计进程仅对选定服务端的完整 HTTPS 源启用产品 CA。
第三方模型、MCP、资源、浏览器与更新保留系统校验；跨来源跳转不继承产品 CA。
模型与普通 MCP 由引擎直连；runtime 原样传递地址、请求头和显式 TLS 参数。
会话知识库单独保存库 ID；runtime 按服务端工具声明检查 kb_id/kb_ids，再代理到既有 MCP 入口；列表和标签经同一 MCP gateway 的 kb_get 读取所选库，工具执行统一使用 GatewayKey。OAuth 查询仅用于选库预检。图片上传使用 source_path，由 runtime 读取会话工作区文件并编码。服务端执行权限与业务规则，扩展边界见 [代理与范围约定](docs/KNOWLEDGE-MCP-PROXY.md)。
新会话继承执行设备的默认知识库；单次选择可覆盖，已有会话保持原范围，失效默认库在创建时跳过。
runtime 已验证产品 CA 的 HTTPS 源自动为模型及服务端 MCP 下发 insecure；其他源默认关闭。
锁定引擎支持模型与每台 MCP 服务的独立 insecure 开关。
桌面、runtime 与设计进程仅对产品 CA 签发的证书兼容名称不匹配；有效期与用途仍须验证。
Desktop 远程文件读取复用设备代理，请求携带连接票据与文件凭据。
远程设计按执行端注册的工具、MCP 命令 version 2 与权限开放。Linux standalone 从本版单文件准备并启动整图设计组件，提供海报、Logo 和图片。画布与产物归执行端；命令复用既有 MCP，文件复用既有分块上传，持久受理后由原操作查询返回结果。正式后端无需新增设计接口；真实双机和安装包验收见[远程设计方案](docs/REMOTE-DESIGN-PLAN.md)。

会话统计由 runtime 汇总并使用 OAuth 上传。
费用与网关用量以服务端记录为准。
报告独立于会话目录，删除会话不丢弃待传统计。
OhMyAgent 与 MonkeyCode 服务端按独立仓库维护。

Linux Desktop 的图片 worker 与设计进程使用随包 Node 24.22.0。
两者不加载 Electron，避开系统 GLib 与 libvips 的符号冲突。
其他平台保持 utilityProcess；Go runtime 与能力协议不变。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
