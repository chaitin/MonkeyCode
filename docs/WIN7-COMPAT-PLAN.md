# Windows 7 兼容版：技术方案

状态：方案草稿，未实施。2026-10-15，按 `main`（94f899ff，引擎子模块 95da852）写成。

目标：给 Windows 7 SP1 x64 出一个独立安装包（MonkeyAI Legacy），登录、会话、文件操作、搜索、终端和命令执行都在本机，业务代码与现代版共用。

本方案取代 `feat-win7` 分支（f268817a）。那个分支基于 `6c30132a`（26.912.6），比现在的主线落后 525 个提交，试合并有 27 个文件冲突。分支的路线和大部分构建材料仍然可用，代码不直接合并，从 main 新开分支按第 5 节的清单搬运。分支上的 `docs/WIN7-ADAPTATION-PLAN.md` 保留作调研背景，补丁基线、更新验签和验收矩阵的论证以它为准，本文只写变化和新的实施设计。

沿用的约束：

- 一个仓库、一条主线。Win7 差异放进独立入口和适配层，不复制业务代码，不长期维护分叉分支（`release-gate.mjs` 也要求发行提交在 `origin/main` 上）。
- 数据密钥、凭据的保护强度不因兼容版降低；更新包验签失败必须阻止安装。
- 现代版的行为不因兼容工作改变。先合进主线的改动（4.9 节）都要对现代版零行为差异。

---

## 1. 结论

1. **路线不变**：Electron 22.3.27（Chromium 108 / Node 16.17）独立宿主；Go 程序用 Win7 补丁工具链编译；Rust 程序用 Win7 目标编译；终端走 winpty。Electron 22 之后没有官方 Win7 版本，社区的新版 Electron Win7 移植都不成熟，不采用。
2. **与老分支相比，三处变化决定了工作量**：
   - 运行时已经从 TS 改成 Go（`apps/runtime`），Node 16 兼容只剩主进程和设计进程两处。老分支的 `runtime-compat` 大半作废。
   - 前端 CSS 一个月里从约 2.4k 行涨到约 1 万行，`color-mix()` 从 22 处涨到 287 处，主题还多了 16 套运行时切换的强调色。老分支"用 Tailwind 3 重新生成 + 预先算死颜色"的做法会在强调色上出错。本方案改为**对构建产物做后处理，并按主题选择器镜像展开颜色**（4.4 节）。
   - 主线新增了 4 项能力：设计、浏览器控制、Chrome 登录态导入、Office 预览。它们都不在 9 月确认的范围里，需要逐项定范围（2.2 节）。
3. **兼容约束要前移到主线 CI**。不这样做，按现在的迭代速度，每次发版都要为 Win7 返工。
4. 首版（不含设计能力和浏览器控制）粗估 31–47 人日；2 名开发加 1 名测试，约 4–6 周出候选版本（第 6 节）。

## 2. 范围

### 2.1 目标环境

| 项目 | 要求 | 依据 |
| --- | --- | --- |
| 系统 | Windows 7 SP1 x64（NT 6.1.7601），不做 32 位 | 9 月已确认 |
| 补丁 | KB3020369 + KB3125574（或等效完整更新）；SHA-2 支持 KB4490628 + KB4474419；KB3063858（`AddDllDirectory`） | 前两组是 Go 补丁工具链的系统基线；安装包和随包程序只有 SHA-256 签名，需要 SHA-2 支持；`AddDllDirectory` 是按系统目录安全加载 DLL 的前提，安装器以 5103 检查 |
| C 运行库 | Go 程序不依赖；Rust 程序和原生模块一律静态 CRT（`crt-static`），不要求另装 VC++ 运行库 | 现有 `office-preview-server.exe` 动态链接 VCRUNTIME140 和 UCRT，Win7 版必须改掉 |
| PowerShell | Win7 自带的 2.0 即可，不要求 WMF 5.1 | 引擎、字体枚举、更新验签都按 2.0 语法改写（3.6 节） |
| 浏览器 | 不依赖。浏览器控制需要 Chrome 125+，Win7 上的 Chrome 止于 109 | 见 2.2 节 |

安装器的前置检查（错误码 5101–5109）沿用老分支的 `apps/desktop-win7/build/installer.nsh`。检查不通过就停止安装并提示对应补丁，不在后台改系统。

### 2.2 功能范围

