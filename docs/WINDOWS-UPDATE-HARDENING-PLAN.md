# Windows 更新加固：实施方案

当前安装策略（2026-11-04）：两版 Windows 均要求用户主动点击安装，普通退出和关机不安装。取消与重试、重启缓存恢复已补齐，见第 12 节。下文较早的退出安装策略保留为历史记录。

状态：A–G 已实现（2026-10-17），代码审查的 15 个问题已修正（2026-10-18，见第 10 节）；变基到新 `main` 后的第二轮审查又修正 15 个问题，A 改在安装器里实现，F 撤回（2026-10-18，见第 11 节）。Windows 原生安装烟测与人工验证待执行。方案按 `main` 26.1017.1（b6ff28fe）写成，实现与方案的出入见文末「实现说明」。不包含「版本目录加启动器」的长期方案，那个另立文档。

起因：26.1015.x 起 Windows 用户集中反馈「更新卡死」「更新后打不开」。一台机器的 `install.log` 显示安装器 81 秒完成、自报 `payload-verified` 并正常拉起程序，但机器上 `MonkeyAI.exe` 仍是 26.1015.3、`app.asar` 已是 26.1016.8，启动即报 `Integrity check failed for asar archive entry '<header>'`。

---

## 1. 根因与放大因素

### 1.1 半更新是怎么产生的

| 环节 | 事实 | 依据 |
|---|---|---|
| 旧版卸载 | electron-builder 26.16.1 的卸载器用 `Rename` 把旧文件逐个挪到 `$PLUGINSDIR\old-install`，挪不动就回滚。`Rename` 底层是 `MoveFile`，同卷是真正的重命名，连运行中的 exe 都能挪走 | `templates/nsis/uninstaller.nsh` 的 `un.atomicRMDir` |
| 跨卷 | 安装目录在 D 盘、`%TEMP%` 在 C 盘时 `MoveFile` 变成复制加删除。微软文档：源文件无法删除时**函数仍返回成功并保留源文件**。被占用的旧 exe 原地留下，卸载器却报成功 | `MoveFileExW` 文档，`MOVEFILE_COPY_ALLOWED` |
| 解压复制 | 安装器先解到 `7z-out` 再 `CopyFiles` 进安装目录；撞上被占用的 exe 重试 5 次后弹 `appCannotBeClosed`，Retry 与静默默认值 `/SD IDRETRY` 都落到注释写明「非原子、忽略错误」的 `Nsis7z::Extract` 直接覆盖 | `templates/nsis/include/extractAppPackage.nsh` 的 `extractUsing7za` |
| 结果 | exe 旧、asar 新。我们开了 `enableEmbeddedAsarIntegrityValidation` 与 `onlyLoadAppFromAsar`，exe 内嵌的 asar 头哈希对不上新 asar，Electron 拒绝启动 | `electron-builder.yml` 的 `electronFuses` |
| 校验漏判 | `MonkeyAIVerifyPayload` 只检查五个文件存在且能读一个字节，混合安装照样通过，随后报「更新完成」并把坏掉的程序拉起来 | `apps/desktop/scripts/windows-installer.nsh` |

同卷用户不会出现这种结果，国内用户把软件装到 D 盘非常普遍，所以是一批用户而不是全部。

### 1.2 放大因素

- 退出流程可能残留 `MonkeyAI.exe` 进程：crashpad 子进程、被 WER 收集转储的挂起主进程、开着终端时 node-pty 的 `kill()` 用 `child_process.fork` 拉起 agent，而 `runAsNode` fuse 已关，fork 出来的是一个完整的 Electron 实例。
- `autoInstallOnAppQuit` 为真，Windows 关机或注销触发的 quit 也会启动静默安装，随即被系统结束。
- 安装器不显示阶段文案（模板 `ShowInstDetails nevershow`），一分钟跑马灯被当成卡死；`install.log` 在 `begin` 与 `files-installed` 之间没有任何记录。
- 迁移数据目录与更新互不知情：`skipInstallOnQuit()` 只关 SDK 的退出安装，清不掉已排队的主动安装；`controller.install()` 不看是否有迁移待执行。

### 1.3 已排除

发布包本身没坏：`dist/MonkeyAI-26.1016.8-win-x64.exe` 的 sha512 与公开更新源一致，其 `MonkeyAI.exe` 内嵌的 asar 校验值与包内 `app.asar` 头哈希一致。差分下载也不是瓶颈：26.1015.3 到 26.1016.8 只需 34 个请求、17 MB。

---

## 2. 目标与非目标

目标：

1. 更新不再产出半更新。失败时要么旧版完好，要么明确报错并阻止启动坏掉的程序。
2. 跨卷安装的改名恢复原子语义。
3. 去掉退出流程里制造残留进程的两个来源，关机时不启动安装。
4. 迁移数据目录与安装更新互斥，两边都能恢复。
5. `install.log` 能定位到卸载、复制、校验各阶段；安装器显示阶段文案。

非目标：

- 不换安装模型，不缩短整体时长的结构性改动（见「为什么其他产品快」的讨论，另立方案）。
- Win7 兼容版的 payload 校验不在本期；共享 include 的方式留出口。
- 不处理卸载器「删除数据」找不到迁移后数据目录的缺口，单独排。

---

## 3. 改动总览

