# 自定义数据存储位置：技术方案

状态：首版已实现（第 9 节更新包缓存除外）。2026-10-15。方案按当时的 `main`（94f899ff）写成，实现与方案的出入见文末“实现说明”。

目标：用户在「设置」里指定一个文件夹，MonkeyAI 的全部本机数据都放到那里，包括账号、会话、普通对话工作区、引擎数据、技能与专家包、内嵌浏览器数据、日志和缓存。已有数据由应用迁移过去，迁移后原位置只留一个几百字节的位置记录。起因是 Windows 用户反馈 C 盘被 `%APPDATA%\MonkeyAI` 占满。

沿用的既有约束：

- 文件格式归写入方所有（[LOCAL-STORAGE.md](LOCAL-STORAGE.md) 的写入方标注）。会话 `meta.json` 归 runtime，桌面端不直接改写。
- 数据密钥不降级为明文；解不开时阻止使用，不生成替代密钥覆盖。
- renderer 没有持久状态、不能 import Node 内置模块，宿主能力经 `@monkeyai/host-bridge` 提供。
- `MONKEYAI_USER_DATA` 继续用于测试与多开。

---

## 1. 现状

### 1.1 数据位置只有一个入口

| 数据 | 路径来源 |
|---|---|
| 设备偏好、账号索引 | `prefs.ts:20`、`accounts.ts:92`：`app.getPath('userData')` |
| 账号 profile（会话、工作区、引擎、技能、浏览器操作记录） | `accounts.ts:93` 的 `profilesRoot()`；runtime 经 `--profile-dir` 接收（`runtime.ts:178`） |
| 引擎数据 | runtime 设置 `OHMYAGENT_CONFIG_DIR=<profile>/runtime/ohmyagent`（`engine/ohmyagent.go:172-180`），不写 `~/.ohmyagent` |
| 日志 | `logging.ts:54`：`<userData>/logs` |
| Chromium 数据（Cookies、缓存、内嵌浏览器分区、`Local State`、Crashpad） | Electron 按 userData 放置 |
| Windows 浏览器连接清单 | `<userData>/browser-host/`，注册表指向它（`native-registration.ts:24,55`） |

`index.ts:256-263` 在 ready 之前决定 userData：设置了 `MONKEYAI_USER_DATA` 就用它（打包版同样生效），否则开发版用 `MonkeyAI Dev`，正式版用 Electron 默认值（Windows 上是 `%APPDATA%\MonkeyAI`）。

实测（Electron 44，macOS）：ready 之前执行 `app.setPath('userData', X)` 后，`sessionData`、`crashDumps`（`X/Crashpad`）、Cookies、各类缓存与单实例锁都落在 X，默认目录不会被创建。

### 1.2 userData 之外仍写 C 盘的东西

| 位置 | 内容 | 本方案 |
|---|---|---|
| 安装目录 | 程序本体 | 安装时可选（`electron-builder.yml` 的 `allowToChangeInstallationDirectory`），不变 |
| `%LOCALAPPDATA%\@monkeyaidesktop-updater` | 下载的更新安装包 | 第 9 节，可选挪进数据目录 |
| `%TEMP%` | 粘贴附件（`attachments.ts:105`）、Office 预览（`office-preview-host.ts:181`）、引擎命令输出溢出（`vendor/ohmyagent/internal/tools/shell_output_capture.go:113`） | 都会清理，不处理 |
| pip、npm 等工具缓存 | AI 在终端里运行命令产生 | 不属于本应用数据，不处理 |

### 1.3 搬走后会失效的绝对路径

| 文件 | 字段 | 后果 | 处理 |
|---|---|---|---|
| 会话 `meta.json` | `cwd`：普通对话为 `<profile>/workspaces/chat-*`（`session/creation.go:298-302`） | 历史能看，发送报 `workspace_missing`（`session/manager.go:1121`），文件面板打不开 | 第 6 节 |
| 会话 `meta.json` | `files[].path`（`store/filechanges.go:88`） | 文件变更列表点不开 | 第 6 节 |
| `replay.jsonl` | 附件 `file://` 地址（`store/attachments.go:66`）、工具卡片里的路径 | 网页端按 cwd 前缀判断，会当成外部文件（`apps/web/src/shared/workspace-path.ts`） | 第 6 节 |
| `experts/.packages.json` | `package_dir` | 就绪检查发现不一致后重新准备（`sync/resources.go:1256`），有短暂窗口 | 自愈 |
| `browser-host/registration.json` 与注册表 | 清单路径 | 启动时按新位置重新注册（`browser/setup.ts:87`） | 自愈 |
| 引擎会话记录、项目记忆 | 绝对 `cwd`；记忆按 cwd 哈希分目录 | 续会话时 runtime 显式传 cwd（`engine/ohmyagent.go:466-471`），引擎优先使用；普通对话的项目记忆对不上 | 已知限制 |
| 统计报告 `state.json` | `cwd` | 只用于抹掉报告里的路径 | 无影响 |

项目对话、选了文件夹的普通对话，工作目录都是用户自己的文件夹，迁移不碰。使用相对路径的文件（待发送队列、事件日志里的附件行、资源版本引用、画布文档）不受影响。

---

## 2. 确定的行为

- 「设置 → 存储」显示当前数据位置和占用大小，提供「更改位置…」，路径行可以在文件管理器中打开。迁回系统盘也是选一次位置（选中默认位置所在的文件夹即可），不单独提供「恢复默认位置」。
- 更改的流程：
  1. 选文件夹，主进程校验。
  2. 确认框列出目标路径、要复制的大小、目标剩余空间，以及"迁移完成后删除原位置数据"（默认不勾选，由用户主动选择）。
  3. 应用重启进入迁移窗口，复制并核对。
  4. 重启到新位置；勾选了删除时，确认可用后在后台删除旧数据。