| 功能 | 9 月是否确认 | 首版建议 | 说明 |
| --- | --- | --- | --- |
| 登录、会话、流式回答、权限交互、文件读写、附件、资源同步（规则 / 技能 / 专家 / MCP）、终端、Git 改动、HTML 预览、内置浏览器、自动更新 | 已确认 | 包含 | 核心范围，与老分支相同 |
| Office 预览（`office-preview-server`，Rust） | 当时还没有这个功能 | 包含 | 需要 Rust Win7 构建（4.6 节）；读字体走文件，不依赖 DirectWrite |
| 设计能力（`apps/design-provider`：画布、媒体、设计 UI MCP） | 当时还没有这个功能 | **二期** | 依赖 sharp 0.35（要求 Node ≥ 20.9，N-API 9）、`@neplex/vectorizer`（导入 Win8+ API）、MCP SDK（Node ≥ 18）。首版不启动该进程，界面隐藏入口 |
| 浏览器控制（扩展 + Native Messaging） | 当时还没有这个功能 | **不做**，除非客户明确需要 | 扩展 `minimum_chrome_version: 125`，原因是 `worker.ts:32` 的 flattened 子会话（处理跨域 iframe）。要支持 Win7 只能把扩展降到 Chrome 109 并放弃跨域 iframe，或者要求用户改用 Supermium |
| 从 Chrome 导入登录态 | 当时还没有这个功能 | 不做 | 依赖 `node:sqlite`（Node 22.5+），而且 Win7 上的 Chrome 109 本身已停更 |
| 视频导出 MP4 | — | 自动降级 | Chromium 108 的 MediaRecorder 不支持 MP4，`isTypeSupported` 检查会让入口自动消失 |

功能裁减是范围变更，需要客户确认（第 9 节）。

## 3. 现状差距

### 3.1 Electron 22 缺的 API

| API（首个支持版本） | 位置 | 处理 |
| --- | --- | --- |
| `WebContentsView`、`contentView.addChildView`、`setVisible`（30） | `browser-host.ts`、`html-preview-host.ts`、`office-preview-host.ts`，共 11 处 | `platform.createView`；Win7 用 `BrowserView` + `add/removeBrowserView` |
| `webContents.navigationHistory`（32） | `browser-host.ts:141,142,288,290` | 并入 `createView` 返回的视图对象 |
| `protocol.handle`、`net.fetch`、全局 `Response`（25） | `index.ts:299-301`，`html-preview-host.ts:101`，`html-preview.ts:49-50` | `platform.registerAppProtocol` / `registerPreviewProtocol`；Win7 用 `registerStreamProtocol` / `registerBufferProtocol` |
| `net.fetch`（25） | `accounts.ts:418`，`images.ts:17`（还用到 `body.getReader()`） | 新增 `platform.fetch` |
| `will-frame-navigate`（25） | `index.ts:173`，`html-preview-host.ts:139,209`，`office-preview-host.ts:201`（按来源放行） | `platform.protectFrames(contentsId, allow?)`；Win7 用 `webRequest.onBeforeRequest`，注意每个 session 只能挂一个监听 |
| `webUtils.getPathForFile`（29） | `preload/index.ts:58,66` | preload 注入 `getPathForFile`；Win7 用 `File.path` |

`utilityProcess`、`debugger`、`capturePage`、托盘、通知、`webRequest` 在 22 里都有。`titleBarOverlay`（`index.ts:125`）和 CSS 里的 `env(titlebar-area-height)` 在 22 上的表现要在 Win7 上实测。

### 3.2 Node 16 的问题

**主进程启动即崩**，两处：

- `chrome-login.ts:7` 静态 `import { DatabaseSync } from 'node:sqlite'`，经 `browser-host.ts:13` 进入主包。
- MCP SDK 1.30 依赖的 `@hono/node-server` 在加载时执行 `class extends global.Request`，还用到 `Readable.toWeb`（Node 17）。浏览器控制和 `monkeyai-render` 的 MCP 服务都在主进程里。

**缺的全局 API**：`fetch` 一族（`Request`/`Response`/`Headers`/`FormData`/`Blob`）、`WebSocket`（`capability-kit/src/host.ts:25,98` 默认取全局，两个调用方都没传）、全局 Web Streams 和 `TextDecoderStream`（ACP SDK 的 `ws-stream`、MCP 客户端）、`structuredClone`（Node 17）、`AbortSignal.any`（20）、`AbortSignal.timeout`（17.3）。用到的地方集中在 `main/browser/*` 和 `apps/design-provider/src/*`。

**原生模块**：