| 编号 | 问题 | 改动 | 位置 | 生效对象 |
|---|---|---|---|---|
| A | 跨卷改名不原子 | 启动旧版卸载程序前把 `TMP`/`TEMP` 指到安装目录所在卷（第 11 节起改在安装器里做） | 新建 `apps/desktop/scripts/windows-update-temp.nsh`（最初是客户端的 `update-temp.ts`） | 所有运行新安装包的升级 |
| B | 校验漏判 | 核对 exe 文件版本、asar 哈希、exe 可写 | `windows-installer.nsh`、新建 `scripts/installer-payload-defines.mjs` | 所有运行新安装包的升级 |
| C | 卸载失败后继续覆盖 | `customUnInstallCheck` 记录并中止 | `windows-installer.nsh` | 同上 |
| D | 无阶段文案、黑箱 | `customCheckAppRunning` 包一层上游逻辑，三处更新副标题并写日志 | `windows-installer.nsh` | 同上 |
| E | 关机时安装 | 主窗口收到 `session-end` 时跳过并取消排队安装 | `apps/desktop/src/main/index.ts`、`updater.ts` | 新客户端 |
| F | node-pty fork 第二实例 | 现代平台开 `useConptyDll`（第 11 节撤回，只留 fork 守卫） | `apps/desktop/src/platform/modern.ts` | 新客户端 |
| G | 迁移与更新互斥 | 双向守卫、取消排队安装、新增错误码 | `updater.ts`、`update-controller.ts`、`data-storage.ts`、`packages/protocol/src/errors.ts`、`apps/web` 文案 | 新客户端 |

B、C、D 在安装包里，下一次出包就对所有升到该版本的用户生效，包括还在跑旧客户端的用户。A 最初在客户端里，第 11 节挪进安装包后同样如此。E、G 在客户端里，再下一次升级才生效。

---

## 4. 分项设计

### 4.1 A：安装器临时目录与安装目录同卷

> 第 11 节起改在安装器里实现：新安装器在更新时换掉自己进程的 `TMP`、`TEMP`，旧版卸载程序继承它。下面是最初的客户端方案，保留作记录。

原理：NSIS 用 `GetTempPath` 决定 `$TEMP`，先看 `TMP` 再看 `TEMP`，`$PLUGINSDIR` 建在它下面。electron-updater 启动安装器时 `env` 为空，直接继承 `process.env`（`BaseUpdater.spawnLog`）；安装器用 `ExecWait` 拉起旧卸载器，环境再往下传。Win7 的 `installVerifiedUpdate` 从 `process.env` 复制环境给 PowerShell，`Process.Start` 又继承 PowerShell 的环境，同样生效。

新建 `apps/desktop/src/main/update-temp.ts`，纯函数便于单测：

```ts
export interface InstallerTempInput { installDir: string; systemTemp: string; installerSize: number; freeSpace: (dir: string) => number | null }
export type InstallerTempChoice = { dir: string; reason: 'cross-volume' } | { dir: null; reason: 'same-volume' | 'no-space' | 'unknown-volume' }
/** 安装目录与系统临时目录不同卷时，在安装目录旁边给安装器一个同卷临时目录；空间按安装包的四倍加余量算 */
export function chooseInstallerTemp(input: InstallerTempInput): InstallerTempChoice
```

- 卷的判定用 `path.win32.parse(p).root`，大小写不敏感；UNC 根或解析不出根时返回 `unknown-volume`，不改环境。
- 目录放在安装目录之外，否则会被旧卸载器一起挪走。最初定为 `<父目录>\MonkeyAI-update-temp`，审查发现它以安装目录的路径开头，会让旧卸载器结束自己，已改为 `_<产品名>-update-temp`，见第 10 节。
- 空间要求 `installerSize * 4 + 256 MiB`：7z 本体、解压中转、复制到位期间新旧并存。按 26.1016.8 的 212 MB 算约 1.1 GB。`freeSpace` 复用 `data-location.ts` 已有的实现。
- `installerSize` 用 `statSync(downloadedFile).size`，`downloadedFile` 来自 `update-downloaded` 事件。

接入点在 `updater.ts`：

- `will-quit` 处理里、调用 `install()` 之前执行 `prepareInstallerEnvironment()`。条件：`pendingInstall` 存在，或 `autoUpdater.autoInstallOnAppQuit` 为真且状态为 `downloaded`。迁移重启那次退出两者皆否，不碰环境。
- Win7 的 `guardedInstall` 在调用 `security.install` 之前执行同一函数。
- 命中时 `mkdirSync` 建目录，设置 `process.env.TMP` 与 `process.env.TEMP`，main.log 记一行 `installer temp: <dir> (cross-volume)`；未命中也记原因。审查后改为只算环境、带上原值交给安装器，兼容版只经参数传给验签进程，见第 10 节。
- 启动时若该目录存在且为空则删掉；NSIS 退出时会删自己的 `nsXXXX.tmp`。

边界：全用户安装经 `elevate.exe` 提权，环境变量未必透传，这部分用户仍走原来的路径，由 B 兜底。

### 4.2 B：安装器核对 exe 版本、asar 哈希与 exe 可写

编译期定义。新建 `scripts/installer-payload-defines.mjs`，在 `windows-installer.nsh` 顶部由 NSIS 调用：

```nsis
!ifndef BUILD_UNINSTALLER
  !system 'node "${PROJECT_DIR}/scripts/installer-payload-defines.mjs" "${PROJECT_DIR}"' = 0
  !include "${PROJECT_DIR}/.cache/installer-payload.nsh"
  !searchparse "${VERSION}" "" MONKEYAI_VERSION_MAJOR "." MONKEYAI_VERSION_MINOR "." MONKEYAI_VERSION_PATCH
!endif
```

- 脚本读 `<PROJECT_DIR>/dist/win-unpacked/resources/app.asar`，输出 `!define MONKEYAI_ASAR_SHA256 "<hex>"` 和 `!define MONKEYAI_ASAR_SIZE <bytes>`。electron-builder 先从 `win-unpacked` 打 7z 再编译 NSIS，这时目录一定在；`.cache/` 已在根 `.gitignore` 里。
- 找不到解包目录（安装器 smoke 用假 payload）时只输出 `!define MONKEYAI_PAYLOAD_UNKNOWN 1`，哈希校验跳过，版本与可写校验照常。
- electron-builder 不提供解包目录的宏（`APP_BUILD_DIR` 只在内置压缩器路径下定义），所以按 `dist/win-unpacked` 约定；只打 x64。makensis 由 electron-builder 以 `process.env` 启动，`node` 在 PATH 里。

