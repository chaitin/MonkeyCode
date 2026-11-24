# Mac 与 Windows 双机联调

本文给出两台真实 Desktop 的启动步骤。业务验收见[场景文档](REMOTE-RUNTIME-SCENARIOS.md)，服务端接口见[服务端契约](REMOTE-RUNTIME-BACKEND.md)。组件测试通过不代表双机已连通。

PR #1401 的实施任务和目标格式见[服务端互通修复清单](REMOTE-RUNTIME-BACKEND-FIXES.md)。下文保留实测与源码证据；未完成的协同修改以该清单的状态说明为准。

## 当前核验与测试范围

### 2026-11-19 独立 runtime 以 root 首次安装

Linux ARM64 与 x64 的 26.1119.3 开发包通过隔离 Ubuntu 24.04 容器验收。x64 使用仿真。直接以 root 执行设备页的 setup 参数，systemd 和手动前台模式均完成设备授权、上线及内嵌 OMA 任务。安装记录、runtime 进程及执行任务的 OMA 子进程的 UID 均为 0。控制面与模型使用测试替身。

显式空运行账号或残缺 sudo 身份均在写入安装记录前被拒绝。同一套件还验证普通用户通过 sudo 安装后以该用户运行，以及升级、卸载和重装。Desktop 的命令回归覆盖无 sudo 的 root 环境，浏览器回归覆盖设置页的首次安装权限提示。

### 2026-10-28：二期分支同步 26.1028.2

二期十个提交已 rebase 到 main `6b632097`。Desktop/Win7 版本为 26.1028.2，引擎锁定为 `f2f5a5be273d9409c494a52aaba31f2d89e50b26`。本机 Mac arm64 的引擎和 runtime 已重新编译，避免源码更新后继续使用旧引擎。

OAuth 发现沿用主线的新模块、失败校验和权限日志；独立 runtime 的 client 归属与服务器字段随端点保留，续期和撤销不混用 Desktop 凭据。保留主线的远程测试日志、跨租约续期回归、Win7 截图构建隔离及 Node PTY 清理。ACP 测试替身补齐主线新增的媒体读取与释放接口。

Go 全量测试、vet，以及 identity、controlplane、remote、deployment 和命令包的竞态检查通过。十个工作区类型检查、115 项客户端/发布/Win7 构建入口回归、真实 Chromium 设备流程、方法表、VT 资源和层间依赖检查通过。修正替身后的 17 项 ACP 回归与该测试文件的 lint 通过。真实锁定引擎通过独立授权、启动、重启、会话恢复和退出测试。

上述结果不替代发行安装包验收。本轮未重新执行 Linux 安装容器、Windows/Win7 真机或 115 部署测试。

### 2026-10-24：无 systemd 安装与直接启动

首次 setup 在没有 systemd 时自动记录 manual，仍按原系统路径释放完整包并完成设备授权。完成回执包含 serviceMode、已安装、已授权、未在线和绝对路径启动命令。经日常用户 sudo 安装时命令带 sudo；直接 root 运维时省略该前缀。run 持安装锁到子进程退出，以记录账号加载环境并前台运行；已有 systemd 安装不会因服务暂时不可用自动降级。

Go 全量测试、deployment 与命令包竞态、全量 vet、Web 类型检查、定向 lint 和依赖层检查通过。同一新包通过 bash、tcsh 两轮 systemd 安装及重启回归；另在普通 Ubuntu 容器中验证自动 manual 安装、真实授权和 OMA、运行身份与环境、前台 SIGINT 收尾、运行中维护拒绝、停止后升级、旧会话读取和卸载。systemctl 被替换为计数失败桩，完整手动流程确认零调用。控制面和模型使用替身，未新增正式服务端验收。

开发测试文件为 `dist/runtime-tests/monkeyai-runtime-26.1023.2-linux-x64-39035e8dae83`，SHA-256 为 `39035e8dae83b0a844b42f23fb494a1eabd2ef8503070cf5fa2e6a6205197c1a`。构建时包含 `627fbef6` 之后的工作树修改，内嵌 runtimeRevision 仍为该基线，版本为 26.1023.2；尚未发布正式频道。前台模式不承诺断开 SSH 后存活或开机自动启动，设备页已同步说明。

### 2026-10-24：登录 shell 与安装环境修复

安装授权、注销和 systemd 服务共用登录参数生成逻辑。tcsh 及其 csh 别名通过登录 argv0 加载 profile，参数逐项通过 argv 传入；空值、换行、引号和历史展开字符均保留。bash 等原有 shell 保持原调用语义。原生检查发现独立 BSD csh 无法用命令参数进入完整登录模式，现按文件身份识别并在创建安装记录、状态根和 unit 前明确拒绝，不模拟加载 profile。

deployment 与命令包的竞态检查、vet、脚本 lint 和层间依赖检查通过。隔离 Ubuntu 24.04 同时安装 BSD csh 与 tcsh，验证不支持实现的提前拒绝；bash、tcsh 两个全新 systemd 容器均通过完整安装、授权失败清理、真实引擎任务、升级换包恢复、卸载重装和容器重启。重启后核对 UID、附加组、HOME、SHELL、PATH、配置及 profile 重新执行。控制面和模型仍为本仓替身，未新增 115 或用户服务器验收。

该轮开发包为 26.1023.2，构建时包含本节修复。外发测试文件为 `dist/runtime-tests/monkeyai-runtime-26.1023.2-linux-x64-5792ca7d4776`，SHA-256 为 `5792ca7d47767f27f94a93e3bdca57387cef5222235dca62e1eae2b1327ac6a4`。该文件与原生测试使用的标准目录产物字节一致；正式下载协议和频道未变更。

### 2026-10-23：换包恢复、添加设备状态与引擎来源修复

升级在入口已切换、重载尚未成功时中断，改用另一包重试曾会覆盖 pending，使入口不再匹配安装记录。现于维护锁内先恢复可识别的入口并持久化，再替换 pending。回归覆盖服务原本运行或停止、同版本不同摘要、更新版本、再次重载失败和首次安装中断；保留授权及原启停状态。

添加设备向导返回后清理下载状态；迟到的下载回应不影响新流程。离线命令只在当前版本和摘要的文件下载完成后显示。独立组包的开发与正式入口均拒绝引擎源码或修订环境覆盖，避免内嵌引擎与元数据、许可来源不一致。

deployment 与命令包的竞态检查和 vet、Web 类型检查、12 项界面/发布回归、定向 lint 和层间依赖检查通过。新包在隔离 Ubuntu 24.04/systemd 中通过模拟未提交升级后的换包恢复，确认授权、安装身份和旧会话保留，并完成首次安装、卸载重装及容器重启验证。控制面与模型仍使用本仓替身；未新增 115 或 Windows 真机结果。

该轮开发包为 `dist/runtime/26.1023.2/linux/x64/monkeyai-runtime`，SHA-256 为 `26786402ef2d33124f736ad17c4fc7cadf45f792550d0516e98fce10748050d2`。构建时包含 `627fbef6` 之后本节对应的工作树修复，版本号为 26.1023.2；尚未发布正式下载频道。

### 2026-10-23：二期分支同步最新 main

二期的七个提交已重放到 `2118deba`，Desktop/Win7 版本同步到 26.1023.2，引擎同步到 `0508ae4b48e18c3f59b1a677d81920b2e34c803e`。保留主线的条件取消、续期故障与登录失效区分、设计资源 HTTP 入口、WinPTY 构建资源和独立窗口行为。安装后按设备 ID 接入也在独立窗口打开，关闭添加弹窗后保留设置页。

冲突合并后，独立组包等待主线改成异步的 buildRuntime 完成；共享 serve 接回 DesignResources 处理器。Go 全量测试和 vet、identity/controlplane/remote 竞态、工作区类型检查、232 项打包回归、50 项设备/ACP/安装入口回归、方法表与依赖检查均通过。真实 Chromium 验证侧栏、设置及安装后接入的新窗口行为、等待和取消。

Linux 独立包使用新引擎完成隔离 systemd 安装、真实模型替身任务、升级、授权失败清理、维护锁、重复卸载和容器重启验证。本轮未重新测试 115 或 Windows/Win7 真机。开发包为 `dist/runtime/26.1023.2/linux/x64/monkeyai-runtime`，SHA-256 为 `6e967f1cbc2e73508b1f169cc193bf38531292ab2d84097bc144c653380573db`。

### 2026-10-23：条件取消已进入锁定引擎

OhMyAgent 的 `4333966` 已实现按执行轮次取消，当前锁定提交 `0508ae4b48e1` 包含该能力。真实引擎的模型 / HTTP MCP 等待取消、上游执行核心与 stdio 竞态回归通过。新增 runtime 远程 ACP 接入回归通过：执行标识通知、HTTP 快照恢复、重连停止、旧轮次隔离和持久回执恢复。客户端相关 51 项测试通过。

此前“等待引擎交付”已不适用于当前源码。执行设备必须运行包含新引擎的版本；仅更新控制端无法补齐能力。当前验证使用本机签名租约和模型服务，没有新增正式中转、Mac/Win 安装包或双机 UI 验收记录。运行命令与交付边界见[条件取消交付状态](OHMYAGENT-CANCEL-EXECUTION-REQUIREMENTS.md)。

### 2026-10-22：审查发现的维护与发布问题修复

Unix 独立命令与维护流程新增共同的目录外空锁。login/serve/logout 创建或读取状态前持锁，卸载在 logout 之后取得同一锁并覆盖全部删除步骤。状态目录被删除后，锁仍阻止并发命令重新创建安装；管理员准备锁的归属，不迁移旧数据。安装器将维护程序放到运行账号可访问的版本目录，避免下载文件位于 /root 时降权执行失败。