| 模块 | Win7 / Node 16 情况 |
| --- | --- |
| node-pty 1.1.0 | 可用。`pty.node` 和 winpty 没有 Win8+ 导入；低于 build 18309 时自动走 winpty。npm 包里的文件摘要与老分支的 `node-pty-win7.lock.json` 一致 |
| sharp 0.35.4 | 不可用：要求 Node ≥ 20.9、N-API 9，`libvips-42.dll` 导入 `ProcessPrng` / `WaitOnAddress`。只有设计能力用它 |
| @neplex/vectorizer 0.1.0 | 不可用：`.node` 导入 Win8+ API。只有设计能力的 `media_vectorize_image` 用它 |
| electron-updater 6.8.9 | 能加载，但验签依赖 `ConvertTo-Json`，在 PowerShell 2.0 上会失败；失败后它只记一条警告就**跳过验签**（`windowsExecutableCodeSignatureVerifier.js:120-128`） |

### 3.3 Chromium 108 的前端问题

| 特性（Chrome 首个支持版本） | 现状 | 影响 |
| --- | --- | --- |
| `oklch()`（111） | 190 处，在 `theme.css`、`shadcn.css`；dist 里 197 处 | 主题色整条失效 |
| `color-mix()`（111） | CSS 里 287 处，分布在 24 个文件，其中 271 处带 `var()`；`currentColor` 9 处；TSX 里 1 处（`button.tsx:14`） | 边框、背景、悬停态大面积失效 |
| Tailwind `/透明度` 修饰 | dist 里有 92 个 `@supports (color: color-mix(...))` 回退块，回退值是不带透明度的实色 | 半透明遮罩、弱化色变成实色 |
| 运行时强调色 | `theme.css:129-310`，共 16 套 `[data-accent]` / `.dark[data-accent]`，设置页色块也在子树上挂这个属性 | 构建时只能按选择器展开，不能只算一套 |
| `scrollbar-width` / `scrollbar-color`（121） | 22 处 + 4 处，包括全局 `*` 规则 `theme.css:96-99` | 滚动条变回系统粗滚动条 |
| `subgrid`（117） | `session-controls.css:85,95` | 布局错位 |
| `field-sizing`（123） | `textarea.tsx:9` | 输入框不随内容长高 |
| `popover`（114） | `HtmlElementEditor.tsx:464` | 画布属性面板（属于设计能力，首版不涉及） |
| `lh` 单位（109） | `composer.css:427` | 小范围 |
| `URL.canParse`（120） | mermaid 依赖的 `@braintree/sanitize-url`、MCP SDK `shared/auth.js` | 运行到那条路径时报错 |

`:has()`、`@container`、`@property`、`@layer`、`dvh` 在 108 上都可用。我们自己的 JS 没有用到 108 之后的 API。Vite 默认目标 `baseline-widely-available` 相当于 chrome107，语法上不用额外降级。

### 3.4 Go 程序

| 程序 | 情况 |
| --- | --- |
| `ohmyagent` | `go 1.26`，用到 Go 1.25 新增的 `os.Root` 方法（`MkdirAll`、`Rename`、`Remove`、`Readlink`）；没有直接调用 Win8+ API |
| `monkeyai-runtime` | 干净 |
| `monkeyai-browser-host` | **`ipc_windows.go:15` 的 `windows.GetCurrentProcessToken()` 返回的是 -4 伪句柄，只有 Win8+ 认**，在 Win7 上会直接失败。改成 `OpenCurrentProcessToken()`，现代版行为不变 |
| `monkeyai-dpapi` | 干净（`CryptUnprotectData`） |

老分支打的 `os.Root.RemoveAll` 修正补丁：当前引擎已经没有调用方（老调用点 `monkeydesign_select_template.go` 已删除）。`engine-win7.mjs` 和 `verify-win7-package.mjs` 却硬性要求产物里链接了修正代码，没有调用方时链接器会把它剔掉，这条检查必然失败。补丁保留作保险，链接检查改成"有调用方才要求"。

### 3.5 Rust 程序

- **内嵌 ripgrep 14.1.1**：上游产物导入了 `WaitOnAddress`。老分支的 Rust 1.77.2 重编方案可以继续用；当前引擎的 `asset_windows.go`、`rg_windows_amd64.gz` 摘要与锁文件逐字节一致。
- **office-preview-server**：Rust 1.77 的路子走不通。依赖里 `image` 0.25.10 要求 1.88，`hashbrown`、`indexmap`、`tiff`、`subsetter`、`hyper-util` 等要求 1.85 / edition 2024，自家代码也用了 1.82 的 `is_none_or`、`repeat_n`。现有产物导入了 `ProcessPrng`、`WaitOnAddress`、`GetSystemTimePreciseAsFileTime`（都来自 Rust 标准库），并且动态链接 CRT。