安装期校验，加在 `customInstall` 的 `MonkeyAIVerifyPayload` 之后：

```nsis
Function MonkeyAIVerifyIdentity
  ClearErrors
  GetDLLVersion "$INSTDIR\${APP_EXECUTABLE_FILENAME}" $R0 $R1
  ${If} ${Errors}
    StrCpy $MonkeyAIFailure "exe-version unknown"
    Return
  ${EndIf}
  IntOp $0 $R0 >> 16
  IntOp $1 $R0 & 0xFFFF
  IntOp $2 $R1 >> 16
  ${If} $0 != ${MONKEYAI_VERSION_MAJOR}
  ${OrIf} $1 != ${MONKEYAI_VERSION_MINOR}
  ${OrIf} $2 != ${MONKEYAI_VERSION_PATCH}
    StrCpy $MonkeyAIFailure "exe-version $0.$1.$2"
    Return
  ${EndIf}
  ; 追加模式打开要写权限，映像仍被进程占用时失败
  ClearErrors
  FileOpen $3 "$INSTDIR\${APP_EXECUTABLE_FILENAME}" a
  ${If} ${Errors}
    StrCpy $MonkeyAIFailure "exe-locked"
    Return
  ${EndIf}
  FileClose $3
  !ifndef MONKEYAI_PAYLOAD_UNKNOWN
    ${StdUtils.HashFile} $4 "SHA2-256" "$INSTDIR\resources\app.asar"
    ${If} $4 != "${MONKEYAI_ASAR_SHA256}"
      StrCpy $MonkeyAIFailure "asar-hash"
    ${EndIf}
  !endif
FunctionEnd
```

- 发布包 exe 的固定版本字段是 `26.1016.8.0`，高双字是主版本与次版本，低双字是修订与构建号，和 `${VERSION}` 三段一一对应。
- 失败时写 `identity-failed kind=<原因>`，弹出按原因区分的文案（版本不符与 exe 被占用都提示「旧版本仍在运行，请结束进程后重新运行安装包」，asar 不符提示「安装文件不完整，请重新运行安装包」），`SetErrorLevel 2` 后 `Quit`；主动更新模式下不启动程序。成功时写 `identity-verified version=<v> asar=<ok|skipped>`。
- `StdUtils` 已是模板依赖，无需新增插件。

### 4.3 C：卸载结果检查

模板的 `handleUninstallResult` 定义了 `customUnInstallCheck` 就插入它并直接返回，所以这里要同时接管日志与中止：

```nsis
!macro customUnInstallCheck
  ${If} ${Errors}
    StrCpy $5 "launch-failed"
  ${ElseIf} $R0 != 0
    StrCpy $5 "exit=$R0"
  ${Else}
    StrCpy $5 "ok"
  ${EndIf}
  Push "uninstall-old-version result=$5"
  Call MonkeyAIInstallLog
  ${If} $5 != "ok"
    MessageBox MB_OK|MB_ICONSTOP "$MonkeyAIUninstallFailedText$\r$\n$\r$\nLog: $MonkeyAILogPath" /SD IDOK
    SetErrorLevel 2
    Quit
  ${EndIf}
  ${If} $MonkeyAIVisibleUpdate == "1"
    !insertmacro MUI_HEADER_TEXT "$MonkeyAIUpdateTitle" "$MonkeyAICopyingText"
  ${EndIf}
!macroend
!macro customUnInstallCheckCurrentUser
  !insertmacro customUnInstallCheck
!macroend
```

- 没有旧版本时 `uninstallOldVersion` 以 `$R0 = 0`、无错误返回，照常放行。
- `MonkeyAIInstallLog` 保存并恢复错误标志，不会污染判断；它只用 `$0` 到 `$4`，所以这里用 `$5`。
- 这是上游「卸载器启动失败就继续覆盖」路径的替代行为，是有意为之。

### 4.4 D：阶段文案与阶段日志

`CHECK_APP_RUNNING` 定义了 `customCheckAppRunning` 就只插入它，上游的 `IS_POWERSHELL_AVAILABLE` 与 `_CHECK_APP_RUNNING` 仍是可插入的宏，包一层即可：

```nsis
!macro customCheckAppRunning
  !ifndef BUILD_UNINSTALLER
    ${If} $MonkeyAIVisibleUpdate == "1"
      !insertmacro MUI_HEADER_TEXT "$MonkeyAIUpdateTitle" "$MonkeyAIClosingText"
    ${EndIf}
    Push "closing-old-version"
    Call MonkeyAIInstallLog
  !endif
  !insertmacro IS_POWERSHELL_AVAILABLE
  !insertmacro _CHECK_APP_RUNNING
  !ifndef BUILD_UNINSTALLER
    Push "old-version-closed powershell=$IsPowerShellAvailable"
    Call MonkeyAIInstallLog
    ${If} $MonkeyAIVisibleUpdate == "1"
      !insertmacro MUI_HEADER_TEXT "$MonkeyAIUpdateTitle" "$MonkeyAIRemovingText"
    ${EndIf}
  !endif
!macroend
```

- 卸载程序的 `un.checkAppRunning` 也会插入这个宏，所以日志与文案部分要用 `BUILD_UNINSTALLER` 隔开。
- 文案走 `MonkeyAIInitInstallLog` 里现有的中英文分支：正在关闭旧版本、正在移除旧版本文件、正在复制新文件、正在检查安装文件。
- 跑马灯控件不变。

