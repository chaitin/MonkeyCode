# 远程终端技术方案

状态：runtime、Web 入口及测试中转已合入 main，已有包含 v2 终端的 Windows 测试包；服务端部署及完整目标机验收仍在收尾。代码已同步至 `6b632097`（26.1028.2）；本次 rebase 未新增目标机测试。已验证范围见第 13.1 节，剩余风险见第 13.2 节。本文的设计要求不等于已实现或已发布。

目标：Mac 打开 Win 工作台的终端时，shell 在 Win 上运行。本机与远程终端使用同一套 runtime 接口。控制端切换页面、断网或退出，不结束执行端的终端进程。

本文定义终端进程、输入控制、传输和恢复。设备身份、访问票据及租约沿用[远程运行时方案](REMOTE-RUNTIME-PLAN.md)。本方案不改变会话“停止”按钮的范围，也不依赖条件取消引擎补丁。

## 1. 推荐设计

| 对象 | 职责 |
| --- | --- |
| 执行端 runtime | 创建 PTY、启动 shell、维护内存终端状态并回答终端查询、执行输入、调整尺寸、回收进程 |
| Web 工作台 | 使用 xterm.js 显示终端、发送用户输入、显示连接和输入控制状态；不代答终端查询 |
| Desktop | 提供可信目标和动态票据，以及剪贴板等客户端能力 |
| 控制面中转 | 按现有设备票据转发终端连接，验证权限并传播撤销 |
| Agent 引擎 | 继续管理自己的命令和后台任务，不持有用户交互终端 |

PTY 是向 shell 提供真实终端行为的伪终端。macOS/Linux 使用 Unix PTY，普通 Windows 使用 ConPTY，Win7 兼容版使用 WinPTY。三种后端由执行端 runtime 统一持有。输入控制权只决定哪个客户端可输入和调整尺寸，不代表新增账号权限。

已确定的行为：

- 每个会话支持 0–7 共八个独立终端槽位。整个 profile 仍最多八个活动终端。槽位 0 兼容默认终端；创建会话本身不启动 shell。
- 多端可同时观看，同时只允许一端输入和调整尺寸。
- 光标位置等终端协议查询由 runtime 持续应答，不依赖当前控制者或客户端是否在线。
- 首个附着的控制端取得空闲的输入控制权。其他端可明确点击“接管输入”。
- 关闭终端面板只解除附着。“结束终端”才结束进程。
- 用户首次主动打开终端且槽位为空时创建一次。已退出或已知 runtime 重启后，必须点击“新建终端”；恢复页签、页面重载和断线重连不创建 shell。
- 创建、查询、活动终端列表和关闭走 ACP；输入输出走数据通道上的独立 WebSocket。

首个交付单元包含双向 Mac/Win 访问及本机终端迁移，也保留 Win7 SP1 x64 兼容版的终端能力。Win7 作为控制端只需运行终端界面和通信协议；PTY 后端由目标设备决定，不能按控制端系统版本禁用远程终端。多标签终端、远程端口转发、跨 runtime 重启保活另行交付。Linux 使用同一接口，并通过真实 PTY 回归。

## 2. 当前代码及缺口

以下区分迁移前基线与当前实现。表内的旧宿主终端仅记录迁移前行为。

| 迁移前基线 | 当前实现及剩余变化 |
| --- | --- |
| TerminalHost（apps/desktop/src/main/terminal-host.ts，已删除）在 Desktop 中调用 node-pty，按 owner/account/session 保存终端 | runtime 已新增终端管理器；旧 TerminalHost 和依赖已删除 |
| [workspace-host](../apps/desktop/src/main/workspace-host.ts) 注册 terminal IPC；页面重载保留终端，所属工作台 closed 时释放终端 | 新终端按会话删除与 runtime 退出回收；旧 IPC 和工作台级回收调用已删除 |
| [TerminalPane](../apps/web/src/features/workspace/TerminalPane.tsx) 通过 HostApi 读写，隐藏时销毁 xterm | 已调用 services/terminal，保留有界显示缓存，并区分连续续接与历史缺失；完整 UI 验收待完成 |
| 终端查询依赖前端 xterm 应答，runtime 没有终端模拟状态 | 已接入同版本 xterm 无界面内核，runtime 唯一应答；跨平台性能及内存验收待完成 |
| [会话删除入口](../apps/runtime/internal/app/app.go) 的锁只串行化删除，没有终端创建登记 | 已接入创建与删除准入及回收等待，覆盖迟到启动和失败重试 |
| [WorkspacePanel](../apps/web/src/features/workspace/WorkspacePanel.tsx) 禁用远程终端 | 已按目标 `_meta.terminal` 开放；不回落到控制端的本机终端 |
| [HostApi 终端类型](../packages/host-bridge/src/workspace.ts) 携带客户端 accountId | 新业务协议已在 packages/protocol，身份从连接确认；旧 HostApi 终端接口已删除 |
| [RemoteOptions](../apps/runtime/internal/httpserver/remote.go) 没有终端回调 | 本机和远程数据入口已接线，远程复用 AccessContext 与租约取消 |
| [测试中转](../apps/runtime/internal/relayfixture/proxy.go) 固定使用 monkeyai.v1 | 已增加路径、子协议分派和候选预算；正式服务端草稿另在 MonkeyCode 工作树，尚未证明部署可用 |
| [兼容平台](../apps/desktop-win7/src/adapters/platform.ts) 固定使用 WinPTY，包中有 DLL、agent 和 N-API 模块 | Go WinPTY 与 bin/winpty 资源已接线，N-API 模块已清理；目标机与最终包验收待完成 |

node-pty 的原生依赖、预编译筛选和 macOS 执行位修正已从安装和构建中移除；WinPTY 资源、摘要、许可与签名由 runtime 的发行流程承接，锁文件仍以 node-pty npm 归档为二进制来源。

## 3. 架构与数据路径

```mermaid
flowchart LR
    UI["控制端工作台 xterm.js"]
    Host["控制端 Desktop 目标与票据"]
    ACP["现有 ACP 控制连接"]
    Relay["控制面中转"]
    Data["现有数据通道的独立 yamux 流"]
    RT["目标 runtime 终端服务"]
    VT["内存终端状态与查询应答"]
    PTY["目标设备 PTY 与 shell"]
    Host -->|确认目标和续票| UI
    UI -->|查询 创建 关闭| ACP
    ACP --> RT
    UI <-->|终端 WebSocket| Relay
    Relay <--> Data
    Data <--> RT
    RT <--> PTY
    RT -->|输出与尺寸| VT
    VT -->|协议应答进入串行写队列| RT
```

本机使用 runtime 回环地址，远程使用 ticket 返回的 `http_base`。客户端只在已确认基址后拼接固定路径。HTTP 对应 WS，HTTPS 对应 WSS，沿用现有 server 协议规则。

终端 WebSocket 占用数据通道的一条业务流。它不增加第三条设备隧道，也不占用 ACP 的消息队列。数据通道重建只断开终端附着，runtime 保留 PTY。

独立流仍与文件、MCP 共用数据通道的 TCP。流量预算和慢读回收必须实现，不能宣称 yamux 消除了所有带宽竞争。

## 4. 身份与生命周期

### 4.1 身份

客户端使用完整设备键 `serverId/userId/machineId` 加 `sessionId/terminalId` 标识终端。runtime 每个 profile 只管理该账号的数据，不接受请求中的 userId 或 machineId 覆盖连接身份。

旧服务端未提供设备身份时，本机继续使用已确认服务地址与账号的既有作用域，并叠加 runtimeInstanceId 隔离恢复状态；不虚构设备键，也不要求先完成远程登记才能使用本机终端。

终端服务维护：

| 字段 | 含义 |
| --- | --- |
| runtimeInstanceId | 终端服务随 App 启动生成的随机标识；隧道重连不改变它 |
| sessionId | 终端所属的既有会话 |
| slotRevision | 会话内指定终端槽位的版本；创建、失败、退出和关闭时推进 |
| terminalId | 一次终端实例的 UUID，退出后不复用 |
| attachmentId | 一条已鉴权 WebSocket 的附着标识，断线后失效 |
| viewId | 工作台生成并在该页面恢复时保留的随机标识；仅定位重连，不能代替鉴权 |
| viewGeneration | 同一 viewId 内每次附着前保存并递增的代次；拒绝迟到的旧连接 |
| controlGeneration | 输入控制代次，接管和释放时推进 |
| eventSeq | 此终端输出及尺寸等事件的单调序号 |

`runtimeInstanceId` 不使用控制面 lease_epoch。后者会随网络重连变化，不能据此判定 PTY 已重启。所有数字限制为 JavaScript 安全整数。

同一工作台页面重载或移入其他窗口时保留 viewId 和 viewGeneration；新建或复制工作台必须生成新的 viewId。它们均不扩大连接权限。

视图恢复记录同时绑定 runtimeInstanceId 与 terminalId。用户新建终端、附着另一终端或确认 runtime 重启后，客户端重建绑定，并从普通附着开始。不能沿用旧终端的代次申请重连候选。保存记录只含经过校验的标识、代次、创建参数及“有未确认输入”的布尔标记；不保存输入内容或凭据。

### 4.2 生命周期

| 动作 | 终端结果 |
| --- | --- |
| 切换设备、会话或页签，关闭面板 | 解除附着并释放输入控制权，进程保留 |
| 弹出或收回同一工作台 | 页面仍可见时保留连接和输入控制权 |
| 控制端关窗、退出或切换账号 | 关闭该客户端附着；其他设备上的进程保留 |
| 控制端断网、ticket 失效或访问被撤销 | 断开对应附着并拒绝新输入；已启动进程保留 |
| 目标 Desktop 关窗隐藏到托盘 | runtime 继续运行，终端保留 |
| 目标 Desktop 真正退出、退出账号或切换账号 | 托管 runtime 关闭，终端结束 |
| shell 自行退出 | 保存退出状态及有界输出，等待用户新建 |
| 用户选择“结束终端”或删除所属会话 | 关闭该终端及正常关联进程，向所有观察端通知 |
| runtime 崩溃或重启 | 原终端不可恢复，客户端显示“执行端已重启”，等待用户新建 |

进程 context 属于 runtime，不继承 ACP 请求或访问租约。连接 context 只控制附着和输入权限。关闭远程访问不批量终止已启动命令，与现有远程任务语义一致。