### 3.6 PowerShell 2.0

- 引擎：老分支的 overlay（编码构造改 `New-Object`、工具说明改成 2.0 基线、剪贴板改 Windows Forms）在当前引擎上仍然逐字节适用。变化是 `internal/cli` 现在已经链接进 `cmd/ohmyagent`，剪贴板这处改写成了真正生效的代码。除此之外引擎没有新增 5.x 专有语法；Windows 默认 shell 已经改为 Cmd 工具。
- 主进程：`fonts.ts:29` 的 `[System.Drawing.Text.InstalledFontCollection]::new()` 是新出现的问题，在 2.0 上字体列表会是空的。
- 更新验签：见 3.2 节。老分支的严格验签适配（`update-signature.ts`、`publisher-dn.ts`、`update-file-lock.ts`）要保留。

### 3.7 打包门禁

| 门禁 | Win7 版会卡住的地方 |
| --- | --- |
| `toolchains.mjs:28-30,57-65` | 强制 `GOTOOLCHAIN=go1.26.9`，并核对每个产物的编译器都是 go1.26.9 |
| `package-manifest.mjs` | bin 清单、Resources 顶层白名单只有一份 |
| `package-fuses.mjs:16-25` | Electron 22 只有 0–6 号 fuse，`GrantFileProtocolExtraPrivileges`（29 起）会让 `@electron/fuses` 报错；asar 完整性校验在 Windows 上 30 起才生效 |
| `package-native.mjs` | Windows 要求 ConPTY 文件；sharp / vectorizer 按目标平台留一份 |
| `package.mjs`、`win-sign.mjs`、`update-feed.mjs`、`verify-release.mjs`、`version.mjs` | 写死了 `apps/desktop` 路径、产品名、单一更新路径和单一版本号 |
| `.github/workflows/desktop.yml` | 没有 Win7 矩阵项；`setup-go` 读 `apps/runtime/go.mod`，Rust 用 stable |

## 4. 设计

### 4.1 仓库结构

```text
apps/desktop/src/platform/     平台接口 + 现代实现（新增；主进程只经它调用版本敏感的 Electron API）
apps/desktop/src/main/         共享主进程业务，不出现版本分支
apps/desktop-win7/             Electron 22 入口、Win7 平台实现、Node 16 兼容层、NSIS 前置检查、builder 配置
apps/web/                      共享界面；新增 Win7 构建入口和 CSS 后处理
packages/ui/src/styles/legacy/ 仅 Win7 构建加载的回退样式（滚动条、field-sizing）
build/toolchains/              Go / Electron / node-pty / ripgrep / Rust 的锁文件与补丁（沿用老分支并更新）
scripts/*win7*                 Win7 构建、overlay、PE 导入检查、产物核验、Win7 目标机验收
```

平台接口放在 `apps/desktop` 里，不再像老分支那样单独建 `packages/desktop-core`。Win7 入口本来就以相对路径引用 `apps/desktop/src/main/index`，单独建包只会多出一套分层白名单。

### 4.2 平台接口

在老分支 `DesktopPlatform` 的基础上：去掉 `runtimeEntry`（运行时已是 Go 二进制），补齐主线新增的调用点。

```ts
interface DesktopPlatform {
  flavor: 'modern' | 'win7'
  features: { design: boolean; browserControl: boolean; chromeImport: boolean; officePreview: boolean }
  createView(ownerId: number, partition: string): NativeView           // 含 canGoBack/goBack 等导航方法
  registerAppProtocol(scheme, resolve): void
  registerPreviewProtocol(partition, scheme, handler): void
  protectFrames(contentsId: number, allow?: (url: string) => boolean): void  // office 预览按来源放行
  fetch(input: string, init?: RequestInit): Promise<Response>          // accounts / images
  verifyUpdateSignature?(publishers, file): Promise<null>               // Win7：PowerShell 2.0 严格验签
  installVerifiedUpdate?(publishers, file, args, sha512): Promise<void>
}
```

preload 另有一个 `getPathForFile(file)` 注入点。`features` 关掉的能力，主进程不启动对应进程、不注册对应 MCP，界面按能力缺失隐藏入口；设计入口缺失时界面能否正常工作，需要在 P2 核对。

