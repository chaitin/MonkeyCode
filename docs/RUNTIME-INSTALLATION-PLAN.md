# Linux Server 的 Headless runtime 安装设计

状态：2026-10-21 已实现 Linux 单文件、setup/upgrade/uninstall、systemd 托管、设备页添加入口和签名发布流程。隔离 Ubuntu 24.04 环境已验证真实安装与 OMA 执行；控制面与模型使用测试替身。正式频道尚未发布，真实后端联调与服务器整机重启仍待验收。

2026-10-24 本轮扩展：首次 setup 在无 systemd 环境选择 manual 模式，仍完成系统级安装和授权；由安装回执给出的绝对 run 入口前台运行。以下明确两种模式的契约，新增实现与测试结果以[联调记录](REMOTE-RUNTIME-TESTING.md)为准，不将既有 systemd 测试算作 manual 验收。

本地执行 `pnpm package:runtime --development` 生成 `dist/runtime/linux/x64/monkeyai-runtime-<version>-linux-x64`。这是包含 OMA 的测试程序，不能发布到正式频道。 `--arch arm64` 生成同版本的 `linux/arm64/monkeyai-runtime-<version>-linux-arm64`；省略架构仍生成 x64。测试与发布入口使用相同的 --arch 参数。正式下载根来自 `MONKEYAI_UPDATE_BASE_URL`，其下追加 `runtime/`；设备页只在签名、服务端能力及文件地址校验通过后提供安装命令。

Headless 表示执行服务不依赖 Desktop 或图形登录。安装交付聚焦 Linux Server；有 systemd 时托管运行，无 systemd 时前台运行或交给外部监督器。macOS／Windows Desktop 的后台运行和旧会话接管是后续独立工作，不作为这次安装的前置条件。以后有 Windows Server 等需求，再扩展安装目标；不将 runtime 的协议或核心实现限制为 Linux。

本文的“归属账号”是服务端用户，“运行账号”是 Linux 用户。管理员安装程序和系统服务；运行账号持有身份、授权并执行任务。两者不能混用。

## 1. 交付范围与用户步骤

支持 Linux x64 和 ARM64；首次安装按实际环境选择 systemd 或 manual，并将 serviceMode 保存到安装记录。已有安装沿用记录，不因 systemd 暂时不可用自动降级，也不因后来装上 systemd 自动切换。两种模式都需要管理员安装到固定系统路径，不提供用户目录安装。

2026-11-04，x64 与 ARM64 的 26.1104.1 开发包均通过隔离 Ubuntu 24.04 容器验收。容器不安装 Go、Node 或 Desktop；x64 在 ARM Mac 上通过仿真执行。bash、tcsh 的 systemd 安装及容器重启恢复通过；普通容器中的 manual 安装、前台运行、维护互斥、升级和卸载通过。控制面与模型使用替身。Ubuntu 22.04、真实服务器和整机重启仍待验收；容器重启不等于整机重启。

用户只需取得完整安装包，在服务器执行安装，再用自己的浏览器确认设备授权。目标服务器不需要 Desktop、图形环境、Go 或 Node。

| 步骤 | 发生位置 | 完成依据 |
| --- | --- | --- |
| 获取安装入口 | Desktop 的“设备 → 添加设备” | 有匹配发行包，服务端支持独立授权 |
| 安装程序 | 服务器终端 | 文件、运行账号、serviceMode 和运行环境已保存；systemd 模式另写 unit |
| 授权设备 | 服务器显示地址和短码，用户在其他机器的浏览器确认 | 运行账号下的 login 保存授权并退出 |
| 启动执行进程 | systemd 或服务器终端 | systemd 自动启动；manual 按安装回执执行 run，随后核对隧道上线 |
| 打开设备 | Desktop 的设备列表 | 精确设备身份匹配且在线 |

systemd 模式安装完成后，断开 SSH、关闭控制端 Desktop 不停止服务。服务器重启后由 systemd 恢复运行；磁盘解锁、网络与业务服务端可用仍是前提。manual 模式的 run 保持前台，不提供断开 SSH 后存活、崩溃拉起或开机启动保证；这些生命周期由操作者或外部监督器负责。关闭控制端 Desktop 不主动取消任一模式下已受理的任务。

授权过程在安装终端前台完成。安装尚未完成时断开 SSH，流程可能中止；重跑安装恢复同一身份，不承诺授权轮询在后台继续。

“程序已安装”“账号已授权”“执行服务已在线”分开显示。systemd 的 running 或安装程序的退出码不能代替隧道在线确认。

## 2. 设备页与发行包

### 设备页入口

“设备 → 添加设备”按“桌面客户端”与“独立运行”选择接入方式。Windows、macOS 和 Linux 桌面客户端共用前者；后者在安装步骤说明支持 Linux x64 和 ARM64，并显式选择目标架构，不按设备是否有图形界面分类。后续申请云电脑仍从同一添加入口进入，不混入本次安装步骤。

