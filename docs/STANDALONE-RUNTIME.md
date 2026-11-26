# 独立 runtime 开发与手动联调

状态：2026-10-20 已接通源码中的设备码登录、安装状态根、前台运行、状态查询与退出。运行机器不需要 Electron。真实子进程、测试中转与匹配引擎已验证登录、发布、会话创建、消息执行、持久回复及重启；模型 HTTP 使用替身。

Linux x64 和 ARM64 均支持内嵌 OMA 与整图设计组件的单文件、setup/uninstall 和 systemd 安装。2026-10-24 本轮扩展无 systemd 时的 manual 安装及前台 run，契约见 [RUNTIME-INSTALLATION-PLAN.md](RUNTIME-INSTALLATION-PLAN.md)，新增测试结果以联调记录为准。正式签名频道尚未发布。首次安装时，root 可直接执行 `./monkeyai-runtime-<version>-linux-x64 setup --server <地址>`，任务以 root 运行。普通用户在同一命令前加 `sudo`，任务使用该用户的权限。本文保留跨平台开发 CLI，不代表各平台都提供了系统安装器。

卸载执行 `sudo monkeyai-runtime uninstall`，保留身份和会话。systemd 模式自动停服；manual 模式须先停止前台进程及外部监督器，运行中返回 busy。需要彻底删除本地授权、会话和安装配置时，执行 `sudo monkeyai-runtime uninstall --purge --yes`；用户主目录与外部工作区保留。进程上线后，可在 Desktop 添加设备弹窗粘贴安装终端返回的设备 ID，直接定位并打开。

2026-10-22 用户反馈测试包已在 115 完成真实设备授权、上线与模型任务；刷新、撤销及本次运行账号调整仍需联合验收。Linux 安装及主动升级已实现：新文件执行 `sudo ./monkeyai-runtime-<version>-linux-x64 upgrade`；systemd 自动停启，manual 先停止再升级且升级后不自启动。正式频道发布后，已安装入口的 `sudo monkeyai-runtime upgrade` 可自动下载并升级。后台静默更新和 Desktop 原地接管尚未实现。当前流程创建全新安装，不能直接指向已有 Desktop 的数据目录。

面向用户的接入入口定为“设备 → 添加设备”：选择接入自己的电脑或服务器，在向导中取得安装程序、完成授权并等待上线。申请云电脑也从这个入口发起，由服务端准备执行环境，客户端接入见 [云电脑接入](CLOUD-COMPUTERS.md)。已有设备改为独立后台运行则放在该设备的详情或操作菜单，保留旧身份与会话。

设备页已提供添加入口。只有下载配置、发行签名、目标文件与服务端能力均通过校验，界面才生成安装命令；没有正式发布时明确显示原因。本文以下步骤用于开发和手动联调。

在「设置 → 设备 → 其他设备」中，点击独立 Linux 设备名旁的「有新版」可查看升级说明并复制 `sudo monkeyai-runtime upgrade`。在目标设备的终端执行命令。普通账号直接运行会得到管理员权限提示；`--json` 的原因码为 `installation_requires_root`。已登录 root 可省略 `sudo`。systemd 安装会恢复原先运行的服务。手动安装需先停止监督器和前台进程，完成后按终端提示重新启动。设备重新上线后刷新列表。

标签将设备上次上报的版本与当前桌面端下载源中、对应架构的签名发行版本比较。离线设备使用目录保留的版本。升级命令查询设备自己的下载源。若该源未配置或没有所需版本，可向管理员获取匹配架构的新版安装包，再在目标设备执行该文件的 `upgrade` 子命令。云电脑身份尚未确认、设备正在更新、版本缺失或发行核验失败时，隐藏标签。

## 0. 生成 Linux 安装测试程序

```sh
pnpm package:runtime --development --arch arm64
```