setup 和 upgrade 在 daemon-reload 成功后才提交活动版本并清除 pending。服务原本停止时，重载失败后重试会继续重载并保持停止。卸载接受尚未完成首次授权的记录，已删除的 unit 不再次 disable；原 unit 存在时仍保留真正的 systemctl 错误。发布脚本从共享 WebDAV 根先创建 runtime/，测试服务器按父目录缺失返回 409，首次和重复发布均通过。

部署、安装状态和命令包的竞态测试及 vet 通过；新增回归覆盖维护期间禁止重建、logout 后并发进入、删除期间锁连续性、初次授权失败清理、普通卸载后 purge、disable/daemon-reload 失败重试和停止状态的升级恢复。六项发布回归及定向 lint 通过；Windows amd64 命令包交叉编译通过，不代表 Windows 原生安装验收。

实际 Linux 开发包在隔离 Ubuntu 24.04/systemd 中通过首次授权拒绝后清理、真实用户登录被维护锁拒绝、/root 中安装文件发起升级与卸载、重复卸载及容器重启。仍使用本仓控制面与模型替身，未修改或部署服务端。测试包为 `dist/runtime/26.1019.7/linux/x64/monkeyai-runtime`，SHA-256 为 `3929f67e668524d988307aee84398370c83799b04ace26ed13adf1b038d1428d`。

### 2026-10-22：卸载与安装后接入收尾

uninstall 自动核验并停止受管服务，默认保留身份与会话。`--purge --yes` 进一步删除固定状态目录、环境配置和安装记录；配置目录仅保留维护锁，后续可以全新安装。停止失败或进程归属不匹配时，不撤销授权或删除程序。测试覆盖外部目录链接不被跟随、保留数据、彻底删除、失败重试及维护锁不被替换。

添加服务器弹窗支持粘贴安装终端的设备 ID。界面按当前账号和可信目录的完整设备归属核对，等待上线后打开工作台。未发布下载安装时仍可连接已通过其他渠道安装的设备。测试覆盖撤销、不兼容、离线恢复、超时、取消和账号切换后的迟到响应；真实 Chromium 验证输入、等待、取消、打开及设置关闭。

部署与命令包竞态测试通过；Web 定向 15 项、类型检查和定向 lint 通过。新 Linux 包完成隔离 Ubuntu 24.04/systemd 验收：真实执行、主动升级、运行中直接卸载、保留数据重装、未经确认的 purge 不停服、彻底删除后使用新授权族和新设备身份安装，以及容器重启。首轮在 /tmp 下出现测试临时目录消失；夹具将 TMPDIR 固定到 /opt 私有目录后，完整套件重跑通过。此项只调整测试环境。

开发测试包为 `dist/runtime/26.1019.7/linux/x64/monkeyai-runtime`，SHA-256 为 `013a496165896a78cd1c7f7e4e10f34b92ee630cc07cebf47e2351d3510ce913`。正式发布仍需可用的发行签名、公钥和上传配置，真实服务器验收仍需独立测试机；本次未发布正式频道、未登录或改动用户服务器。

### 2026-10-22：当前交付状态复核

只读发现请求返回 200，115 现已声明 `terminal_ws=true`，同时保留设备证明、独立授权、托管发布、中转和会话目录能力。该声明不代替真实终端、撤销和预算验收。正式 runtime 下载频道 `https://release.monkeycode-ai.com/public/monkeyai/desktop/runtime/channels/stable.json` 仍返回 404；设备页代码与签名发布脚本已实现，正式下载安装尚未交付。

### 2026-10-22：安装冲突诊断

用户执行本地包 upgrade 返回 `installation_target_conflict`。随后提供的记录确认活动包摘要前缀为 `39bcf4a05167`，account 只有 UID/GID；软链接匹配该版本，记录和 unit 均为 root:root 0600。新版拒绝缺少用户名、HOME 与 shell 的旧记录。用户决定卸载旧测试版后全新安装，不做旧格式兼容或数据迁移；兼容实现未加入代码。

本次补充失败路径与条件；JSON 保留原 reason，增加 path/details。拒绝条件不变，不自动补写账号、不迁移数据。部署回归覆盖旧账号字段、未知字段、可写记录、非受管服务和外部软链接；均核对服务持续运行、记录未改写且诊断不打印配置内容。

部署及命令包测试、部署 race、两包 vet、层间依赖与文档检查通过。隔离 Linux systemd 使用真实安装文件验证中文和 JSON 诊断、冲突退出码 4 与服务 PID 不变，随后完成正常升级、会话读取、卸载重装、启动时序及容器重启验证。诊断测试包位于 `dist/runtime-diagnostic/26.1019.7/linux/x64/monkeyai-runtime`，SHA-256 为 `a8be03c5c3607af1e567888092725ca15aa055f95a53f49b0b9fe222e9d3bef4`。该结果只确认诊断与拒绝行为，未宣称目标机器的升级问题已修复。

### 2026-10-22：一条命令升级

新增 upgrade。运行新安装文件时使用包内版本；运行已安装入口时读取内嵌下载源与发行公钥，验证频道、下载、摘要、平台及 bundle-info 后交接新安装器。无需重复输入 server 或运行用户，不重新授权。

先准备完整版本，再停止受管服务。活动 systemd MainPID 必须与运行快照一致；手动进程占锁不被终止。安装记录保存待切换版本及 restartAfterUpgrade，切换中断后重跑继续。相同包不重启，停止状态保留，已正常启动但尚未清除的恢复标记不导致二次重启。

Go 全量测试及 vet 通过；deployment/distribution/bundledengine/命令包的竞态检查通过。真实 HTTP 覆盖签名、未知公钥、过期、固定路径、重定向和损坏下载；Linux 套件验证 Node 发布信封可被 Go 验签，并实际升级运行中的服务、继续原会话、保留机器身份和授权、重复升级不更换 PID。服务重启与容器重启继续保留用户环境。失败注入覆盖停止、重载和启动失败后的恢复，坏包准备失败不停止旧服务。

本次测试包为 `dist/runtime/26.1019.7/linux/x64/monkeyai-runtime`，SHA-256 为 `96654ae5be06420c28eb8670a1c4a523946bdf3396476fc397fe05a1f36c9446`。正式下载频道和发行签名尚未配置发布；当前可使用新文件的 upgrade，未将隔离测试当作正式自动下载升级已上线。未修改服务端代码。

### 2026-10-22：首次设备证明与业务请求顺序

用户日志显示同一进程在日志时间 09:39:23 申请 API key 和上报设备时均收到 403/permission_denied，一秒后才上线；引擎启动后再次上报成功。客户端激活远程工作台会调用配置同步，因此重新打开后能恢复消息发送。

已用真实 standalone 子进程与延迟设备证明的中转替身复现。修复前，API key POST 与设备 PUT 都会抢在证明前发出。修复后，独立业务 API 等待控制 ready 校验并落盘，自动继续原请求；握手、发现及撤销使用不等待的同生命周期客户端。数据通道附着不影响已绑定的业务请求，进程退出和调用方取消会结束等待。Desktop 原有启动流程不变，正常的 403 不增加自动重试。

Go 全量测试、vet，以及 controlplane/remote/app/命令包的 race 检查通过。新增回归覆盖无 Desktop 连接时自动取得密钥并上报、数据附着被阻塞仍可发请求，以及绑定未完成时正常退出。隔离 Linux 套件通过用户环境、真实引擎、服务重启、容器重启和上述三个启动时序场景；替身后端退出后的容器重启只验证进程与环境恢复。新包位于 `dist/runtime/26.1019.7/linux/x64/monkeyai-runtime`，包含此次修复及此前 EnvironmentFile 修正；SHA-256 为 `51c365a0659a948501a3779e7e0d4f8ce574ae8f5a5a0436a220e35a6638ffb8`。