首版不因无人观看或长时间无输入自动结束进程，采用数量配额限制占用。无观察者时仍读取输出、更新内存终端状态并回答支持的终端查询；需要用户输入的程序仍会等待。终端不是持久任务调度器，不能保证任意命令跨执行进程崩溃运行。

### 4.3 创建与删除的并发约束

App 与终端服务共用每会话的创建准入状态。仅在 open 开头读取一次 store，或仅在删除结束后发送通知，均不能阻止迟到的 shell 启动。

1. open 先读取会话资料，再在终端状态锁内复核 deleting、runtime 生命周期与 slotRevision，并登记 starting 和预留配额。删除必须先设置同一份 deleting 标记，不能仅依赖先前的 store 查询。磁盘读取、shell 查找和启动不持终端全局锁。
2. 删除先在该锁内标记 deleting，禁止后续 open，并取消已经登记的 starting 实例。递归删除也对每个被删会话执行此步骤。
3. 启动返回后再次检查创建代次和删除状态。若已失效，立即回收进程与句柄，不发布 running，不允许 attach。取消 Go 请求不能代替回收已经启动的进程。
4. 删除等待 starting、running、closing 实例全部确认回收，再进入工作目录和会话记录的删除。终端回收失败时保留会话记录、删除标记及配额，返回明确错误；后续删除请求复用收尾状态。
5. 删除成功后保留本次 runtime 生命周期内的删除标记，阻止旧请求重新建立槽位。runtime 退出先关闭全局创建准入，再等待所有已登记的创建和回收。

close 也能关闭 starting 实例，并使用同一代次检查回收迟到结果。不得先释放配额、再等待进程退出。用户可以通过活动终端列表查看并重试收尾中的实例。

## 5. runtime 进程实现

新增 `apps/runtime/internal/terminal`，负责进程、内存终端状态、协议应答和生命周期。App 负责鉴权、会话归属和协议接线。平台适配层只暴露启动、读写、尺寸、退出等待与关闭，不暴露网络对象。

### 5.1 后端选择

| 执行环境 | 后端与约束 |
| --- | --- |
| macOS / Linux | Unix PTY；继续使用当前登录 shell 行为 |
| 普通 Windows 发行物 | 与 node-pty 相同的版本策略：build 18309（Windows 10 1903）起用系统 ConPTY 并检查所需 API；1809、LTSC 2019 与 Windows Server 2019 用随包 WinPTY，资源缺失才不声明终端能力 |
| Win7 SP1 x64 兼容发行物 | 固定 WinPTY；在现代 Windows 上运行兼容版时也使用此后端 |