### 4.5 E：关机不装

> 第 11 节修正：只有 `close-app` 原因时不算；其余情况撤掉这次退出的安装，60 秒后进程还在就恢复。

- `session-end` 是 `BrowserWindow` 的事件（Windows 专有，`event.reasons` 给出 shutdown、logoff 等原因），`app` 上没有对应事件，`powerMonitor` 的 `shutdown` 只在 Linux 与 macOS 触发。`createWindow` 里给主窗口注册 `win.on('session-end', () => skipInstallOnQuit())`；主窗口关闭只是隐藏，隐藏的顶层窗口同样收到 `WM_QUERYENDSESSION`，所以常驻托盘时也覆盖。
- `updater.ts` 把 `pendingInstall` 的取消能力提到模块级：`setupUpdater` 注册一个 `cancelPendingInstall` 回调，`skipInstallOnQuit()` 先调用它再把 `autoInstallOnAppQuit` 置为假。这样关机与迁移重启两条路都能取消已排队的主动安装；下次启动由控制器重新提供安装。
- 单测里用 `BrowserWindow` 替身触发 `session-end`，断言之后的 `will-quit` 不再调用安装。

### 4.6 F：现代平台开 `useConptyDll`

> 第 11 节撤回：合并后网页终端由运行时托管，主进程 node-pty 的选项已不起作用。fork 守卫保留。

- `modern.ts` 的 `modernPlatform` 加 `terminalOptions: { useConptyDll: true }`；`setupWorkspaceHost` 已把它一路传到 `pty.spawn`。
- 发布包的 `app.asar.unpacked/node_modules/node-pty/prebuilds/win32-x64/conpty/` 已带 `conpty.dll` 与 `OpenConsole.exe`，`asarUnpack` 包含整个 node-pty。
- node-pty 1.1.0 在这个模式下 `kill()` 不再 fork agent，直接走原生 `kill`，退出时不再多出一个 MonkeyAI.exe，也省掉 5 秒等待。
- 1.1.0 把它标为实验特性，需要在 Windows 10 与 11 上跑终端 smoke；保留一个环境变量 `MONKEYAI_CONPTY_DLL=0` 作为现场回退开关。Win7 维持 winpty。

### 4.7 G：迁移数据目录与安装更新互斥

现状：`data-storage.ts` 调度迁移时写 `pending` 记录、`skipInstallOnQuit()`、`relaunchApp()`、`app.quit()`；`update-controller.install()` 不看迁移状态。两者撞在同一次退出时，安装器、`app.relaunch()` 的 relauncher 进程和迁移窗口会同时存在，安装器再把后两者杀掉。迁移本身是防中断的（暂存目录复制、核对后切记录、旧数据延后删除），数据不会丢，但要重做一次。

改动：

- `packages/protocol/src/errors.ts` 新增 `updateInProgress: 'update_in_progress'` 与 `dataMigrationPending: 'data_migration_pending'`；`apps/web` 的错误文案表补中英文（`error-codes.test.mjs` 会核对）。
- `data-storage.ts` 导出 `migrationScheduled(): boolean`，返回 `applying` 或位置记录里有 `pending`。调度迁移前接受宿主注入的 `updateInstalling()`，为真时抛 `updateInProgress`，不写记录、不重启。
- `update-controller.ts` 新增选项 `canInstall?: () => string | undefined`，`install()` 开头调用，返回错误码就 `publish({ state: 'error', message })` 并返回，不进入 `installing`。
- `updater.ts` 把 `canInstall: () => migrationScheduled() ? ErrorCode.dataMigrationPending : undefined` 传给控制器；`index.ts` 把 `updateInstalling: () => updater?.getStatus().state === 'installing'` 传给 `setupDataStorage`。
- `UpdateDialog.tsx` 按 `error` 状态显示文案即可，不新增字段。

行为：更新完成后的自动拉起若遇到待执行的迁移，会先进迁移窗口再回主窗口，这是预期，支持侧需要知道。

---

## 5. 兼容与发布