Win7 的 `protectFrames` 用 `webRequest.onBeforeRequest` 实现。一个 session 只能挂一个监听，所以同一 session 的规则要合并到一处（老分支的 `rulesFor` 已经这样做了），office 预览的来源白名单要并进去。

### 4.3 Node 16 兼容层

`apps/desktop-win7/src/compat/`，在 Win7 主进程入口最先执行，补齐以下内容：

- 全局 `fetch`、`Request`、`Response`、`Headers`、`FormData`、`Blob`：用 undici 5.29.0 加老分支的 CVE-2026-22036 回移补丁（`patches/undici@5.29.0.patch`）。
- Web Streams、`TextDecoderStream`：从 `node:stream/web` 挂到全局。
- `structuredClone`、`AbortSignal.any`、`AbortSignal.timeout`、`Readable.toWeb`、`URL.canParse`。
- `WebSocket`：由 `ws` 提供，经 `capability-kit` 的注入参数传入，不挂全局。

MCP SDK / hono 是 G0 必须验证的一项：补齐全局 `Request` 之后 hono 能不能在 Node 16 正常工作。不行的话，Win7 版把浏览器 MCP 和 `monkeyai-render` 的 HTTP 传输换成直接基于 `node:http` 的薄封装，SDK 只用协议层。

electron-vite 对 Win7 入口显式设置 `target: 'node16.17'`，与老分支相同。

设计进程首版不启动，所以兼容层只需覆盖主进程和 preload。二期做设计能力时，设计进程要先装同一个兼容层，sharp 换成支持 Node 16 的版本（0.32.x，其 libvips 在 Win7 上能否加载需要验证），vectorizer 用 Win7 目标重编或者关掉这个工具。

### 4.4 前端：构建后 CSS 处理

不再像老分支那样用 Tailwind 3.4 重新生成一份 CSS。Win7 构建与现代版走同一套 Tailwind v4 流程，再对**产物 CSS** 跑一遍 PostCSS 后处理，类名语法不会随 v4 演进而漂移。处理步骤：

1. **静态颜色**：`oklch()` / `oklab()` 换成 `rgb()`。
2. **带变量的 `color-mix()`：按主题选择器镜像展开。**
   - 收集所有定义主题变量的规则：`:root`、`.dark`、16 套 `[data-accent=…]` / `.dark[data-accent=…]`，以及组件 CSS 里静态定义的变量（如 `styles.css:388` 的 `--mk-muted`）。
   - 每个不同的 `color-mix(...)` 表达式换成 `var(--w7-mix-<hash>)`。
   - 在**每一条**会改变其输入变量的规则里，按该规则所处的上下文（基础主题 + 覆盖）算出取值，写进同一个选择器。
   - 变量逐级继承，这样根元素上的强调色切换、设置页子树里的色块预览都能取到正确颜色。`--primary-hover` 这类本身由 `color-mix` 定义的主题变量，也按同样方式处理。
3. **Tailwind `/透明度`**：去掉 `@supports (color: color-mix(...))` 分支，透明度变体同样按第 2 步展开，不再退回实色。
4. **无法静态求值的直接报错，不静默放过**：`currentColor`（9 处）、内联 `style` 动态设置的变量、带回退值的 `var(--x, #...)` 里引用了未知变量。`currentColor` 的几处在源码里改用显式变量；现代版效果不变，这项改动直接进主线。
5. **回退样式**（`legacy/`）：`::-webkit-scrollbar` 实现细滚动条；`field-sizing` 用老分支的 `useFieldSizing` hook；`subgrid` 两处给 `@supports not` 的网格回退；`lh` 换成固定 `em`。
6. **JS polyfill**：Win7 入口引入 `URL.canParse`；Vite `build.target` 设为 `chrome108`。

现代 CSS 进主线时就要挡住 Win7 处理不了的写法，新增 `pnpm check:win7-css`：

- 用同一个后处理器跑一遍现代产物，遇到第 4 步的报错项就失败；
- 用浏览器兼容数据核对 Chrome 108 不支持、又不在已处理清单里的属性。

先作为报告接入 CI，Win7 版立项后改为阻断，这样新 CSS 带来的问题在提交时就能发现，不用等到出包。

### 4.5 Go 工具链

