# Win7 兼容版验收

当前 Go SDK 固定为 Librazy `v1.27.3-1`。新 SDK 的 Win7 实机执行待完成；下述旧安装包记录保留作历史证据。

状态（2026-10-19）：用户确认 Win7 打开远程设备和发送消息正常，`operation_storage_unavailable` 反馈已关闭；完整双机流程、终端原生行为和退出/升级仍待验收。该轮源码已同步至 main `b73b2e0f`（26.1019.7）；Win7 改走标准更新流程，不再在客户端核对签名，见兼容方案第 4.27 节。

已有构建证据的 `26.1018.1` 未签名测试包来自 `83e39056`，组包及最终静态门禁通过，并已直接解开安装器核对修复内容。该测试包供手工安装，没有可用的自动更新源；不能与后续正式发行物混作同一验收对象。

此前主线基于 `d027aec3` 生成过 `26.1017.1` 签名测试包。签名服务、五个文件的发布者核对与完整包校验通过；构建用 Node 警告已修复，详见兼容方案 4.23。该包试装发现新任务请求已关闭的 `design` 能力，以及更新检查调用 `mainFrame.isDestroyed`，修复见方案 4.24、4.25。

此前的 `26.1017.2` 修复包基于主线 `54829b23`，补齐端点、设备列表和访问状态的 frame 检查；这些修复现已进入主线。验证范围见[双机联调记录](REMOTE-RUNTIME-TESTING.md#2026-10-18rebase-主线与-win7-启动-ipc-修复)。自动更新流程需使用配置了正式更新源的签名包验收。

`26.1018.1` 另缩短设备分区路径并整体迁移旧记录；“查看状态”失败后会显示重试结果和诊断详情。两版 Electron 在 Mac 上的存储迁移回归通过；Win7 打开远程页面及发送消息现已获用户确认，具体安装版本未记录，见[一期收尾核验](REMOTE-RUNTIME-TESTING.md#2026-10-19一期收尾核验)。

上述 `26.1018.1` 测试包 SHA256：`b332a7fc0c8f6867c8eb7c1548bac21613dad8b55f1e8c6106ab1345e413d554`。

历史 `d027aec3` 签名包 SHA256：`ffb41c78c3a463d9c99f8723faf1d12b49a51d3a4b22634f75b28c052cf82157`。

Windows 构建需要 x64 MSVC 开发环境；Mac 构建需要 Node/Corepack、Rustup、LLVM（clang-cl、llvm-lib、llvm-mt、llvm-rc）。构建脚本在 worktree 缓存中准备固定 Rust 与 xwin，校验微软安装包后交叉编译。Mac 从源码出本地未签名测试包：

```sh
corepack pnpm package --win7 --unsigned --no-update
```

Windows 可按以下步骤单独构建和准备验收：

```powershell
pnpm package --win7 --dir --unsigned
node scripts/prepare-win7-acceptance.mjs
```

构建入口统一准备所需工具链。CI 不再默认上传 Rust 中转产物。若已有经校验的构建输出，也可复制到独立目录（例如 `.cache/win7-rust-inputs`）并显式复用：

```sh
MONKEYAI_WIN7_RIPGREP_DIR="$PWD/.cache/win7-rust-inputs/ripgrep" \
MONKEYAI_WIN7_OFFICE_DIR="$PWD/.cache/win7-rust-inputs/office" \
corepack pnpm package --win7 --unsigned --no-update
```

测试包需保持 `MONKEYAI_UPDATE_BASE_URL` 未设置。输入必须匹配当前源码、固定工具链与摘要；不能直接拿现代版 Office 或未知 SDK 的产物代替。默认 `.cache/ripgrep-win7/output` 和 `.cache/office-win7/output` 会在源码与摘要一致时自动复用；显式路径无效时拒绝构建。

正式 NSIS 由同一 tag 的 Win7 矩阵构建，共用 MONKEYAI_UPDATE_BASE_URL，自动追加 /win7/x64/，并使用已有签名服务配置；发布者复用 `apps/desktop/electron-builder.yml` 的 `win.signtoolOptions.publisherName`，无需另填 Subject。先核对发行 SHA256SUMS，再安装。不要把日常 CI 的 unsigned 目录包交付给用户。

把 `.cache/win7-acceptance` 整目录复制到目标机。在普通用户的 PowerShell 中运行：

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\win7-acceptance.ps1 -AppDirectory 'C:\Users\tester\AppData\Local\Programs\MonkeyAI Legacy' -ReportDirectory 'C:\Win7Evidence'
```

安装路径以实际选择为准。目标须为 Win7 SP1 x64。`-AllowModern` 仅用于现代 Windows 验证夹具，报告的 win7 必须为 false，不能签署目标机验收。

工具包使用独立、经归档摘要核验的官方 Electron 22 运行探针。安装程序的 RunAsNode fuse 保持关闭；探针不修改安装目录、不读取真实账号密钥。测试 profile、中文工作区和搜索文件都在单独临时目录。报告包含系统补丁列表、应用摘要、Root 删除边界、Go/Office 服务启动和鉴权、嵌入 ripgrep 的 PCRE2/中文搜索，以及 WinPTY 输入、尺寸、Ctrl+C 和退出结果。

Root 探针验证 `Stat(".")`、中文专家资源摘要、大目录分批读取与空目录。探针强制执行 Openat 回退，并模拟系统拒绝新目录查询参数；现代 Windows CI 也必须通过目录联接下的读取、截断和删除边界检查。`root-filesystem.json` 构建记录包含 SDK 仓库、发布提交、归档与源码摘要，以及 `openatFallbackForced=true`、`readDirFailureInjected=true` 和各 overlay 源码摘要；这些注入只用于探针。构建通过不能替代 Win7 实机执行。

在 FAT32、exFAT 或共享目录上单独验证目录读取时，用 `--base-dir` 指定已有目录。例如：

```powershell
.\root-filesystem.exe --directory-only --base-dir 'E:\'
.\root-filesystem.exe --directory-only --base-dir '\\server\share\test'
```

探针只在该位置创建并清理自己的临时目录。目录模式不创建联接，输出 `scope=directory-enumeration`，不能代替完整 Root 边界验收。现代 Windows 另加 `--allow-modern`，报告仍标记 `win7=false`。

当前工具包还包含由锁定 Go SDK 编译的 PTY、VT 和终端生命周期测试。完整模式先运行这三套测试，再验证安装包内 runtime 的终端。当前探针已移除旧 Node 终端；历史 `legacyTerminal` 结果不能代替 runtime 通过证据。原生套件失败、异常退出、超时、空结果或跳过均判失败；日志和结果保存在报告目录。

尚未安装新应用时，可先验证 Go WinPTY 与 VT：

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\win7-acceptance.ps1 -TerminalOnly -ReportDirectory 'C:\Win7TerminalEvidence'
```

此模式无需安装 Go、Node 或应用。现代 Windows 另加 `-AllowModern`，报告仍标记 `win7=false`。`scope=terminal-native-only` 只证明原生探针，不能代表安装包或 GUI 已通过。`terminal-native.json` 保存三个套件的退出码、摘要、耗时和工具链来源。

成功输出只代表自动子集。Office 自动探针只验证服务健康与 token，不能代替文档转换。安装、登录、GUI、更新和企业环境必须逐项执行下表。

| 编号 | 操作与证据 | 通过条件 |
| --- | --- | --- |
| W01 安装 | 标准用户首装、改路径、卸载；裸 SP1 镜像运行 `/CHECKONLY /S` | 支持镜像通过；裸镜像明确拦截；不碰现代 profile；保存安装检测日志 |
| W02 引擎与运行时 | 自动探针，再登录并完成实际会话、文件读取和流式回答 | 两个 Go 程序启动；会话可保存、重载；退出不残留进程 |
| W03 身份与取消 | 登录、退出、重新登录；取消生成和待授权工具；从外部浏览器返回应用 | 仅 legacy 协议激活；取消有效；凭据不写日志 |
| W04 文件边界 | Root 探针；目录 Stat、资源摘要、只读目录、中文/空格/长路径、目录联接、并发替换 | 资源完整可读；边界外哨兵不可读取或修改；保存 root-filesystem.json |
| W05 附件 | 文件选择、拖放、粘贴图片，查看普通/失败/待加载状态 | 路径正确，图片可预览；失败可恢复 |
| W06 终端 | Go 原生套件和包内 runtime 探针，再在界面输入中文、改尺寸、运行 Git、Ctrl+C | 新终端归 runtime；输入、取消、续接、退出正常，无孤儿 winpty-agent |
| W07 UI | 长消息、Markdown、代码、输入框、菜单、对话框，IME 候选框；三档缩放 | 无重叠、裁切或不可操作入口；输入框增高与缩短正常 |
| W08 网页与 HTML | 导航、前进后退、隐藏/恢复、截图；HTML 外链/iframe 尝试逃逸 | 正常页面可用，隔离规则有效，关闭后视图回收 |
| W09 资源与工具 | 同步规则、技能、专家、MCP；编辑/禁用后重新打开会话 | 同步与权限正确；PowerShell 2.0 中文输出和剪贴板图片可用 |
| W10 企业网络 | 系统代理、私有 CA、离线/重连、杀毒软件扫描 | 登录、资源、网页与下载恢复正常；记录镜像配置 |
| W11 更新 | 界面与托盘检查更新，渲染崩溃重载后重试；主动安装旧版升新版；稍后安装后退出、关机与重启；安装取消后重试；摘要错、下载失败 | 普通退出与关机不安装；重启检查后恢复有效缓存；主动安装等运行时收尾；取消回到已下载且可重试；坏缓存不擅自下载，主动下载可恢复；不在客户端核对签名（SDK 在 Win7 上跳过）；只访问 /win7/x64/ |
| W12 稳定性 | 长时间流式输出与多会话；杀死 runtime/Office；休眠/唤醒；退出重开 | 恢复有界、无反复重启；数据完整；记录持续时间和资源占用 |
| W13 Office | docx/xlsx/pptx，含中文字体；首次与重复打开；杀进程后重开 | 真实文档可读，字体匹配，服务可重启 |
| W14 能力 | 检查首页、设置、文件菜单与日志 | 设计、扩展控制、Chrome 导入入口隐藏，对应进程不启动 |
| W15 颜色 | 默认和 8 种强调色 × 明暗 × 100/125/150%，对比现代截图 | 主题与色块正确；颜色偏差记录；独立四列网格允许列宽差异但须清楚可用 |

每套镜像单独保存：系统版本与补丁、安装包 SHA256、签名状态、测试账号类型（不含凭据）、自动 JSON、失败日志、截图、每个 W 项的通过/失败/未测及操作者日期。更新测试必须使用测试更新源与测试 profile，不替换正式 feed。

## 终端迁移后的补充验收

[远程终端技术方案](REMOTE-TERMINAL-PLAN.md)已接入 runtime、Web 和中转。完整程序、PTY、VT 与生命周期套件已通过兼容编译和 PE 检查，并接入当前验收工具包；目标机仍未验收。旧工具包的 W06 只测 Desktop/node-pty，不能作为新后端通过证据。现代 Windows 开发环境也可执行 `pnpm test:terminal --winpty`；Win7 真机仍须补充：

- Win7 本机终端由 Go runtime 持有，中文输入、尺寸、Ctrl+C、大量输出和退出均正常；DLL、agent 及正常关联进程按约定回收。
- Win7 控制 Mac 或现代 Windows 时，按目标 runtime 的 `_meta.terminal` 开放界面；Chromium 108 的输入和观察端横向滚动可用。
- Mac 或现代 Windows 控制 Win7 时，进程与文件修改发生在 Win7；控制端关闭、断网和重连保留原终端，不重发按键。
- 初次主动打开只创建一次；自动恢复不创建；退出缓存不占活动配额，也不把槽位变回首次使用状态。
- 终端创建期间删除会话或退出 runtime，迟到的 shell 必须回收后再删工作区；回收失败保留状态和配额，活动列表可以定位。
- 首次附着前、无人连接、切换控制者和回放时均验证终端查询；runtime 持续应答，Web 不漏答或重复回答。VT 后端通过 Win7 工具链及资源上限检查。
- 同版本 xterm/Unicode 字素与 Goja 在 Win7 完整程序中运行；逐字节中文及 emoji 的列宽一致。最大尺寸和八终端并发量测真实内存及延迟，不把状态估算当作堆内存硬限制。
- 旧连接失联且附着满额时，候选连接可以替换并释放预留名额；重复重连、确认丢失和迟到关闭回调不重复占位。
- 第九个会话打开终端时，可查看全部活动实例并明确结束；不自动停止其他会话的终端。
- 在已有 Job 的环境验证启动和关闭；不能用现代 Windows 的嵌套 Job 行为代替 Win7 的结果。
- agent 无响应、resize 阻塞、管道写入阻塞及启动中关闭分别注入故障。记录实际原生超时配置，确认调用返回后才 free，并满足终端 3 秒、runtime 9 秒退出预算；仅 Go context 返回不算回收完成。
- 原生 open 超时后，未交回句柄的 agent 也须退出；终止持有 Job 的 runtime 时，普通关联子进程须回收。新增 Windows 探针已通过兼容编译，尚未在目标机执行。
- 兼容包不再包含 pty.node，WinPTY 两份资源的来源、PE 导入、摘要、许可及 agent 签名仍符合发行约定。
- bin 保留本次构建生成的 runtime 许可，包含 Goja、嵌入 xterm 与实际 Go 依赖；内容与来源记录一致。

现代 Windows runner 应强制选择 WinPTY；Win7 SP1 真机或虚拟机另存目标机结果。所有结果仍按通过、失败或未测记录，未完成前保留当前兼容版终端实现。

macOS 上的 Electron 22.3.27 已通过真实终端界面与工作台移动，覆盖接管、窄窗口、刷新、Vim 中文/emoji 保存和 top 交互退出。`pnpm test:terminal --winpty --legacy` 将同一界面接到 Windows WinPTY；该运行结果仍待补充，字符插入也不代表 Windows 输入法已测。

W11 首次在真实 Win7 SP1（PowerShell 2.0、奇安信天擎）上执行：26.1017.2 下载 26.1019.1 后验签进程等输入管道关闭而超时（兼容方案 4.26）；26.1019.2 下载通过，安装前复验的 PowerShell 没有控制台而崩溃，兼容版随后放弃客户端验签、改走标准更新流程（4.27）。新版装上后需按新预期重跑 W11。

剩余验收：Win7 已有基础远程使用通过反馈，但裸 SP1、企业镜像、终端与完整故障回收报告尚未取得；Mac 交叉编译、签名与 NSIS 生成有历史通过记录。Windows 安装/CHECKONLY、原生 Rust 构建与签名升级仍需补齐目标机证据。维护与更新策略按兼容版方案单独确认，不能因自动子集通过而将这些项目改成已完成。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