- 迁移中可以取消。取消、失败或崩溃都回到原位置，原数据不动。
- 数据放在所选文件夹下的 `MonkeyAI` 子目录。所选文件夹本身就是 MonkeyAI 数据目录时（例如指回之前迁走后保留下来的旧数据），提供"直接使用这份数据"，不复制、不合并、不覆盖。重装系统或换电脑后指回旧数据目前走不通，见第 13 节的已知残留。
- 目标是空文件夹时，确认框里可以选"把现有数据迁移过去"（默认），也可以选"不迁移，在新位置重新开始"：新位置从空白开始、需要重新登录，原位置的数据原样保留，以后选回原来的文件夹就能切回去（实现时加入，见第 13 节）。
- 启动时数据位置不可用（移动硬盘未接、盘符变化），不会新建空目录，而是让用户选择重试、重新指定、改用默认位置或退出。
- 设置了 `MONKEYAI_USER_DATA` 时，存储页只显示位置，不允许更改。
- 设置里的更改入口只在 Windows 上提供，启动解析、迁移与恢复各平台通用（原定三个平台都提供，2026-10-16 调整，见第 13 节）。

---

## 3. 总体设计

```text
%LOCALAPPDATA%\MonkeyAI\       位置记录所在的应用文件夹（实现时挪出了数据目录，见第 13 节）
  data-location.json           当前位置、待执行迁移、待清理目录
  recovery\                    位置不可用时恢复界面的临时目录
%APPDATA%\MonkeyAI\            默认位置（开发版为 MonkeyAI Dev）；迁走并勾选删除后整个删掉
D:\MonkeyAI\                   用户选定的数据目录，即 Electron userData
  .monkeyai-data.json          数据目录标识
  accounts.json  prefs.json  Local State  profiles\  logs\  Partitions\  …
```

方案最初把位置记录放在默认数据目录里；实现时改到所有数据目录之外，下文 4.1、5.4、5.5 里与之相关的“保留 `data-location.json`”等细节以第 13 节为准。

整体移动 userData，而不是只搬 `profiles`，原因有三：

- 用户要求全部数据都放到新位置。
- `Local State` 保存着 Windows 上解开数据密钥所需的 OSCrypt 密钥，必须和 `auth.json` 放在一起。
- 内嵌浏览器分区和 Cookies 也在 userData 里。

| 模块 | 职责 |
|---|---|
| `apps/desktop/src/main/data-location.ts`（新） | 读写 `data-location.json` 与标识文件；启动时决定本次启动模式；校验目标 |
| `apps/desktop/src/main/data-migration.ts`（新） | 迁移模式：复制、核对、切换、取消与回滚；迁移窗口 |
| `apps/desktop/src/main/data-cleanup.ts`（新） | 正常启动后删除旧数据和迁移残留 |
| `apps/desktop/src/main/index.ts` | `256-263` 改为使用解析结果；迁移模式不进入 `onReady` |
| `packages/host-bridge`、preload | 存储页需要的宿主接口 |
| `apps/web/src/pages/settings/sections/StorageSection.tsx`（新） | 存储页 |
| `apps/runtime/internal/store`、`workspace` | 普通对话工作目录的路径修正 |

---

## 4. 位置记录与启动解析

### 4.1 `data-location.json`

```jsonc
{
  "version": 1,
  "dataDir": "D:\\MonkeyAI",          // 省略表示默认位置
  "dataId": "6c1e…",                  // 对应目标目录 .monkeyai-data.json 里的 dataId
  "pending": {                        // 待执行的迁移，由迁移模式读取
    "id": "…",
    "from": "C:\\Users\\u\\AppData\\Roaming\\MonkeyAI",
    "to": "D:\\MonkeyAI",
    "mode": "copy",                   // copy | adopt（直接使用已有数据）
    "createdTarget": true,            // 目标目录由本次迁移创建，失败时整体删除
    "deleteSource": true,
    "createdAt": "…"
  },
  "cleanup": {                        // 新位置启动成功后要删除的旧数据
    "dir": "C:\\Users\\u\\AppData\\Roaming\\MonkeyAI",
    "keep": ["data-location.json"]
  }
}
```

- 写法沿用 `prefs.ts`：先写临时文件再 rename。解析失败不当成空配置，按"位置不可用"处理。
- 只有主进程读写。renderer 经 IPC 发起更改，不能直接写路径。
- 卸载不删数据（NSIS 默认不删 AppData），重装后仍指向原位置。

### 4.2 数据目录标识 `.monkeyai-data.json`

内容为 `{ "dataId": "<uuid>", "createdAt": "…" }`，用来区分真正的数据目录和碰巧存在的空文件夹。

- 默认位置的老用户没有这个文件，首次正常启动时补写。
- 迁移时不复制标识，成功后在目标写入新的标识。
- adopt 模式下，有标识，或 `accounts.json` 与 `Local State` 同时存在，就认定为已有数据。采用时写入或更新标识，并同步 `dataId`。

### 4.3 启动解析

在 `index.ts` 中 `setName` 之后、`setupLogging`、`crashReporter.start`、`requestSingleInstanceLock` 之前同步执行。默认位置取 `join(app.getPath('appData'), app.getName())`，与现有开发版的写法一致。

```text
MONKEYAI_USER_DATA 已设置            → env 模式：用它，存储页只读
否则读取默认位置的 data-location.json
  pending 存在                       → migrate 模式（第 5 节）
  没有记录或省略 dataDir              → normal 模式：默认位置
  dataDir 是目录且标识的 dataId 匹配  → normal 模式：dataDir
  其余（不存在、标识不符、记录损坏）  → unavailable 模式（4.4）
```

- 绝不对 `dataDir` 执行递归创建，也不把不存在的目录交给 `setPath`。实测 Electron 44 的 `setPath` 不检查目录是否存在（与文档说法不同），ready 时 Chromium 会把缺的目录递归建出来，用户看到的就是一份空数据，会以为数据丢了。所以存在性和标识都由启动解析自己检查。
- 单实例锁按 userData 区分。每种启动模式都由同一份记录推出同一个 userData，第二次启动只会唤起已有窗口。

### 4.4 位置不可用

userData 临时指向 `os.tmpdir()/MonkeyAI-recovery-<路径哈希>`，ready 后弹原生对话框：