安装说明使用控制端当前账号和控制面，不经过当前选中的执行设备。界面显示目标系统、归属账号及下载方式；设备名称默认使用服务器主机名，CLI 可通过 --name 指定。安装命令核对所选 Linux 架构（x64 对应 x86_64，ARM64 对应 aarch64），不能使用 Mac 控制端的架构代替服务器架构。

提供两种方式：

- 复制命令：主进程从签名清单读取版本、地址和摘要，结合当前账号生成命令。命令先下载一个可执行文件并验证 SHA-256，再执行 setup，不将网络响应直接传给 shell。
- 下载安装文件：Desktop 流式下载并校验后保存，用户传到服务器，界面提供使用本地文件的安装命令。目标仅需访问业务服务端，不要求访问公共发行站。

没有 Desktop 时，可以使用管理员提供的同一文件及可信校验信息。公开下载说明页尚未交付；不能将计划中的页面当作现有入口。授权确认可以使用任意有浏览器的机器。

命令只含 server URL、预期 server_id／user_id、设备名称、版本与包摘要。OAuth token、device_code、私钥和代理密码不进入命令或下载地址。宿主按 POSIX shell 规则引用参数，不拼接未转义的名称或地址。发行下载不携带业务 OAuth。

服务器的复制和安装进度由安装终端显示；设备页刷新设备目录，不模拟另一机器的安装百分比。缺少真实发行地址、目标产物或设备授权能力时，解释原因并禁用安装入口。

### 包内容与发布

首批产物是一个名为 `monkeyai-runtime` 的 Linux 可执行文件。`bundled` 构建通过 go:embed 内嵌压缩的 OMA、配对清单和许可。setup 将 OMA 原子释放到管理员拥有的版本目录，核对长度及摘要，再由运行账号执行。用户不单独下载引擎或配置其路径；内部仍采用 OMA 子进程及 stdio 协议。

包内不含 Electron、Node、编译器、用户数据、测试二进制或设备密钥。用户任务需要的 Git、Python 等工具由实际工作负载决定，不把“runtime 安装完成”解释成已安装全部开发环境。

复用 `scripts/runtime-go.mjs`、`scripts/engine.mjs` 和许可收集流程，新增 runtime 组包与发布入口。runtime 与引擎必须匹配，不能取开发缓存里碰巧存在的二进制。最低系统与 CPU 要求写入清单，并由目标机执行验证；不套用 Desktop 中 Office 等组件的系统下限。

发行目录沿用 Desktop 的固定平台／架构目录和带版本文件名，在受信任的更新根下单独放入 runtime/：

```text
<release-base>/runtime/
  linux/x64/latest.json
  linux/x64/monkeyai-runtime-<version>-linux-x64
  linux/x64/LICENSES-<version>.txt
  linux/arm64/latest.json
  linux/arm64/monkeyai-runtime-<version>-linux-arm64
  linux/arm64/LICENSES-<version>.txt
```

发行清单记录 schema、产品版本、runtime／引擎提交、发布时间、到期时间、目标、相对路径、长度和 SHA-256。频道文件是单个签名信封：keyId 固定为 runtime-v1，另含 base64 payload 和 Ed25519 signature，签名覆盖 payload 的原始字节。发行使用一对密钥，公钥随 Desktop 与独立安装包内嵌；设备私钥不参与发行签名。当前安装器保守拒绝降级，不声明未验证的存储回退范围。

产物 path 以 `<release-base>/runtime/` 为基址。Desktop 默认使用带版本号的保存名称。用户另存为其他名称时，宿主完成下载校验后按实际名称生成离线命令；界面只使用该下载回执。命令从标准输入计算文件摘要，文件名中的空格、引号和换行不会改变校验格式。正式 Desktop 打包缺少下载根或公钥时立即失败；正式 runtime 组包缺少下载根或签名私钥时立即失败，显式开发模式除外。

`package:runtime` 构建正式文件和签名清单；`publish:runtime` 复用 WebDAV 上传，先写不可覆盖的版本文件，再从用户下载 URL 读取并验证摘要，最后推广频道。公开地址不可用或字节不一致时，不更新频道。同一个 JSON 信封避免正文与签名分属两个版本。

首次执行的信任起点是 Desktop 已核验清单中的摘要或管理员提供的可信离线文件。安装器随后核对内嵌清单及平台。构建只把公开下载配置和单个公钥交给 Desktop 与 runtime；正式包从发行签名密钥导出该公钥。签名私钥和上传凭据不进入构建子进程或二进制。开发构建标记 development，且不生成可发布的签名频道。

## 3. 安装流程：先授权，再启动服务

### 3.1 安装文件与账号