- 老客户端运行新安装包时入口参数不变，B、C、D 直接生效：撞锁时得到的是明确失败而不是坏掉的程序，提示重新运行安装包。
- A、E、F、G 随客户端生效，用户第一次升到带这些改动的版本时仍可能跨卷，由 B 兜底。
- 已经坏掉的用户：确认任务管理器里没有 MonkeyAI.exe 后重新运行 `%LOCALAPPDATA%\@monkeyaidesktop-updater\pending\` 里的安装包，或重装最新版；不要删 `%APPDATA%\MonkeyAI`。
- Win7 兼容版共用 `skipInstallOnQuit` 与 A 的环境设置；B、C、D 若要覆盖它，把校验部分抽成 `scripts/windows-payload-check.nsh` 由 `apps/desktop-win7/build/installer.nsh` 按需 include。
- 发布说明写明：更新遇到程序未完全退出时会明确失败并提示重试，不再静默产出无法启动的安装。

实施顺序：

| 阶段 | 内容 | 预估 |
|---|---|---|
| P0 | B、C、D 与 smoke 扩展，出一个安装包做 D 盘加 C 盘 TEMP 的真实升级验证 | 1.5 天 |
| P1 | A、E、G 与单测 | 1.5 天 |
| P2 | F 与 Windows 终端 smoke | 0.5 天 |

---

## 6. 验证

单元测试（`apps/desktop/scripts/`）：

- `update-temp.test.mjs`：不同卷返回同卷目录；同卷不改；空间不足不改；UNC 不改。
- `updater.test.mjs`：`will-quit` 在有排队安装时设置环境，迁移重启那次不设置；`skipInstallOnQuit` 取消排队安装；`canInstall` 返回错误码时状态为 `error` 且不调用安装；主窗口 `session-end` 后不安装。
- `installer-fixtures.test.mjs`：模板仍含 `IS_POWERSHELL_AVAILABLE`、`_CHECK_APP_RUNNING`、`customUnInstallCheck` 三个名字（升级 electron-builder 时先红）；`installer-payload-defines.mjs` 在有无解包目录两种情况下的输出格式。
- `error-codes.test.mjs`：新错误码有文案。

安装器 smoke（`windows-installer-smoke.mjs`）：

- 启动探针 `installer-launch-probe.nsi` 增加 `VIProductVersion` 与 `VIAddVersionKey`，按版本分别编译，使主动更新用例通过版本校验。
- 新增用例：探针版本错误，预期退出码 2 且日志含 `identity-failed kind=exe-version`；旧安装的卸载程序替换为退出码 2 的探针，预期退出码 2 且日志含 `uninstall-old-version result=exit=2`，安装目录未被改写；正常升级日志依次出现 `closing-old-version`、`old-version-closed`、`uninstall-old-version result=ok`、`identity-verified`。
- exe 被占用的用例放在 `installer-state-probe.nsi` 里单测 `MonkeyAIVerifyIdentity`：探针以 `--hold` 常驻后再对它校验，预期 `exe-locked`。

人工验证（Windows 10 与 11 各一台）：

- 安装目录在 D 盘、`%TEMP%` 在 C 盘，从 26.1016.8 升级：install.log 各阶段齐全，耗时较之前下降。
- 下载完成后直接关机：开机后无安装器残留，下次启动重新提示安装。
- 迁移进行中点「立即安装」被拒，提示文案正确；更新安装中改存储位置被拒。
- 开着终端退出：进程列表不出现第二个 MonkeyAI.exe，退出时间无 5 秒停顿。
- 全用户安装的升级路径不回归。

---

## 7. 风险

| 风险 | 处理 |
|---|---|
| `!system` 依赖打包机 PATH 里有 `node` | electron-builder 以 `process.env` 启动 makensis，pnpm 环境满足；CI 的 Windows runner 同样 |
| 同卷临时目录多占安装卷约 1 GB | 空间不足时退回系统临时目录，行为与现在一致 |
| `useConptyDll` 为实验特性 | 环境变量回退开关，终端 smoke 覆盖 |
| 校验变严，过去「能用的半更新」变成明确失败 | 预期行为；文案指引重新运行安装包 |
| 依赖 electron-builder 内部宏名 | `installer-fixtures.test.mjs` 断言，升级时先暴露 |
| 校验失败时安装目录已是新旧混合 | 失败提示里带安装包路径；重新运行时旧进程已不在，可完整覆盖 |

---

## 8. 需要同步的 guidelines

- `apps/desktop/scripts/guidelines.md`：新增 `installer-payload-defines.mjs`、`update-temp.test.mjs`，更新 `windows-installer.nsh` 条目。
- `apps/desktop/src/main/guidelines.md`：新增 `update-temp.ts`，更新 `updater.ts`、`update-controller.ts`、`data-storage.ts`、`index.ts` 条目。
- `apps/desktop/src/platform/guidelines.md`：`modern.ts` 的终端选项。
- `packages/protocol` 与 `apps/web` 相应目录：新错误码与文案。
- `docs/guidelines.md`：本文。

---

## 9. 实现说明

与上文的出入：

- **B 不查 exe 可写**：校验时新 exe 刚复制完、不会被任何进程映射；旧 exe 没被换掉的情况已由版本比对拦下。追加模式打开在杀毒软件独占扫描时会误报，所以去掉。
- **B 多了一次自动修复**：版本或哈希不符时，用上游的 `KILL_PROCESS` 结束安装目录里残留的进程，等两秒，从 `$PLUGINSDIR` 里的 7z 包重新解压到安装目录，再核对一次；仍不符才报错退出。后台静默更新没有人能看到报错，坏掉的程序又启动不了，只报错等于把问题留给用户。内置压缩器或 zip 包没有可重解的包，只记日志。提权后的内层实例不查杀进程，只重解。日志依次是 `identity-mismatch`、`repair-succeeded` 或 `repair-failed`、`identity-failed`。
- **B 的应用目录由 7z 包的位置推出**：electron-builder 只把每个架构的 7z 包路径（`APP_64` 等）传给 NSIS，包在输出目录下，应用目录是同一输出目录里的 `win-unpacked` 或 `win-arm64-unpacked`。只按 `<PROJECT_DIR>/dist/win-unpacked` 找，会在打 arm64 包时读到残留的 x64 目录。脚本还读出 asar 里 `package.json` 的版本，与安装包版本不一致就让打包失败；单架构找不到应用目录同样失败。多架构安装器只核对 exe 版本。烟测用预打包的替身，经 `MONKEYAI_INSTALLER_APP_DIR` 指定目录。编译期定义写进 `!tempfile`，用完即删，不落在仓库里。
- **C 只在卸载程序运行后失败时中止**：卸载程序启动不了（被隔离、被删、被策略拦下）时按上游继续覆盖，日志 `result=launch-failed`，覆盖后的结果由 B 核对。最初只放过「主程序也不在」的情况，审查指出主程序还在而卸载程序丢了时，这个目录会再也更新、重装、卸载不了，见第 10 节。
- **D 要自己补 `getProcessInfo.nsh` 与 `$pid`**：上游定义了 `customCheckAppRunning` 就不再引入它们，而包进来的 `_CHECK_APP_RUNNING` 仍要用；补在安装器与卸载程序共用的位置，`customCheckAppRunning` 本身也不能落在安装器专用块里，否则卸载程序会重复声明 `$pid`。
- **E 挂在主窗口上**：`session-end` 是 `BrowserWindow` 的事件，`app` 上没有。
- **F 多了一道入口守卫**：`install-modern.ts` 在安装平台前识别被主进程 fork 出来的实例并直接退出。默认的 DLL 模式不再 fork，这道守卫覆盖 `MONKEYAI_CONPTY_DLL=0` 回退和以后任何别的 fork。在 Electron 44 上关闭 RunAsNode 熔断实测：fork 出来的是完整的主进程，带着 `process.send` 与 `ELECTRON_RUN_AS_NODE=1`，`NODE_CHANNEL_FD` 已被启动过程消费；正常启动两者都没有。据此推断，改动前在 Windows 10 1809 以上每次关闭终端，都会拉起一个完整的应用实例：主进程还在时它拿不到单实例锁、唤起主窗口后退出；主进程已退出时它会留下来，正好在安装器复制文件时占着 exe。这一点尚未在 Windows 上实测。最初的守卫按参数名判断，审查指出以同名结尾的深链能让应用静默退出，见第 10 节。
- **G 的拒绝不改状态**：`canInstall` 不满足时 `install()` 直接抛出错误码，状态仍是 `downloaded`，迁移完成后还能安装；没有像方案写的那样发布 `error` 状态。`migrationScheduled()` 只看存储模块的 `applying`：正常模式下位置记录里有 `pending` 只会出现在确认迁移之后。存储设置在选择位置时也检查更新是否正在安装，不必等到确认才失败；被拒绝的确认不会用掉这次选择。
- **A 也覆盖兼容版的受保护安装**（第 11 节起由安装器自己做，这段客户端实现已删除）：临时目录作为环境参数交给验签用的 PowerShell，由它传给安装器，宿主自己的环境不变。启动一分钟后只删除临时目录里 NSIS 自己命名、且一小时没变过的 `ns*.tmp`、`~nsu*.tmp`，目录空了才删目录本身。最初的实现在兼容版上从未生效，原因见第 10 节。

验证（macOS arm64，Node 24.16.0）：

| 项目 | 结果 |
|---|---|
| 桌面端单元测试 | 509 项通过，含新增的临时目录策略、编译期脚本、更新宿主、存储互斥、模板守护与平台用例 |
| 兼容版宿主测试 | 20 项通过，受保护安装以同卷临时目录启动，失败时还原 |
| 全仓类型检查、分层检查、打包测试 | 通过（打包测试 195 项） |
| 安装器烟测 | macOS 上编译通过：旧版、可见更新、破损产物、全用户、exe 版本不符共五个安装器；Windows 原生执行未做 |
| 编译期参数 | 用真实 electron-builder 构建确认 `APP_64` 传到脚本，缺应用目录时打包按预期失败 |

未通过、与本次无关：`eslint` 在 `browser/setup.ts` 与 `secure-storage-dialog.ts` 各报一处 `await-thenable`；前端 `canvas-lock-isolation.test.ts` 有两项失败。两者在换回 HEAD 版本的文件后同样出现，本次没有修改这些文件。

以上验证结果是首版实现时的；审查修正后的结果见第 10 节。

---

## 10. 审查后的修正

2026-10-18 对首版实现做了一次代码审查，报出 15 个问题，全部修正：

| 编号 | 问题 | 修正 |
|---|---|---|
| 1 | 临时目录 `<父目录>\MonkeyAI-update-temp` 的路径以安装目录 `<父目录>\MonkeyAI` 开头。旧版卸载程序从这里运行，上游的进程检查按「路径以安装目录开头」查杀且 PowerShell 那支不排除自己，于是卸载程序结束自己，跨卷用户每次更新都会失败 | 目录改为 `_<产品名>-update-temp`，选目录时按上游的规则再核对一次，任何路径会以安装目录开头时不切换；装在盘符根上同理 |
| 2 | 卸载程序启动不了而主程序还在时直接中止，没有任何恢复办法 | 启动不了照上游继续，只有运行后返回非零才中止 |
| 3 | 兼容版的 Node 16 没有 `statfsSync`，剩余空间查不到被当成空间不足，兼容版从未切换 | 查不到时照常切换，与数据位置迁移的约定一致 |
| 4 | 安装器找不到桌面外壳时直接启动应用，应用继承了换过的临时目录，一分钟后的清理把它删掉，应用的临时文件随之全部失败 | 客户端把原值放在 `MONKEYAI_RESTORE_TMP`、`MONKEYAI_RESTORE_TEMP` 里一起交给安装器；安装器在所有卸载做完后还原自己的环境再打开应用；应用启动时也会还原指向安装器临时目录的变量，覆盖兼容版与旧安装器 |
| 5 | 退出时是否切换看的是界面状态，SDK 在下载完成后复制 blockmap 失败时界面显示出错，退出时却照样安装 | 改看 SDK 的退出安装开关和是否拿到了安装包 |
| 6 | 确认迁移时要等设置文件夹权限的外部命令，这段时间里开始的安装检测不到 | 等待之后、标记迁移已排定之前再查一次，查完立即置位 |
| 7 | 兼容版的受保护安装在验签期间遇到关机取消不了 | 关机或排定迁移后置取消标记，验签完、回收运行时前后各查一次，之后的安装直接拒绝 |
| 8 | 兼容版验签期间整个主进程都换了临时目录，期间启动的终端等子进程一直用它 | 受保护安装接口加环境参数，只交给验签进程，由它传给安装器；验签自己的变量不能被覆盖 |
| 9 | 两个产品装在同一父目录时共用目录名，清理不判断是否在用 | 目录名按产品区分；清理只删一小时没变过的 NSIS 条目 |
| 10 | 只按盘符判断卷，目录联接或卷挂载会误判 | 按卷序列号判断，目录放在安装目录真实位置旁边，建好后再核对它确实在安装卷上 |
| 11 | 更新弹窗直接显示错误码，托盘入口被拒时没有任何反馈 | 弹窗改用会翻译错误码的显示；托盘被拒时弹原生对话框说明 |
| 12 | 编译期脚本的入口判断经软链或目录联接调用时静默不执行 | 改用仓库共用的 `scripts/is-main.mjs` |
| 13 | 带预发布后缀的版本，electron-builder 写进 exe 的第三段是 0，安装后永远核对不过 | 期望版本改为从本次构建的 exe 里读出，比较全部四段；`scripts/pe-file.mjs` 新增按资源目录读取文件版本；没有应用目录又带后缀时跳过版本比较 |
| 14 | 页面的离开确认取消了为安装发起的退出后，「正在安装」一直卡住，存储设置一直报更新正在安装 | 主窗口的 `will-prevent-unload` 在退出途中通知更新器，撤掉排队的安装回到已下载；迁移排定后拒绝安装的提示改为「下次启动时迁移」，退出被取消时也准确 |
| 15 | fork 守卫按参数名判断，以同名结尾的 `monkeyai://` 链接能让应用静默退出 | 改为同时要求 fork 建好的 IPC 通道与 `ELECTRON_RUN_AS_NODE`，同时覆盖以后任何别的 fork |

