# Win7 兼容版验收

状态：已在 Mac 基于 d027aec3 生成 26.1017.1 签名 Win7 x64 NSIS 测试包。签名服务、五个文件的发布者核对与完整包校验通过；没有真实 Win7 目标机通过记录。构建用 Node 警告已修复，详见兼容方案 4.23。

试装已发现新任务请求已关闭的 `design` 能力，导致 `capability_unavailable`。当前签名包不包含方案 4.24 的源码修复，须重新出包后重测 W02；构建成功不能作为任务可用的结论。

检查更新还发现 `mainFrame.isDestroyed` 不兼容，源码修复见方案 4.25。现有包的更新检查入口受影响，这次须手动安装包含修复的新包，再验收更新流程。

当前测试包 SHA256：`ffb41c78c3a463d9c99f8723faf1d12b49a51d3a4b22634f75b28c052cf82157`。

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

成功输出只代表自动子集。Office 自动探针只验证服务健康与 token，不能代替文档转换。安装、登录、GUI、更新和企业环境必须逐项执行下表。

| 编号 | 操作与证据 | 通过条件 |
| --- | --- | --- |
| W01 安装 | 标准用户首装、改路径、卸载；裸 SP1 镜像运行 `/CHECKONLY /S` | 支持镜像通过；裸镜像明确拦截；不碰现代 profile；保存安装检测日志 |
| W02 引擎与运行时 | 自动探针，再登录并完成实际会话、文件读取和流式回答 | 两个 Go 程序启动；会话可保存、重载；退出不残留进程 |
| W03 身份与取消 | 登录、退出、重新登录；取消生成和待授权工具；从外部浏览器返回应用 | 仅 legacy 协议激活；取消有效；凭据不写日志 |
| W04 文件边界 | Root 探针；只读目录、中文/空格/长路径、目录联接、并发替换 | 边界外哨兵不变；失败可解释；保存 root-filesystem.json |
| W05 附件 | 文件选择、拖放、粘贴图片，查看普通/失败/待加载状态 | 路径正确，图片可预览；失败可恢复 |
| W06 终端 | 自动 WinPTY 探针，再在界面输入中文、改尺寸、运行 Git、Ctrl+C | 输入输出、取消、退出正常，无孤儿 winpty-agent |
| W07 UI | 长消息、Markdown、代码、输入框、菜单、对话框，IME 候选框；三档缩放 | 无重叠、裁切或不可操作入口；输入框增高与缩短正常 |
| W08 网页与 HTML | 导航、前进后退、隐藏/恢复、截图；HTML 外链/iframe 尝试逃逸 | 正常页面可用，隔离规则有效，关闭后视图回收 |
| W09 资源与工具 | 同步规则、技能、专家、MCP；编辑/禁用后重新打开会话 | 同步与权限正确；PowerShell 2.0 中文输出和剪贴板图片可用 |
| W10 企业网络 | 系统代理、私有 CA、离线/重连、杀毒软件扫描 | 登录、资源、网页与下载恢复正常；记录镜像配置 |
| W11 更新 | 界面与托盘检查更新，渲染崩溃重载后重试；正常旧版升新版；错发布者、缺签名、摘要错、下载失败、锁文件与父目录替换 | 检查与状态广播正常；错误全部拒绝；安装前 runtime 退出；失败恢复；只访问 /win7/x64/ |
| W12 稳定性 | 长时间流式输出与多会话；杀死 runtime/Office；休眠/唤醒；退出重开 | 恢复有界、无反复重启；数据完整；记录持续时间和资源占用 |
| W13 Office | docx/xlsx/pptx，含中文字体；首次与重复打开；杀进程后重开 | 真实文档可读，字体匹配，服务可重启 |
| W14 能力 | 检查首页、设置、文件菜单与日志 | 设计、扩展控制、Chrome 导入入口隐藏，对应进程不启动 |
| W15 颜色 | 默认和 8 种强调色 × 明暗 × 100/125/150%，对比现代截图 | 主题与色块正确；颜色偏差记录；独立四列网格允许列宽差异但须清楚可用 |

每套镜像单独保存：系统版本与补丁、安装包 SHA256、签名状态、测试账号类型（不含凭据）、自动 JSON、失败日志、截图、每个 W 项的通过/失败/未测及操作者日期。更新测试必须使用测试更新源与测试 profile，不替换正式 feed。

交付阻塞：真实 Win7、裸 SP1 和企业镜像尚未提供；Mac 交叉编译、签名与 NSIS 生成已通过；Windows 安装/CHECKONLY、原生 Rust 构建与签名升级尚未实跑；首版裁减、维护期限和更新地址仍需确认。不能因自动子集通过而将这些项目改成已完成。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