- 首版随包的 Go 程序只有引擎和运行时。浏览器连接程序和 DPAPI 程序只服务于首版不做的浏览器控制和 Chrome 登录态导入，不随包；以后启用这两项时按同样方式加入。Go 程序统一用 XTLS/go-win7 `patched-1.27.1` 编译，沿用老分支的 `go-win7.lock.json`（各宿主平台的 SDK 归档摘要）。参数：`GOOS=windows GOARCH=amd64 GOAMD64=v1 CGO_ENABLED=0 GOTOOLCHAIN=local`。所有模块的 `go` 指令最高是 1.26，1.27 都能编译。
- 想让 Win7 版和现代版保持同一个 Go 版本，可以换用 thongtech/go-legacy-win7 的 `v1.26.9-1`。但老分支的锁文件、补丁和删除探针都是围绕 XTLS 建的，换的话要重做这部分验证。建议首版继续用 XTLS，G0 阶段再评估。
- `toolchains.mjs` 增加按 flavor 指定的工具链：Win7 用补丁 SDK 的 GOROOT，期望版本是 `go1.27.1`，现代版不变。
- 引擎 overlay（PowerShell 2.0 改写 + ripgrep 替换）沿用老分支的做法：不改子模块、锁定前后摘要、检查产物里确实链接了新代码。引擎升级导致 overlay 的源文件变化时，CI 的 Win7 引擎构建会失败，提示重新审查锁文件。
- `os.Root.RemoveAll` 修正补丁保留，链接检查改为有条件（3.4 节）。

### 4.6 Rust 工具链

两个 Rust 程序都改在 **Windows CI runner 上用 MSVC 原生构建**，不再用 cargo-xwin 加自行归档的 SDK。老分支的 `win7-sdk.lock.json` 标着 `vendorOriginVerified: false`，SDK 来源一直没法证明，这是它 G3 的硬阻塞。runner 自带的 Visual Studio 正是微软官方来源。

| 程序 | 工具链 | 参数 |
| --- | --- | --- |
| ripgrep 14.1.1 + PCRE2 | Rust 1.77.2（最后一个默认目标支持 Win7 的稳定版） | `x86_64-pc-windows-msvc`，`+crt-static`，`_WIN32_WINNT=0x0601`；源码、`Cargo.lock` 摘要沿用 `ripgrep-win7.lock.json` |
| office-preview-server | 固定日期的 nightly（与 1.89 同期） | `x86_64-win7-windows-msvc`（tier 3），`-Zbuild-std=std,panic_abort`，`+crt-static` |

两者产物都要跑 `win7-imports.mjs`，检查 PE 导入里没有 Win8+ API。tier 3 目标没有上游 CI 保障，所以 nightly 必须锁定日期，升级时重跑导入检查和 Win7 验收。nightly 构建不通过的备选是：stable 1.89 加 YY-Thunks 这类导入垫片库，由它补上缺失的 API。

### 4.7 安装、更新与数据隔离

沿用老分支的设计：

- 产品名 `MonkeyAI Legacy`，appId `com.chaitin.monkeyai.win7`，数据目录 `%APPDATA%\MonkeyAI Legacy`；与现代版数据不共享，也不自动迁移。
- 更新源 `…/win7/x64/`，由 `MONKEYAI_WIN7_UPDATE_BASE_URL` 配置；运行时覆盖用 `MONKEYAI_WIN7_UPDATE_URL`。现代版的变量影响不到 Win7 版。
- 严格验签：只用 PowerShell 2.0 能执行的命令输出结果，验签、读取产品信息和 SHA512 在同一把文件锁下完成，安装前重新核对 feed 摘要。发布者配置缺失就失败，不放行。
- 签名证书与现代版相同；Win7 机器必须先装 SHA-2 补丁。
- 版本号与现代版一致，同一个 tag 出两个 Windows 包。

Electron 22 有两项安全能力上的缺口，要写进交付说明：没有 `GrantFileProtocolExtraPrivileges` fuse；Windows 上的 asar 完整性校验不生效。

### 4.8 打包与 CI

在 `scripts/package.mjs` 上加 `--win7` 目标，改动集中在下面几个点：