修正时实测确认的几件事（macOS arm64）：

- 关闭 RunAsNode 熔断的 Electron 44 里，守卫的原样判断在正常启动时为否，在被 fork 的实例里为是，实例以退出码 0 在 0.2 秒内退出。
- 用 electron-builder 自己的资源编辑函数给 Windows 版 `electron.exe` 写版本：`26.1017.2` 写成 26.1017.2.0，`26.1017.2-beta.1` 写成 26.1017.0.1；新的解析函数读回的值一致，245 MB 的文件用时 55 毫秒。
- 真实 electron-builder 构建中，exe 文件名经 `PRODUCT_FILENAME` 传到编译期脚本：exe 带版本资源时构建成功，不带时构建按预期失败。

修正后的验证：

| 项目 | 结果 |
|---|---|
| 桌面端单元测试 | 517 项通过 |
| 兼容版宿主测试 | 22 项通过，1 项需要 Windows PowerShell，按设计跳过 |
| 打包测试 | 196 项通过，含新的 PE 文件版本用例 |
| 全仓类型检查、分层检查、改动文件的 lint | 通过 |
| 安装器烟测 | macOS 上五个安装器与两个探针全部编译通过；Windows 原生执行未做 |

第 11 节把临时目录挪进安装器后，上表第 1、3、4、5、8、9、10 行的客户端实现已删除，第 14 行的监听在新 `main` 上不会触发，也已删除。