- **重试**：重新解析，可用则重启。
- **重新指定位置…**：选择一个带标识的数据目录，写回 `dataDir` 与 `dataId` 后重启。
- **使用默认位置**：清除 `dataDir`，提示"将以默认位置启动；原数据恢复后可在设置里切回"。
- **退出**。

如果 C 盘满到 Chromium 都无法启动，就在 ready 前用 `dialog.showErrorBox`（ready 前可用）说明原因，然后退出。

---

## 5. 迁移

### 5.1 发起（正常模式）

1. 存储页调用 `dataLocation:pick`。主进程弹出文件夹选择框，按 5.2 校验，返回 `{ target, mode, bytes, freeBytes, warnings }`。
2. 用户确认后调用 `dataLocation:apply(target, { deleteSource })`：
   - 主进程重新校验一次；
   - copy 模式下创建目标目录并收紧权限（5.6）；
   - 写入 `pending`，执行 `app.relaunch()` 与 `app.quit()`。现有的 `before-quit` 会等 runtime 停干净（`runtime.ts:439`）。
3. 有会话正在运行时，确认框提示这些任务会被中断，但不强制阻止。

### 5.2 目标校验

| 规则 | 说明 |
|---|---|
| 必须是绝对路径；Windows 拒绝 UNC 路径（`\\server\share`） | 网络盘上 SQLite 和文件锁不可靠 |
| 所选文件夹带标识时直接使用它（adopt）；否则目标为 `<所选>\MonkeyAI` | 不往盘根目录散落文件 |
| `<所选>\MonkeyAI` 已存在、非空且不是数据目录时拒绝 | 不合并 |
| 与当前数据目录不相同，也互不包含 | |
| 不能在安装目录（`dirname(app.getPath('exe'))`）、macOS 的 `.app` 包或系统临时目录内 | 更新和卸载会清理安装目录 |
| 能创建目录，并能写入、删除探测文件 | |
| 剩余空间 ≥ 待复制大小 × 1.05 + 512 MiB（`fs.statfs`） | adopt 模式不检查 |
| 目标是默认位置时（迁回系统盘），其中只能有 `data-location.json` 和迁移残留 | |

待复制大小由一次遍历得出，跳过 5.4 列出的可再生缓存。遍历在主进程里异步执行，可以中止，结果也用于存储页显示占用大小。

### 5.3 迁移模式

由 `pending` 触发。不启动 runtime、设计进程、托盘和主窗口。