1. `package-config.mjs`：解析 `win7` flavor。
2. 新增 `package-target.mjs`（来自老分支）：桌面目录、产品名、产物前缀、更新路径都按 flavor 取，替换 `package.mjs` 里约 18 处写死的 `apps/desktop`。
3. `toolchains.mjs`：Go 工具链按 flavor 取（4.5 节）。
4. `package-manifest.mjs`：清单按 flavor 取。Win7 首版的 bin 是引擎、运行时、office 预览及其字体映射；构建记录放进白名单里固定的 `build/` 条目。
5. `package-fuses.mjs`：期望的 fuse 集合按 flavor 取。
6. `package-native.mjs`：Win7 走老分支的 `native-win7.mjs`（只要 winpty 三个文件，核对锁定摘要）；首版不带 sharp 和 vectorizer。
7. `update-feed.mjs`、`verify-release.mjs`、`version.mjs`：多一个桌面包。
8. `desktop.yml` 加一个 Win7 矩阵项：Windows runner 上先构建 Rust（4.6 节），再构建 Go、前端、宿主，打出 NSIS 包，跑 `verify-win7-package.mjs`。现代 Windows runner 上的检查不能当作 Win7 验收。

日常 CI（`ci.yml`）增加：`check:win7-css`、Win7 宿主类型检查、Win7 引擎交叉编译（只编不跑，用来尽早发现 overlay 失效）。

### 4.9 先合进主线的改动

这些改动对现代版没有行为变化，可以先单独合入，缩小 Win7 分支的改动面：

1. `browser-native-host/ipc_windows.go`：`GetCurrentProcessToken()` 改为 `OpenCurrentProcessToken()`，用完关闭句柄。
2. `fonts.ts`：改成 `Add-Type -AssemblyName System.Drawing; (New-Object System.Drawing.Text.InstalledFontCollection).Families | % { $_.Name }`。
3. `chrome-login.ts`：`node:sqlite` 改为在调用时动态加载，避免主包一加载就崩。
4. 平台接口（4.2 节）和现代实现，主进程所有版本敏感的 Electron 调用都改走它。
5. `capability-kit`：两个 `CapabilityHost` 调用方显式传入 `WebSocket`。
6. 9 处 `currentColor` 的 `color-mix` 改用显式变量。
7. `check:win7-css`，以报告模式接入 CI。
8. OhMyAgent 上游：PowerShell 编码构造改为 `New-Object`，剪贴板改用 Windows Forms，两者在 5.1 上同样可用。合入上游后，overlay 只剩工具说明文字和 ripgrep 替换两项。工具说明最好也改成按 `$PSVersionTable` 实际版本生成，这样 overlay 就只剩 ripgrep。

## 5. 从 feat-win7 搬什么

| 处理 | 内容 |
| --- | --- |
| 照搬（锁定摘要已核对与当前主线一致） | `build/toolchains/` 下 Go、Electron、node-pty、PowerShell、ripgrep 的锁文件和补丁，以及 `LICENSE.go`；`scripts/` 下 `win7-toolchain`、`powershell-win7`、`win7-imports`、`pe-file`、`native-win7` 及其测试；`.gitattributes`；`installer.nsh`、`powershell-probe.ps1`；`win7-acceptance.ps1` 和目标机探针；`update-signature.ts`、`publisher-dn.ts`、`update-file-lock.ts` 及其测试；`patches/undici@5.29.0.patch` |
| 改造 | `engine-win7.mjs`（`engine-thinking` 已改为 `syncEngineModels`；RemoveAll 链接检查改为有条件；扩展到运行时，按随包清单编译 Go 程序）；`ripgrep-win7.mjs`（改为在 Windows 上用 MSVC 构建）；`verify-win7-package.mjs`（按新清单核验）；`apps/desktop-win7/*`（版本、builder 配置、入口、平台实现）；平台接口（迁到 `apps/desktop/src/platform/`，补齐 4.2 节的方法）；`runtime-compat`（迁到 `apps/desktop-win7/src/compat/`，只服务主进程）；`use-field-sizing.ts`；`win7.yml` 并入 `desktop.yml`；Win7 兼容性列表和运维说明（按新版本重写） |
| 作废 | `apps/web/build/tailwind.win7.mjs`、`win7-classes.mjs`、`win7-css.mjs` 和 `tailwindcss-legacy` 依赖（改为 4.4 节的后处理）；`win7-sdk.mjs` 和 SDK 归档（改为 Windows 原生构建）；`packages/runtime` 的相关改动和 `runtime-entry.ts`（TS 运行时已删除）；`oauth.ts` 的改动（登录已移到 Go 运行时）；`runtime.ts` 里的 `utilityProcess` 启动方式；`docs/research/WIN7-*`（作为历史证据留在分支上） |

## 6. 实施阶段与工作量

以下是工程估算，不是承诺。G0 结束后按实测结果修订。