产物位于 `dist/runtime/linux/arm64/monkeyai-runtime-<version>-linux-arm64`，已经包含 OMA、Node 和整图设计组件。将它传到 Linux ARM64 服务器，按实际文件名执行 `sudo ./monkeyai-runtime-<version>-linux-arm64 setup --server <服务端地址>`，按设备码提示在浏览器确认。x64 使用 `--arch x64`（默认值），产物进入独立的 `linux/x64/` 目录。管理员可用 `sudo monkeyai-runtime status` 查询。下文的 `./monkeyai-runtime` 表示本地重命名后的安装文件或源码构建入口；系统安装后的命令名仍是 `monkeyai-runtime`。开发产物不能进入正式频道；正式发布配置见 [BUILDING.md](BUILDING.md#独立-runtime-单文件发行)。

若默认目录已有同架构签名索引，开发构建须另选输出目录。构建与验收参数见 [BUILDING.md](BUILDING.md#独立-runtime-单文件发行)。

`pnpm test:runtime-install --arch arm64` 分别在隔离 systemd 容器和普通无 systemd 容器中验证安装、执行和维护；manual 额外核验前台 run，控制面及模型使用替身。它不会安装到开发者的宿主机。

### 0.1 有无 systemd 的区别

首次 setup 检测环境，并把 `serviceMode` 保存为 `systemd` 或 `manual`。两种模式都使用 `/opt/monkeyai-runtime`、`/etc/monkeyai-runtime`、`/var/lib/monkeyai-runtime` 和 `/usr/local/bin/monkeyai-runtime`，需要管理员权限；日常用户通过 sudo 调用，root 可直接调用。manual 不表示用户目录安装。两种模式均使用安装记录中的 Linux 账号执行任务。

已有安装继续使用记录的模式。systemd 暂时不可用时报告错误，不自动转为 manual；manual 环境后来出现 systemd，也不自动登记服务。

systemd 模式在授权后启用并启动服务。manual 只安装、释放 OMA 和保存授权；完成回执为已安装、已授权、未在线，并提示：

```sh
sudo /usr/local/bin/monkeyai-runtime run
```

安装回执使用固定入口的绝对路径。sudo 发起者得到带 sudo 的命令；root 直接安装时得到 `/usr/local/bin/monkeyai-runtime run`，不要求系统额外安装 sudo，也不依赖 root 的 PATH。

run 读取安装记录和环境配置，以记录的 UID/GID、附加组、HOME 和登录 shell 启动原有 serve。它持续在前台输出日志，不再要求填写引擎路径、状态根或服务器。安装尚未授权时须先完成 setup；run 不发起登录。

Ctrl+C 或 SIGTERM 结束前台运行并收尾。manual 不提供断开 SSH 后存活、崩溃自动重启或开机启动保证；有这些需求时，由外部监督器托管同一个入口和日志。控制端 Desktop 退出不会主动停止执行进程。

维护 manual 安装前，先停止外部监督器的自动拉起，并等待 run 退出，再执行 upgrade 或 uninstall。运行中维护返回 busy，不自动杀进程。升级完成保持停止，随后由操作者或监督器重新执行 run。安装器不删除外部监督器的配置。

## 1. 准备程序

构建使用本仓锁定的 Go 工具链和 OhMyAgent 子模块。详情见 [BUILDING.md](BUILDING.md)。

在仓库根目录构建当前平台：

```sh
node scripts/engine.mjs
node scripts/runtime-go.mjs
```

Linux x64 可使用：

```sh
node scripts/engine.mjs --os linux --arch x64
node scripts/runtime-go.mjs --os linux --arch x64
```

结果位于 `apps/desktop/resources/bin/<os>-<arch>/`。例如 Apple Silicon 为 `mac-arm64`，Linux x64 为 `linux-x64`。

这些开发产物需要同一构建基线的 `monkeyai-runtime` 与 `ohmyagent`，不作为内嵌引擎的单文件安装器。Windows 文件带 `.exe`，分发时保留随附许可。用户安装文件由第 0 节的组包入口生成。

Win7 不能使用普通 Windows 构建。兼容工具链与 WinPTY 随附资源仍按 [Win7 构建要求](BUILDING.md)准备；本批没有补充 Win7 真机验收。身份读取显式打开进程 token，避免使用最低要求 Windows 8 的 [GetCurrentProcessToken 伪句柄](https://learn.microsoft.com/en-us/windows/win32/api/processthreadsapi/nf-processthreadsapi-getcurrentprocesstoken)。

## 2. 登录

服务端须声明设备授权入口、device code grant、`device_grant` 和 `runtime_relay`。客户端 `monkeyai-runtime` 为兼容旧服务端请求 `device:bind` 和 `device:publish`，发现声明 `session:report` 时一并请求。登录回执核对服务器、机器、授权 ID 和账号。回执中的 `scope` 是可选记录，允许服务端返回固定能力集合。HTTP/HTTPS 跟随 `--server`。

以下命令在程序所在目录执行。115 地址仅用于现有联调环境：

```sh
./monkeyai-runtime login \
  --device-code \
  --state-dir "$HOME/.monkeyai-runtime" \
  --server http://115.159.57.250 \
  --name "我的执行服务器"
```

命令输出 JSON 事件行。收到 `authorize` 后，在任意有浏览器的机器打开 `verificationUri`，输入 `userCode` 并确认设备与账号。执行机器不用打开浏览器，也不用接收回环回调。`--no-browser` 保留兼容；设备码流程本身不自动打开浏览器。

收到 `done` 才表示授权和安装映射已保存。`--user <用户 UUID>` 可限定重新登录的账号。按 Ctrl+C 取消轮询；取得 token 后的取消或保存失败会尝试撤销新授权。

同一安装根可保存多个 server/user 的独立目录。成功登录选择当前账号；启动时只运行这个账号。安装中已有进程运行时，登录、再次启动和退出授权返回 `installation_busy`，须先停止该进程。

登录不会启动业务隧道。授权期间不会输出 token、兑换用的 device_code、数据密钥或执行私钥。

## 3. 启动

```sh
./monkeyai-runtime serve \
  --state-dir "$HOME/.monkeyai-runtime" \
  --engine-bin "$PWD/ohmyagent"
```

`serve` 前台运行，关闭 stdin 不退出。SIGINT/SIGTERM 触发既有有界收尾；执行任务仍受 runtime 进程生命周期约束。关闭控制端窗口或控制端断网不停止目标进程。

`ready` 只表示本机进程已启动。独立业务请求先等待设备私钥证明完成，再自动申请调用密钥与上报设备；无需通过重开客户端重试。收到 `remote` 事件且 `status.phase` 为 `online`，才表示控制与数据通道已上线。另一台 Desktop 使用同一服务端与账号，即可从设备列表访问该设备。

独立模式仍使用原有设备证明、双通道中转、ACP、文件和终端协议。握手声明 `deployment_mode=standalone`，发布能力要求 `device_grant`，不要求 `desktop_managed`。

Linux 单文件随包提供匹配架构的整图设计组件。serve 启动时在私有状态根准备本版组件，通过私有管道启动并监督设计进程。设计进程故障时普通会话仍可使用原有引擎。浏览器等其他能力由目标机器提供。终端是否可用还取决于目标平台及中转的 `terminal_ws` 声明。

首次 setup 默认使用 sudo 发起者，直接以 root 安装时默认使用 root。管理员可用 `--run-as <Linux 用户名>` 指定已有用户。重装沿用安装记录中的账号。login、systemd 服务与 manual 的 run 使用该用户的 HOME、登录 shell 与附加组；共用状态根并保持锁互斥。安装器不创建系统账号，不迁移旧专用账号的数据。系统安装用户直接使用第 0.1 节的入口；本节带显式路径的 serve 用于开发。macOS／Windows 的手动 CLI 不等于提供了原生系统服务，不能把现有 serve 直接登记为 Windows 服务。

## 4. 状态与退出

```sh
./monkeyai-runtime status --state-dir "$HOME/.monkeyai-runtime"
```

状态不发起新的授权，也不创建缺失安装。`authorized` 表示本机有匹配的专用凭据，不代表刚向服务端核验过授权。

运行状态来自操作系统锁和执行进程每秒更新的快照。锁已释放时返回 `running=false`，不把崩溃遗留的 `online` 快照当作在线。快照超过五秒时显示 `runtime_status_stale`，不返回旧远程在线状态。

先停止 `serve`，再退出授权：

```sh
./monkeyai-runtime logout --state-dir "$HOME/.monkeyai-runtime"
```

退出复用现有凭据撤销流程：尝试撤销网关密钥、refresh/access token，再删除本机凭据。`credentialsRemoved=true` 确认本机删除；`remoteRevocation=attempted` 不承诺断网时服务端已确认撤销。安装身份、执行密钥和会话数据保留。

重新登录继续使用同一机器标识和执行公钥。程序不会通过生成新设备来绕过授权错误。

## 5. 存储与权限

Unix 命令还持有状态根旁的 `<state-dir>.maintenance.lock`。手动 CLI 的状态根父目录须可写；Linux 系统安装器负责为 /var/lib 下的安装准备锁。系统卸载与运行命令共用该空锁；purge 保留锁文件，锁释放前不能重新创建状态根。Windows 手动 CLI 继续使用目录内的进程锁。

```text
<state-dir>/
  installation.key              # 受限密钥文件：机器标识、数据密钥、安装执行种子
  accounts.json                 # 当前账号与目录映射，不含秘密
  runtime.lock                  # 安装进程锁
  runtime-status.json           # 运行中的公开状态快照
  auth/<server_id>/<user_id>/
    credentials.enc.json        # monkeyai-runtime 专用授权
    credentials.lock
  data/<server_id>/<user_id>/
    device.enc.json             # 设备证明状态，执行种子与安装根一致
    runtime.lock                # 执行数据的进程锁
    ...                         # 原有会话、工作区、偏好及缓存布局
```

独立安装使用受限文件作为密钥来源。Unix 要求目录仅当前用户可访问，密钥文件为 0600。Windows 创建受保护 DACL，只允许当前用户和 SYSTEM，文件继承该权限。Windows 管理员与 Unix root 仍在系统信任边界内。Windows 权限实现参考 [文件安全与访问权限](https://learn.microsoft.com/en-us/windows/win32/fileio/file-security-and-access-rights)。

程序拒绝符号链接形式的安装根、宽权限密钥文件和损坏的身份。已有目录权限不安全时不会擅自修改整个目录。可选择新的专用子目录；不要把个人主目录或 Desktop profile 当作状态根。

`installation.key` 是秘密，普通配置只记录路径和公开身份。备份须一起保存安装密钥、账号映射、授权与执行数据。密钥丢失后不能解开旧数据；不要删除密钥来“重新初始化”。克隆整个状态根会克隆设备身份，不能同时作为两个独立设备运行。

## 6. 常见错误

| 原因码 | 含义与下一步 |
| --- | --- |
| `installation_not_initialized` | 状态根或密钥不存在；确认路径，首次使用先登录。 |
| `installation_permissions_required` | 文件所有者、Unix 权限或 Windows ACL 不满足私有访问要求。 |
| `installation_state_unavailable` | 身份损坏或目录不能安全读取；保留原目录，检查备份和磁盘。 |
| `installation_account_unavailable` | 没有当前账号，或凭据与当前 server/user/device 不符；确认路径后重新授权。 |
| `installation_busy` | 同一安装或执行数据已被进程占用；先停止它。 |
| `device_authorization_unsupported` | 服务端缺少设备授权声明或所需权限。 |
| `device_identity_mismatch` | 安装身份与已保存的设备证明不一致；不能自动生成另一把密钥。 |
| `remote_access_unsupported` | 当前发现不支持独立发布；检查 device_grant 和 runtime_relay。 |

日志沿用 runtime 的 stdout/stderr；systemd 交给 journald，manual 留在当前终端或交给外部监督器。密钥与 token 不通过命令行、普通环境变量或日志传递。有无 systemd 不改变服务端协议。正式服务端契约见 [REMOTE-RUNTIME-BACKEND.md](REMOTE-RUNTIME-BACKEND.md)，验收记录见 [REMOTE-RUNTIME-TESTING.md](REMOTE-RUNTIME-TESTING.md)。