1. 核验完整包、管理员权限、Linux amd64/arm64 和账号查询工具。发现不支持的目标时，在修改系统前退出。
2. 获取安装锁，读取已有安装记录。相同安装转为恢复或升级，不同归属不能静默覆盖。
3. 首次安装检测 systemd，记录 systemd 或 manual；已有记录沿用原模式。选择已有 Linux 运行账号，准备程序、状态目录和环境；仅 systemd 模式准备 unit，此时不启动进程。
4. 将自身及内嵌资源放入独立版本目录，核对摘要并拒绝同名不同内容，不接受目录或程序符号链接。
5. 用最终运行账号核对程序、工作目录与网络环境。由该账号在自己的状态目录中创建身份和凭据。

程序目录和安装记录由管理员写入。选用 root 时，任务也具有这些文件的写权限。安装记录保存版本、serviceMode、用户名称、UID/GID、主目录、登录 shell 与绑定目标。安装器不创建或删除 Linux 用户。已有服务不属于本安装时报告冲突；manual 不覆盖或绕过冲突的系统服务文件。

首次经 sudo 安装时，默认读取 SUDO_USER 和 SUDO_UID，并核对系统用户记录。直接以 root 安装时，任务默认用 root 运行。两种入口均可用 `--run-as <Linux 用户名>` 显式选择已有账号。显式空账号会报错。存在 sudo 标记时，自动选择需要完整的发起者名称和 UID。后续安装沿用记录中的用户，不随管理员登录账号切换。当前按全新安装开发，不提供旧专用账号的数据迁移。

发现 Desktop 数据时不自动导入。已有手动 CLI 的状态根也必须显式选择并验证归属、权限与锁，不能猜测“最近使用的账号”。本批用户安装默认创建全新的执行环境。

### 3.2 以最终运行账号授权

安装器切换 UID/GID 和附加组后，以该用户的登录 shell 执行设备码登录。显式传入状态根与所选服务器。用户须有可执行的登录 shell；不接受 nologin 或 false。profile 的欢迎文本不作为 CLI 事件解析，前导输出有大小上限。

1. 读取或生成同一安装的 machine_id、数据密钥与执行密钥。
2. 核对服务器发现结果，申请设备码，向安装终端返回验证地址、短码及到期时间。
3. 用户在自己的浏览器核对设备、账号和权限后确认。
4. login 按既有 interval／slow_down 规则轮询，核验用户与设备归属，保存凭据、账号映射和开启意图。
5. 收到 done 且 login 正常退出，确认安装根锁已释放。systemd 模式继续启动服务；manual 模式返回已安装、已授权及下一条 run 命令。

安装器只展示公开授权信息，不接收长期 token 或私钥。Desktop 生成的命令固定预期 server_id／user_id。login 已增加 --server-id，在申请设备码前核对控制面身份。手动安装未指定这些值时，由首次发现和浏览器确认建立绑定，保存后固定归属。

已有匹配授权与完整账号映射时复用，不每次安装都重新登录。本机凭据存在仅表示可尝试启动；凭据是否仍有效由实际服务端请求确认。明确撤销或刷新凭据被拒绝时提示重新授权，网络超时按既有规则重试，不自动恢复被撤销的发布权限。

login、serve 和 logout 继续互斥，不能同时操作同一状态根。Linux 安装不需要先运行一个等待授权的服务，也不新增本机管理 socket 或远程安装协议。

### 3.3 systemd 启动与完成回执

授权保存后，安装器启用并启动 systemd unit。ExecStart 以选定用户的登录 shell 加载环境，再 exec 到 `serve --state-dir <状态根>`。login、logout 与服务共用参数生成逻辑；只读 status 不重复执行 profile。单文件版自动核验并选择同一版本目录的 OMA；普通 Desktop 与开发 CLI 仍支持显式 --engine-bin。