与本次无关、仍未通过：前端 `canvas-lock-isolation.test.ts` 的两项失败；全仓 lint 在 `browser/setup.ts` 与 `secure-storage-dialog.ts` 的两处报错。并行跑全部测试时，桌面端一项数据迁移回滚的用例偶尔超时，单独运行稳定通过。

仍待执行：Windows CI 上的 `pnpm --filter @monkeyai/desktop smoke:installer`，新增的断言覆盖换过临时目录的升级、安装器还原环境、exe 与本次构建不符、旧版卸载失败、卸载程序丢失；第 6 节的人工验证，尤其是安装在 D 盘、`%TEMP%` 在 C 盘时从 26.1016.8 升级；Windows 10 与 11 上的终端烟测；兼容版在 Win7 目标机上的受保护安装。

---

## 11. 变基到新 main 后的第二轮审查

2026-10-18 把分支变基到 `main` 953368bb 后做了一次完整审查。新 `main` 带来设备工作台、远程运行时、鸿蒙适配与运行时托管的终端。审查报出 15 个问题，核实后全部成立。

最大的调整是把 A 从客户端挪进安装器：

- 旧版卸载程序由新安装器用 `ExecWait` 启动，继承安装器此刻的环境。共享脚本 `apps/desktop/scripts/windows-update-temp.nsh` 在更新时判断安装目录与临时目录是否同卷。不同卷就把本进程的 `TMP`、`TEMP` 换到安装目录真实位置旁边的 `_<产品名>-update-temp`，`customInstall` 开头还原并收拾目录。
- 判断放在 `customInit`，它在 `initMultiUser` 读出安装目录之后执行。提权后的内层实例不继承外层的环境，同样经过这里自己再换一次。安装器自己的 `$TEMP`、`$PLUGINSDIR` 在启动时已经定下，不受影响。
- 所有运行新安装包的升级都生效，包括还停在 26.1015、26.1016 的客户端发起的这一次。客户端的 `update-temp.ts`、退出时改全局环境、启动时还原、一分钟后清理、给验签进程传环境的参数全部删除。
- 现代版与兼容版的安装器都引用这份脚本。