| 阶段 | 产出 | 人日 |
| --- | --- | --- |
| G0 可行性 | 按 2.1 节的补丁基线做好 Win7 虚拟机镜像；引擎和运行时用补丁工具链编出后在 Win7 上跑通；Electron 22 外壳加载当前主进程并到达登录页；hono / MCP SDK 在 Node 16 上的结论；office-preview-server 的 nightly Win7 构建与导入检查 | 4–6 |
| P1 主线前置 | 4.9 节的 1–7 项；第 8 项提交给 OhMyAgent | 2–3 |
| P2 宿主与 Node 16 | `desktop-win7` 移植、平台实现、兼容层、preload、严格验签、能力开关与界面隐藏 | 6–9 |
| P3 前端 | CSS 后处理器（含主题选择器镜像）、回退样式、`check:win7-css`、Electron 22 下的视觉回归（两种主题、16 种强调色、100% / 125% / 150% 缩放） | 6–9 |
| P4 工具链与打包 | Go / Rust / ripgrep / winpty 接入；`--win7` 打包目标与各门禁；`desktop.yml`；签名 | 5–8 |
| P5 集成验收 | 第 7 节的用例全部执行，修复问题 | 8–12 |
| **合计** | 首版候选（不含设计能力、浏览器控制） | **31–47** |

可选范围另计：设计能力约 6–10 人日（设计进程装兼容层、sharp 降级并在 Win7 验证、vectorizer 重编或关闭）；浏览器控制约 3–5 人日（扩展降到 Chrome 109、跨域 iframe 降级），而且 Chrome 109 本身已停更。

准入沿用老分支方案第 12 节：G0 通过前不承诺日期；G2（安装与更新）通过前不宣称自动更新可用；G3（可维护交付）通过前不作为正式版本交付。

## 7. 验收

沿用老分支的 W01–W12（安装、运行时 / 引擎、身份与取消、文件边界、附件、终端、UI、内置网页 / HTML、资源与外部工具、企业网络、更新、长时间运行与异常），新增：

| 编号 | 项目 | 通过条件 |
| --- | --- | --- |
| W13 | Office 预览 | docx / xlsx / pptx 预览正常；中文字体按 `%WINDIR%\Fonts` 正确匹配；服务异常退出后能重启 |
| W14 | 能力开关 | 关掉的能力在界面上没有入口，也没有报错；运行时不注册对应能力；日志里没有反复重启 |
| W15 | 强调色与主题 | 16 种强调色 × 两种主题，与现代版截图逐项比对，颜色差异在阈值内；设置页色块预览正确 |

环境：Win7 SP1 x64 补丁基线镜像（标准用户、中文系统）、只装 SP1 的裸镜像（只验证安装前检查能拦下并给出提示）、客户的企业镜像（代理、私有 CA、杀毒软件）。验收报告要记录系统信息、产物 SHA256 和逐项结果。截图反馈不能代替验收报告。

## 8. 风险与维护

| 风险 | 处理 |
| --- | --- |
| Electron 22 / Chromium 108 自 2023-10 起没有安全更新，而内置浏览器和 HTML 预览会渲染外部内容 | 交付说明写明适用场景和支持期限；内置浏览器只访问用户主动打开的地址；定期复核 Chromium 108 的已知漏洞，出现可远程利用的高危漏洞时暂停相关功能 |
| Go 补丁工具链是第三方修改过的标准库 | 固定归档摘要；文件边界类测试（W04、删除探针）每次都在 Win7 上跑 |
| Rust 的 tier 3 目标没有上游保障 | nightly 锁定日期；PE 导入检查；备选 YY-Thunks |
| hono / MCP SDK 在 Node 16 上不可用 | G0 验证；备选换成 `node:http` 的薄传输层 |
| 主线持续引入 Win7 不支持的写法 | `check:win7-css` 和 Win7 引擎交叉编译进日常 CI；每次发版两个 Windows 包同时构建 |
| 客户系统补丁不达标 | 安装器前置检查拦下并提示；不降低基线 |

维护要求：指定一名兼容版负责人；每次发版都在 Win7 镜像上跑一遍冒烟（W01、W02、W06、W07）；升级 Electron 之外的工具链、提高补丁基线、改动验签逻辑时，重跑全部用例。

## 9. 待客户确认

1. 首版范围按 2.2 节：设计能力放二期，浏览器控制和 Chrome 登录态导入不做。是否接受？
2. 目标机器能否满足 2.1 节的补丁基线？能否提供一份企业镜像或等效环境用于验收？
3. 机器数量和支持期限（Win7 版维护到什么时候）。
4. 更新源地址，以及 Win7 版是否走独立的发布节奏。