tcsh 及其 csh 软、硬链接别名使用带 `-` 前缀的 argv0 进入登录模式，避免不兼容的 `-l -c` 组合。执行文件与参数通过 argv 传入；固定脚本逐项引用参数，不将设备名等值拼入脚本。空参数显式保留。独立 BSD csh 不支持这种登录执行方式，安装器在写安装记录、创建状态目录和服务之前明确拒绝；不自动换用户或模拟加载 profile。其他 shell 保持原有 `-l -c` 调用与字面量引用。systemd 使用 [ExecStart 的 @ 前缀](https://www.freedesktop.org/software/systemd/man/latest/systemd.service.html#Command%20lines) 保留相同 argv0；shell exec 后仍由 systemd 直接监督 runtime。

启动前校验包内配对信息和程序可执行性。启动后以相同运行账号调用现有 status，核对机器身份、进程锁和新鲜状态快照。沿用 App 的现有发布时机，不为安装增加一套延迟发布状态机。

安装器最多等待 120 秒上线。超时显示“已安装，连接尚未完成”，服务继续按既有规则重连。网络不可达不能触发重装或重新授权。status 的 authorized 只表示匹配凭据存在；ready 只表示本机进程就绪。独立业务请求等待控制通道的设备证明回执完成校验和落盘；之后自动申请调用密钥、同步资源及上报设备。发现、证明和撤销不受该等待阻塞，进程退出会取消等待。

完成回执含 serverId、userId、machineId、设备名称、版本和状态。Desktop 用当前账号查询精确设备，匹配且在线后才允许打开。相同名称或最近上线时间不能作为匹配依据；没有回执时，用户仍可在刷新后的列表中明确选择。

安装页完成后返回设备列表，用户可直接选择已上线的设备。若通过安装终端的设备 ID 定位，在“添加设备 → 通过设备 ID 连接”单独填写；下载未配置也能使用此入口。界面按当前账号、可信目录的 serverId 和 machineId 匹配独立设备。用户点击打开后，离线设备最多等待一分钟上线，再经宿主申请访问并打开工作台。返回、取消、关闭或换账号结束查询；撤销与不兼容状态不请求访问。不按同名或最近上线猜测目标，未实现跨浏览器应用协议唤起。

```mermaid
sequenceDiagram
    participant D as Desktop 设备页
    participant I as Linux 安装器
    participant L as 运行账号下的 login
    participant S as 业务服务端
    participant O as systemd
    participant R as runtime serve
    D->>I: 用户复制命令或传输完整包
    I->>I: 安装程序、账号与未启动的 unit
    I->>L: 以服务 UID 启动设备码授权
    L->>S: 申请设备码
    L-->>I: 验证地址与短码
    Note over D,S: 用户在浏览器确认设备与账号
    L->>S: 轮询兑换执行授权
    L-->>I: 保存授权，返回 done 并退出
    I->>O: enable / start
    O->>R: 同一服务 UID 启动 serve
    R->>S: standalone 证明与隧道发布
    I->>I: 以运行账号查询 status
    D->>S: 刷新目录并核对目标上线
```

### 3.4 无 systemd 时的前台运行

manual 使用同一完整包，释放同一版本的 OMA 和许可，并按同一设备码流程保存授权。setup 不调用 systemctl、不生成后台进程，也不等待尚未启动的隧道。安装成功回执区分 `installed=true`、`authorized=true` 与 `online=false`，显示设备 ID 及：

```sh
sudo /usr/local/bin/monkeyai-runtime run
```

回执使用固定命令入口的绝对路径，不依赖 PATH 或下载目录。经 sudo 安装时，命令带 sudo 前缀；直接以 root 安装时返回 `/usr/local/bin/monkeyai-runtime run`，不要求额外安装 sudo。两种入口均使用记录中的运行账号。

run 读取已有安装的运行账号、活动版本、状态根和环境配置。入口使用记录中的运行账号及其附加组，加载其登录 shell，然后启动原有 `serve`；不使用当前调用者的 HOME 替换运行账号。无需再次填写 server、state-dir 或 engine-bin，也不重新授权。

run 持续占用当前终端并输出 runtime 的 stdout/stderr。Ctrl+C 或 SIGTERM 触发原有有界收尾；不 fork 守护进程、不新增日志轮转。另开终端执行 `sudo monkeyai-runtime status` 查询；仍以实际远程状态判断上线，启动命令被接受不等于 online。

外部监督器可托管同一个前台入口。操作者负责启动、重启、日志保存及开机策略。run 与安装维护沿用同一锁；已有进程占用时拒绝重复启动。升级或卸载前，先停止外部监督器的自动拉起并等待原进程退出，再执行维护命令。manual 安装的升级不会自行启动进程。

## 4. Linux 服务、目录与日志

| 对象 | 默认位置或约定 |
| --- | --- |
| 程序版本目录 | `/opt/monkeyai-runtime/versions/<version>-<程序摘要前12位>`，管理员可写 |
| 安装记录 | `/etc/monkeyai-runtime/install.json`，不含账号授权 |
| 运行维护锁 | `/var/lib/monkeyai-runtime.maintenance.lock`，空文件，运行账号可访问，父目录由管理员拥有 |
| 状态根 | `/var/lib/monkeyai-runtime`，运行账号私有 |
| 用户主目录与缓存 | 使用运行用户的真实 HOME；缓存遵循用户的 XDG 配置或工具默认值 |
| 运行账号 | 首次默认使用 sudo 发起者或直接登录的 root，支持 `--run-as` 指定已有用户，保留附加组 |
| systemd unit | 仅 systemd 模式写 `/etc/systemd/system/monkeyai-runtime.service`，0644，不含凭据 |
| 运行环境 | `/etc/monkeyai-runtime/environment.json`；安装器生成私有的 service.env |
| 命令入口 | `/usr/local/bin/monkeyai-runtime`，指向已安装版本 |
| 日志 | systemd 模式进入 journald；manual 输出到运行终端，由外部监督器选择是否保存 |

状态根复用 `installation.key`、`accounts.json`、`auth/`、`data/` 和运行状态快照布局。状态目录 0700、秘密文件 0600，由最终运行账号创建。重装核对原账号归属，不修改用户主目录的权限。受限文件信任运行账号与系统管理员，不承诺对同账号执行的代码隐藏密钥。

两种模式下，任务都拥有所选用户的文件权限与附加组，使用真实 HOME、USER、LOGNAME 和 SHELL。用户级 Git、SSH 配置和工具安装目录因此可访问。启动先加载登录 shell 的 profile；OMA 保留已有的环境补全与工具凭据过滤规则。

登录 shell 不等于交互终端：`.bashrc` 中仅交互分支的变量不保证加载，SSH 临时 export 和 SSH_AUTH_SOCK 不会自动持久化。长期使用的工具路径、代理、证书和变量应放入该用户的登录配置，或私有的 environment.json。该文件允许合法环境变量名，身份字段及 MONKEYAI_/OHMYAGENT_ 前缀由程序保留；值不经 shell 拼接执行。systemd 的 EnvironmentFile 使用绝对路径原文，不加 shell 引号；ExecStart 参数单独转义。environment.json 作为登录 shell 的初始环境，profile 可以继续修改。修改用户 profile 后重启执行进程；systemd 修改 environment.json 后停止服务并重跑 setup 生成 service.env，manual 在下一次 run 时重新读取配置。

unit 使用 Type=simple，User 为选定用户，Group 为其主组，systemd 补齐系统用户库中的附加组。WorkingDirectory 为用户主目录；ExecStart 使用绝对 shell 路径，exec 后主 PID 即 runtime。异常退出采用 Restart=on-failure、RestartSec 和启动频率限制。systemd 接受启动不表示业务已经就绪，仍须核验 runtime 状态。依据 [systemd.service](https://www.freedesktop.org/software/systemd/man/latest/systemd.service.html) 与 [systemd.exec 的用户及环境约定](https://www.freedesktop.org/software/systemd/man/251/systemd.exec.html)。

停止使用 KillMode=mixed：先通知主进程收尾，到期清理服务 cgroup。runtime 保留 9 秒总退出预算，TimeoutStopSec 设为 15 秒。正常停止及主进程崩溃后的引擎、PTY 和后台进程回收必须原生验证。网络断线不进入服务停止流程。依据 [systemd.kill](https://www.freedesktop.org/software/systemd/man/latest/systemd.kill.html)。

HTTP 服务端使用 HTTP/WS，HTTPS 服务端使用 HTTPS/WSS，不额外限制业务地址协议。网络检查使用最终运行账号的代理和证书配置；SSH 会话的环境变量不会自动成为 systemd 配置。凭据型代理使用受限配置，不进入复制命令或公开安装记录。

日志复用现有 runtime 输出，不另建日志守护进程或文件轮转模块。systemd 模式由 journald 保存与轮转，使用 systemctl 查询／启停服务、journalctl 查询日志。manual 由运行终端或外部监督器接收输出。安装终端显示授权短码，运行日志不记录 device_code、OAuth、私钥或完整请求体。

## 5. 安装入口、锁与中断恢复

以下是内嵌 OMA 的 Linux 构建入口；manual 与 run 为本轮扩展，验证进度见联调记录。普通 Desktop runtime 没有内嵌资源，不能用作安装器：

| 入口 | 作用 |
| --- | --- |
| `setup --server <url> [--run-as <Linux 用户名>] [--server-id <uuid>] [--user <uuid>] [--name <名称>]` | 核验、安装及授权；systemd 模式继续启动并等待上线，manual 返回前台启动命令 |
| `sudo monkeyai-runtime run` | manual 安装按记录用户和环境前台执行原 serve，不提供后台或开机启动 |
| 重跑同一 setup | 恢复安装或重新授权；运行中更换包仍拒绝，日常升级使用 upgrade |
| `sudo monkeyai-runtime upgrade` | 从内嵌信任源检查签名频道、下载并升级；manual 须先停机，沿用安装目标 |
| `sudo ./monkeyai-runtime-<version>-linux-x64 upgrade` | 使用新文件内嵌的完整包升级，不要求重复填写服务器；停启规则按记录模式执行 |
| `setup --install-only` | 全新离线预装；记录模式并安装文件，systemd 模式另写未启用的 unit，不生成身份或授权 |
| `setup --server <url> --reauthorize` | 服务停止后重新取得同一设备与账号的执行授权 |
| `uninstall [--purge --yes]` | systemd 自动停止受管服务；manual 须先停止外部托管，运行中返回 busy；默认保留身份与数据 |
| `bundle-info` / `licenses` | 查看构建来源与完整随附许可，不启动业务 |
| `sudo monkeyai-runtime status` | 自动定位本机安装，以运行账号只读查询当前状态 |

普通用户不需要填写 engine-bin 或 state-dir。默认路径由安装器确定，本轮不增加用户目录安装。systemd 运维继续使用 systemctl/journalctl；manual 使用前台 run 和外部监督器。两者复用 status/login/logout，不另建远程安装协议或日志守护服务。

setup 将现有 JSON 事件转成可读阶段和恢复指引；结构化输出保留 installed、authorized、online、serviceMode、目标与原因。退出码 0 表示本次要求的操作已完成，1 为失败，2 为参数错误，3 为已安装但仍待授权或联网，4 为安装冲突或运行锁占用。install-only 的成功只代表 installed。manual 授权安装完成后正常退出，online=false 表示尚未运行，不视为联网超时。

安装记录与入口的校验失败时，输出失败文件和条件。`--json` 保留 `reason=installation_target_conflict`，另带 `path` 和 `details`。诊断区分账号字段缺失、记录格式、文件权限、服务归属和软链接目标；不打印配置内容。上述检查在升级停机前完成。旧包仅返回通用错误时，应核对 install.json、命令入口及文件归属，不能据此断定账号冲突或要求删除状态目录。

install.lock 串行化管理员的安装、恢复、升级和卸载；manual 的 run 在子进程整个生命周期持有它，避免启动检查与维护之间的空窗。Unix 的 login/serve/logout 在创建状态根前取得目录外的运行维护锁，整个命令期间持有；已有安装根锁和执行数据锁继续校验运行进程。升级在停服后、卸载在 logout 后取得同一运行维护锁，再切换文件或删除数据。锁被并发命令取得时返回 busy，不能继续删除。status 仍是只读查询，不因运行锁被占而拒绝查询。

运行维护锁不随状态根删除，阻止 purge 期间重新创建安装。系统安装由管理员创建该锁并设置运行账号的 0600 权限；手动 Unix CLI 使用 `<state-dir>.maintenance.lock`。Windows 手动 CLI 沿用安装根锁，当前没有系统服务卸载入口。不能删除锁文件或按其中 PID 直接杀进程。

| 中断或失败 | 恢复行为 |
| --- | --- |
| 下载、摘要或平台校验失败 | 不执行安装、不修改原版本 |
| 磁盘、账号或 unit 配置失败 | 显示具体阶段，清理本次暂存，保留原身份与数据 |
| 用户拒绝、取消或设备码过期 | 保留文件和身份，服务尚未启动；显式重试取得新码 |
| 授权完成前断开 SSH | 前台流程可能中止；不承诺继续轮询，重跑复用原身份 |
| 凭据保存期间中止 | 只复用归属可核验且映射完整的授权；提交不完整时重新授权，不扫描最近目录猜账号 |
| 授权保存后、执行进程启动前中止 | 重跑复用原授权与映射；systemd 启动服务，manual 再次显示 run 命令 |
| systemd 服务启动后安装终端退出 | 服务继续运行；重跑查询已有服务和目标，不再次登录 |
| manual 安装后或前台运行时终端退出 | 不保证后台继续运行；身份和会话保留，由操作者或外部监督器重新启动 |
| 已授权但中转不可达 | 保留授权并重连，显示连接未完成 |
| 同目录请求另一个 server/user | 报告归属冲突，不切换当前设备的账号绑定 |
| 密钥或身份文件损坏 | 停止接入并保留文件，不生成另一设备掩盖错误 |
| 同时运行多个安装器 | 只有一个修改安装，其余返回 busy |

安装记录不保存 device_code。首次授权中断不保证可以重用原短码；恢复只保证已有身份和已完成的保存不会被重建或误归属。

## 6. 重新授权、升级和卸载

### 重新授权

首版要求管理员明确停止执行进程，再以同一运行账号和状态根执行 login，保存成功后重新启动。manual 还须停止外部监督器的自动拉起。重新授权的 setup 遇到运行中的进程不会自动停止它。停止会影响整个执行端的任务和终端，应在操作前说明；这不改变“停止当前轮次”与后台任务独立停止的产品语义。

正常续期继续由运行中的 runtime 完成。网络波动、控制面升级和普通重连不能变成“请重新登录”；只有授权确实不可用时才走上述维护流程。

### 升级

systemd 模式执行 upgrade 即授权本次维护重启，无需另行输入 systemctl 或 server。安装器在真正停机前提示正在运行的任务和终端会中断，不声称当前没有任务。manual 模式须先停止 run 或外部监督器；安装器不杀手动进程，运行中返回 busy，维护完成后保持停止。

已安装的入口检查并下载正式频道：

```sh
sudo monkeyai-runtime upgrade
```

当前测试阶段可以直接运行传到服务器的新安装文件：

```sh
sudo ./monkeyai-runtime-26.1029.2-linux-x64 upgrade
```

运行 `/opt/monkeyai-runtime` 版本目录内的活动入口时，命令检查更新索引；运行目录外的新安装文件时，命令使用该文件内嵌的版本。待恢复版本优先于联网检查。自动下载要求安装包内嵌下载根及可信公钥，且该根已发布 `linux/<arch>/latest.json`（按运行架构选择）；未配置或未发布时使用新安装文件升级。

systemd 升级按以下顺序执行：

1. 读取已有服务器、运行用户和版本记录，拒绝降级和安装归属冲突。
2. 联网路径校验信封签名、时间、固定产物路径、长度、SHA-256 与 ELF，再在管理员私有目录暂存；核对新程序的 bundle-info 与签名版本、源码修订一致。下载使用升级进程的网络环境，不发送业务 OAuth。
3. 在旧服务仍运行时准备完整 runtime 和 OMA。相同包直接返回，无需重启；校验或准备失败不停止旧服务。
4. 保存待切换版本与重启意图。核对 systemd MainPID 与实际运行快照一致后停止服务；手动 serve 或授权命令占锁时返回 busy。
5. 取得运行维护锁，确认运行进程退出，更新 unit 和命令入口，再重新加载 systemd。重载成功后才更新活动版本并清除 pending。
6. 释放运行维护锁，自动启动原先运行的服务，核对新进程再等待上线；原先停止的服务保持停止，不改 enable/disable 状态。

manual 复用相同的包校验、版本目录和待切换记录。维护准入确认没有运行进程；切换期间持有运行维护锁，不调用 systemctl、不设置自动重启意图。更新活动版本与入口后仍保持停止，用户或外部监督器随后重新执行 run。原安装记录的 serviceMode 不随本次环境变化。

账号、设备身份、会话和工作区保留，upgrade 不重新登录。授权或网络故障按实际状态返回，不把安装成功当作业务在线。开发包版本号可能相同，但按完整摘要区分安装目录。

安装记录的 pending 与 restartAfterUpgrade 分别记录未完成切换与 systemd 重启意图。systemd 服务原本停止时，重载失败也保留 pending，重试不能直接报告已是最新版本；setup 同样在重载成功后提交活动版本。manual 在入口切换成功后提交，不增加重载或重启步骤。停止、切换或启动失败后重跑同一条命令继续；若 systemd 新进程已正常运行，只清除迟到的重启标记。旧版本文件保留，新进程可能已写入数据后不自动降级。

中断后可换用更新的安装包，也可使用同版本但不同摘要的测试包。安装器先校验完整新包，再在维护锁内将旧 pending 对应的命令入口归一到已确认版本；首次安装没有已确认版本时移除该入口。入口改动持久化后才替换 pending，再切换新包；systemd 模式随后重载。此过程不启动旧程序、不重复授权；任一中断点的入口都仍可由安装记录解释。

这仍是用户主动发起的升级，不是后台静默更新或无损热更新。自动排空任务、自动回退和存储版本迁移另行设计。最早专用账号测试版的安装记录不兼容当前格式，按全新安装处理，不增加旧数据迁移。

### 卸载

保留会话与身份：执行 `sudo monkeyai-runtime uninstall`。彻底删除本地数据：改为执行 `sudo monkeyai-runtime uninstall --purge --yes`。systemd 模式自动停止受管服务，运行中的任务和终端会中断。manual 模式须先停止 run 和外部监督器的自动拉起；运行中返回 busy，不撤销授权、不删除文件。

1. 核验安装记录、入口和运行账号。服务运行时，确认 systemd 主 PID 与本安装快照一致，再停止服务；手动进程占锁或归属不一致时拒绝操作。
2. 以运行账号调用 logout，尝试撤销执行授权及网关密钥，再取得运行维护锁，覆盖所有删除步骤。维护程序先放入账号可访问的版本目录，不依赖下载目录权限。
3. systemd 模式先禁用已有 unit，已删除则跳过；manual 不调用 systemctl。移除本安装的 unit、命令入口与程序，保留恢复所需的安装记录，不删除外部监督器的配置。
4. 默认保留身份、数据密钥、会话和工作区，同时保留运行账号及其 UID/GID；重装继续使用原身份并重新授权。
5. purge 必须同时传入 --yes。删除本安装的状态目录、环境配置和安装记录，不删除用户主目录、外部工作区或系统账号。后续安装创建全新设备，可重新选择运行账号。

首次安装授权失败、只有 pending 或尚未生成版本记录时，也可按已保存的账号归属卸载。普通卸载后，可用下载的安装文件继续执行 `uninstall --purge --yes` 清理保留的数据。

配置目录仅保留 install.lock，状态根旁的运行维护锁也保留。两个锁不包含身份或授权，不删除可避免并发命令锁住不同 inode。停止失败时不撤销授权或删除程序；后续失败保留安装记录，可用下载的安装文件重试。

当前 logout 对远端撤销只报告 attempted，不能宣称服务端已经确认。断网卸载可完成本机清理，但须说明远端撤销未确认，提示在控制端撤销设备访问。本机删除与远端撤销分别展示。

## 7. 服务端与后续范围

自有服务器接入复用发现、设备码申请／确认／兑换、me、撤销、设备目录和发布隧道。安装状态来自本机安装记录及既有 status；systemd 模式额外核验系统服务。manual 与 systemd 不改变服务端协议，无需新增安装配对 REST 接口或第二种 runtime 身份。

服务端团队仍须联合验证 monkeyai-runtime 的授权、本设备资料及会话上报、模型／资源读取、本网关密钥、standalone 发布与撤销。会话上报的 runtime 类型尚需服务端补齐枚举、数据库约束与统计，见[补齐清单](REMOTE-RUNTIME-BACKEND.md#101-独立运行会话上报补齐2026-10-22)。当前独立 CLI 只申请 device:bind、device:publish、session:report；所需接口须验证本设备归属，不靠扩大为所有设备的管理权限规避 403。

后续工作分别验收：

- Desktop 后台运行与原地接管：保留已有机器身份、密钥、会话及工作区，另行设计 macOS／Windows 的服务监督与本机身份协作。
- 云电脑：服务端负责资源申请、归属、计费、启停和释放；镜像可预装同一 Linux 包，但不含预生成设备密钥或 token，每个实例首次初始化独立身份。
- 其他服务器系统与部署方式：需要时补对应安装包、运行权限和生命周期测试，不因核心 CLI 可以编译就承诺完整部署支持。

移除设备访问不等于释放云资源。以上扩展都复用同一设备键与执行协议，不阻塞本批 Linux Server 的用户安装。

## 8. 实施位置和验收

| 位置 | 既有基础 | 本批实现 |
| --- | --- | --- |
| `internal/identity` 与 `internal/installation` | 设备码、独立凭据、安装身份及账号映射 | 复用现有流程，补预期控制面核验与安装恢复验证 |
| `cmd/monkeyai-runtime` | login、serve、status、logout 及有界收尾 | Linux setup/run/uninstall、以运行账号调用既有流程、按模式反馈 |
| `internal/bundledengine` / `internal/deployment` | 复用文件锁和持久写入 | 内嵌资源校验、版本目录、安装记录、账号权限、固定模式及 systemd unit |
| `internal/app` 与 `internal/remote` | standalone 发布、执行与状态 | 保持现有业务协议与启动路径，参加真实服务与进程回收验收 |
| Desktop／host-bridge／Web 设备页 | 设备目录、切换与管理 | Linux 向导、发行核验、固定版本下载／命令和账号隔离；上线后由用户刷新并选择设备 |
| `scripts` 与发行 workflow | runtime／引擎构建与许可来源 | 完整 Linux 包、签名清单、上传和干净 VM 安装测试 |

实施顺序：先交付可在服务器独立完成安装的真实包与 setup，再把同一流程接入设备页，最后通过真实服务端和系统重启验收后开放下载入口。安装器不要求修改引擎，也不实现 MonkeyCode 的云资源服务。

| 验收 | 通过标准 |
| --- | --- |
| 干净服务器 | 无 Desktop、Go、Node；完整包安装后可从 Mac／Win Desktop 创建会话并执行任务 |
| 运行账号 | login 和 serve 使用同一记录 UID，覆盖 root 和普通用户；身份权限正确，默认工作区可写；终端按目标与中转协商能力验收 |
| 授权与恢复 | 拒绝、过期、SSH 中断、保存失败均可重跑；身份不变，不错误选择账号 |
| systemd 常驻 | 安装后断开 SSH 或退出控制端，任务继续；服务器重启后无需登录即可上线 |
| manual 前台运行 | 无 systemd 时完成安装和授权；run 使用记录用户与环境，信号可收尾；不宣称后台或开机常驻 |
| 模式与维护边界 | 已记录模式不自动改变；manual 运行时升级、卸载拒绝，停止后维护不自行启动；外部配置不被删除 |
| 进程回收 | 停止或崩溃后无遗留引擎、PTY 或后台进程；仅断网不停止任务 |
| 重装与升级 | 重复安装不新增设备；按模式维护并保留身份与授权；验证 systemd 同包不重启、坏包不停止及两种模式的中断恢复 |
| 卸载重装 | 默认保留数据及账号归属；重装沿用原设备，purge 不越过本安装范围 |
| 真实服务 | 完成设备授权、资源／模型、发布、刷新与撤销联合验收；测试中转通过不能代替 |
| 发行入口 | 真实包、清单、签名、许可和下载地址齐全；不展示不存在的安装命令 |

2026-10-21 已通过隔离 systemd 的安装、非 root 执行、真实引擎轮次、服务重启、卸载重装保留身份及崩溃自动重启。2026-10-22 改为选定的日常用户；验证结果见 [联调记录](REMOTE-RUNTIME-TESTING.md)。预装不生成设备身份，安装器不再创建系统账号。容器重启后服务自动启动，身份及凭据保留；此时测试后端已退出，不将它记作真实后端重新上线。单元与组件回归覆盖摘要失败、未发布入口、命令参数引用和账号切换。用户已反馈旧测试包在 115 上完成真实授权、上线和任务执行；新账号模式、刷新撤销、Ubuntu 22.04 与整机重启仍需真实部署验收，正式下载尚未发布。构建与配置见 [BUILDING.md](BUILDING.md)，开发 CLI 见 [STANDALONE-RUNTIME.md](STANDALONE-RUNTIME.md)。