| 编号 | 问题 | 修正 |
|---|---|---|
| 1 | 卸载程序挪文件的目标是 `<目录>\nsXXXX.tmp\old-install\<相对路径>`。安装包里最深的相对路径有 117 个字符，安装目录的父目录超过约 96 个字符时目标超出 MAX_PATH。卸载程序随即回滚并返回失败，这些跨卷用户每次更新都会失败 | 换之前遍历安装目录，算出最长的相对路径，目录按 `CreateDirectory` 的限制多算 12 个字符。挪过去会超过 259 个字符就不换，日志记 `update-temp skipped reason=path-too-long` |
| 2 | 新 `main` 的页面在工作台视图里，退出时不等 beforeunload。`will-prevent-unload` 的监听、`quitCancelled`、`abortInstall` 永远不会触发 | 删除，连同测试 |
| 3 | 卸载失败的弹窗带了 `/SD IDOK`，静默的后台更新不再弹出，文案也只有中英文 | 与上游一样不带 `/SD`，并带上卸载程序的退出码。文案默认用上游各语言的 `$(uninstallFailed)`，上游缺简体中文，中文单独给 |
| 4 | UNC 与映射的网络盘没有排除，克隆盘的卷序列号可能相同 | 按卷的 GUID 路径比较，取自 `GetFinalPathNameByHandleW` 的 `VOLUME_NAME_GUID`。网络位置取不到 GUID，不换 |
| 5 | 兼容版的一分钟清理可能删掉正在验签的安装刚建的空目录 | 客户端不再建目录、不再清理 |
| 6 | `session-end` 永久置位。Electron 22 上重启管理器只要求关闭应用时进程并不退出，之后这次运行再也装不了 | 现代版按 `event.reasons` 跳过只有 `close-app` 的情况。其余情况撤掉这次退出的安装，60 秒后进程还在就恢复，迁移重启关掉的退出安装不恢复。期间的安装请求以错误码拒绝，状态保持已下载 |
| 7 | 清理只在启动一分钟后跑一次，又只删一小时以前的条目，刚结束的那次更新留下的永远删不到 | 安装器在 `customInstall` 开头还原时收拾一次，这时旧进程多半已退出；下次更新换目录前再收拾一次 |
| 8 | 新 `main` 的网页终端由运行时托管，Go 侧直接调用 `CreatePseudoConsole`，主进程 node-pty 的 `useConptyDll` 已不起作用。它还有暂停时泄漏读取线程、没有回退的问题 | 撤回 `modern.ts` 的改动。`install-modern.ts` 的 fork 守卫保留，防主进程里任何 fork |
| 9 | 兼容版接线测试的最后一条断言因为状态已经是出错才通过，不是因为取消生效 | 改为已下载时让会话结束再安装，断言没有进入验签、状态仍是已下载，过了宽限期能再装 |
| 10 | 烟测里 `launch-temp.txt` 的断言在 `ExecShellAsUser` 返回 ok 时必然通过，应用继承的是桌面外壳的环境；默认环境的可见更新也被换掉了 | 恢复默认环境的可见更新，断言同卷时不换，这同时证明卷查询能用。新增只给烟测的编译开关，同一个卷上也换：先用记下临时目录的替身卸载程序核对它继承到的目录，再用真卸载程序跑一遍，最后造一个深层文件核对路径太长时不换 |
| 11 | 换目录放在客户端，旧客户端发起的更新覆盖不到 | 挪进安装器，见上 |
| 12 | 客户端在 `will-quit` 里猜 SDK 会不会安装，再改全局环境 | 随第 11 条删除 |
| 13 | 编译期脚本的参数解析不严格，拼错名字会悄悄跳过哈希核对 | 改用 `node:util` 的 `parseArgs`，`strict: true` |
| 14 | `peFileVersion` 复制了一份 PE 头解析，已经和 `inspectPe` 不一致 | 抽出共用的 `peLayout`，两者都用它 |
| 15 | 取消安装的提示描述了不可能出现的迁移情形，只有中文，而且抛了三处 | 改为错误码 `update_session_ending`，由一个检查函数抛出；界面按码翻译，更新状态里的出错信息也按码翻译 |

换过的目录继承父目录的权限，与安装目录一致，卸载程序在里面运行不比在安装目录里运行多暴露什么。

验证（macOS arm64）：

| 项目 | 结果 |
|---|---|
| 桌面端单元测试 | 620 项通过 |
| 兼容版宿主测试 | 22 项通过，1 项需要 Windows PowerShell，按设计跳过 |
| 前端测试 | 1454 项通过 |
| 打包测试 | 204 项通过 |
| 全仓类型检查、分层检查、改动文件的 lint | 通过 |
| 安装器编译 | 烟测的六个安装器与探针、兼容版安装器都用真实 electron-builder 编译通过，警告按错误处理；Windows 原生执行未做 |

仍待执行：

- Windows 上的 `pnpm --filter @monkeyai/desktop smoke:installer`。新断言覆盖同卷不换、换目录后卸载程序继承到它、装完还原并删目录、路径太长不换、卸载失败弹窗。
- 安装在 D 盘、`%TEMP%` 在 C 盘时从 26.1016.8 升级的人工验证，`install.log` 应出现 `update-temp redirected`。
- 兼容版在 Win7 目标机上的更新。

## 12. 主动安装、取消与缓存恢复（2026-11-04）

Windows 的 `autoInstallOnAppQuit` 固定为假。“以后自动下载更新”只决定下载，不授予安装权限。“稍后安装”保存 24 小时提醒，普通退出保留安装包。只有用户点击“重启并安装”后，宿主才在运行时收尾后的 `will-quit` 启动 NSIS。

会话结束通知同时清空宿主队列与控制器请求。取消恢复“已下载”，旧调度和安装回调失效。请求、调度与启动安装器前都检查宿主条件。进程在 60 秒宽限期后仍运行时，允许用户重新请求安装，不自动重试。

重启后，检查更新成功再恢复缓存。`windows-updater.ts` 复用 SDK 的 sha512 校验、下载记录和就绪事件；缓存缺失或无效时不转成网络下载。恢复不清除稍后选择，校验期间不允许并行下载。此恢复只覆盖本项目发布的完整 NSIS 包，依赖当前更新源检查成功。

本机验证：144 项更新、界面、运行时收尾与数据迁移回归通过；现代桌面、Win7 桌面和 Web 类型检查、改动代码 lint、分层检查通过。真实 Electron HTTP 烟测通过 12 个场景，其中 6 个覆盖 Windows 缓存恢复、文件或元数据缺失/损坏、新版本不匹配；夹具未运行安装器。

尚未发布。本轮未执行 Windows / Win7 实机的关机、注销与原生安装验证。