1. userData 指向 `<to>\.migration\shell`。目标盘的空间已经校验过，C 盘满了也能启动；此时旧目录没有任何进程占用。
2. 打开迁移小窗口。它用独立的极简 HTML 与 preload，只提供进度订阅和取消；文案按 `prefs.json` 的 `locale` 取中文或英文。任务栏同步显示进度（`setProgressBar`）。
3. copy 模式：
   - 遍历源目录生成清单，记录相对路径、大小和类型；
   - 目录用 `mkdir` 创建，文件用 `copyFile(COPYFILE_EXCL)` 复制；
   - 符号链接按链接本身重建，不跟进去复制。Windows 上建符号链接需要开发者模式：目录链接建不了时改用 junction，文件链接建不了时记入报告，不中断迁移；
   - 遇到 `EBUSY` 或 `EPERM`（常见于杀毒软件正在扫描）时退避重试 3 次；
   - 长路径交给 Node 处理（fs 在 Windows 上会自动加 `\\?\` 前缀）；
   - 复制完重新遍历目标，按清单核对文件数和大小。
4. adopt 模式只核对标识。
5. 成功后：
   - copy 模式下在目标写入新的 `.monkeyai-data.json`；
   - 原子更新 `data-location.json`：`dataDir` 改为 `to`，清除 `pending`，按用户选择写入 `cleanup`；
   - 重启（`relaunch` 后 `exit`）。
6. 失败或取消时：
   - 清除 `pending`；
   - 删除本次复制的内容：`createdTarget` 为真时删整个目标目录（`.migration` 正被占用，留给下次启动清理），否则按清单删除；
   - 重启回原位置，存储页显示失败原因；
   - 迁移日志写在 `<to>\.migration\migration.log`，失败时复制一份到原位置的 `logs\`。
7. 中途崩溃后再次启动，`pending` 仍在，会重新进入迁移模式：先清掉上次的残留，再从头复制。首版不做断点续传，正确性优先。

同盘迁移可以按顶层条目 rename 来加速，列为后续优化，首版统一复制。

### 5.4 不复制的内容

以下内容不复制，按相对 userData 根目录计：

- 可再生缓存，根目录和每个 `Partitions/*/` 下都要跳过：`Cache`、`Code Cache`、`GPUCache`、`DawnGraphiteCache`、`DawnWebGPUCache`、`GrShaderCache`、`ShaderCache`；
- 根目录下的 `Crashpad`、`Singleton*` 和 `.migration`；
- 根目录下的 `data-location.json` 与 `.monkeyai-data.json`。

其余全部复制，包括 `Local State`、`Cookies`、`Partitions`、`logs`。

### 5.5 旧数据清理（正常模式）

在新位置正常启动、ready 之后执行：

1. 先确认数据确实可用：当前账号的数据密钥能用 `safeStorage` 解开，证明 `Local State` 已经一起到位；没有登录账号时跳过这一项。检查不通过就保留旧数据，并在存储页提示。
2. 删除前做安全检查：
   - `cleanup.dir` 与当前数据目录不相同，也互不包含；
   - `cleanup.dir` 不是盘符根目录；
   - `cleanup.dir` 是默认位置，或其中有 `accounts.json` / `Local State`。
   任一项不满足就放弃删除并记日志。
3. 后台删除 `cleanup.dir`。如果它是默认位置，只删除 `keep` 以外的条目。有文件被占用而删除失败时记录下来，下次启动继续。
4. 删除 `<dataDir>\.migration`。
5. 存储页显示清理进度和释放的空间。

### 5.6 Windows 访问权限

`%APPDATA%` 只有本人能访问。非系统盘根目录的默认权限通常允许本机其他账户读写新建的文件夹，而代码里的 `0o700` 在 Windows 上不起作用。因此创建 `<所选>\MonkeyAI` 后执行：

```text
icacls <dir> /inheritance:r /grant:r *<当前用户SID>:(OI)(CI)F *S-1-5-18:(OI)(CI)F *S-1-5-32-544:(OI)(CI)F
```

当前用户的 SID 用 `whoami /user /fo csv /nh` 获取。只收紧我们自己创建的目录；adopt 模式不修改用户已有目录的权限，只在权限过宽时提示。macOS 和 Linux 用 `0o700`。

---

## 6. runtime：普通对话的工作目录修正

实现时 `relocatedFrom` 改为按每次搬家的事件区间记录的 `relocations`，`InputPath` 不识别旧根目录，以第 13 节为准。

### 6.1 规则

`store` 新增 `relocateDefaultWorkspace(info *SessionInfo, profileDir string) bool`。以下条件全部满足时才修正：

- `IsDefaultWorkspace == true`；
- `cwd` 的父目录名是 `workspaces`，目录名以 `chat-` 开头；
- `cwd` 不在当前的 `<profileDir>/workspaces` 下；
- `<profileDir>/workspaces/<目录名>` 存在。

修正时把 `cwd` 改写为新路径，旧路径记入新字段 `relocatedFrom []string`（`json:"relocatedFrom,omitempty"`）。该字段去重，最多保留 8 个，可覆盖多次迁移。子会话继承了父会话的工作目录和标记（`session/manager.go:582`），按同一规则各自修正。

`Store` 构造时直接传入 `profileDir`，不从会话目录反推。

### 6.2 调用点

| 位置 | 处理 |
|---|---|
| `Store.plan`（`store/sessions.go:246`） | 修正后把 `valid` 置为 false：`load`（`sessions.go:298`）走完整重放，用新 cwd 重建 `replay.jsonl`，并写回新的 meta |
| `Store.summary`（`sessions.go:990`） | 只修正内存中的摘要，让会话列表显示新路径；写回由 `plan` 负责 |

修正只发生在 runtime 读取 `meta.json` 的地方，桌面端迁移代码不改 runtime 的文件。手动搬目录、用环境变量指定目录的情况也同样生效。

### 6.3 历史里的旧路径

- **附件**：`replay.jsonl` 里的附件地址由 cwd 加相对路径拼成（`store/attachments.go:66`），重放后自动正确。
- **文件变更**：工具输入里的绝对路径来自 `events.jsonl`。`resolvePath`（`store/filechanges.go:96`）增加 `relocatedFrom` 参数，落在旧根目录下的绝对路径改到新 cwd 下。
- **页面传来的路径**：`workspace.InputPath`（`workspace/workspace.go:59`）同样识别 `relocatedFrom`，聊天正文里旧路径的文件链接能打开新位置的文件。网页端按 cwd 前缀判断路径，runtime 统一换好后网页端不用改。
- **模型上下文**：其中的旧路径不改写。模型照旧路径读写时，如果旧数据已删就找不到文件；如果旧数据还在，属于工作区外访问，非完全放行模式下引擎会要求用户确认（`vendor/ohmyagent/internal/permission/permission.go:281`）。

### 6.4 不需要改的部分

- **续会话**：runtime 每次显式传入 cwd（`engine/ohmyagent.go:466-471`），引擎优先使用（`vendor/ohmyagent/internal/transport/stdio.go:1368-1392`）。
- **删除会话**：`removeDefaultWorkspace`（`app/app.go:399`）比对当前 profile，修正后照常工作；修正前的表现是不删目录，属于安全失败。
- **终端**：工作目录取自会话记录。

---

## 7. 宿主接口与设置页

### 7.1 宿主接口

契约在 `packages/host-bridge`，由 preload 实现，浏览器版降级为不支持。

| 方法 | 说明 |
|---|---|
| `dataLocation:get` | 返回 `{ dir, isDefault, source: 'default' \| 'custom' \| 'env', cleanup?: { dir, state, freedBytes }, lastError? }` |
| `dataLocation:size` | 异步统计当前位置的大小（与 5.2 共用遍历），可取消 |
| `dataLocation:pick` | 弹出文件夹选择框并校验，返回目标、模式、大小、剩余空间和警告；取消时返回 null |
| `dataLocation:apply` | 参数为 `(target, { deleteSource })`，主进程重新校验后写入 `pending` 并重启 |
| `dataLocation:open` | 在文件管理器中打开当前位置 |

错误码登记在 `@monkeyai/protocol` 的 `ErrorCode` 中，例如 `data_location_not_empty`、`data_location_nested`、`data_location_no_space`、`data_location_not_writable`、`data_location_network`，界面按错误码取文案。

### 7.2 存储页

在设置导航（`apps/web/src/pages/settings/SettingsSection.tsx`）中新增「存储」；诊断页"技术详情"里的数据目录保持不变。

页面内容：当前位置与占用大小、「更改位置…」按钮、上次迁移或清理的结果。

确认框需要说明：

- 应用会重启，正在运行的任务会中断；
- 旧数据会在什么时候删除；
- 工作区里写死了绝对路径的内容（例如 Python 虚拟环境）搬家后可能需要重建。

---

## 8. 文件改动清单

| 文件 | 改动 |
|---|---|
| `apps/desktop/src/main/index.ts` | 启动解析；迁移模式和兜底模式的分支 |
| `apps/desktop/src/main/data-location.ts`（新） | 位置记录、标识、启动解析、目标校验 |
| `apps/desktop/src/main/data-migration.ts`（新） | 迁移模式、复制与核对、迁移窗口 |
| `apps/desktop/src/main/data-cleanup.ts`（新） | 旧数据清理 |
| `apps/desktop/src/main/updater.ts` | 可选：更新包缓存位置（第 9 节） |
| `apps/desktop/src/preload/index.ts` | 暴露存储接口 |
| `packages/host-bridge/src/index.ts` | 接口契约与浏览器降级 |
| `packages/protocol` | 错误码 |
| `apps/web/src/pages/settings/SettingsSection.tsx`、`sections/StorageSection.tsx`（新）、`shared/i18n/locales/settings-{zh-CN,en-US}.ts` | 存储页 |
| `apps/runtime/internal/store/types.go`、`sessions.go`、`filechanges.go` | `relocatedFrom` 字段、路径修正、重放 |
| `apps/runtime/internal/workspace/workspace.go`、`app/workspace.go` | `InputPath` 识别旧根目录 |
| `docs/LOCAL-STORAGE.md` | 目录布局、写入方、`MONKEYAI_USER_DATA` 的说明 |
| 相关目录的 `guidelines.md` | 成员清单 |

---

## 9. 可选：更新包缓存

electron-updater 的下载目录是 `baseCachePath` 加上 `updaterCacheDirName`（见 `electron-updater/out/AppUpdater.js` 的 `getOrCreateDownloadHelper`），Windows 上为 `%LOCALAPPDATA%\@monkeyaidesktop-updater`。

可以在 `updater.ts` 中自行构造 `NsisUpdater`，传入一个重写了 `baseCachePath` 的 `ElectronAppAdapter`，把下载目录指向 `<userData>/updates`；旧位置的清理随 5.5 一起做。这部分改动独立，放在最后一期。

---

## 10. 实施顺序

1. **runtime 路径修正**（第 6 节）。可以单独发布；发布后，用环境变量换了目录的用户也能继续旧对话。
2. **位置解析、标识文件、不可用兜底**（第 4 节），不带界面。
3. **迁移模式、复制、宿主接口与存储页**（第 5、7 节）。
4. **旧数据清理、Windows 权限、更新包缓存**（5.5、5.6、第 9 节），以及文档更新。

---

## 11. 测试与验收

### 11.1 自动化

- **桌面端单测**（`apps/desktop/scripts/*.test.mjs`）：
  - 启动解析：env、pending、默认、自定义、目录不存在、标识不符、记录损坏；
  - 目标校验的各条规则；
  - 复制：嵌套目录、符号链接、跳过缓存、取消、注入 `EBUSY` 后重试、核对失败后回滚；
  - 清理的安全检查。
- **Go 单测**：
  - `store` 路径修正：`plan` 重建 replay、`summary`、子会话、多次迁移、条件不满足时不修改；
  - `resolvePath`、`InputPath` 识别旧根目录。
- **真实 Electron 冒烟**（参照 `smoke:resources`）：
  1. 准备旧位置的数据；
  2. 写入 `pending` 后启动，走完迁移模式；
  3. 再以正常模式启动，核对 `app:info.userDataDir`、旧会话能列出且 cwd 已修正、Cookies 仍在。

### 11.2 Windows 手工验收

- 已登录账号从 C 盘迁到 D 盘后，登录态和本机 MCP 配置都能用（数据密钥能解开）。
- 内嵌浏览器的网站登录态保留；浏览器扩展连接正常（注册表已指向新清单）。
- 旧的普通对话能继续发送；旧消息里的文件链接、文件变更列表能打开；终端在正确的目录。
- 勾选删除后 C 盘空间释放，`%APPDATA%\MonkeyAI` 被整个删除，位置记录在 `%LOCALAPPDATA%\MonkeyAI\data-location.json`。不勾选时手动删掉 `%APPDATA%\MonkeyAI`，应用仍从新位置打开。
- 迁移中取消或强制结束进程，再启动时回到原位置，数据完整。
- 拔掉移动硬盘后启动，出现兜底对话框，各个选项的行为正确。
- `icacls D:\…\MonkeyAI` 只列出当前用户、SYSTEM 和 Administrators。
- 工作区里有 `node_modules`（深路径、pnpm 符号链接）时迁移成功。

---

## 12. 已知限制与待定事项

- 普通对话的引擎项目记忆在迁移后对不上（引擎按 cwd 哈希存放，引擎在独立仓库维护）。
- 工作区里写死绝对路径的内容（例如 Python 虚拟环境）需要重建。
- 域环境的漫游用户配置下，`%APPDATA%` 会随用户漫游；在另一台没有该 D 盘目录的机器上会进入兜底流程。
- 待定：路径修正后的第一轮对话是否给模型补一句"工作目录已从 X 迁到 Y"。倾向不加，靠权限确认和删除旧数据兜底。
- 待定：`TEMP` 是否一并重定向到数据目录。倾向不做。

---

## 13. 实现说明（2026-10-15）

按第 10 节的前三期和第四期的清理、权限部分实现；更新包缓存（第 9 节）没有做。和方案的出入：

**模块划分**

- 没有单独的 `data-cleanup.ts`：旧数据删除、迁移残留收拾放在 `data-storage.ts`，文件操作（复制、核对、删除、执行迁移）放在 `data-transfer.ts`，纯逻辑（记录、标识、启动解析、目标校验）放在 `data-location.ts`。
- 确认框里"迁移完成后删除原位置的数据"默认不勾选。

**启动与位置记录**

- `setPath` 不检查目录（见 4.3），存在性与标识检查全在 `resolveStartup`。正式版默认位置取 Electron 原本的 `userData`，与之前完全一致时不调用 `setPath`。
- 读位置记录和数据目录标识遇到 `EBUSY`、`EPERM`、`EACCES`（杀毒软件扫描）时同步等待重试，不把一次占用当成记录损坏。
- 待执行迁移的目标在、但连临时目录都建不出来（只读、权限被改）时，和目标消失一样放弃这次迁移，从原位置启动，不让每次启动都报错退出。
- `cleanup` 是数组：上一次迁移的旧数据还没删完又迁一次时，两份都保留；迁回一个还没删掉的旧位置时，把它从待删里去掉；删除前发现某项已经是当前数据目录（或与之嵌套），直接去掉，不记为失败。
- 每次点「重试」都重读磁盘身份和位置记录。若仍需恢复，下一次提示、恢复操作和决定日志采用本轮结果。位置已保存但宿主报告自动重启失败时，提示手动重新打开。
- 记录读不懂时，恢复界面写新记录之前把原文件改名为 `data-location.json.bak`。
- 迁移失败时目标里只剩迁移窗口的临时目录（当时被 Chromium 占用），记为 `discard`，下次正常启动删一次后从记录里去掉；目标目录是那次迁移建的、因此变空就一并删除（`rmdir`，不递归）。

**宿主接口**

- IPC 通道为 `data-location:get|usage|pick|apply`。`pick` 返回主进程签发的 token，`apply` 只收 token、是否删除旧数据和是否在新位置重新开始，路径不经 renderer 回传；token 只能用一次，10 分钟过期。
- 没有「恢复默认位置」：默认位置在隐藏目录里，而且默认保留旧数据时那里常常还留着迁移前的数据，一键"恢复"会切回那份旧数据，与字面意思不符。迁回系统盘就是再选一次位置。
- 没有单独的 `open`：存储页的路径行沿用设置页已有的“在文件夹中显示”。统计不可取消，结果缓存 30 秒。
- 同一盘内也按复制处理，没有做 rename 加速。
- 某个旧位置的数据正在后台删除时，不能确认切到这个位置（`data_location_busy`），否则重启会打断删除、切过去的是删了一半的数据。
- 确认后写待迁移任务前若写不进默认位置（系统盘满），刚建的空目标一并收掉；重启前关掉“退出时安装已下载更新”，免得安装器结束迁移窗口。

**迁移窗口**

- 进度页是 data URL 的内联 HTML，没有 preload：主进程用 `executeJavaScript` 推进度，取消按钮触发窗口关闭，由主进程确认后中止。核对阶段和直接使用已有数据时不可取消。
- 迁移结果另写一份到最终数据目录的 `logs/data-migration.log`（成功写新位置，失败写原位置），包括没能重建的链接。
- 指向源目录内部的绝对链接（Windows 上 pnpm 的 junction）改指新位置；相对链接原样保留。
- 文件被短暂占用（上一个实例的子进程还没退干净、杀毒软件扫描）时按指数退避重试，总共约 5 秒。
- 迁移结束时位置记录写不进去（系统盘满或没有权限）：说明原因后退出，不自动重启，避免反复进入迁移；腾出空间后再打开会重新迁移。窗口本身出意外时也直接退出，原数据不动。

**旧数据删除**

- 删除前先确认每个 profile 的数据密钥都能解开（`dataKeysReadable`），包括移除账号时保留、不在账号索引里的 profile；确认不了记为 `credentials_locked`，下次启动再试。没有任何数据密钥时不需要确认，损坏的 `auth.json` 跳过。

**runtime**

- `NewStore` 原本就接收 profile 目录，签名没变。
- 修正后的重放只用来按新目录重算附件地址和文件改动；标题、模式、置顶、状态等按没搬家时的规则得出（meta 加上检查点之后的事件，见第四轮修正），避免没有事件的修改被重放覆盖。

**验证**

- 单元测试：`apps/desktop/scripts/data-location.test.mjs`、`data-storage.test.mjs`，`apps/web/test/storage-section.test.ts`，`apps/runtime/internal/store/relocate_test.go`。
- 真实 Electron：`pnpm --filter @monkeyai/desktop smoke:data-location` 在临时 appData 里跑迁移、重新开始、取消和恢复四种情形，在 `desktop.yml` 的 Windows 构建上执行（脚本本身各平台都能跑）。
- 仍需 Windows 真机验收第 11.2 节的各项，尤其是 `Local State` 随迁移后凭据可用、`icacls` 收紧权限、目录链接退回 junction。

**代码审查后的修正**

- 位置记录挪出数据目录：Windows 在应用自己的文件夹 `%LOCALAPPDATA%\<应用名>\data-location.json`，恢复界面的临时 userData 是同一文件夹下的 `recovery\`；其他平台应用数据目录下的同名目录就是默认数据目录，记录放在它旁边的 `<应用名>.location.json`，恢复目录是 `<应用名>.recovery`。都不放共享的系统临时目录，也不平铺在 `%LOCALAPPDATA%` 根下。默认目录不再需要“保留位置记录”的特殊处理，删除旧数据就是删掉整个旧文件夹；用户手动删旧文件夹也不会丢失指向新位置的记录。
- 进度页的取消按钮改为改页面标题通知主进程：页面自己 `window.close()` 会直接销毁窗口、不触发 `close`，复制会在没有窗口的情况下继续。窗口被别的途径销毁时按取消处理。冒烟测试在真实 Electron 里点这个按钮。
- 复制开始前在目标写 `.monkeyai-incomplete`，位置记录切过去之后才删掉（见第三轮修正）：中途断电或拔盘留下的半截副本不会被认成数据目录，再选这个位置时清掉重来（只清归迁移所有的内容，见下一节）。
- 迁移窗口先等发起迁移的实例（记录里的 `pid`）退干净再读源目录，最多 60 秒，超时报 `data_location_in_use`；避免旧实例退出的十几秒里用户再打开应用、在源目录还被写时开始复制。
- 只读目录（Go 模块缓存之类）复制时先按属主可写建出来、复制完改回原权限；删除时先给目录加属主权限。删除改为逐项进行、一次一个文件操作，不占满 libuv 线程池拖慢主进程的其他文件读写。
- 待删项记下 `for`（那次迁移的目标），只在当前数据目录就是它时才删；从恢复界面换到别处后不再执行，宁可留着旧数据。确认迁移后取消尚未开始的删除。数据密钥读不了（被占用、没有权限）视为无法确认，不删。
- 位置记录读不出来时，清理、收拾残留和确认迁移都不再拿“没有记录”去覆盖它，确认迁移报 `data_location_record`。写记录遇到短暂占用会重试，失败时不留临时文件。复制和核对都完成、只有写记录失败时保留副本，下次启动清掉重来。
- 安全检查按真实路径比较（软链接、目录联接、8.3 短名归一）。非 Windows 平台校验目标能建符号链接，Linux 上 FAT32 / exFAT 会让 Chromium 单实例锁失败，报 `data_location_unsupported`。系统杂项（`.DS_Store`、`Thumbs.db`、`desktop.ini`）不算目标“已有内容”。
- 自定义位置启动后不补写标识（启动时已核对过，读不到只会是暂时的）。AppImage 按原文件路径重启。弹出的错误一律按错误码取文案。
- runtime 按事件序号区分搬家前后：搬家后模型照旧路径写到旧位置的文件如实记成旧路径，文件列表能找到对应的工具调用（区间的做法见下一节）。

**第二轮审查后的修正**

- 目标里的内容按归属处理。迁移窗口复制前重新校验目标：必须还是真实目录（不是链接），按真实路径不和源目录嵌套，不是删到一半的旧目录，根下只有可清理的残留（迁移临时目录、写入探测文件、系统杂项）和之前没复制完的内容。其他条目都当用户的，确认之后才放进去的也一样：有就放弃这次迁移，一个文件都不删。回滚和下次启动的收拾按同样的规则只删归迁移所有的条目。（当时按“与源目录根下同名”认之前没复制完的内容，第五轮改成暂存目录加记下的名字。）
- `.monkeyai-incomplete` 最后删。回滚删到一半失败（文件被占用）时它还在，半截副本不会被认成数据，下次启动按同样的规则接着删。还剩认不出归属的条目时标识也留着。
- 删除旧数据前先在旧目录写 `.monkeyai-deleting`，整个目录删完它才没。删到一半失败或重启后，这个目录不再算数据：设置里选它报 `data_location_busy`，确认后重启前才开始删的也会在迁移窗口里拒绝，恢复界面不接受它，记录指向它时进恢复界面。下次启动从删除中的状态接着删，不再要求认得出是数据。
- 默认位置删到一半时（迁走时选了删除，删到一半失败；之后新位置不可用，在恢复界面改用默认位置，或者位置记录丢了），启动前把它改名挪到旁边（`<默认位置>.deleting-<随机>`）并登记为待删，从一份新数据开始。挪不动时进恢复界面（见第四轮修正）。
- runtime 每次搬家记一条 `relocations`：旧工作目录，以及它作为工作目录期间的事件序号区间（上一次搬家之后到这次搬家时的最后一个事件）。只有落在某个区间里的事件才按那个旧目录换算；第二次搬家不会把第一次搬家之后写到第一个旧位置的路径改到当前目录。
- 页面传来的路径不再按旧目录换算（`workspace.InputPath` 保持原样）。旧数据没删时，旧路径指向的就是旧位置上的那份文件；换到当前目录会静默打开另一份内容可能不同的文件。

**第三轮审查后的修正**

- 复制核对完成后先写位置记录，再删 `.monkeyai-incomplete`。原来顺序相反：记录写不进去（系统盘又满了）或两步之间断电时，目标里留下一份不带标识的完整副本，下次启动重新迁移会把它当成用户的文件拒绝（`data_location_not_empty`），迁移永远完成不了。现在记录写不进去时副本带着标识，下次启动清掉重来；记录已经切过来、标识没删掉时，正常启动会把当前数据目录里的这个标识删掉。
- 数据目录不能把位置记录和恢复用的临时目录包进来，也不能放进恢复用的临时目录（`data_location_reserved`）。Windows 上选 `%LOCALAPPDATA%` 时目标正好是位置记录所在的 `%LOCALAPPDATA%\MonkeyAI`，原来确认后会把记录写进新目标，重启后迁移失败。
- 复制成功时，原来登记为“迁到源目录后再删”的旧数据改成“迁到新目标后再删”：它们的内容已经随源目录一起核对着复制过来。原来连续迁移（A→B 勾选删除 A，A 还没删又从 B 迁到 C）时，删 A 的登记在 C 上永远不会执行，被悄悄丢掉。直接使用已有数据时目标与源目录无关，登记保持原样。
- 检查能否写入时，目标还不存在就在上级建一个临时文件夹来试，和确认后的操作一致：Windows 的系统盘根目录允许建文件夹、不允许直接建文件，原来在上级直接写探测文件会误判为不可写。
- 待迁移任务创建超过 5 分钟才进入迁移（重启没成功，用户过后才打开）时，不再按进程号等发起它的实例退出：那个实例早已退出，进程号可能已被别的程序复用，原来会白等一分钟后以 `data_location_in_use` 失败。
- 位置记录与标识文件写入时先落盘再改名，断电后不会出现改名生效、内容没写进去的空记录。把删到一半的默认位置挪开时，登记前重新读一次记录，两个实例同时启动不会冲掉对方的登记。
- 选中的文件夹本身就叫 MonkeyAI、而且是空的（或是之前没复制完的副本）时直接用它，不再变成 `MonkeyAI\MonkeyAI`。
- 恢复界面的日志在它自己的临时目录里，下次正常启动就删了：用户在恢复界面的决定（重试成功、重新指定、改用默认位置）另记到接下来要用的数据目录的 `logs/data-migration.log`。
- 文案：`data_location_busy` 说明也可能是上次没删完；Windows 上“暂时无法确认登录凭据”的提示不再让用户解锁系统钥匙串；英文的链接数量按单复数显示。

**新增：不迁移，在新位置重新开始**

- 选中空文件夹时，确认框在"把现有数据迁移过去（推荐）"之外，多一个"不迁移，在新位置重新开始"。适合旧数据太大又不需要、想要一份干净数据，或者只是想把以后的数据放到别的盘。
- 待执行迁移的方式多一种 `fresh`：重启后在迁移窗口里完成，和复制一样先复查目标、清掉之前没复制完的内容，写上数据目录标识后切换位置记录；不复制、不读源目录，所以也不等发起它的实例退出。窗口标题是"正在切换 MonkeyAI 数据位置"。
- 这种方式一律不登记删除原位置的数据，更早的待删登记也不带到新位置：原位置是那份数据唯一的去处。确认框写明当前数据留在哪里、以后选回它就能切回去（按"直接使用已有数据"）。
- 目标磁盘放不下现有数据时，选择框不再直接报"空间不足"：只要放得下一份新数据（512 MiB），就打开确认框，"迁移"不可选、默认选中"重新开始"；连 512 MiB 都没有时才拒绝。计划里多一个 `copyFits`，确认接口多一个 `startFresh`，主进程按选中的方式再查一次空间。

**第四轮审查后的修正**

- 删到一半的默认位置挪不开（里面的文件被占用、或位置记录写不进去）时，不再去掉删除中标识原地启动：那份数据的账号索引、`Local State` 可能已经没了，留下的加密凭据也解不开。现在保留删除中标识，进恢复界面说明原因，只提供重试（再挪一次）、重新指定和退出；记录指向一个删到一半的自定义位置时同样进恢复界面，单独说明原因。
- runtime 搬家后重建会话时，会话信息按没搬家时的规则得出：meta 加上检查点之后的事件。原来整份恢复检查点时的 meta、只保留重算的文件改动，检查点落后于事件日志时（最后一轮的事件记下了、meta 还没写），这之后的标题、错误状态会被覆盖，再按最新进度写回就永久丢了。

**第五轮审查后的修正**

- 复制改经暂存目录：先全部复制到目标里的 `.migration/copy`，核对完再把顶层条目（十几个）逐个改名挪到目标根下，同一个盘上只是改名。挪之前先确认根下没有同名条目（复制期间用户放进去的，不覆盖、放弃这次迁移），并把要挪的名字（连同随后要写的数据目录标识）记进 `.monkeyai-incomplete`。清理半截副本只删整个暂存目录和标识里记下的名字，不再按“与源目录根下同名”认归属：中断后用户放进目标里任何位置的文件都不会被删。剩下的窗口只有“挪到位”这几次改名之间被打断，再往刚挪过来的子文件夹里放文件。`discard[].partialFrom` 因此去掉，半截副本自己带着清理范围。Windows 上刚复制完的目录可能还在被杀毒软件扫描，挪到位的改名最多等约 20 秒。
- 恢复界面“重新指定…”和设置里直接使用已有数据走同一套检查：不在保留位置（安装目录、系统临时目录、位置记录与恢复用的临时目录）、不是删到一半的旧目录、认得出是数据、写得进去。原来能选中恢复用临时目录里的一份数据，下次正常启动删临时目录时连它一起删掉。启动后的各种收拾（删恢复用的临时目录、收拾失败迁移的残留）也一律跳过当前数据目录本身和包着它的目录。
- 默认位置上是没复制完的副本（带未完成标识、没有数据目录标识，例如迁回默认位置失败、回滚也没删干净，之后原位置不可用、在恢复界面改用默认位置）时，和删到一半的旧数据一样：标为删除中、挪到旁边登记为待删，从一份新数据开始，挪不开就进恢复界面。正常启动时只有数据目录标识在、并且和位置记录对得上，才删掉残留的未完成标识；没有标识的也不给它补标识。
- 设置里直接使用已有数据也要先确认写得进去（只读介质、没有写权限、Linux 上建不了符号链接的文件系统），不等重启后才发现应用用不了。
- 迁移窗口的失败说明补上“新位置里出现了其他文件”“正在删除或删到一半”“位置嵌套”“重启后找不到”几种原因，原来都显示成“复制文件时出错”。

**只在 Windows 上提供（2026-10-16）**

- 设置里的「存储」分区只在 Windows 上显示（`settingsSections`），主进程在其他平台上拒绝选位置和确认（`invalid_request`）。数据目录在「诊断」的技术详情里仍能看到。
- 要解决的是 C 盘被占满；Windows 上另有数据盘也最常见。macOS 通常只有一块内置盘，能换的基本是外接盘：拔掉后每次启动进恢复界面，exFAT 建不了符号链接会被拒，访问外接卷要过系统授权，已经交给 Squirrel 的更新在退出时仍会安装、会打断迁移窗口，这些都没有真机验收过。Linux 用户可以用 `MONKEYAI_USER_DATA` 或链接。
- 启动解析、迁移窗口、恢复界面和启动后的收拾仍各平台通用：没有位置记录时与之前完全一致，已有记录（内部测试留下的）照常生效。单元测试各平台都跑。
- 以后开放 macOS 或 Linux：放开 `apps/web/src/features/settings/sections.ts` 的 `settingsSections` 和 `data-storage.ts` 的 `requireChangeable` 两处，在 `desktop.yml` 对应平台上加跑冒烟，并补做该平台的真机验收（外接盘拔插、系统授权、退出时安装更新）。

**已知残留**

- 在选择框里选中一个仍保留着旧数据的位置，会按"直接使用已有数据"处理并在确认框里说明：切到的是那份旧数据，当前数据不复制过去、也不删除。
- 挪到位的那几次改名之间被打断（断电、拔盘）后、MonkeyAI 下次清理之前，用户往刚挪过来的子文件夹（如 `profiles/u1/`）里放了自己的文件，清理时会随记下的条目一起删掉。复制阶段被打断不受影响（内容都在暂存目录里）。
- 重装系统或换电脑后指回旧数据走不通：Windows 上新建的数据目录只给当前用户、SYSTEM 和管理员组权限，重装后是新账户，普通进程进不去（会提示没有权限，需要先在文件夹属性里取得访问权限）；即使进得去，登录凭据也解不开（Windows 上 `Local State` 里的密钥由系统账户加密，macOS 上在钥匙串里），账号会被锁住，重新登录也不行（`getDataKey` 不为解不开的旧密钥生成替代密钥），只能连本机数据一起移除账号。要支持这个场景，需要先做“重新登录时丢弃解不开的凭据、保留对话”。
- 没有识别云同步文件夹（OneDrive、iCloud 的“桌面与文稿”、`~/Library/CloudStorage` 等）。数据放进去后，按需下载会把不常用的文件换成云端占位，同步冲突也可能损坏数据库；是提示还是拒绝、认哪些服务，待定。
- 迁移后装回不认识位置记录的旧版本，旧版本会从默认位置启动；原位置的数据删掉了的话，看起来像数据没了（数据仍在新位置，装回新版本即恢复）。