系统原生 ConPTY 不支持 Win7。[CreatePseudoConsole 要求](https://learn.microsoft.com/en-us/windows/console/createpseudoconsole) WinPTY 提供独立 DLL 与 agent，可用于旧 Windows。[WinPTY 项目](https://github.com/rprichard/winpty)

后端由执行端系统、发行目标和随包资源共同确定。所选后端缺失或初始化失败时不声明终端能力，UI 显示当前目标不支持或后端不可用；其他会话能力继续工作。Win7 没有 ConPTY 不能直接判定终端不可用，必须检查其 WinPTY 后端。

同一次创建失败后不自动切换后端并重新启动 shell，防止首次启动结果不明时产生两个进程。接口探测在启动前完成；失败的创建沿用槽位版本和显式重试规则。

当前 [pty 适配](../apps/runtime/internal/terminal/pty/guidelines.md)在 Unix 使用锁定的 `creack/pty v1.1.24`；Windows 直接封装 ConPTY API 和 WinPTY C ABI。平台句柄及依赖类型不进入业务协议。两个 Windows 后端已写代码，目标机验证状态见第 13.1 节。

### 5.2 WinPTY 接入与构建

优先验证 Go 动态加载已锁定的 `winpty.dll`，调用 C ABI，并连接 WinPTY 的输入输出命名管道。DLL 负责启动及控制 `winpty-agent.exe`，runtime 持有这些资源的生命周期。agent 不能当作普通 stdin/stdout 子进程直接替代 PTY。[WinPTY 接口](https://github.com/rprichard/winpty/blob/master/src/include/winpty.h)

以现有 [WinPTY 锁文件](../build/toolchains/node-pty-win7.lock.json)中的 DLL 和 agent 为起点，核对导出 ABI、内存释放规则、目标架构和关闭行为。只从已校验的随包目录加载，不从工作目录或 PATH 搜索 DLL。后端通过后将两份资源迁入 runtime 资源目录；`pty.node` 不进入新实现。

兼容 runtime 沿用 [Win7 Go 工具链](../build/toolchains/go-win7.lock.json)及 `CGO_ENABLED=0`。新增依赖必须通过该工具链编译、PE 导入检查和目标机执行。不得在 Win7 初始化时强制解析 ConPTY API；版本判断不能代替 API 可用性检查。若依赖要求 cgo 或引入不兼容 API，平台验证阶段必须更换适配，不能放宽兼容门槛。

`scripts/go-win7.mjs` 的 runtime 构建已加入 `monkeyai_win7` 标记，并记录到构建来源。该构建固定选择 WinPTY；普通 Windows 构建按系统 build 号在 ConPTY 与随包 WinPTY 之间选择，`scripts/runtime-go.mjs` 为 Windows 目标准备同一份锁定资源，清单、签名与打包核验由 package-manifest 和 package.mjs 覆盖。标记不改变引擎构建。测试通过内部后端工厂强制选择 WinPTY，不向 renderer 开放后端或 DLL 路径选择。

WinPTY 的 Go 调用路径已通过兼容包在现代 Windows 真机执行，ConPTY 路径经探针在同类机器通过。旧 node-pty 链路已按第 12 节迁移清单移除。

### 5.3 启动与回收

启动规则：

1. 按第 4.3 节登记 starting，从执行端 store 读取 sessionId 的工作目录，验证目录存在。客户端不提交任意 cwd、shell 命令或环境变量。
2. 按目标操作系统选择 shell。初版保持当前默认：Unix 使用目标的 SHELL 或 `/bin/sh`，Windows 使用目标的 COMSPEC 或 `cmd.exe`。
3. 使用参数数组启动，不拼接 shell 命令字符串。Unix 保留现有登录 shell 行为。
4. 过滤 MONKEYAI 内部变量、宿主 IPC 变量及认证材料，设置 TERM 与 COLORTERM。保留正常用户环境；不得从控制端复制环境变量。
5. 在 shell 启动前建立内存终端状态及协议应答队列，再启动输出读取、串行输入写入和退出等待。任一网络写入均不能占用进程状态锁。

Unix 需要独立终端会话与进程组；关闭时挂断 PTY，并在有界等待后收尾关联进程。

ConPTY 后端管理伪控制台、进程句柄和 Job Object。需要 Job 保证的路径应在子进程运行前完成绑定，不能把“启动后尽快加入”当作无竞态保证。输入、输出和关闭使用独立执行路径；关闭时继续排空输出，不启用需要继承光标问答的标志。[ConPTY 创建与关闭约束](https://learn.microsoft.com/en-us/windows/console/creating-a-pseudoconsole-session)

WinPTY 后端分别关闭输入、控制调用、管道、agent 连接和进程句柄。`winpty_free` 不能与其他使用同一对象的调用并发；控制调用串行收尾，管道 I/O 独立取消。[WinPTY 释放契约](https://github.com/rprichard/winpty/blob/master/src/include/winpty.h)

WinPTY 的默认 agent 等待时间为 30 秒，不能直接用于本方案的退出预算。适配层必须显式调用 `winpty_config_set_agent_timeout`；该设置同时影响 agent 启动和控制 RPC，不是假定可随每次调用修改的 deadline。[默认配置](https://raw.githubusercontent.com/rprichard/winpty/master/src/libwinpty/WinptyInternal.h)、[超时接口](https://github.com/rprichard/winpty/blob/master/src/include/winpty.h)

关闭使用一个累计期限，涵盖正在执行的原生调用、管道取消、agent 和子进程退出。达到中断点时停止新控制调用，取消管道 I/O；有在途控制 RPC 时，通过已持有的 agent 句柄终止无响应 agent，使调用返回。必须等原生调用实际结束后才能 free，不能在 Go context 超时后并发释放对象。尚未返回 agent 句柄的启动阶段也必须由原生超时在关闭预算内收敛，并回收迟到结果。

Windows Job 的成员计数和 PID 列表可能先于进程退出信号变化。正常关闭先取得并复核成员句柄，再逐个终止、等待退出，并重新枚举补齐并发创建的子进程。整个过程共用原有关闭期限；未确认的句柄保留到下一次回收尝试。`KILL_ON_JOB_CLOSE` 继续承担宿主异常退出时的终止职责，不能把计数归零当作 `Close` 已完成的依据。

锁定版本的 WinPTY 在原生 open 失败时只关闭进程句柄，不保证终止已启动的 agent。当前适配串行保护原生启动，并记录启动前的 agent。失败后按父进程、映像路径和创建时间定位本次新增的 agent，终止并确认退出后才解除保护。已存活的其他终端不纳入回收；失败保留资源所有权和配额，允许继续收尾。模拟 agent 不握手的故障探针已加入，尚待 Windows 执行。

原生超时值和强制收尾的时间分配由平台探针固定为共享常量，必须满足下述 3 秒与 9 秒总预算。探针覆盖冷启动、agent 无响应、resize 阻塞、写管道阻塞及启动中关闭。若所选适配不能满足预算，须调整适配或显式修订退出预算，不能把未返回的 goroutine 当作已回收。

等待 starting 返回也计入同一次 3 秒期限。期限到达后保留收尾状态和配额；迟到的启动结果继续回收。删除只检查资源是否已经确认释放，不能把另一轮重试清空的错误字段当作释放证据。shell 查找失败同样保留已受理 terminalId 的失败结果。

Win7 不支持嵌套 Job Object。适配层必须验证 runtime、agent 或 shell 已处于 Job 时的行为，明确正常关联进程的关闭责任，不静默忽略 Job 绑定失败，也不为启动终端自动绕过父 Job 的限制。无法满足回收要求时阻止该适配交付，不能沿用一套未经验证的 Windows 进程树假设。[Job Object 版本差异](https://learn.microsoft.com/en-us/windows/win32/procthread/job-objects)

正常关闭的终端回收预算为 3 秒，各终端并行收尾，纳入现有 runtime 9 秒退出总预算。Unix 中主动脱离会话的守护进程不承诺随 PTY 关闭；runtime 异常退出后的子进程行为必须在各 OS 探针中验证，不能仅以 Wait 返回作为无残留证据。

进程退出后先读取尾部输出，再发 exit 事件。排空超过关闭期限时明确标记输出截断，不能丢掉最后一段错误信息后仍报告完整输出。

### 5.4 终端协议应答

终端程序可以通过输出询问光标位置、终端属性和模式。若查询产生在首次 attach 之前，或当前控制者断线时，依赖客户端应答会让程序一直等待；重放旧查询又可能重复回答已经结束的请求。首版将应答责任固定到 runtime，不随输入控制权转移。

每个 PTY 配一份内存 VT 状态，即记录光标、主屏幕、备用屏幕和终端模式的虚拟终端。状态从创建起持续消费输出及尺寸事件，不因无观察者、缓存淘汰或数据通道重连而重建。原始输出先由状态机解析一次，再发布给客户端；回放只读取输出缓存，不重新执行状态机。

runtime 只对已实现的终端查询生成应答，经同一个 PTY 写入器提交。应答使用独立的有界队列，与用户输入区分来源；单条写入不交叉，队列之间有界轮转。用户输入队列满或 controlGeneration 改变不能清掉协议应答。应答不受客户端租约约束，但受到终端关闭状态、字节预算和写入超时约束；不从网络接受“内部应答”标记。内部应答部分写入或超时后不重发，报告 terminal_protocol_failed 并收尾，不能只断开客户端后继续失真应答。

Web 在第一次 write 前安装解析钩子，拦截自动应答查询；控制端、观察端、实时显示和回放使用相同规则。保留查询以外的显示副作用，不能用正则过滤 onData 字节，也不能在异步 write 期间屏蔽全部用户输入。[xterm 解析钩子](https://xtermjs.org/docs/guides/hooks/) 键盘、粘贴、鼠标和焦点事件仍属于当前控制者的用户输入；onBinary 按原始字节编码，不经 UTF-8 二次转换。

runtime 状态机与 Web 钩子使用同一份查询契约和样例，覆盖 DA、DSR/CPR、模式查询、字符尺寸、颜色和状态字符串查询。未知查询按约定忽略或返回不支持，不伪造未实现能力。查询不得读取控制端剪贴板、窗口或本机文件。终端类型、Unicode 宽度规则及虚拟调色板在创建时固定；客户端主题只影响显示，不改变程序得到的应答。有效 resize 与输出按同一队列排序，再更新 PTY、VT 状态及 size 事件。

当前 [VT 适配](../apps/runtime/internal/terminal/vt/guidelines.md)使用 Goja 执行锁定的 `@xterm/headless 6.0.0` 与 Unicode 字素插件 `0.4.0`。Web 使用同版本 xterm 和插件。固定解析配置名为 `xterm6-unicode15-v2`，通过 `_meta.terminal.profile` 协商；不兼容时禁止附着，不能仅检查帧协议版本。v2 统一两端的滚动历史规则；旧 v1 不视为兼容，控制端与执行端均须更新。中转继续透传同一帧协议，无需升级接口。

此处 `profile` 指终端解析规则版本，与 runtime 的账号数据目录 profile 不是同一概念。

[资源锁文件](../build/toolchains/terminal-vt.lock.json)记录版本、下载来源、摘要及许可。[生成脚本](../scripts/terminal-vt.mjs)校验嵌入资源与浏览器依赖版本。解释器只运行随包解析器，不执行输出中的 JavaScript，也不暴露文件或网络接口。当前 Goja 依赖要求 Go 1.26；兼容构建仍须单独通过补丁 Go 工具链与 Win7 运行验证。

两端在调用 xterm.write 前保留未完成的 UTF-8 字节。仅含半个字符的写入会影响当前锁定版本的字素连接状态；未经缓冲会使跨帧 emoji 的列宽与整块写入不同。该规则由真实解析器用例验证，不能依赖网络分块恰好对齐字符。

同源解析器减少两端语义差异，但不能代替兼容和性能门禁。升级 xterm、Unicode 插件或 Goja 时，须一起验证查询应答、自动应答抑制、光标、模式、尺寸、分块 Unicode 及两版 Windows 工具链。不能用正则或少量光标计数替代完整状态解析。

VT 状态保留当前主屏幕、备用屏幕、最多 2000 行滚动历史及必要解析状态。Web 使用同一历史上限；xterm 放大屏幕时会从历史补回内容，运行端只保留当前屏幕会导致光标查询与页面错位。历史上限写入资源锁文件，校验脚本核对 Go 与 TypeScript 常量；两端共用尺寸变化和光标查询样例。屏幕、历史、组合字符、控制字符串、超链接及应答队列均须有界。状态损坏或预算无法维持时终止该终端并报告原因。该状态不提供屏幕快照接口，也不承诺第 8 节之外的显示或跨重启恢复。

当前实现对控制字符串和组合字符先做预算检查，限制每次解释器调用的执行时间，并在解析后估算状态占用。估算依赖锁定版本的内部布局，尚不是 Go 堆内存硬上限。发布前须量测最大尺寸、八个终端并发、组合字符及属性洪泛下的堆峰值和 ACP 延迟；第 9 节的 32 MiB/256 MiB 不能直接表述为进程内存保证。

初始化共用 2 秒期限，并接受创建取消；单次输出解析上限为 500 毫秒。尺寸变化可能重排完整历史，单独限制为 5 秒；终端关闭通过 context 立即中断重排，不等待该期限，也不放宽 3 秒关闭预算。原生 PTY 已改尺寸而 VT 重排被取消时，尾部标记截断。初始化失败返回空接口并记录 terminal_protocol_failed，不能让含空指针的 Go 接口进入 Close。Web 与 runtime 的 xterm 版本均精确锁定；Go 测试前只校验源文件，安装 Node 依赖后再核对实际安装版本。

## 6. 能力协商与 ACP 接口

### 6.1 能力的传递路径

控制面在既有发现文档中新增布尔能力位 `monkeyai_runtime.features.terminal_ws: true`。现有 `features` 对应 Go 的 `map[string]bool`，不能使用数字 1，也不在 `monkeyai_runtime` 顶层另放同名字段。

在线 runtime 每分钟重新发现，也响应本机状态页的主动刷新。`terminal_ws` 改变时重新建立隧道，已有工作台沿原重连流程重新 initialize，不需要重新登录或切换远程访问开关。撤回能力会关闭旧访问，但不结束已有 PTY；能力恢复后仍通过 get/attach 续接同一终端，不重新创建 shell。签名公钥更新或未知能力位变化不要求重建隧道。

已开启设备遇到无效发现声明时，先停止访问再退避发现；恢复校验通过后才能重新发布。明确撤销、身份改变和凭据失效不自动恢复。控制端重新建立 ACP 前先核验宿主当前票据及文件域名，再绑定终端和文件能力。

发现结果由执行端 Go runtime 读取。`remote.Endpoint` 保存经过校验、绑定当前 server 和 endpoint 的能力快照，并随其 ACP 连接上下文交给 App 的终端能力判断。不能直接把可变全局 metadata 当作每条连接的协商结果，也不把功能位写成新的授权 scope。

runtime 按连接生成 `initialize.agentCapabilities._meta.terminal`：

| 连接 | 声明条件 |
| --- | --- |
| 本机 | 已通过本机鉴权，PTY、VT 状态机及本机数据入口可用；不依赖控制面能力 |
| 远程 | PTY 和 VT 状态机可用、该 endpoint 的 terminal_ws 为 true，且 AccessContext 当前允许 session:control |

Web 不读取发现文档，只校验 `_meta.terminal` 的版本、解析配置及预算。能力缺失或不兼容时不调用终端接口，显示当前目标不可用；不根据控制端系统版本猜测目标后端。能力声明不代替每次操作的实时鉴权。

终端可用时，runtime 返回：

```json
{
  "version": 1,
  "profile": "xterm6-unicode15-v2",
  "runtimeInstanceId": "<uuid>",
  "maxTerminals": 8,
  "maxAttachmentsPerTerminal": 4,
  "maxInputBytes": 16384
}
```

路径和子协议是协议常量，不从能力对象接收地址。`maxTerminals` 表示活动进程配额，退出缓存的预算独立计算。后端不可用或远程能力未协商时，业务入口也拒绝创建，避免绕过 UI 启动无法附着的 shell。

### 6.2 方法与权限登记

新增四项 ACP 方法。本机沿用已有 owner 鉴权；远程均要求 `session:control`，并在 `app/remote.go` 的 `remoteScopes` 中逐条登记。生成 Go 方法表只覆盖方法参数约定，不能代替这份白名单。首版不把终端输出开放给只有 `session:read` 的连接；观察模式不等于低权限账号访问。

| 方法 | 参数 | 行为 |
| --- | --- | --- |
| `_monkeyai/terminal/get` | sessionId、slot（可选，0–7） | 返回 runtimeInstanceId、slotRevision 和当前终端状态；不创建进程、不返回输出正文 |
| `_monkeyai/terminal/list` | 无 | 返回当前 profile 占用活动名额的全部终端及配额，不需要会话已在客户端打开 |
| `_monkeyai/terminal/open` | sessionId、runtimeInstanceId、terminalId、expectedRevision、cols、rows、slot（可选，0–7） | 消费一次明确创建意图，原子检查槽位版本并启动 shell |
| `_monkeyai/terminal/close` | sessionId、runtimeInstanceId、terminalId | 只关闭指定实例；重复关闭不作用于后来创建的实例 |

get 返回槽位状态 empty/starting/running/closing/exited/closed/failed，并独立返回 deleting 标记；非空槽位另含 terminalId、cwd、shell 名称、cols、rows、退出码和输出范围。删除期间禁用新建；open 返回 terminal_conflict，并以原因 session_deleting 区分槽位版本冲突。cwd 只展示启动目录，不假装它随 shell 中的 cd 自动更新。

list 返回 runtimeInstanceId、activeCount、maxTerminals 和 items。每项包含 sessionId、terminalId、会话标题、状态、启动时间、cwd、控制者摘要和 deleting 标记，不含输入输出正文。items 仅含 starting、running、closing，数量受活动配额限制，无需分页；一次查询返回同一时刻的占用快照。

达到活动上限时 open 返回 `terminal_limit_reached`，错误数据区分 `resource: active_terminals` 与附着等其他配额。客户端随后 list，展示“运行中的终端”，允许跳转所属会话或确认后结束指定 terminalId。关闭后重查配额，用户再主动新建；不自动结束最旧终端，也不在后台重放失败的 open。正常终端菜单也提供此列表，不能只在报错后找到它。

### 6.3 首次创建与恢复

“默认终端”表示会话的槽位 0。其他槽位拥有独立进程和版本；创建会话不预先启动 shell。

| 触发方式与查询结果 | 客户端动作 |
| --- | --- |
| 用户主动点击终端页签；槽位为 empty、版本为 0，控制端没有旧终端引用 | 自动创建一次，不再要求额外点击 |
| 查询到 running 实例 | 附着原 terminalId |
| 查询到 starting 或 closing 实例 | 显示状态并查询进度，不重复 open |
| 自动恢复页签、组件重新挂载、页面刷新或网络重连 | 只 get 和 attach；没有可附着实例时显示“新建终端” |
| 已退出、已关闭、启动失败，或检测到 runtimeInstanceId 改变 | 显示原结果，等待点击“新建终端” |
| 用户点击“新建终端” | 重新 get，使用当前槽位版本创建；若其他端已启动，则附着它 |

用户点击产生一次创建意图，由工作台终端服务消费。TerminalPane 挂载、尺寸测量和连接恢复不能重新产生该意图。并发 open 只有一个通过槽位版本检查，另一端收到 `terminal_conflict` 后 get；有活动实例则附着，不重试创建第二个 shell。

槽位版本及末次终端元信息保留到会话删除或 runtime 结束。10 分钟回收只作用于退出输出缓存，不能把已使用的槽位变回 empty/0，导致以后打开面板自动创建。

open 的参数在发出前保存于当前工作台。实例记录仍在时，相同 terminalId 和参数返回当前状态或原启动失败，不重新启动；参数冲突拒绝。每会话末次槽位摘要保留到会话删除或 runtime 结束。较旧实例按 10 分钟有效期、每 profile 256 个的上限清理；仍附着的退出记录受连接名额约束，正文到期仍清空。淘汰后旧 open 依靠 expectedRevision 拒绝，旧 close 返回找不到实例，不能影响后继终端。失败、关闭和缓存淘汰均不把槽位版本重置为 0。

终端属于本次 runtime 生命周期，不加入跨重启持久操作重放。请求结果丢失时先 get；runtimeInstanceId 不同则结束原恢复流程，绝不自动重启 shell。这与消息发送的持久受理有意区分。

终端能力增加 `multiplePerSession: true`。缺少此能力时，新客户端只开放默认槽位。

标签归当前会话；`+` 显式创建新槽位进程。标签关闭结束对应实例，关闭面板只解除附着。退出状态保留在标签中，输出继续可读。标签顺序及选中项按设备、账号、会话保存在 sessionStorage；恢复时合并设备端的活动槽位。关闭时保留槽位版本，重复创建不复活旧实例。

## 7. 终端数据协议

### 7.1 建连

使用固定入口 `GET /terminal` 升级 WebSocket，子协议为 `monkeyai.terminal.v1`。替换旧附着时允许固定查询参数 `reattach=1`，仅用于申请有界的重连名额，不携带身份或凭据。

本机 `httpserver/server.go` 已按路径选择预期业务子协议，再复用 token 校验；终端回调及关闭取消也已接入。`/acp` 继续接受原协议，`/terminal` 只接受终端协议，不允许交叉使用。远程入口在数据 listener 装配独立终端回调，控制 listener 仍只装配 ACP。

- 本机继续使用回环 Host、Origin 与本机 token 校验。
- 远程通过 `http_base` 对应的中转地址访问，使用现有 `monkeyai.token.<ticket>` 握手格式。
- 中转只回选业务子协议，不回显 token；不把票据放入 URL。
- 中转先校验 `session:control` 并注入签名断言；runtime 取得实时 AccessContext 后才升级。
- 升级后 5 秒内必须发送 attach。未附着连接也占配额，超时关闭。

首条消息：

```json
{
  "type": "attach",
  "sessionId": "<uuid>",
  "runtimeInstanceId": "<uuid>",
  "terminalId": "<uuid>",
  "viewId": "<uuid>",
  "viewGeneration": 1,
  "afterSeq": 0,
  "mode": "control-if-free"
}
```

`mode` 只接受 `observe` 或 `control-if-free`。运行时核对实例、会话归属与缓存范围后返回 attachmentId、当前输入控制代次、控制者及回放范围。attach 本身不创建终端，也不隐式抢占已有控制者。

#### 满额时的重连

常规附着每终端最多 4 条、每 profile 最多 8 条，普通未附着握手也占常规名额。另设每 profile 1 条候选连接，只用于 `reattach=1`；从升级起，同一个 5 秒期限覆盖校验和名额转移，超时关闭。物理终端连接最多 9 条。客户端同一终端只保留一个在途重连，不并行重试。

候选的 attach 携带原 viewId 和更大的 viewGeneration。runtime 以账号、runtimeInstanceId、sessionId、terminalId、viewId 定位原附着，再验证当前凭据；这些标识不能代替 ticket 或本机鉴权。每个视图最多有一个已接纳附着。旧附着已释放时，仅在恢复记录匹配且常规名额足够后按正常附着接纳。

活动附着保留完整绑定和最高已受理的视图代次；释放后再保留 60 秒，每 profile 合计最多 64 条。首次 attached 或重连确认丢失时，客户端仍持有发送前保存的 viewId 与代次，可递增后定位并替换原连接，不依赖尚未收到的 attachmentId。小于或等于已受理代次的连接拒绝；记录缺失或过期时返回冲突，客户端走普通附着，不绕过常规配额；身份不匹配则直接拒绝。

校验成功后在终端锁内使旧附着失效、丢弃其未写入的用户输入并转移常规名额，再关闭旧 socket。旧关闭回调按 attachmentId 检查，不能释放新连接的名额或控制权。若旧端是控制者，推进 controlGeneration；新端完成回放并确认边界后才能输入。重连替换与显式接管并发时重新比较控制代次，不能夺走已由其他端取得的控制权。

替换提交前，候选失败不影响原附着；替换提交后发生断线，下一次重连按最高视图代次恢复，不复活旧附着。候选不占活动终端名额。成功后须确认旧流已经关闭，才能释放候选名额；旧流仍在收尾时计入最多 9 条的物理预算。候选名额暂忙时返回限流并有界退避，不回退 close/open 或等待 45 秒才尝试恢复。

中转必须在分配 yamux 流之前区分常规请求与重连候选：现有 16 条数据流中，常规请求合计最多占 15 条，保留 1 条给终端候选；候选仍受每设备 1 条及终端总计 9 条限制。其他请求不能借 `reattach=1` 使用保留流。runtime 在 attach 阶段再次校验替换条件；单纯把 HTTP 连接上限加一不能解决隧道已满的问题。

中转只按连接计数转移名额，不解析终端帧。候选存续期间，旧流关闭后若常规终端少于 8 条、常规数据流少于 15 条，原子将候选计入常规连接并释放保留名额，优先于放行排队的普通请求。否则最多等待 5 秒后关闭候选。runtime 独立完成身份、代次及替换校验；名额转移不代表附着成功。两层分别回收自己的失败连接，不能等候选 socket 最终断开才释放候选类别的名额。

### 7.2 帧与顺序

首版使用有界 JSON 帧；PTY 数据使用规范 base64，解码后按原始字节计预算。这样保留分块 UTF-8 和控制字节，不依赖 Go string 或 JS 字符数。xterm 接收 Uint8Array。可在后续版本协商二进制帧，不在首版维护两套格式。

客户端先将输入编码为字节，再按字节切块；不得先截断 JS 字符串而拆坏代理对。每次 PTY 读取最多 16 KiB，解析后立即形成输出事件，不等待凑满一帧。小块读取也保留独立序号；实时发送与历史回放均使用字节和事件双重额度。

| 方向与 type | 关键字段 | 语义 |
| --- | --- | --- |
| 服务端 attached | attachmentId、viewId、viewGeneration、runtimeInstanceId、terminalId、范围、初始尺寸、controlGeneration | 确认附着，区分连续恢复与重新显示 |
| 服务端 output | seq、data | 原始输出字节；各端按同一序号重放 |
| 服务端 size | seq、cols、rows | 尺寸变化与输出按同一顺序记录 |
| 服务端 replay_end | seq | 已回放至附着时的快照边界，随后进入实时事件 |
| 客户端 ack | seq | xterm 已处理到该事件，释放该附着的输出额度 |
| 客户端 input | inputSeq、controlGeneration、data | 当前控制者的有序输入，不自动重发 |
| 服务端 input_ack | inputSeq、writtenBytes | 字节已写入 PTY；不表示 shell 已执行或命令成功 |
| 客户端 resize | controlGeneration、cols、rows | 只有当前控制者可以调整真实 PTY 尺寸 |
| 客户端 claim | expectedControlGeneration | 用户明确接管；版本冲突要求刷新后再操作 |
| 客户端 release | controlGeneration | 主动释放输入控制权 |
| 服务端 control | controlGeneration、controller、mode | 通知控制权变化；旧代次输入失效 |
| 服务端 exit | seq、exitCode、reason | 终端退出，保留可读取的尾部输出 |
| 双向 heartbeat | nonce | 每 15 秒检测活动，45 秒未收到有效回应解除附着 |
| 服务端 error | code、requestType | 明确错误；不可恢复错误随后关闭此 WebSocket |

attachmentId 从当前 socket 的服务端状态取，不接受消息切换到另一个附着。terminalId、sessionId 在 attach 后固定，后续帧不能重新指定目标。

快照边界与订阅在同一终端状态锁内建立。读取缓存和网络发送在锁外执行；读取期间缓存被淘汰则明确返回 `terminal_history_lost`，不能悄悄跳过序号。

### 7.3 输入控制与未知结果

所有获准附着的客户端均可观察，但用户输入及 resize 只由当前控制者发送。终端协议应答始终由 runtime 生成，客户端不代答。观察端按真实 PTY 尺寸渲染，外层容器用 `overflow: auto` 承担横向滚动，内层保持终端完整宽度；不能指望 xterm 自带横向滚动。观察端不调用 FitAddon.fit 改变列数，只有控制端按自身视口调整真实 PTY。控制端 resize 合并到每 100 毫秒最多一次。

取得控制权不等于显示已经追平。新附着只有在 xterm 处理到 replay_end 的边界并 ACK 后才能发送用户输入、鼠标事件和 resize；按收到帧的时刻提前放开输入无效。控制端仅测量期望尺寸，所有客户端按 runtime 发布的 size 事件调整实际显示。

接管原子增加 controlGeneration。输入队列在写 PTY 前再次检查代次，清除尚未执行的旧代次输入。已经进入一次 OS 写入的有限字节不能撤回；接管确认在此前写入结束后返回，不能宣称已撤销已执行输入。

该屏障也覆盖已经进入原生调用的 resize。旧尺寸调用完成前，控制权处于 pending，不能让新控制者的尺寸先被确认、随后又被旧调用覆盖。Web 按 controlPending 和回放边界共同决定是否开放输入。

inputSeq 在一条附着内递增，用于拒绝重复与乱序。附着已就绪且格式合法、序号连续的输入帧先消费序号，再检查控制代次、进程状态和队列额度；被拒绝写入也不回退序号。这样旧控制者的迟到输入不会破坏再次接管后的输入序列。拒绝回执带回 inputSeq、writtenBytes: 0 和 outcomeUnknown: false；客户端按序号忽略已放弃输入的迟到结果，不能用旧拒绝确认新输入。重复或乱序帧不推进期望序号。

每个终端只有一个 PTY 写入器，分别消费有界的用户输入和协议应答队列。写入阻塞不持有终端状态锁，关闭动作可以中断写入。用户输入部分写入或超过期限时报告已写字节并关闭附着，不重试余下字节；内部应答失败按第 5.4 节收尾。

可写连接应在网络写入期限内先发送输入错误，再关闭；把错误放入队列后立即取消连接，不能算作已经报告。网络本身失效时不保证错误帧送达；客户端仍将所有未确认输入标记为结果未知，绝不按零字节写入重试。

输入断线时可能已进入 shell，即使客户端没收到 ACK。因此不在 IndexedDB 持久保存待重发按键或粘贴，不在重连后重放输入。发送前在页面恢复记录保存布尔标记，确认完成后清除；页面刷新也能提示“部分输入可能已发送，请检查终端”。先恢复显示，用户确认后再允许继续输入。旧实例的迟到回调不能改写新实例的标记。

错误按下表区分现有和新增定义：

| 类型 | 错误码及用途 |
| --- | --- |
| 复用既有业务码 | terminal_not_found、terminal_exited |
| 复用既有参数码 | invalid_terminal_input 校验输入格式与大小；invalid_terminal_size 校验尺寸；invalid_terminal_sequence 校验序号；invalid_terminal_attachment 校验附着参数 |
| 新增业务码 | terminal_unavailable、terminal_conflict、terminal_stale_instance、terminal_control_changed、terminal_history_lost、terminal_limit_reached；terminal_protocol_failed 表示 VT 状态或应答失败，terminal_cleanup_failed 表示资源回收未确认 |

新增码登记到 `packages/protocol/src/errors.ts`；所有终端错误映射到 `apps/web/src/shared/errors.ts`，并补齐 `shared/i18n/locales/zh-CN.ts` 和 `en-US.ts` 的文案，包含当前尚无映射的四个参数错误。Go 处理器使用相同错误码字面量，由跨语言契约样例核对；当前生成脚本不生成错误码表。UI 不直接展示原始字符串。

Ctrl+C 是发往当前 PTY 的控制字符，与聊天停止、后台命令停止各自独立。结束终端会影响该 PTY 中的任务；关闭面板不会。

## 8. 输出缓冲与恢复边界

终端按 eventSeq 保存有界输出与尺寸事件。网络断开后，PTY 继续运行，缓存保留最近数据。

- 同一 xterm 实例仍在，且 afterSeq 在缓存范围内：按序补齐输出与尺寸事件，不清屏，不重复显示。
- 新页面从终端创建起的完整缓存重放：先按初始尺寸建立 xterm，再按事件顺序恢复。
- 页面已丢失显示状态，或缓存存在缺口：返回历史缺失标记，显示“较早输出已丢失”。清空显示后的有限回放只能作为查看最近输出，不能宣称完整恢复原屏幕。

原始字节环形缓存不是 VT 屏幕快照。截断可能落在转义序列中，vim 等全屏程序的光标、备用屏幕及模式无法靠尾部文本可靠重建。首版必须把“连续续接”和“重新显示最近输出”分开；后者不能在用户未确认时静默当作完整恢复。

发生缺口时保留进程，提供重新连接与明确的显示恢复说明。需要应用重绘时由当前控制者操作，不自动注入 Ctrl+L、回车或其他可能改变程序行为的字符。所有客户端在实时与回放期间都禁止自动代答；runtime 的 VT 状态已经持续应答，重新显示不能再回答历史查询。

首版不承诺 runtime 重启后的进程恢复，也不承诺历史截断后的全屏精确恢复。内存 VT 状态用于连续应答，尚无发给客户端的快照协议。若产品要求这两类恢复，须分别增加独立进程监督、VT 状态序列化与客户端恢复协议；不能用扩大字节缓冲代替。

退出输出确认后，客户端释放附着，不长期占用连接名额。已有完整显示时再次打开只展示该状态；输出已过期时显示不可重新加载，不循环附着不存在的缓存。输出被截断和进程启动失败分别展示，不能把缺少退出码当成成功退出 0。

## 9. 预算与并发

以下为首版建议值，由共享协议常量统一定义，并在双机验收后校准。

| 项目 | 初始限制 |
| --- | --- |
| 活动终端 | 每会话最多 8 个槽位，每 profile 最多 8 个活动实例；starting、running、closing 均占名额 |
| 常规附着 | 每终端最多 4 个；每 profile 最多 8 条，含普通未完成握手 |
| 重连候选 | 每 profile 额外 1 条、最多 5 秒；只用于替换旧附着，物理终端连接最多 9 条 |
| 数据通道占用 | 总上限仍为 16，常规请求合计最多 15；保留 1 条给终端候选，终端合计最多 9 条 |
| 附着恢复记录 | 活动绑定持续保留，释放后保留 60 秒，合计最多 64 条；不保留凭据或输入，满时淘汰已释放的旧记录 |
| 输出缓存 | 每终端 2 MiB、4096 条事件；profile 合计 16 MiB、32768 条事件，尺寸等零字节事件也计数 |
| VT 状态 | 设计预算每终端 32 MiB、profile 合计 256 MiB；当前为状态估算，不是 Go 堆硬限制，发布门禁见第 5.4 节 |
| VT 滚动历史 | 两端固定 2000 行；运行端将历史计入同一 32 MiB 状态预算 |
| VT 可变字段 | 单个控制字符串最多 8 KiB，每单元最多 16 个 Unicode 标量，超链接表最多 1024 项；超限不能继续失真应答 |
| 输出帧 | 解码字节最多 16 KiB；单个 JSON 帧最多 32 KiB |
| 输入 | 单次解码最多 16 KiB；每终端排队最多 64 KiB、128 条，满时拒绝新输入 |
| 协议应答 | 每终端独立队列最多 16 KiB、128 条；单条最多 4 KiB，写入同一 PTY 写入器，满时报告协议失败并收尾 |
| 尺寸 | 列数 2 至 500，行数 1 至 300；沿用现有终端参数范围 |
| 附着输出额度 | 未 ACK 的输出最多 256 KiB、128 条事件；低于 64 KiB 且少于 32 条时恢复发送，零字节 size/exit 也占事件名额 |
| 输出速率 | PTY 每终端 512 KiB/s、profile 2 MiB/s；附着发送每连接 512 KiB/s、profile 2 MiB/s，实时与回放共用发送预算 |
| 心跳、网络写入与输入写入 | 心跳 15 秒、45 秒失联；单次网络写入及 PTY 写入上限 5 秒 |
| 慢消费者 | 10 秒无 ACK 进展且仍有待消费数据，解除该附着 |
| 结束后的缓存 | 有效期 10 分钟、最多 256 个退出实例；终端访问和预算检查触发清理，末次槽位摘要保留，已释放的进程与解析器引用立即清除 |

创建前原子预留活动名额；退出并完成资源回收后释放。exited、closed 及确认没有残留进程的 failed 不占活动名额，只占实际保留的缓存。启动部分成功后回收失败的实例仍按 closing 计数，不能靠反复新建突破进程上限。

ACK 在 xterm 的 write 回调之后发送，不能在浏览器收到帧时发送。[xterm 流控说明](https://xtermjs.org/docs/guides/flowcontrol/)

前端待渲染队列最多 256 帧、512 KiB。运行端的 128 条在途事件为控制回执和回放标记预留空间。不能把输出缓存的 4096 条事件上限用作附着发送窗口；小帧即使未达到字节额度，也必须等待 ACK。

慢观察者只停止自己的发送并最终断开，不暂停其他观察者或 ACP。生产端按观察连接数计入 profile 预算，避免一份输出的多端转发长期超过总发送预算。无观察者按一份计量。达到预算时可以对该 PTY 形成背压；网络等待不持状态锁，发送循环仍处理控制回执与心跳。

限制必须同时作用于 runtime、前端待渲染队列和中转附着入口。逐终端限制不能替代 profile 总量限制。重放逐块读取共享缓存，不为每个附着复制完整缓存，也不无限保留被慢读者引用的旧块。

实例元信息也计入资源治理。非法或不存在的 sessionId 不留下槽位；重复创建、关闭按上述数量和时间限制回收旧对象。保留末次槽位版本是为防止旧请求复活进程，不等于永远保留每次启动的完整对象。去重过期后的行为见第 6.3 节。

## 10. 授权与撤销

终端直接拥有目标 runtime 操作系统用户的 shell 权限。会话工作目录决定启动位置，不是文件系统沙箱。首版仅对已获 `session:control` 的同账号连接开放。

每次建连验证实时租约，沿用既有续租和故障宽限。每次客户端输入、接管和 resize 在执行前调用 AccessContext 权限检查。撤销或租约到期关闭附着、清除该附着未执行的用户输入并释放输入控制权；此前已进入 shell 的命令不回滚。runtime 的内部协议应答仍随 PTY 继续，不继承已撤销的客户端权限。

正常票据轮换保持同一逻辑访问连接，现存终端 WebSocket 不因换票重建。网络重连取得最新票据后重新 attach。服务端决定逻辑连接失效时遵循现有重新核验路径，不能让终端自行获取 OAuth 或新设备授权。

日志仅记录设备、会话、终端、附着标识、字节数、退出码和错误原因。默认不记录按键、输出正文、票据和环境变量。终端输出不允许自动写剪贴板、打开文件或执行宿主命令；链接点击仍需客户端明确动作。

终端输出中的 localhost、127.0.0.1、::1 地址属于执行设备。远程工作台不能把它们直接打开到控制端本机。首版提示地址归属并允许复制；服务预览或端口转发另行设计。

## 11. 服务端需要修改什么

服务端团队的独立实施和验收依据见[远程终端服务端契约](REMOTE-TERMINAL-BACKEND.md)。该文档按客户端 `160e8f98` 核对，包含完整代理约定、候选预算和联调步骤；不要求采用此前本地服务端草稿。以下保留概要。

需要扩展既有代理，新增一条业务流路由。无需新增设备表、终端表、登录入口、登记接口或票据签发接口。

| 修改 | 明确要求 |
| --- | --- |
| 能力声明 | 既有 `monkeyai_runtime.features` 增加布尔位 `terminal_ws: true`；完整转发和撤销上线后才声明，由执行端 runtime 汇总到 `_meta.terminal` |
| 路由 | 既有 `/api/v1/endpoints/{machineId}/proxy/terminal` 只允许 GET WebSocket Upgrade，进入数据通道；仅认可固定可选参数 reattach=1 |
| 权限 | 复用 ticket、连接版本与 session:control；执行端仍检查 sessionId 和 terminalId |
| 子协议 | 接受 monkeyai.terminal.v1 和现有 token 携带方式；剥离凭据，只把业务子协议转发给 runtime |
| 来源 | 沿用安装版与明确开发来源白名单；不要因终端新增宽泛 Origin 放行 |
| 连接生命周期 | 续票不重建；连接撤销、设备撤销和权限收窄关闭对应流 |
| 预算 | 常规终端最多 8 条、重连候选额外 1 条；数据流总计 16，常规请求合计最多 15，候选保留 1 条；各层在分配流前计数，失败和关闭后释放 |
| 日志与响应 | 不记录含票据的子协议头，不缓存 101；拒绝时沿用现有结构化错误 |

本仓测试代理已支持终端路径、数据通道、子协议分派及候选预算；runtime 本机升级入口和远程 ACP 白名单也已接线。正式服务端须实现同一契约并独立验收。Web 继续从 initialize 取得能力，不增加读取服务端发现文档的路径。

服务端不解释终端输入或执行命令，不保存终端屏幕，也不签第二种终端专用票据。当前发布环境是否具备这些新增行为，以升级后的跨仓用例验证，不能由旧 ACP 连通结果推断。

## 12. 客户端迁移

新增 Web 的 `services/terminal`，复用现有 ACP 连接、可信 RuntimeEndpoint、票据重验和错误类型。它负责 WebSocket、序号、字节预算、附着与输入控制。TerminalPane 继续负责 xterm、主题、尺寸、选择和剪贴板。

终端身份和恢复状态放入工作台内的业务服务，按第 6.3 节区分用户首次打开与自动恢复。组件挂载不产生创建意图。切换或隐藏后解除附着并释放输入控制权；可保留 xterm 显示状态供连续恢复，超过客户端缓存预算时明确转为新页面恢复。

UI 展示执行设备、shell、连接状态和输入控制者。观察模式禁用输入，提供“接管输入”。“重连”按第 7.1 节替换原附着；“新建终端”和“结束终端”是独立动作。终端菜单及配额错误均提供“运行中的终端”，展示当前设备的占用会话和收尾状态，允许跳转或明确结束。不得沿用当前错误重试按钮的 close/open 行为。

本机与远程都改用 runtime 终端服务。旧 runtime、旧中转或目标后端不可用时显示相应不可用说明，绝不回落到控制端 node-pty。开发迁移可以分步骤提交；所有支持后端验收通过后，交付版本只保留 runtime 这一套进程所有权。

迁移清单区分删除 Node 绑定与保留 WinPTY 资源（2026-10-27 已按此清单删除 Desktop 的 node-pty 链路，两版 Windows 整包的运行验收仍未完成）：

| 范围 | 实施动作 |
| --- | --- |
| Desktop 业务 | 删除 TerminalHost、workspace:terminal IPC、preload/bridge 实现、按工作台回收终端的调用及 terminalOptions；保留剪贴板、窗口与预览能力 |
| 宿主桥与协议 | 从 host-bridge 移出终端业务接口；共享类型进入 packages/protocol |
| 两版 Desktop 依赖 | 删除 node-pty、pty.node、prepare-pty 与 pnpm 对应构建许可；不再依赖 Electron/N-API 版本 |
| WinPTY 资源 | 保留 winpty.dll、winpty-agent.exe 及许可，迁到 runtime 随包资源；改造 native-win7 和锁文件，继续校验架构、PE 导入和摘要，移除 N-API 8 约束 |
| 组包与验签 | 更新两版 electron-builder、package-native、package.mjs 和 verify-win7-package 的路径及精确白名单；检查运行时确实能找到随包资源 |
| 签名 | 保留通用 `apps/desktop/scripts/win-sign.cjs`；winpty-agent.exe 在新路径继续签名，已签资源仍按原策略校验，不能删除公共签名流程 |
| 测试 | 更新 `scripts/package.test.mjs`、`package-contents.test.mjs` 的 node-pty 用例；用 runtime 后端资源、来源和签名校验替换。更新 workspace-smoke、兼容平台 smoke 和 Win7 验收探针 |
| 构建文档 | 同步 BUILDING.md 与脚本注释。保留 Office 预览现有 glibc 2.31 兼容基线，不再以 node-pty 的 bullseye 镜像解释它；不在终端迁移中顺带降低下限 |

升级需要重启旧 Desktop/runtime，因此不能迁移旧内存 PTY。升级前提示正在运行的终端会结束；不扫描或接管不属于当前 runtime 的系统 shell。

## 13. 实施顺序与交付条件

代码落点如下；各项的实现和验证状态分别在第 13.1 节记录。

| 位置 | 变化 |
| --- | --- |
| `packages/protocol/src/terminal.ts` | 新增能力、状态、帧与预算；登记方法并重新生成 Go 参数表，错误码另加到 errors.ts |
| `apps/runtime/internal/terminal/` | 新增三种 PTY 适配、VT 状态与唯一应答、创建及删除准入、活动列表、附着替换和有界缓存 |
| `apps/runtime/internal/app/` | 注册四条 ACP 方法及 remoteScopes 权限；initialize 按连接汇总 `_meta.terminal`，校验会话并接入删除及 App 关闭 |
| `apps/runtime/internal/httpserver/` | 本机 upgrade 和 subprotocolToken 按路径识别终端子协议；远程入口复用 AccessContext，业务共用数据处理器 |
| `apps/runtime/internal/remote/`、`tunnel/` 与 `relayfixture/` | 传递 endpoint 能力快照；终端仅装配到数据通道，传播撤销，在分配流前为重连候选保留预算 |
| `apps/web/src/services/terminal/` | 新增工作台内终端业务服务，固定目标、取得最新票据并管理附着 |
| `apps/web/src/features/workspace/` | 改造 TerminalPane，按协商结果开放入口，增加观察、接管与恢复提示 |
| `apps/web/src/shared/errors.ts` 与 locale | 增加终端错误映射及中英文文案，包含四个已有参数错误 |
| 两版 Desktop、host-bridge 与打包脚本 | 删除旧进程所有权和 Node 绑定；迁移 WinPTY 资源及验签，保留通用客户端能力 |
| `scripts/go-win7.mjs`、锁文件与 CI | 记录兼容后端构建标记；保持无 cgo 的构建与来源校验，接入强制 WinPTY 测试 |

| 步骤 | 产出 | 完成条件 |
| --- | --- | --- |
| 平台验证 | 优先验证 Go 调用锁定 WinPTY，并验证 VT 状态机，再锁定适配 | 三种 PTY 及 VT 的输入、查询、尺寸与回收通过；故障注入满足退出预算，Win7 编译和目标机执行通过 |
| runtime 终端服务 | 管理器、创建及删除准入、活动列表、VT 状态、缓存和预算 | 并发创建不重复，删除后无迟到进程；无人附着仍应答，配额满时可找到并结束占用终端 |
| 本机业务接入 | ACP 方法、本机 WebSocket、Web 终端服务 | 本机终端通过 runtime 工作，xterm 与旧交互功能无回退 |
| 远程转发 | runtime 数据入口、Go 中转替身及服务端扩展 | 权限、子协议、撤销、数据重建及满额重连通过真实 WS/yamux 回归 |
| 多端与故障恢复 | 接管、只读观察、序号恢复、错误 UI | 两端竞争与恢复不漏答或重复应答；慢读、断线和输出缺口都有确定结果 |
| 清理与发行 | 删除 Desktop PTY 链路，迁移 WinPTY 资源和签名，更新文档 | 新 Mac/现代 Windows/Win7 包完成双向流程；无 node-pty 依赖，Win7 终端能力不退化 |

上述步骤属于同一远程终端交付，不把本机探针通过当作已支持远程。独立运行和 Mobile 可复用业务接口，但其授权及安装能力不随本方案自动完成。

### 13.1 当前实施进度

实现已随 PR #26 合入 main。下表保留 2026-10-18 的自动化与性能证据，并补充 2026-10-19 的部署核验；测试替身通过不代表正式部署和目标机已通过。

| 范围 | 已有实现及证据 | 尚未验证或完成 |
| --- | --- | --- |
| 平台 PTY | macOS 及隔离 Linux 容器通过真实 PTY 与 race 回归；2026-10-20 在 Windows 10 22H2（19045.6466，装有 360 安全卫士、EDR agent 与深信服 VPN）上，ConPTY 的输入、中文回显、尺寸、退出码、Job 回收与端到端用例在可见和隐藏控制台（CREATE_NO_WINDOW 加管道 stdio，即桌面端拉起方式）各通过 10 轮，此前的标准句柄继承缺陷与 resize 探针竞态已修复；WinPTY 经 Win7 兼容包在现代 Windows 上确认可用 | 1809、LTSC 2019 与 Server 2019 上普通包自动选用 WinPTY；真实桌面端整包运行；CI 的 Windows job 执行记录 |
| VT 状态 | v2 统一 2000 行历史；与 Web 共用的补屏、淘汰、列重排、备用屏幕样例通过；初始化与重排可取消；满历史、复杂属性及八状态堆探针通过 | 旧硬件性能、持续负载、完整终端应用兼容与 Win7 执行 |
| runtime 业务 | 四项 ACP、独立槽位、并发删除、活动列表、独立 WS 与预算已实现；115 项方法表已同步；附着按 256 KiB/128 个事件限流；被拒输入后的再次接管和关闭中断重排已通过 race 回归 | 目标机故障组合与最终安装包验收 |
| 测试中转 | WSS/yamux、真实 Web 客户端及并发传输延迟通过；审批经过独立引擎、真实队列和持久操作，70 次回执均对应已落盘完成状态及一次引擎回答 | 物理双机网络与部署环境代理故障 |
| Web | 当前 1445 项全量、类型检查及本轮改动的 lint 通过；v2 在 macOS 上的 Chromium 155、Electron 44.1.1 和 Electron 22.3.27 通过小帧回放与完整终端交互；两版 Electron 的实际工作台移动、Vim 中文/emoji 落盘与 top 交互通过 | Windows/Win7 实机、系统输入法和平台终端应用 |
| 正式服务端 | 历史 `0c2f7d16` 工作树的 PostgreSQL/runtime/Web 隔离测试与满额替换 race 回归通过；2026-10-19 只读发现确认 115 未声明 `terminal_ws` | 终端代理部署、能力声明及实际网络/路由故障组合；历史后端全量测试还有基线账单统计 404，不能标为全绿 |
| 兼容构建与发行 | Mac arm64 目录包及兼容工具包有历史记录；v2 已进入普通 Windows 26.1017.1 和 Win7 26.1018.1 测试包，包内版本、资源和解析配置已核对；旧 Node 绑定已清理 | 实际发行物及验收工具包的目标机执行；ConPTY/WinPTY CI 运行证据、Win7 故障回收 |

测试包已构建并完成静态核对。现代 Windows 的 ConPTY 与 WinPTY 已有真机探针证据（见平台 PTY 行），普通 Windows 整包和 Win7 目标机的终端验收仍待完成。2026-10-19 用户确认 Win7 远程页面与消息正常，该结果不覆盖 PTY。

2026-10-18 的 v2 M1 Pro 探针使用 8 个 500×300 状态。普通文本填满 2000 行滚动历史后，状态估算合计约 173.8 MiB，Go 活跃堆增量约 153.8 MiB，采样峰值约 289.0 MiB，均未触发状态预算。属性与组合字符洪泛下，最后成功计量的状态合计约 247.2 MiB，活跃堆增量约 85.6 MiB，峰值约 153.0 MiB，8 个状态均被预算拒绝。状态估算与真实堆不同，32 MiB/256 MiB 不是进程内存硬上限。样本不含 PTY 子进程、文件传输或真实 Windows。单次解析约 0.26–0.29 MB/s，不能作为持续吞吐或发布延迟承诺。

满历史从 500×300 缩到 80×24 的重排约 1.57 秒，放大返回约 0.79 秒。原 500 毫秒期限会中断合法重排，现使用独立的 5 秒上限，并通过真实解释器验证调用方取消能提前中断；业务回归确认关闭后释放进程配额并标记未完成的尾部。该耗时样本不能代替旧 Windows 硬件验收。

小帧回放新增独立浏览器门禁。可控字节源先生成 1500 个单字节事件，再通过产品 WebSocket 和实际 xterm 完整回放；Chromium 与两版 Electron 均通过且未重连。Go 同时验证小输出和零字节尺寸事件达到在途上限后等待 ACK，再按原序号继续。输入回归覆盖旧代次拒绝、再次接管、重复/乱序拒绝，以及旧拒绝迟到时保留新输入的未确认标记。终端、PTY、VT 的 race 回归和 8 项初始化/能力/会话契约测试通过。

同日的 v2 链路压力探针限制每方向总带宽为 100 Mbps，实测网络 RTT P95 为 49.1 毫秒。并发完成 64 MiB 下载、64 MiB 分块上传、持续 SSE 和真实 PTY 输出；上传内容校验通过。查询 P95 从空载的 56.6 毫秒变为 63.8 毫秒，完整审批回执从 261.5 毫秒变为 219.5 毫秒，变更回执为 73.5 毫秒；空载终端回显 P95 为 60.4 毫秒。查询和审批满足第 14 节的增量目标；单次样本不说明并发提高了性能。

压力探针使用真实 runtime、PTY 和测试中转，网络条件由有界 TCP 转发器校准。独立引擎替身发起审批，经真实审批队列和 `_monkeyai/session/interaction/answer` 完成。收到回执后，以独立读取器核对磁盘上的完成操作及已解决交互，再核对引擎只收到一次回答；空载 20 次、并发 50 次均通过。SSE 验证持续传输，不代表完整 MCP 工具业务。实际部署、网络和目标机故障组合仍须验收。

慢观察者另用真实 WebSocket 验证。观察端持续读网络但不确认显示，最多收到 256 KiB，约十秒后返回 output_ack 限流并断开。另一观察端在此期间完成 1 MiB 回放，查询和终端进程保持可用。该回归已通过 race 检查。

浏览器探针使用真实 TerminalPane、ACP 服务及中转。两版 Electron 加载实际 DeviceWorkbench 与各自的平台适配；弹出、收回后，主 frame、terminalId、attachmentId 和输入控制代次均未变化。Electron 22 加载兼容版生产 CSS。在 macOS 执行不代表 Win7 原生后端通过。

目标 Unix 提供 Vim/top 时，界面探针进入真实程序后再退出。当前 macOS 两版 Electron 已通过 Vim 备用屏幕、中文及 emoji 输入并保存文件，以及 top 交互退出。文件由执行端 Go 测试读取并核对；字符插入不代替系统输入法验收。缺少程序时，结果不记录对应阶段。

正式中转满额探针同时保持 8 条终端流与 7 条 SSE，额外常规请求返回 429。候选不发送 attach 时五秒内关闭，错误 viewId 也被拒绝；原有附着保持在线。同一视图随后在五秒内完成三次替换，保留输入控制权。收缩票据权限后，全部终端连接关闭；新授权可再次建立 15 条常规流。测试使用本机隔离 PostgreSQL 和真实跨仓进程，已通过中转 race 检查，不代表线上网络故障已验收。

本轮修复前生成的 Mac arm64 `26.1017.1` 目录包曾通过包内 runtime 验证：中文目录和文件、100×35 尺寸、Ctrl+C、断开保活、同实例续接及明确结束均通过。该包未签名、未公证、未发布，也不包含本轮 v2 修复。发布前仍需重新组包并完成整套应用 GUI 与双机验收。

可复现入口：

- `pnpm test:runtime-go` 和 `pnpm test:terminal --race`：Go 业务及真实 Web 客户端互通。
- `pnpm test:terminal --browser`、`--electron`、`--legacy`：分别使用 Chromium、现代 Electron、Electron 22 验证真实终端界面及 1500 个小帧的完整回放。
- `pnpm test:terminal --pressure`：Unix 主机执行校准链路并发测试。
- Windows 执行 `pnpm test:terminal --winpty`；增加 `--legacy` 同时验证兼容版界面。必须使用锁定 WinPTY，不以 ConPTY 代替。
- `node scripts/terminal-package.mjs --resources <Resources目录> --report <结果.json>`：验证实际包内 runtime；Node 与 runtime 架构须匹配。
- `node scripts/prepare-win7-acceptance.mjs`：生成可复制到 Win7 的原生套件。目标机可先用 `win7-acceptance.ps1 -TerminalOnly` 验证 Go 后端；完整命令见 [Win7 验收](WIN7-ACCEPTANCE.md)。
- `go -C apps/runtime test ./internal/terminal/vt -run '^$' -bench 'Benchmark(Output|EightTerminalStates|FullHistoryResize)$' -benchtime=1x`：解析、八状态内存与满历史重排探针。
- 正式后端使用 `MONKEYAI_TEST_TERMINAL_BACKEND_CLIENT` 指向本仓 `apps/web/test/helpers/terminal-backend.integration.ts`，提供当前 `MONKEYAI_RUNTIME_BIN` 与隔离数据库，执行 `TestTerminalWithMonkeyAIRuntimeAndWebClient`。测试凭据只经 stdin 交接。

### 13.2 剩余风险与关闭条件

| 风险 | 影响及当前依据 | 关闭条件 |
| --- | --- | --- |
| 原生关闭超时或 Job 假设错误 | WinPTY 调用不能由 Go context 直接取消，原生启动失败也不保证终止 agent；新增启动回收保护尚未在 Windows 执行；Win7 无嵌套 Job | agent、resize、管道和启动中关闭分别注入故障；真实 Win7 验证 Job 与 3 秒/9 秒预算 |
| 解析状态与实际资源不一致 | 同源内核仍受解释器性能、临时分配及预算估算影响；旧硬件可能触发解析超时，浏览器钩子漏项会重复答复 | 比较真实两端查询、分块 Unicode 和模式；最大尺寸、八终端及属性洪泛量测堆峰值、CPU 与 ACP 延迟；Win7 记录解析耗时及误超时 |
| 真实界面的恢复边界 | macOS 两版 Electron 已验证工作台移动、接管、窄窗口、恢复及 Vim/top；尚未覆盖 Windows 输入法及平台终端应用 | 两版 Windows 的中文输入法、剪贴板及全屏应用正常；不得重复创建或重发输入 |
| 部署环境与链路故障 | 正式中转已通过满额连续替换及权限收缩回收；本机测试未覆盖部署代理、真实丢包和路由重建组合 | 双机经实际部署完成重连、撤销与数据通道重建；配额不泄漏，ACP 与已有任务仍可继续 |
| Windows 发行链路尚未执行 | Mac 目录包及包内终端已通过；Win7 原生工具包已生成，但两版 Windows 尚无整包运行证据；旧 node-pty 已删除，不再有回退链路 | 两版 Windows 包验证资源、签名及功能 |
| Windows CI runner 无 ConPTY | 2026-10-20 CI 观测：日常 `[self-hosted, windows, x64]` runner 低于 Windows 10 1809 / Server 2019，kernel32 没有 `CreatePseudoConsole`。`pnpm test:runtime-go` 的 `go test ./...` 不带构建标签，按第 5.1 节必然选择 ConPTY，因此 `internal/terminal/pty` 的两个后端用例与 `internal/remote` 的两个终端能力用例必然失败（`terminal_unavailable`）；owner 探针还会把子进程的 `--- FAIL:` 行当 JSON 解析。同套件在 macOS 通过，属 runner 能力缺口而非行为回归 | 把该 job 换到 1809+/Server 2019+ 的 Windows runner，让 ConPTY 进程用例按 14.1 节门禁必跑；不为缺失后端加跳过条件，也不以 WinPTY 构建替代现代后端验收 |

以上属于同一交付的关闭条件。未完成项保留未验证状态，不能以文档要求、交叉编译或测试跳过代替运行证据。

已关闭的实现问题包含：共享握手误用 ACP 子协议、VT 失败后的空指针关闭、启动等待未计入回收期限、磁盘操作持终端全局锁、shell 查找失败丢失受理记录、旧实例重连标识复用、输入错误帧被提前取消、未知输入提示在刷新后丢失、旧实例和零字节事件积累，以及历史重放绕过发送预算。每项都有对应的业务、传输或界面回归，仍需上述平台与负载验收。

打开外部浏览器或复制远程链接失败时，界面只提示操作错误，不改变仍正常的终端连接和控制权。对应界面回归已通过。

## 14. 验收用例

| 场景 | 必须满足的结果 |
| --- | --- |
| Mac 控制 Win，Win 控制 Mac | shell、工作目录与文件修改发生在目标设备；控制端无新建 PTY |
| Win7 控制现代执行端 | 只消费目标 `_meta.terminal`；控制端没有 ConPTY 不影响远程终端，Chromium 108 的显示和输入通过 |
| Mac 或现代 Win 控制 Win7 | Go runtime 通过 WinPTY 启动 shell；没有 Electron/node-pty 代为持有进程 |
| 能力声明与权限 | 本机后端可用但中转不支持时仅本机开放；布尔位缺失或 false 时远程不声明；只有 session:read 时不能取得终端能力；解析配置不兼容时客户端拒绝附着 |
| 本机和远程入口 | 本机正确子协议可升级，跨路径子协议拒绝；四条 ACP 方法均经过参数与权限检查 |
| 首次打开与自动恢复 | 首次主动打开空槽位只创建一次；挂载、刷新、恢复页签不创建；退出或已知重启后需点“新建终端” |
| 两端同时打开同一槽位 | 只启动一个 shell，另一端附着既有终端；不同槽位独立创建 |
| 创建响应丢失、旧创建重试 | 查询原状态，不重复启动；关闭后旧请求不能复活终端 |
| 新建实例与旧恢复记录 | terminalId 或 runtimeInstanceId 改变后重建视图绑定，先走普通附着；损坏的页面恢复记录不能发起错误目标或错误候选连接 |
| 创建与删除、关闭或退出并发 | 在进程启动前后分别设置屏障；删除先禁止新建，迟到进程回收后才删除工作区；回收失败保留可查询状态与配额 |
| 首次附着前及无人附着时的查询 | 程序发送 CPR 等查询并等待，runtime 即可回答，不依赖首个客户端或重新连接 |
| 查询产生时切换控制者及回放 | 每次查询只由 runtime 回答；实时显示、历史回放与观察者均不重复回答，也不丢用户键盘、鼠标或粘贴输入 |
| 多端输入与接管 | 仅当前控制者输入；分别阻塞旧写入和旧 resize，确认 pending 期间不开放新输入；旧调用及迟到释放不能覆盖新控制者 |
| 窄窗口观察 | 外层横向滚动可查看完整终端；观察端不改 PTY 列数，不用 FitAddon 重排控制端屏幕 |
| 粘贴中断线 | 不自动重放，不把 input_ack 当作命令执行结果 |
| 输入部分写入或超时 | 网络可写时先发送已写字节与错误，再关闭；通知丢失时仍显示未知结果，不重发剩余输入 |
| 切页、关窗、控制端退出 | 执行设备上的终端保留，再次附着同一 terminalId |
| 重连与恢复 | 连续序号不重放；缺口明确提示；重启后不自动创建 shell |
| 附着与数据流满额时重连 | 旧连接黑洞但尚未超时，候选仍可进入并替换；无须等 45 秒；错账号、错 viewId 和跨终端替换拒绝，旧关闭回调不影响新连接 |
| 重连确认丢失与连续重连 | attached 丢失后更高视图代次替换同一附着；旧代次拒绝；候选转常规后释放保留名额，下一次重连仍能进入 |
| UTF-8 与终端控制序列 | 中文、emoji、组合字符和跨块字节不破坏；正常附着时 vim、top 可交互 |
| Windows 压力退出 | ConPTY 关闭不死锁；WinPTY 串行停止控制调用后释放，pipe、agent、shell 与正常关联子进程完成回收 |
| WinPTY 原生调用无响应 | agent、resize、管道写入分别注入阻塞，启动中关闭也覆盖；原生调用实际返回后才能 free，终端 3 秒、runtime 9 秒预算内回收 |
| Win7 Job 环境 | runtime、agent 或 shell 已处于 Job 时，绑定失败不被忽略；退出无承诺范围内的孤儿进程 |
| 活动与缓存配额 | starting/running/closing 占活动名额；已退出且已回收的实例不占，输出仍计入总缓存；淘汰缓存不重置槽位 |
| 长期使用与非法会话 | 不存在的会话不留下槽位；持续创建关闭不无限保留旧实例；去重记录过期后旧请求仍不能复活 shell |
| 第九个会话打开终端 | 返回活动配额错误，可列出全部占用会话并跳转或结束；不偷偷关闭旧进程，释放后仍需用户主动新建 |
| VT 兼容性与资源上限 | Unicode 宽度、备用屏幕、模式及尺寸与 xterm 一致；组合字符、控制字符串和查询洪泛不突破预算；协议失败可见且正常回收 |
| 慢观察者与无观察者 | 内存有界；慢端不拖住其他端，退出及回收仍能完成 |
| 文件传输与终端刷屏 | 并发下载、上传和 MCP SSE 时 ACP 查询、审批及租约继续推进 |
| 租约、撤销与错目标 | 只读票据、跨设备或跨会话标识拒绝；撤销后不再接受未执行输入 |
| 结束终端与聊天停止 | 两者分别作用于 PTY 与模型轮次，互不批量停止对方任务 |
| 错误展示 | 新增业务错误及既有四个参数错误均有共享映射和中英文文案；Go/TS 字面量一致 |
| 旧端与安装包 | 能力缺失显示不可用，不回落控制端；兼容包保留 WinPTY 资源、许可、摘要与 agent 签名 |

两版安装包还须保留 `bin/monkeyai-runtime-LICENSES.txt`。构建按目标 Go 依赖图收集根目录及嵌套许可，加入实际 Go 工具链与锁定 xterm 的许可。安装包逐字节核对本次构建内容；Win7 来源记录同时保存其摘要。

并发验收固定网络条件：100 Mbps、RTT 50±5 毫秒，记录空载基线。叠加 64 MiB 文件传输、长 SSE 和终端输出，目标为 ACP 查询与审批 ACK 的 P95 增量不超过 200 毫秒。非刷屏状态终端回显 P95 不超过 RTT 加 100 毫秒。第 13.1 节记录已通过的传输与持久审批探针；正式环境仍按此目标验收，保存样本、配额和失败条件。

### 14.1 自动化门禁

以下为交付必须接入的门禁，当前已执行范围以第 13.1 节为准。带数据库或原生资源的测试若跳过，只能记录未测。

`node scripts/terminal-vt.mjs --check` 校验嵌入内核、许可及 Web 依赖版本；解析规则变更同时更新 Go/TS 对照用例。解释器性能与状态预算另行量测，摘要正确不能代替运行验证。

复用 [.github/workflows/ci.yml](../.github/workflows/ci.yml) 的 Windows runner 和 `pnpm test:runtime-go`，将 ConPTY 的 Go 进程测试纳入必跑项。该 job 当前在安装 Node 依赖前运行 Go 检查，ConPTY 测试应直接使用系统 API，不依赖 node-pty。

WinPTY 测试先准备锁定 DLL 与 agent。现代 Windows job 已定义 ConPTY 界面及强制 WinPTY 门禁；win7 job 已定义强制 WinPTY 加 Electron 22 界面门禁。必需后端缺失时 CI 失败，不以 skip 算通过。兼容 runtime 继续通过补丁工具链编译、PE 导入和来源记录门禁。这些定义尚无本轮远端 CI 执行证据。

发行工作流在现代包组装后执行包内终端探针。Win7 完整验收同时执行兼容 SDK 的原生测试与安装包内 runtime 测试；当前探针不再执行旧 Node 终端。原生套件缺失、跳过或异常退出都不能写成通过，相关报告门禁回归已通过。Windows 签名检查包含 runtime 旁的 winpty-agent.exe。

Go 中转加 TypeScript 客户端验证真实 WebSocket/yamux、能力传递、权限与恢复；共享样例同时核对错误码。Linux job 已定义 race、Chromium 界面及链路压力门禁。Unix PTY 在 macOS/Linux 验证实际 shell 行为。

### 14.2 目标机验收

现有 win7 CI job 运行在现代 Windows，它不能覆盖 Win7 的 API 缺失和 Job 限制。Win7 SP1 x64 真机或虚拟机必须执行本机 WinPTY、作为控制端和作为执行端的三组流程，覆盖中文输入、尺寸、Ctrl+C、并发输出和退出。

Mac/现代 Windows 双机 UI 与 Win7 目标机各自保存结果。交叉编译、PE 检查和在 macOS 上启动 Electron 22 都不能代替这些验收；通过平台验证前，不删除现有兼容版终端实现。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