同一日志的 session PUT 400 是独立缺口：服务端校验、数据库 CHECK、统计筛选及管理端枚举未包含 runtime。已对照 MonkeyCode main `8cba98fb` 核验，交付要求见[会话上报补齐](REMOTE-RUNTIME-BACKEND.md#101-独立运行会话上报补齐2026-10-22)。本轮只读取服务端源码及公开发现，没有修改或部署后端代码。

### 2026-10-22：日常用户与登录环境

安装器默认选择 sudo 发起者，支持 `setup --run-as <Linux 用户名>`。root 直接安装必须指定已有非 root 用户；不创建账号、不迁移旧专用账号数据。runtime、OMA 和任务使用真实 HOME、登录 shell 及附加组，保留 systemd 开机托管。

原生测试复现并修复了 EnvironmentFile 路径错误加引号的问题：systemd 忽略该配置，使显式环境变量丢失。unit 已使用路径原文；ExecStart 仍逐层转义 shell 参数。unit 权限调整为 0644，service.env 仍为 0600。

隔离 Ubuntu 24.04/systemd 测试通过：

- sudo 用户默认选择、root 显式选择、拒绝 root 执行与用户归属冲突。
- 登录 profile 的无换行欢迎文本不破坏授权事件；profile 以选定 UID 执行。
- 用户工具目录可解析，授权子进程可读取附加组授权的文件。
- 实际 runtime 与 OMA 的进程环境包含用户 HOME、profile 变量和 environment.json 变量，不继承安装管理员的临时变量。
- 真实引擎会话、服务重启、卸载重装及主进程崩溃后恢复通过。容器重启后仍自动运行，身份和用户环境保留；替身后端此时已退出，不记作重新上线。

Go 全量测试及 vet 通过，Linux 安装套件同时执行部署包回归。测试包为 `dist/runtime-user/26.1019.7/linux/x64/monkeyai-runtime`，SHA-256 为 `2b87213e4975dd1809f7fe177cddc4fc908a2090c8c235219292326bfc32dfa3`，属于 development 构建。测试仍使用本仓控制面和模型替身，不代表新包已在 115 部署。

用户同日反馈前一版摘要前缀 `39bcf4a05167` 的测试包已在真实 115 环境完成授权、上线、资源同步与模型/Bash 执行。该结论来自用户提供的部署状态，未直接登录服务器核验。真实 token 刷新、撤销、断网恢复和整机重启仍需验收。

### 2026-10-21：Linux 单文件安装与设备入口

已生成 `dist/runtime/26.1019.7/linux/x64/monkeyai-runtime`，约 31 MiB，内嵌锁定 OMA 与许可。它是 development 测试程序，不是正式发布产物。两端模型能力表的来源修订同步到锁定引擎 `8dd39402`。

`pnpm test:runtime-install` 在隔离 Ubuntu 24.04/systemd 容器中通过：离线预装不产生设备身份、系统账号创建后的中断恢复、设备授权、非 root 运行、真实 OMA 新建和执行、服务停止重启、卸载重装后继续原会话、主进程崩溃后自动重启。容器再次重启后，systemd 自动启动服务，保留机器身份与授权；测试后端此时已退出，因此只核对运行恢复，不宣称已重新连通正式服务端。

控制面、中转和模型使用本仓测试替身。Mac 上的 amd64 容器通过翻译运行，测试镜像放宽 journald 的 syscall 过滤以适配该环境；产品 unit 没有这项修改。真实 x64 服务器、Ubuntu 22.04、115 的独立授权和整机重启仍待验收。

发行回归验证 Ed25519、过期与未知公钥拒绝、公开文件损坏不推广频道、同版本不覆盖，以及安装命令的真实 shell 参数引用与摘要失败不执行。设备页回归验证未发布状态、复制及离线下载、旧账号回应丢弃和下载版本变化拒绝。真实 Chromium 已验证添加服务器弹窗及既有设备切换、设置入口。

本轮通过全工作区类型检查、212 项打包测试（另 1 项按既有平台条件跳过）、新增发布与安装入口回归、Go 核心包竞态检查、依赖分层和协议表校验。Windows amd64 命令测试程序交叉编译通过，不代表 Windows／Win7 原生安装验收。

当前公开根配置为 `https://release.monkeycode-ai.com/public/monkeyai/desktop`，`runtime/channels/stable.json` 只读检查返回 404。本次环境未提供正式上传与发行签名配置，未检查远端仓库的 Secret 值；本轮没有向正式下载源写入文件，也没有修改业务服务端。发布配置见 [BUILDING.md](BUILDING.md#独立-runtime-单文件发行)。

### 2026-10-20：独立命令与安装状态根

源码已接通 `login --device-code --state-dir`、独立 `serve`、`status` 和 `logout`。安装根保存固定机器身份和受限文件密钥来源，执行数据与 OAuth 凭据分开。独立握手使用 standalone；发布要求 device_grant，不额外依赖 desktop_managed。旧 Desktop 的 init/ready 和 stdin 生命周期继续兼容。

真实子进程在 stdin 为 EOF 时完成授权和发布。Go 测试中转使用真实 WebSocket/yamux、设备证明与访问租约；验证远程读取持久会话、进程互斥、运行中退出拒绝、停机状态及重启后身份不变。安装文件测试覆盖权限、链接、密钥损坏和账号目录隔离。外部凭据读取复用短锁，避免 Windows 状态查询阻止刷新落盘。

显式指定真实引擎 `8dd39402ce25034a0063b7a0a2bcb67f4785418e` 后，继续经远程 ACP 创建会话、发送消息、取得模型替身回复并写入历史；重启后读取前次创建的会话，再执行新的消息。模型目录、网关与模型 HTTP 使用本机替身，没有访问真实模型或用户账号。

首次复用资源目录的旧缓存引擎 `95da8528970f` 时，session/new 返回 Invalid params；重新构建仓库锁定引擎后通过。独立部署必须同时更新匹配的 runtime 和引擎，不能只替换其中一个。

验证：Go 全量测试和 vet 通过；CLI、installation、identity、remote、app 竞态测试通过，CLI 包含上述真实引擎路径。Windows/Linux amd64 交叉编译、Windows ACL 测试编译、层间依赖与 Go 方法表检查通过。Windows 原生 ACL、Win7、115 的实际设备授权与模型资源权限均未在本轮验收。未修改服务端团队代码。

复跑真实引擎路径：

```sh
MONKEYAI_STANDALONE_ENGINE_BIN="/绝对路径/ohmyagent" \
  go -C apps/runtime test -race ./cmd/monkeyai-runtime \
  -run '^TestStandaloneLoginServeRestartAndLogout$' -count=1
```

手动部署见 [STANDALONE-RUNTIME.md](STANDALONE-RUNTIME.md)。系统服务安装、轮转和 Desktop 原地接管继续待办。

### 2026-10-20：二期独立设备授权模块

客户端 `internal/identity` 新增设备码授权与专用 client 归属。真实 HTTP 替身验证申请表单、缺省 interval、pending/slow_down、过期、取消、授权回执与用户校验、错误清理、跨源/重定向和响应预算。凭据沿用 AES-GCM 信封，新增 clientId/deviceGrant；独立授权与 Desktop 不能互相读取或覆盖，刷新与撤销沿用实际 client。取锁失败不绕过事务，授权族更换不继承旧网关密钥。

当日只读发现确认 115 已声明设备授权入口和 grant，但没有向 115 发起设备授权、兑换 token 或修改服务端。该第一批仅包含授权模块；随后接通命令和状态根，进展见上节，仍不等于真实服务端上线验收。

验证：Go 全量测试最终通过，identity、CLI、controlplane、remote 的相关竞态回归与 go vet 通过。首次全量曾有一次 `TestServicePublishesOnlyWhenEnabledAndReconnectsSameProcess` 的 TempDir 清理失败；当前和提交前基线各重复该用例 30 次均通过，最终全量也通过，尚不能据此确认那次清理失败的根因。新增并发刷新/重授权用例另经 identity 竞态回归通过。

### 2026-10-20：发现恢复与重连文件域名修正

review 复现了两处缺口：一次无效发现响应或暂时缺少托管能力，会使后台循环永久停止；真实 Desktop 重连可能复用旧文件域名，而原 Go 回归主动换票，没有覆盖宿主缓存。

执行端现在区分关闭访问和停止恢复。已保存开启状态的设备，在发现缺失、声明无效或版本不兼容时关闭旧隧道，再按既有退避重新发现；校验通过后用原授权发布。发现不合规期间不请求发布凭据。不同服务身份、明确撤销、权限拒绝及凭据失效仍停止；暂停和关闭取消恢复。没有开启记录的旧服务端不新增后台轮询。

Web 在每次远程 ACP 建连前核验宿主当前票据，取得最新文件域名。回归使用真实 ACP SDK、Desktop 票据缓存、文件协调器和可控 WebSocket，覆盖已轮换缓存、在途旧续期、核验失败和账号切换。新域名的文件可以预览，旧域名仍被拒绝，逻辑连接保持同一个 connectionId。

验证：五个相关 Go 包的竞态测试、59 项 Web/Desktop 定向回归、Web 源码及测试类型检查、定向 lint、依赖层检查和 remote 的 go vet 通过。本轮未修改 MonkeyCode 服务端，也未部署 115 或补充 Windows/Win7 真机结果。

### 2026-10-19：在线能力重新协商

本轮工作树基于 `82255255`。在线执行端每分钟重新读取发现文档，本机状态页主动刷新也会触发合并请求。终端能力或代理地址改变后，服务重建隧道并沿用现有授权和开关；控制端重新 initialize。签名公钥原地刷新，未知能力位和临时网络故障不主动断开连接。服务身份改变、无效声明、协议不兼容或必需能力撤回会停止访问。

真实 TLS/yamux、runtime App 和本机 PTY 回归覆盖主动与定时刷新：终端能力从关闭到开启、撤回后再开启；旧 ACP 断开，原逻辑访问连接续期后可重新连接；runtimeInstanceId、terminalId 和 shell 运行状态保持不变。只读连接不会取得终端能力。另验证发现网络故障、5xx、未知能力、暂停后的迟到响应和撤销期间的配置变化；刷新不重新恢复已撤销的设备。

验证：remote、controlplane、access、tunnel、httpserver 五个包的 `go test -race` 通过；最终修改后重跑新增发现与能力用例通过。app 的会话创建断线恢复、审批持久回答及消息去重三项竞态回归通过；remote 的 `go vet` 通过。本轮新增 14 个子用例，使用本机中转和 macOS PTY，未部署 115，也未新增 Windows/Win7 真机验收结果。

### 2026-10-19：一期收尾核验

分支 `feat/remote-runtime-phase2` 最初从 `origin/main` 的 `28e2d028` 创建。创建时版本为 26.1019.2，引擎锁定 `701f4927`。远程运行时 PR #26、CI 收尾 PR #28 和 Windows 更新加固 PR #29 均已进入主线；二期分支先记录一期关闭条件。

随后 rebase 到 `b73b2e0f`（26.1019.7），无文本冲突，引擎同步到 `8dd39402`。主线的 Win7 标准更新流程与用户已确认的远程访问结果均保留。分支独有变更仍仅为五份文档；本次检查文档差异、链接和子模块状态，不重跑产品测试，也不重新探测 115。

**用户确认**：安装 26.1018.1 或后续版本后，Win7 打开远程设备和发送消息已正常。具体安装版本未记录。本次 `operation_storage_unavailable` 反馈可关闭，仍保留短目录迁移、记录保留和重试反馈的回归；该确认不代表终端、审批、文件和异常恢复已全部通过。

**115 只读复查**：`GET http://115.159.57.250/.well-known/oauth-authorization-server` 返回 200。`monkeyai_runtime.features` 包含 `desktop_managed`、`device_binding`、`device_grant`、`runtime_relay`、`session_index`，值均为 true，未包含 `terminal_ws`。runtime 的远程终端声明取决于该位，因此当前 115 不能记为远程终端部署可用。本次未创建任务、修改开关或部署服务端。

**源码核对**：终端实现已合入 main，v2 测试包已有构建核验记录；锁定引擎的初始化能力列表仍无 `cancelExecution`，运行中按轮次安全停止保留此前暂缓状态。账号设置、授权、凭据和资源操作沿用控制端 C/S 路径，不计为缺少远程实现。

剩余工作按[一期收尾清单](REMOTE-RUNTIME-MILESTONES.md#11-当前收尾清单2026-10-19)执行：双机完整业务闭环、断线与撤销、终端部署和 Windows 原生验收，以及安装升级后的数据与身份保留。本次只核验状态并更新文档，没有重新运行全量自动化或取得新的终端目标机报告。

### 2026-10-18：同步鸿蒙主线

分支已 rebase 到 `origin/main` 的 `953368bb`，主线包含鸿蒙适配 PR #25 和远程运行时 PR #26；引擎子模块同步到锁定的 `701f4927`。合并结果同时保留鸿蒙系统信息、shell 环境、普通会话的可选媒体能力，以及远程目标绑定、持久提交恢复和 Win7 frame 修复。媒体能力未就绪时仍可创建普通会话，并保留主线的能力缺失提示。

验证：全工作区 10 项类型任务、196 项宿主与会话定向测试、68 项构建脚本测试，以及 Go session/app/terminal 测试通过。依赖层、方法表和定向 lint 通过。Web、普通 Desktop 与 Win7 Desktop 构建通过。真实 Electron 22 IPC 回归在 Mac 上使用测试专用 `--disable-gpu` 通过，覆盖本机与远程端点、目录、状态、广播和崩溃重载。

本次没有新增鸿蒙或 Win7 真机验收记录。此前 `26.1018.1` 安装器仍对应 rebase 前的 `83e39056`，构建信息按下方历史记录解释。

### 2026-10-18：打开远程页面时提交记录不可用

反馈表现为打开页面立即出现 `operation_storage_unavailable`，点击“查看状态”后提示不变。读取 IndexedDB 失败会被统一成该错误码，原 UI 未区分存储故障与待确认提交，错误映射也未接入中文文案；重试失败没有单独反馈。

排查发现旧设备分区目录名为 145 字符。在默认 `C:\Users\Administrator\AppData\Roaming\MonkeyAI Legacy` 下，IndexedDB 的 `MANIFEST-000001` 路径达到 270 字符。Windows 的传统 Win32 路径上限为 260 字符，相关限制见 [Microsoft 文档](https://learn.microsoft.com/en-us/windows/win32/fileio/maximum-file-path-limitation)。Chromium 108 的文件打开实现直接将路径交给 Win32 `CreateFile`，见[固定版本源码](https://chromium.googlesource.com/chromium/src/+/108.0.5359.215/base/files/file_win.cc)。该路径设计存在 Win7 兼容风险；尚未取得反馈机器的底层数据库异常，不能把静态推断当作目标机复现。

分区改用 84 字符的目录名，上述数据库路径缩为 209 字符。首次打开前整体迁移旧目录；冲突和失败不覆盖旧记录、不回退空库。错误界面改为“本机提交记录暂不可用”，提供“重试读取”、进度、再次失败反馈及不含请求正文和堆栈的错误详情。读取失败继续阻止未记录的新提交，重试不会重发原操作。

Electron 22 原生存储烟测新增旧目录迁移与跨进程重开，并接入 Win7 CI。Mac 上使用测试专用 `--disable-gpu` 时，真实 IndexedDB 的写入、迁移、读回和账号清理通过；真实 Win7 仍待修复包验收。

验证：Desktop 全量 601 项、兼容宿主 20 项和打包定向 26 项通过；兼容宿主跳过 1 项 Windows 专用用例。Web 全量 1453 项中 1452 项通过，余下的会话创建夹具缺少合并后的 `windowTarget`；补齐本机目标替身后，该文件 4 项定向回归通过。四个包的类型检查、定向 lint 和依赖层检查通过。现代 Electron 的三阶段存储烟测也通过。

修复提交 `83e39056` 的测试包为 `MonkeyAI-26.1018.1-win7-x64-unsigned.exe`，149686046 字节，SHA256：`b332a7fc0c8f6867c8eb7c1548bac21613dad8b55f1e8c6106ab1345e413d554`。最终门禁通过；直接解开 NSIS 安装器读回版本、短目录、旧记录迁移、重试反馈和上一轮 frame 修复。该包未签名，供手工安装，尚未在真实 Win7 执行。

### 2026-10-18：rebase 主线与 Win7 启动 IPC 修复

分支整体 rebase 到 `origin/main` 的 `54829b23`，包含 `26.1017.2` 和主线的更新检查修复。原先单独 cherry-pick 的 xwin 构建修复已由主线提供，不再保留重复提交。

Win7 日志中的 runtime 已就绪。启动失败来自共享宿主调用 Electron 22 不存在的 `WebFrameMain.isDestroyed()`，影响端点、设备目录、访问状态和状态广播。远程分支改为复用 IPC 层的跨版本存活检查。异步请求捕获 frame 对象、进程号和路由号；真实 Electron 22 崩溃重载会复用 frame 对象，仅比较对象不足以拒绝旧请求。

新增 `pnpm --filter @monkeyai/desktop-win7 smoke:runtime`，使用真实工作台、frame 和 IPC，账号与外部进程使用隔离替身。覆盖本机及远程端点、目录、访问状态、通知和崩溃重载。`--modern` 可运行同一现代宿主回归。CI 的 Win7 任务增加该检查。原启动探针改为读取工作台页面，避免误查底层空白窗口。

Desktop 全量 597 项、兼容宿主 20 项、Web 定向 69 项和打包定向 25 项测试通过；兼容宿主跳过 1 项 Windows 专用用例。三端类型检查、定向 lint 和依赖层检查通过。

本机默认 GPU 路径在退出阶段超时，独立窗口程序也能复现；无窗口程序正常退出。仅为测试子进程加入 `--disable-gpu` 后，两版 Electron 的运行时 IPC、Electron 22 的实际启动和平台烟测全部通过，包括正常退出、HTML 截图和崩溃重载。安装包和 CI 保留默认 GPU 设置，退出校验仍是必过检查；默认 GPU 路径的本机退出问题尚未定位。

基于修复提交 `541454f8` 已生成未签名的 `MonkeyAI-26.1017.2-win7-x64-unsigned.exe`，大小 149684854 字节。组包及最终静态门禁通过，ASAR 内的构建信息和 frame 修复均已读回核对；runtime 保留 WinPTY 与 `xterm6-unicode15-v2`。SHA256 为 `6057fe28886bde928a644d1c05419cfe4ea181401c5ad9384d03cd2e0ab983bd`。这是手工安装的本地测试包，没有可用的自动更新源；真实 Win7 登录、退出及双机业务仍须重测。

### 2026-10-17：合入 Win7 平台边界后的工作台回归

分支已 rebase 到 `origin/main` 的 `fd919b89`，包含 `26.1017.1` 发布准备，保留原有 24 个提交。主线新增的 Electron 22 兼容层与远程工作台统一通过平台接口装配。

现代版使用 WebContentsView 容器，兼容版将 BrowserView 按工作台分组。预览根据逻辑工作台查找归属，隐藏和跨窗口移动保持原页面及分区；共享业务不直接调用版本敏感的视图 API。远程 preload 接口迁入两版共用的 bridge，保留能力筛选、票据重验及账号代理。

设备分区的协议注册与文件、上传请求改走平台。兼容版开发入口转发 POST 请求体，绕过分区协议时不借用默认分区 Cookie。首页与设置同时保留宿主能力和远程目标约束。

验证：Desktop 全量 586 项、Web 全量 1428 项通过；兼容宿主 20 项通过，当前 Mac 上跳过 1 项 Windows 专用验证。Go 全量、vet、方法表检查、全工作区类型检查、定向 lint 和依赖层检查通过。Web 与现代 Desktop 构建、兼容宿主 main/preload 编译通过。

真实 Electron 验证包括：现代版鼠标打开设置、工作台移动及返回；两次启动间的设备存储和 HTTP/WS；Electron 22 的工作台与预览移动、分区 POST 请求、网络、HTML 截图与本机 PTY。浏览器设备菜单和设置回归通过。Electron 22 测试运行在 macOS，不能替代 Windows 7 真机或新版 Mac/Win 业务联调。

### 2026-10-17：设备工作台与账号入口

本批基于 `8e781936` 调整客户端，未修改服务端或 Go runtime 协议。默认在主窗口切换设备，另开窗口移动同一工作台页面。页面保持原设备、连接和存储分区；关闭工作台释放观察连接，远端已受理任务继续。

应用设置在本机页面打开，关闭后返回原设备。资源上传和管理复用原 C/S 路径；会话中的连接器授权与凭据、反馈和积分使用受限账号代理。账号回执里的本机配置不能覆盖远端配置。主进程广播界面偏好，并防止隐藏页面的弹窗收尾抢走可见工作台的焦点。

验证：Desktop 全量 550 项通过；随后账号身份复核和焦点保护的相关 82 项回归通过。Web 全量 1420 项通过，最终设置路由与宿主导航补充回归通过。九个包的类型检查、定向 lint、层间依赖检查和 Web/Desktop 构建通过。Desktop 首次高并发运行中一项旧数据删除计时用例失败，单独重跑及限制并发后的全量均通过，未修改该实现。

上述初轮验证没有覆盖原生鼠标命中与窗口按钮布局。后续实际使用发现：本机页面上方的空原生容器拦截点击，设置无法打开；WebContentsView 的标题栏环境变量为 0，窗口按钮覆盖品牌。现已将本机页面也放入容器中的 WebContentsView，并在页面首帧前保留共享标题栏高度。

`node apps/desktop/scripts/device-workbenches-smoke.mjs` 在临时 profile 中启动真实 Electron。验证本机设置、远程设置往返、单窗口切换、弹出及收回时主 frame 与输入保留、关闭后 localStorage/IndexedDB 恢复，以及未登记页面的 IPC 拒绝。macOS 加 `MONKEYAI_TEST_NATIVE_MOUSE=1` 使用原生鼠标事件验证点击，避免 DOM click 漏掉原生视图遮挡。测试中的 invalid_sender 日志来自故意创建的未登记页面。

`node apps/web/test/device-switcher.browser.mjs` 验证真实页面的标题栏留白、侧栏设备菜单、设置弹窗与折叠布局，并输出截图。补充人工原生窗口核验已在 macOS 完成：使用隐藏系统标题栏的 Electron 窗口加载同一页面，检查原生窗口截图中按钮与品牌无重叠，并用原生鼠标打开设置。

本次界面修正后，Desktop 全量 555 项、Web 设置与路由等 21 项、侧栏与会话导航 6 项均通过。原生鼠标冒烟与浏览器界面回归通过；Web、Desktop、宿主桥类型检查、定向 lint、依赖层检查和 Web/Desktop 构建通过。

以上不包含新版本的真实 Mac/Win 业务联调，也没有重新核验 115。仍须验证真实会话、审批、附件、预览、账号切换和休眠。原 Windows 测试包不包含本批工作台改造；历史测试记录继续按当时版本解释。

### 2026-10-17：rebase 后的审查修正

审查基线为 `d8052d0c`。本次修复覆盖以下行为：

| 问题 | 修复后的约定 | 回归入口 |
| --- | --- | --- |
| 活动窗口重试仍复用已撤销票据 | 握手失败附带原票据重新核验；每次连接尝试至多换票一次。迟到失败不使新票据失效；服务端确认连接失效后，正常重试才申请新连接 | Desktop 票据缓存、Web ACP 和真实 TLS/yamux 跨语言用例 |
| 远程窗口遗漏预览回收 | 所有窗口均绑定工作区宿主生命周期，重载与关闭按窗口回收 HTML/Office 预览 | 实际窗口创建函数和宿主接线用例 |
| 媒体选择回显与实际执行不一致 | 媒体模型写入要求 session:control；远程请求携带配置观察版本。保存后广播，界面以 runtime 投影回显；失败保留确认值并提示 | 远程 ACP 权限、配置版本、观察端同步、重启持久化及实际选择器用例 |
| Windows 远程窗口出现本机存储入口 | 导航按平台和窗口目标筛选；存储深链接回到账号页，直接渲染组件也不调用本机数据位置接口 | 设置路由及存储组件用例 |

验证结果：Desktop 全量 538 项通过；Web 全量 1412 项通过，剩余两项补齐本机宿主替身后定向复跑通过。Go 全量、vet、配置事务竞态检查、78 项契约测试、类型与依赖层检查及 lint 通过。真实 TLS/yamux 用例同时验证二十次重开仅占一个连接，以及撤销后的重新核验。

本机 runtime 与 Desktop 已重新构建。这些检查使用隔离运行时与测试中转；真实双机和 115 部署仍按后文步骤验收。

### 2026-10-16：首期 review 四项修正

审查基线为 `692f076f`。以下修正已按模块提交：Desktop `594a32dd`、runtime `3c9d8e9a`、Web `f1620aec`。现有 Windows `4eb858b1` 测试包尚未包含这些修正。

| 问题 | 当前行为 | 验证 |
| --- | --- | --- |
| 反复开关窗口耗尽连接额度 | 关窗停止续期，原期限内保留连接；重开用原 connectionId 换票，失效后丢弃并由正常重试重新申请 | 真实 Desktop 代码经 TLS/yamux 中转连续重开二十次通过；正式 d7e04187 服务端与独立 PostgreSQL 同样通过，数据库只有一个有效逻辑连接 |
| 显式恢复遇到首次握手失败后停止重试 | 控制 ready 校验并落盘后才消费临时恢复意图 | 一次控制握手失败后自动上线；控制确认后发生撤销与数据附着失败，不会再次自动恢复已撤销访问 |
| 图片可显示但保存、复制被拒绝 | 放行经过原生校验的图片加载、保存和当前窗口图片复制 | 真实 preload 与远程白名单回归通过，本机路径定位和访问开关仍拒绝 |
| 远程断线误报任务停止 | 保留最近确认的执行状态，横幅说明状态等待同步 | 本机中断行为保持；远程连接恢复后接收执行端完成状态并更新 |

验证结果：Desktop 定向回归 125 项、Web 会话与断线回归 69 项通过；remote/tunnel 竞态与 vet、Desktop/Web 类型检查、定向 lint 和依赖层检查通过。测试中转使用真实 runtime App；正式服务端验证只在导出副本和独立数据库执行，未修改 115。

新增跨语言用例可按以下命令执行：

```sh
MONKEYAI_TEST_DEVICE_CLIENT="$PWD/apps/desktop/scripts/fixtures/remote-device-connections.mjs" \
  go -C apps/runtime test -race ./internal/remote \
  -run '^TestDesktopReopensDeviceWithoutExhaustingConnections$' -count=1
```

macOS arm64 runtime 与 Desktop main/preload 已重新构建。继续联调时重启 Mac 开发版以加载更新。恢复握手修正在 Go runtime，目标设备也需使用更新后的运行时；现有 Windows 测试包尚未包含本轮修正。仅更新 115 不会改变上述客户端行为。

### 2026-10-16：远程窗口宿主接口误调用修正

用户确认 Mac 可连接 Windows 后，Mac 日志出现 diagnostics:native-viewport 和 device:remote:status 的 remote_host_unsupported。两者均由 Mac 主进程的窗口权限检查返回，不是 115 或 Windows 会话连接失败。

视口诊断只记录预览显示和遮挡信息，已加入远程窗口的宿主白名单。设备设置页改用启动时确认的窗口目标，远程首帧不再挂载本机访问开关，也不查询或订阅本机访问状态。本机访问状态、开关与其他未适配原生操作继续受主进程限制。

回归先复现诊断误拒和 StrictMode 下两次本机状态请求；修正后 15 项相关用例、Desktop 与 Web 类型检查通过。本节修正已提交为 2ec48fac，尚未进入 4eb858b1 测试包。Mac 开发版需加载更新后的主进程和页面；若未自动重载，重启开发进程。

### 2026-10-16：115 开发来源、会话与文件读取通过

最新核对源码为 d7e04187。115 使用 app://monkeyai 来源和当前 ticket 子协议，实际连接 Windows 成功；initialize、已有会话列表、历史及配置读取通过。同一连接保持 95 秒后仍能读取会话。

隔离导出的正式服务端源码与实际 runtime 又通过八项 -race 数据库回归，覆盖 95 秒保活、条件撤销、恢复代次、单控制端退出、实时核验故障和文件边界。没有为这次测试修改后端业务实现，详细结果见[正式源码复验](research/REMOTE-RUNTIME-INTEROP-AUDIT-2026-10-16.md#d7e04187-更新后的正式源码复验)。

16:48—16:50（北京时间）复查：115 已加载开发来源白名单。localhost:5180 与 127.0.0.1:5180 的 ACP 均返回 101，HTTP 预检均返回 204。localhost 来源的初始化、会话、历史和配置读取通过，数据响应携带匹配的 CORS 来源；同一连接 10 秒后仍可读取。配置说明见[开发来源配置](REMOTE-RUNTIME-BACKEND-FIXES.md#mac-开发来源配置)。

Windows 已有文件的 HEAD 返回 200、单字节 Range 返回 206。当前 Mac 可以重新打开 Windows 设备窗口继续联调，不需要重新打包。线上未验证写入任务、审批、文件上传、完整下载和 UI 预览；探针不替代完整浏览器流程验收。下文为此前诊断历史，不能继续当作 d7e04187 的待修清单。

### 2026-10-16：完整链路复核与清单整理

同一服务端基线 522557ce 已在隔离 PostgreSQL 下与实际 runtime App 连通验证。通过临时修正前置阻塞，继续验证了租约、正文路由、撤销与文件。五组当前修改及已经完成的部分见[剩余清单](REMOTE-RUNTIME-BACKEND-FIXES.md)，具体失败与对照结果见[跨仓审查记录](research/REMOTE-RUNTIME-INTEROP-AUDIT-2026-10-16.md)。

新确认的边界包括非 UTC 访问断言、忽略 If-Match、恢复后登记代次不变、单控制端撤销导致整个 endpoint 关闭、权限收窄后新文件链接误拒。空闲约 45 秒关闭也已由真实集成测试复现。普通会话、正文读取和文件格式已有实现，不需要按原清单整体重做。

临时修正只用于隔离环境确认根因，未部署到 115。以下保留此前诊断时间线，不再作为一份需要逐条重新开发的清单。

### 2026-10-16：Mac 打开 Windows 远程窗口失败

用户反馈 Mac 已能打开 Windows 的设备窗口，但显示“无法连接运行时: runtime_unavailable”。该错误来自远程 ACP WebSocket 建立失败，不能据此判定 Mac 或 Windows 的本机 runtime 没有启动。

13:33（北京时间）实测：115 目录同时返回 Mac、Windows 为 enabled/online；为 Windows 申请连接票据返回 200，协商版本正确。使用同一票据检查 ACP：安装版和开发版 Origin 均返回 403/permission_denied；无 Origin 但保留客户端票据前缀时返回 401/connection_expired；改成服务端现有前缀后返回 400/invalid_request。

对应源码问题位于 relay/proxy.go：Origin 仅接受 PublicURL，票据前缀使用 mai-ticket. 而客户端使用 monkeyai.token.，转发 Host 使用 runtime 而执行端要求 device.internal。最新修复结果见[当前联调状态](REMOTE-RUNTIME-BACKEND-FIXES.md)。这些探测没有发送会话消息；首次浏览器请求实际停在 Origin 校验，后两项通过对照请求隔离。

Mac 本机日志还在 13:30:47、13:31:33 记录控制和数据 listener 同时关闭，与约 45 秒失活逻辑一致；精确关闭原因仍需服务端日志交叉确认。窗口成功打开、设备在线和 ticket 签发均不等于会话已连通。

### 2026-10-16：目录和只认证握手已通过

后端 PR #1401 已更新到 `522557cee23b7b44dd9932a12ee93743721f96af`。直接读取 PR 引用核对源码后，使用当前开发账号的有效登录态复查 115：

- 真实 Go DiscoverRuntime、ListDevices 均通过。目录已采用平铺 items/total/page/page_size/version；只认证探针执行时有一条已绑定的本机身份，远程访问为 disabled/offline。
- Hello、challenge、包含 protocols 的设备证明及 ready 已互通。四份共享证明向量也已通过服务端原始 ProofBytes 的字节与验签检查。
- 未开启过远程访问的只绑定回应为 registration_version=1、grant_version=0。客户端原先错误地要求所有 ready 的 grant_version 大于 0；现已允许只绑定使用 0，仍拒绝发布/附着使用 0 或已保存版本回退。
- 使用实际 State.Dial、原设备密钥和临时 profile 完成持久确认与 ready_ack。诊断没有改写本机原 profile，也没有开启远程访问或发布路由。

当前后端阻塞已转移到业务租约和存活检查。`/_control/access-lease` 的授权结构缺少四个身份字段；原始结构解码客户端请求复现 unknown field server_id。HTTP 控制分支不持续更新 r.seen，而 current/monitor 仍按 45 秒判断离线。撤销及错误回应还存在严格字段差异；require_fresh 尚未传入租约核验。

完整证据、修改位置及验收要求见[修复清单第 1 节](REMOTE-RUNTIME-BACKEND-FIXES.md#1-当前阻塞与交付边界)。存活超时属于源码核对，未在 115 发布设备测试；本次不代表 publish、data attach、ACP 和文件已通过。

校验修复通过 Go 全量、相关三个包竞态及 4 项跨语言握手回归；macOS arm64 runtime 已重建，Desktop 重启后生效。

用户随后反馈设置页已显示连接成功。该状态在 StartEndpoint 完成控制通道、数据附着和 data_online 确认后才设置；不能把它解释为仅完成身份认证。另一台 Desktop 的会话读写和持续连接仍需单独验收。45 秒存活问题尚未在用户该连接上实测。

### 2026-10-15：历史发现与握手问题

以下保留此前部署的诊断过程；其中目录外层和 hello 断连已由上方新结果替代。

2026-10-15 部署更新后复查 `http://115.159.57.250/.well-known/oauth-authorization-server`：HTTP 200，包含 `monkeyai_runtime`、v1 版本、远程能力位及 Ed25519 公钥；桥接与文件地址使用 WS/HTTP。设备列表和桥接入口未认证请求均返回 401。尚未验证登录后的证明、票据和完整业务链路。

115 已将公钥格式对齐为契约中的 `{kid,algorithm,public_key}`，算法为 Ed25519，公钥解码为 32 字节且 base64url 编码规范。使用当前 Go 客户端的 `DiscoverRuntime` 直接请求该环境，发现与公钥校验通过；此前的格式阻塞已解除。客户端按 server 配置选择 HTTP/WS 或 HTTPS/WSS，无需额外开关。

2026-10-15 再次部署更新后，使用当前开发版的有效登录态复查：

- 桥接 Upgrade 已返回 HTTP 101，之前的 HTTP 403 不再复现。此结果只确认 Upgrade 放行，尚未验证全部业务权限。
- `GET /api/v1/endpoints?capability=execute&page=1&page_size=100` 返回 `{"endpoints":[],"pagination":{"page":1,"page_size":100,"total":0},"version":1}`。目录版本已出现，但外层采用了之前的嵌套格式；当前客户端按已确认的 items/total/page/page_size/version 读取，实际 ListDevices 校验仍返回 invalid_device_directory。当前为空目录，尚未验证非空设备的执行字段。
- Upgrade 后发送有效 hello（tunnel_version=1、channel_kind=control、intent=bind_identity），连接立即中断，未收到 challenge 或错误消息。Go 客户端读到 EOF；独立 Node ws 客户端同样收到 1006，消息数为 0。本机登记版本仍为 0。探针未发送 proof，也未开启或撤销远程访问。

当时要求服务端按[设备列表契约](REMOTE-RUNTIME-BACKEND.md#设备列表接口)对齐平铺目录，并修复下方握手差异。最新复查已通过目录和只认证握手，业务链路仍待验收。

更早的部署曾返回缺少 version 与执行字段的平铺资料列表，并在桥接 Upgrade 前返回 403。客户端已显式申请所需 scope，并保留 Upgrade 前的已知 401/403 错误原因。

115 当前发现声明了全部 10 项 Desktop 权限，新登录请求应包含[授权清单](REMOTE-RUNTIME-BACKEND.md#身份与权限)中的 scope。单纯重启或刷新旧 token 不改变授权；重新登录后仍返回 403 时，再核对服务端实际批准的 scope、授权族和桥接入口权限判断。

### 服务端源码核对

已更新本地远端引用并核对 `chaitin/MonkeyCode` 的 `feat-remote-runtime-backend` 分支，基线为 `90a658e949fedc951eca6e72d2ca288001e039ae`。另经 GitHub 读取桥接与协议源码，内容与该基线一致。以下结论结合源码、服务端原始解码器复现和 115 实测；未以旧 main 检出代替远程分支。

列表变化来自路由选择：[endpoint/handler.go](https://github.com/chaitin/MonkeyCode/blob/90a658e949fedc951eca6e72d2ca288001e039ae/monkeyai/backend/internal/endpoint/handler.go#L119) 在 `X-MAI-Runtime-API: 1` 或当前授权含 device:connect 时转交 runtimeDirectory。旧资料列表返回 items 平铺结构；新的 [relay/directory.go](https://github.com/chaitin/MonkeyCode/blob/90a658e949fedc951eca6e72d2ca288001e039ae/monkeyai/backend/internal/relay/directory.go#L97) 返回 endpoints/pagination，并把 version 写死为 1。因此同一 URL 会因权限走不同响应形状；平铺格式与真实快照版本都需要对齐。

hello 断连根因已经确认：

1. 客户端 hello 包含 tunnel_version 和 channel_kind。
2. 服务端 [Hello 定义](https://github.com/chaitin/MonkeyCode/blob/90a658e949fedc951eca6e72d2ca288001e039ae/monkeyai/backend/internal/relay/protocol.go#L23) 没有这两个字段，[decodeMessage](https://github.com/chaitin/MonkeyCode/blob/90a658e949fedc951eca6e72d2ca288001e039ae/monkeyai/backend/internal/relay/protocol.go#L124) 严格拒绝未知字段。
3. [bridge.go](https://github.com/chaitin/MonkeyCode/blob/90a658e949fedc951eca6e72d2ca288001e039ae/monkeyai/backend/internal/relay/bridge.go#L69) 在 readWS 失败后直接返回，defer 调用 CloseNow；未发送错误消息或正常关闭帧。
4. 使用服务端原始 protocol.go 复现：当前 hello 被拒，分别移除任意一个字段仍被拒，两个都移除后才通过解码。115 对照探针也得到相同结果：当前 hello 为 1006、零消息；去掉两个字段后收到 challenge。探针在 challenge 后关闭，没有发送 proof。

以下保留审查时的握手差异。客户端后来已完成平台归一化、协议能力声明及其签名覆盖；最新状态见[已完成的部分](REMOTE-RUNTIME-BACKEND-FIXES.md#已完成的部分)。服务端仍须同步同一批协议材料。

| 环节 | 审查时客户端 | 服务端基线 | 结果 |
| --- | --- | --- | --- |
| challenge | 不包含 tunnel_version、channel_kind | 额外返回这两个字段 | 客户端严格解码拒绝；115 探针已观察到这两个字段 |
| proof 消息 | type、challenge_id、signature | Proof 只有 type、signature | 服务端拒绝 challenge_id；已用原始解码器复现 |
| 证明签名输入 | 固定数组，前缀 monkeyai.endpoint.proof.v1 | JSON 对象，purpose=monkeyai:endpoint-proof:v1 | 客户端三份签名向量均无法通过服务端 ProofBytes 验签 |
| ready_ack | registration_version，发布/数据附 lease_epoch | 还要求 grant_version 等于 ready 的值 | 客户端未发送该字段，服务端关闭连接 |
| publish/data ready | 要求 bound=true | 只在 bind_identity 设置 bound | 发布和数据连接会被客户端拒绝 |
| data hello | intent=attach，包含公钥及通道字段 | 要求 intent、公钥等为空 | 移除未知字段后仍无法通过服务端 validateHello；已复现 |
| macOS 平台值 | runtime.GOOS 得到 darwin | endpoint.Enroll 只接受 macos/windows/linux | 证明成功后仍会被登记校验拒绝；客户端平台值也需对齐 |
| 错误消息 | type、顶层 code | type、嵌套 error.code/message | 客户端无法按既有 Failure 结构读取原因 |

签名与消息定义见 [relay/protocol.go](https://github.com/chaitin/MonkeyCode/blob/90a658e949fedc951eca6e72d2ca288001e039ae/monkeyai/backend/internal/relay/protocol.go#L40)，ready/ack 逻辑见 [bridge.go](https://github.com/chaitin/MonkeyCode/blob/90a658e949fedc951eca6e72d2ca288001e039ae/monkeyai/backend/internal/relay/bridge.go#L164)，平台限制见 [endpoint/execution.go](https://github.com/chaitin/MonkeyCode/blob/90a658e949fedc951eca6e72d2ca288001e039ae/monkeyai/backend/internal/endpoint/execution.go#L160)。客户端基准为本仓 `packages/contract/vectors/device-proof.json` 与 `internal/tunnel`；服务端现有测试使用另一份 `relay/testdata/proof.json`，尚未验证这两份真实实现互通。

四组临时复现测试通过，确认了上述预期的不兼容；这不是远程链路通过验收。后续修复应让真实 runtime 与真实 relay 共用向量，并覆盖 bind_identity、publish、data 三条路径。当前正式业务票据、租约与文件链路仍未验通。

继续对照 `90a658e9` 的握手后实现，还发现以下差异。它们属于源码核对结果，115 尚未运行到这些阶段。

| 环节 | 当前客户端 | 服务端基线 | 修改边界 |
| --- | --- | --- | --- |
| yamux 业务流 | 流内直接发送 HTTP | HTTP 前写入 0x02 类型字节 | 两端需使用同一种流封装 |
| 反向控制流 | /_control/access-lease、/_control/events、/_control/status；HTTP 与 NDJSON | 首字节 0x01，随后四字节长度加 JSON；只接受一条控制流 | 统一控制路径、分帧、事件和并发约定 |
| 访问断言与租约签名 | payload.signature 两段，签名域 monkeyai.access.signed.v1. | Signed 对象含 kid/payload/signature，签名域 monkeyai:relay-assertion:v1 | 类型、签名输入与信封一起对齐 |
| 授权结构 | authorization 内含 client_grant_id、access_version 等；租约含票据剩余时间、授权年龄和 require_fresh | 主要字段平铺，连接记录没有独立 access_version | 补齐权限版本及租约语义，不能用 ticket_version 冒充权限版本 |
| 文件凭据 | fg1.payload.signature，完整 authorization、用途、精确文件路径和毫秒时间 | 两段凭据，平铺身份、file/directory 范围和 RFC3339 时间 | 字段、时间单位、签名域和范围整体对齐 |
| 协议能力上报 | 审查时 hello 未携带 protocols，现已补齐 | 目录与连接协商读取 route.hello.Protocols | 服务端须使用更新后的 Schema 和向量验证声明，再用于协议协商 |

服务端对应实现为 [lease.go](https://github.com/chaitin/MonkeyCode/blob/90a658e949fedc951eca6e72d2ca288001e039ae/monkeyai/backend/internal/relay/lease.go)、[proxy.go](https://github.com/chaitin/MonkeyCode/blob/90a658e949fedc951eca6e72d2ca288001e039ae/monkeyai/backend/internal/relay/proxy.go)、[signing.go](https://github.com/chaitin/MonkeyCode/blob/90a658e949fedc951eca6e72d2ca288001e039ae/monkeyai/backend/internal/relay/signing.go)、[file.go](https://github.com/chaitin/MonkeyCode/blob/90a658e949fedc951eca6e72d2ca288001e039ae/monkeyai/backend/internal/relay/file.go) 和 [connection.go](https://github.com/chaitin/MonkeyCode/blob/90a658e949fedc951eca6e72d2ca288001e039ae/monkeyai/backend/internal/relay/connection.go)。客户端对应 internal/tunnel、internal/access、internal/filegrant 与 internal/remote/control.go。

### 协同修复顺序

以下记录首版对齐顺序。522557ce 已完成其中部分修改；当前剩余项以[修复清单第 1 节](REMOTE-RUNTIME-BACKEND-FIXES.md#1-当前阻塞与交付边界)为准，完整验收条件保留。

1. 固定两仓的协议基线。以本仓已实现的握手、访问断言、租约和精确文件授权契约为主；分页沿用双方已确认的 items 平铺结构，平台值沿用 macos/windows/linux。服务端采用已更新的同一份 Schema 与 device-proof/access/file-grants 向量，不能继续使用原 12 项 hello 签名数组。
2. 修复设备目录与握手。服务端对齐 hello、challenge、proof、ready、ready_ack 和错误信封；签名采用同一固定数组及用途前缀；失败返回明确错误后关闭连接。客户端统一 darwin→macos，并声明真实 acp/runtime_api 版本。列表返回真实目录版本；协议选择与 OAuth 权限判断分开，权限不应隐式决定分页形状。
3. 对齐隧道内部协议。服务端参照已确认的 HTTP 控制契约实现三个 /_control 路径，业务流直接承载 HTTP；保留已有数据库授权、故障宽限和撤销业务。不能把测试中转的静态授权实现复制为生产鉴权。
4. 对齐授权与文件。服务端采用同一签名信封、完整 authorization 和相对租约字段。独立 access_version 在权限变化时递增，普通 ticket 换发不改变它；数据库变更由服务端集成任务新增迁移并重新生成 sqlc。文件凭据统一 fg1 格式、毫秒时间和精确范围。
5. 先通过真实两端的跨仓测试，再更新 115。按 bind_identity → publish → data attach → 目录 → ticket → ACP → 租约续期/撤销 → 文件的顺序验证。测试至少覆盖当前 macOS 平台、新旧授权、scope 收窄、错误分支及数据通道重建；每个检查点使用实际 runtime 与实际 relay，不用同端自造客户端替代互通验证。

完成前三步只表示能建立执行连接。只有票据、业务请求、续租撤销和文件的互通测试也通过，才能标记双机链路可用。

此前 2026-10-14 检查 `https://demo.monkeycode-ai.com/.well-known/oauth-authorization-server`：HTTP 200，issuer 正确，但没有 `monkeyai_runtime` 字段。该结果不代表 115 环境，也不代表当前部署状态。

本机另一份 MonkeyCode（`/Users/maxiao/dev/github/chaitin/MonkeyCode`，提交 `1b70fb15`）已有旧端点桥接代码。该实现使用 request/response/event 信封，不是本分支的设备证明、连接票据和 WS/WSS/yamux 协议，不能直接替代。此本地检出不能用于判断 115 当前部署的实现。

此前联调先验证查看会话、新建普通任务、发送消息、审批和文件，当时条件取消的引擎交付暂缓。2026-10-23 已确认锁定引擎包含该能力，后续双机验收应加入运行中和等待交互时停止；不据局部测试标记首期完整验收通过。

## 1. 先确认服务器

两台机器必须登录同一服务器、同一账号。两端分别主动连接中转服务器，无需处于同一局域网，也无需把本机 runtime 端口暴露给另一台机器。

用实际地址和协议替换以下示例：

```sh
curl --fail --max-time 15 https://YOUR-SERVER/.well-known/oauth-authorization-server
```

Windows PowerShell 使用 `curl.exe`。发现响应至少需要：

- `issuer` 与登录地址一致。
- `monkeyai_runtime.server_id` 是服务端稳定 UUID。
- `runtime_api`、`tunnel_versions` 均包含 `1`。
- `features.device_binding`、`features.runtime_relay`、`features.desktop_managed` 为 `true`。
- HTTP server 的 `bridge_url` 使用 WS、`files_origin` 使用 HTTP；HTTPS server 对应 WSS、HTTPS。
- `access_signing_keys` 按[服务端契约](REMOTE-RUNTIME-BACKEND.md)发布 `{kid,algorithm,public_key}`，公钥有效。

发现通过后，还需实际实现设备证明握手、设备目录、连接票据、ACP/HTTP 中转和租约续期。只补字段或改能力位不能让链路工作。登录授权应包含设备绑定、发布、连接及对应业务权限；旧 token 不一定具备这些权限。

runtime、Desktop 和设计进程仅为当前服务端完整 HTTPS 源启用产品 CA；其他主机、端口、第三方资源和跨来源跳转保留系统验证。Desktop 本机和设备工作台均支持私服图片与 HTTPS/WSS；切换服务端关闭旧连接，保留原存储分区。浏览器与更新不安装兼容回调。CA 公共证书由 runtime 内置，桌面和设计进程复用。服务端须使用该 CA 直接签发、未过期且用于服务器认证的证书；这些进程兼容其域名/IP 不匹配。引擎模型与 MCP 直连网关；只有当前服务端已经完成产品 CA 验证的同源地址自动下发 insecure。取消、超时和网络故障不撤销已有验证。本机 MCP 测试默认不继承产品 CA，显式 TLS 开关与 OMA 一致，编辑保存保留开关。当前锁定 OMA `c9385d371e31` 同时支持模型与 MCP 开关。外部浏览器授权由用户自行处理，不纳入本次验收。

直连集成回归使用独立测试 CA 和名称不匹配的 HTTPS 替身。将 `MONKEYAI_TEST_NETWORK_ENGINE` 设置为锁定引擎的绝对路径，执行 `go -C apps/runtime test -race ./internal/engine -run 'TestDirectNetwork|TestGatewayConfigurationUsesVerifiedCA'`。实际模型目录与会话资源组装器依据一次账号请求的验链结果下发配置，连接器在夹具中显式启用。2026-10-24 对 `c9385d371e31` 的九组真实引擎用例全部通过：三种模型协议，普通与私有证书 MCP 的 HTTP、SSE、自动回退、工具调用、取消与退出。测试只替换 runtime 进程的 HTTP 传输，不向 agent 或系统信任库添加测试 CA。未提供引擎路径时明确跳过；实际部署的 Desktop 登录与使用仍需另行验收。

本仓 `relay-fixture` 供自动测试使用：默认只监听回环，静态授权，没有完整 Desktop OAuth 登录，发现能力也未开启。不能直接用它代替本节的服务端。

## 2. 两端准备相同代码

两端代码应包含 `5ef08e0a` 及之前的修复：`1952131d` 对齐 OAuth scope，`34825e81` 对齐目录、证明与只绑定校验，`5ef08e0a` 适配 Desktop 的 HTTP/WS。下面的 bundle 应从包含这些提交的分支生成；Git bundle 不包含未提交修改。Mac 工作区：

```text
/Users/maxiao/dev/github/xiaomakuaiz/MonkeyAI-wt/feat-remote-runtime
```

分支尚未推送。可在 Mac 从仓库根目录生成包含完整主仓历史的离线包，再将文件复制到 Windows：

```sh
git bundle create /tmp/MonkeyAI-remote-runtime-reviewed.bundle feat-remote-runtime
git bundle verify /tmp/MonkeyAI-remote-runtime-reviewed.bundle
```

Windows 在新的开发目录克隆，避免覆盖已有工作区：

```powershell
git clone -b feat-remote-runtime C:\transfer\MonkeyAI-remote-runtime-reviewed.bundle MonkeyAI-remote-test
cd MonkeyAI-remote-test
git rev-parse --short HEAD
git merge-base --is-ancestor 5ef08e0a HEAD
git submodule update --init --recursive
```

版本检查应返回退出码 0。旧的 `1c5bf44d` 离线包不包含本轮修复。bundle 不含子模块源码、依赖或编译产物；子模块仍从 `.gitmodules` 的地址下载，需要对应仓库访问权限。离线包不是安装包。

两端安装 Node.js 24、Corepack、Go、Rust/rustup。Windows 编译 Office 服务还需要 MSVC C++ 工具链。详细工具链要求见[构建文档](BUILDING.md)。在各自仓库根目录按顺序执行，上一条成功后再继续：

```sh
corepack pnpm install --frozen-lockfile
corepack pnpm engine
corepack pnpm runtime:go
corepack pnpm office-preview:build
corepack pnpm browser:prepare:dev
```

使用 Corepack 选择仓库声明的 pnpm 11.5.0。`engine` 构建锁定引擎；当前版本已原生包含条件取消，无需额外应用历史补丁。

## 3. 启动隔离的测试 Desktop

先从托盘退出其他开发版 Desktop，避免系统 OAuth 返回唤起另一份开发版。原工作区的 Web 服务可以保留；以下命令使用独立的 5181 端口。

两台机器分别在终端 A、各自仓库根目录启动前端：

```sh
corepack pnpm --filter @monkeyai/web exec vite --host 127.0.0.1 --port 5181 --strictPort
```

看到 `http://127.0.0.1:5181/` 就绪后，再打开终端 B。Mac 执行：

```sh
cd /Users/maxiao/dev/github/xiaomakuaiz/MonkeyAI-wt/feat-remote-runtime
MONKEYAI_WEB_URL=http://127.0.0.1:5181 MONKEYAI_USER_DATA="$HOME/Library/Application Support/MonkeyAI Remote Test" corepack pnpm --filter @monkeyai/desktop dev
```

Windows PowerShell 在新仓库根目录执行：

```powershell
$env:MONKEYAI_WEB_URL = 'http://127.0.0.1:5181'
$env:MONKEYAI_USER_DATA = Join-Path $env:LOCALAPPDATA 'MonkeyAI Remote Test'
corepack pnpm --filter @monkeyai/desktop dev
```

上述数据目录与原开发版隔离，首次启动需要重新登录。两端分别生成自己的设备身份；不要把账号目录或设备密钥从 Mac 复制到 Windows。这里不用根目录的 `pnpm dev`，避免固定 5180 端口及内联环境变量赋值影响双平台启动。

独立测试目录没有原有会话。先在 Win 测试版本机创建会话，再从 Mac 继续；正式历史迁移应另用备份后的既有 profile 验证，不能把这个测试当作旧数据兼容验收。

## 4. 按这个顺序验证

1. 两端登录上述服务器和同一账号，各自完成一次本机对话，确认模型可用。
2. Win 打开「设置 → 设备」，开启「允许其他设备远程访问」。等待「已连接，可从其他设备访问」。
3. Mac 在「账号下的设备」找到 Win，点击「打开」，或在侧栏设备菜单中选择 Win。主窗口应显示 Win 工作台；菜单中的「在新窗口打开」才弹出独立窗口。
4. 在 Mac 的 Win 工作台打开刚才的 Win 会话，发送新消息。核对 Win 本机窗口同步更新，工作区仍在 Win。
5. 从 Mac 的 Win 工作台新建普通任务，选择 Win 目录。核对会话和文件只在 Win 创建。
6. 触发一次需要审批的工具操作。在任一端回答，核对另一端的审批收起且工具只执行一次。
7. 切回 Mac 本机再返回 Win，核对原会话、输入和任务保持；关闭 Win 工作台后重开，核对任务和待确认操作恢复。再验证弹出及收回。Win 关闭主窗口留在托盘时也应可访问。
8. 开启 Mac 的远程访问，在 Win 上反向重复。之后再测试附件、文件预览、断网重连和关闭远程访问。

执行设备应保持开机、联网且不休眠。真正退出目标 Desktop 会停止其托管 runtime。

## 5. 按现象定位

| 现象 | 先检查 |
| --- | --- |
| 当前服务器尚未提供远程访问 | 第 1 节发现响应；这是服务能力未开放，不是等待时间不够 |
| 当前登录没有远程访问权限 | 使用新 runtime 重新登录以显式申请 scope；仍失败时核对服务端批准的范围、授权族与入口权限 |
| invalid_device_directory | 外层是否包含 items/total/page/page_size/version，执行能力、访问状态和协议范围字段是否齐全 |
| 这台设备身份已由另一个进程使用 | 是否重复启动同一 profile；不要靠复制机器标识互通 |
| 一直连接中或设备离线 | 目标托盘进程、休眠、WS/WSS 入口、代理及服务端握手日志 |
| 设备在线但打不开 | 连接票据、访问断言、公钥和 ACP 代理是否都实现 |
| 前端端口占用 | 保留 `--strictPort`；换端口时同步修改 `MONKEYAI_WEB_URL` |

客户端日志位于指定测试目录的 `logs/main.log`。记录出错时间、Mac/Win 角色和界面错误；服务端用相同时间对照握手及代理日志。不要附上 token、ticket 或设备私钥。

### 桌面出现 Failed to fetch

桌面和执行端各自连接 relay。先按故障时间查看执行端 `journalctl -u monkeyai-runtime`，再用同一台设备验证桌面请求。

| 同一时间的观测 | 可以确定的范围 |
| --- | --- |
| 同一 PID 记录 `tunnel_closed`，随后 `connecting → online` | 执行端重建了到 relay 的发布连接。旧版可能写成 `device_binding_failed: tunnel_closed`。仅凭这组日志无法确定先关闭连接的一端。 |
| 执行端保持在线，已有 ACP 会话仍可列出会话，随后记录 `remote data tunnel reconnected` | 执行端单独重建了 HTTP 数据通道。历史或队列读取可能在此期间失败。 |
| 另一台桌面经独立网络，能同时列出同设备的会话并读取队列 | 同一时刻控制与数据通道都服务了第二台桌面。排查第一台桌面的票据、网络和 relay 代理请求。 |

新版执行端的监听退出日志带有 `channel=control` 或 `channel=data`。`cause` 表示本端观察到的错误。按设备的 `machine_id` 对照 relay 日志。旧版 relay 在 `relay.probe.failed` 后直接关闭路由。部署控制心跳修复后，这个事件仅表示某次探测失败。查同一 `boot_id`、`lease_epoch` 的 `relay.route.closed`，其中 `reason=heartbeat_timeout` 和 `last_seen_age_ms` 给出持续失联回收的依据。桌面的单次 HTTP 失败可按下节的 `requestId` 对照。

### 会话历史长期 loading

当前源码为会话 HTTP 读取增加 `[session-read]` 日志。控制端需加载新版主进程、preload 和 Web；执行端需运行新版 runtime。已安装的旧版本不会补记历史请求。默认日志目录为 Windows 的 `%APPDATA%\MonkeyAI\logs`、macOS 的 `~/Library/Application Support/MonkeyAI/logs`；自定义数据目录以设置页诊断显示的位置为准。复现后保留 `main.log` 及轮转文件 `main.log.1` 至 `main.log.3`。

在两端日志中搜索 `[session-read]`，按 `requestId` 配对。`sessionId` 定位会话，`method` 区分历史、工具输出、队列和状态读取。请求标识放在 `params._meta.requestId`，不改变顶层信封或增加 HTTP 请求头；旧客户端没有标识时由 runtime 生成，届时只能按会话和时间关联。

| 端与阶段 | 阶段开始后等待的动作 | 停在这里的检查方向 |
| --- | --- | --- |
| 控制端 `endpoint` | 宿主返回当前连接票据 | 主进程 IPC、连接续期或控制 RPC 未返回；读取的 120 秒期限包含此阶段 |
| 控制端 `headers` | 收到 HTTP 响应头 | 网络、代理、鉴权或执行端查询；需结合执行端日志定位 |
| 控制端 `body` | 接收并解码响应正文 | 对照累计 `bytes` 是否增长，以及执行端写出进度 |
| 控制端 `parse` | 拼接 JSON、解析和校验设备 | 大响应的内存或主线程压力 |
| 控制端 `validate` | 校验会话与结果结构 | 错误会话、无效字段或连接已替换 |
| 执行端 `admission` | 获取正文读取名额 | `busy` 表示并发预算已满 |
| 执行端 `read` | 返回会话查询结果 | 存储锁、索引重建、磁盘或大历史投影 |
| 执行端 `encode` | 把结果编码为 JSON | 大对象编码或超过正文预算 |
| 执行端 `write` | HTTP 写出返回 | 对照 `bytes` 与 `writtenBytes`，检查断开、短写或超时 |

`event=stage` 表示进入阶段，相邻记录的 `elapsedMs` 差值表示上一阶段耗时。控制端未完成请求每十秒记录 `event=slow`，其中 `stageMs` 表示当前阶段已等待多久。`event=failed` 记录固定错误类别和已知状态码，不记录错误原文。执行端 `status=0` 表示尚未选择响应状态。

执行端 `complete` 仅表示响应写入器已接受全部字节；控制端 `complete` 才表示正文下载、解析和领域校验已结束。两者都不代表界面已经渲染完成。本日志从会话 HTTP 读取开始，未覆盖此前的 ACP 建连，以及此后的历史缓冲重试和 UI 渲染。执行端在通过鉴权并匹配读取方法后才记录；控制端有记录而执行端没有记录时，仍需核对双方版本、代理和鉴权，不能直接判定为握手失败。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
