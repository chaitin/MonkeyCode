# Windows 7 兼容版：技术方案

状态：P1 已完成；P2/P3 已实现并通过本机验证；P4 已在 Mac 完成 26.1017.1 的交叉编译、签名与 NSIS 出包，源码为 d027aec3，验证见 4.23；P5 已准备验收工具与清单。没有真实 Win7 通过记录，G0/G2/G3 尚未通过。

试装已发现新建任务错误：旧包仍请求已关闭的设计能力。源码修复见 4.24；4.23 的签名包不包含修复，须重新出包后验收。

检查更新另发现主 frame 存活检测不兼容 Electron 22，修复见 4.25。该修复已纳入 `26.1017.2` 发布说明；重建 `v26.1017.2` tag 和出包时须包含修复提交 `5d6d5dfa`。

2026-10-15，原方案按 `main`（94f899ff，引擎子模块 95da852）写成。本轮基于 `247c77cf`，在 `feat-win7-compat` 独立提交。2026-10-17 已 rebase 至 main `14da3aab`。随后基于 main `09603447` 重打测试包。功能已由 PR #24 合入 main；4.22 在 main `fd919b89` 上修复首次安装 xwin 的失败。实施状态与验证边界见 4.9–4.25 节。

目标：给 Windows 7 SP1 x64 出一个独立安装包（MonkeyAI Legacy），登录、会话、文件操作、搜索、终端和命令执行都在本机，业务代码与现代版共用。

本方案取代 `feat-win7` 分支（f268817a）。那个分支基于 `6c30132a`（26.912.6），比现在的主线落后 525 个提交，试合并有 27 个文件冲突。分支的路线和大部分构建材料仍然可用，代码不直接合并，从 main 新开分支按第 5 节的清单搬运。分支上的 `docs/WIN7-ADAPTATION-PLAN.md` 保留作调研背景，补丁基线、更新验签和验收矩阵的论证以它为准，本文只写变化和新的实施设计。

沿用的约束：

- 一个仓库、一条主线。Win7 差异放进独立入口和适配层，不复制业务代码，不长期维护分叉分支（`release-gate.mjs` 也要求发行提交在 `origin/main` 上）。
- 数据密钥、凭据的保护强度不因兼容版降低。更新包原要求验签失败必须阻止安装；4.27 起兼容版不再在客户端核对签名，只靠 HTTPS 与更新源的 sha512。
- 现代版的行为不因兼容工作改变。先合进主线的改动（4.9 节）都要对现代版零行为差异。

终端迁移按[远程终端技术方案](REMOTE-TERMINAL-PLAN.md)实施。当前工作树已接入 runtime 和 Web，Desktop 的旧 node-pty 及打包依赖已删除，Go WinPTY 尚无目标机通过证据。迁移后由 Go runtime 持有 WinPTY，保留 DLL、agent、许可及签名；兼容构建继续使用补丁 Go 工具链和 CGO_ENABLED=0。完整程序还须验证新加入的 Goja 与 xterm 内核。Win7 作为控制端不依赖本机 ConPTY，作为执行端须完成 Go WinPTY 与目标机回收验收。不能通过移除终端能力来完成迁移，也不能直接删除现有 WinPTY 发行资源。

迁移验证同时覆盖 runtime 的 VT 状态及自动应答。WinPTY 必须显式配置原生 agent 超时，不能沿用 30 秒默认值；agent 无响应、尺寸调用阻塞和启动中关闭均须满足终端 3 秒、runtime 9 秒退出预算。Go context 取消不代表原生调用结束，free 必须等待在途调用收尾。创建删除并发、满额重连和活动终端列表按[补充验收](WIN7-ACCEPTANCE.md#终端迁移后的补充验收)执行。

---

## 1. 结论

1. **路线不变**：Electron 22.3.27（Chromium 108 / Node 16.17）独立宿主；Go 程序用 Win7 补丁工具链编译；Rust 程序用 Win7 目标编译；终端走 winpty。Electron 22 之后没有官方 Win7 版本，社区的新版 Electron Win7 移植都不成熟，不采用。
2. **与老分支相比，三处变化决定了工作量**：
   - 运行时已经从 TS 改成 Go（`apps/runtime`），Node 16 兼容只剩主进程和设计进程两处。老分支的 `runtime-compat` 大半作废。
   - 前端 CSS 一个月里从约 2.4k 行涨到约 1 万行，`color-mix()` 从 22 处涨到 287 处，主题还多了 8 种运行时切换的强调色（各有明暗规则，共 16 组）。老分支"用 Tailwind 3 重新生成 + 预先算死颜色"的做法会在强调色上出错。本方案改为**对构建产物做后处理，并按主题选择器镜像展开颜色**（4.4 节）。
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

P1 已隔离下表的 Electron 调用。表中业务位置仍保留，具体原生 API 由现代平台实现调用；Electron 22 实现留给 P2。

| API（首个支持版本） | 位置 | 处理 |
| --- | --- | --- |
| `WebContentsView`、`contentView.addChildView`、`setVisible`（30） | `browser-host.ts`、`html-preview-host.ts`、`office-preview-host.ts`，共 11 处 | P1 已统一经 `platform.createView`；Win7 后续用 `BrowserView` + `add/removeBrowserView` |
| `webContents.navigationHistory`（32） | `browser-host.ts` | 并入 `createView` 返回的视图对象 |
| `protocol.handle`、`net.fetch`、全局 `Response`（25） | `index.ts`，`html-preview-host.ts`，`html-preview.ts` | `platform.registerAppProtocol` / `registerPreviewProtocol`；Win7 用 `registerStreamProtocol` / `registerBufferProtocol` |
| `net.fetch`（25） | `accounts.ts`，`images.ts`（还用到 `body.getReader()`） | 新增 `platform.fetch` |
| `will-frame-navigate`（25） | `index.ts`，`html-preview-host.ts`（两处），`office-preview-host.ts`（按来源放行） | `platform.protectFrames(contentsId, allow?)`；Win7 用 `webRequest.onBeforeRequest`，注意每个 session 只能挂一个监听 |
| `webUtils.getPathForFile`（29） | `preload/bridge.ts`（两处） | preload 注入 `getPathForFile`；Win7 用 `File.path` |

`utilityProcess`、`debugger`、`capturePage`、托盘、通知、`webRequest` 在 22 里都有。`titleBarOverlay`（`index.ts:125`）和 CSS 里的 `env(titlebar-area-height)` 在 22 上的表现要在 Win7 上实测。

### 3.2 Node 16 的问题

**基线的主进程加载问题**，两处：

- `chrome-login.ts` 原先静态导入 `node:sqlite`，经 `browser-host.ts` 进入主包。P1 已改为 `readProfileCookies` 内同步 `require`；保留函数的同步接口。构建产物仅有函数内引用。
- MCP SDK 1.30 依赖的 `@hono/node-server` 在加载时执行 `class extends global.Request`，还用到 `Readable.toWeb`（Node 17）。浏览器控制和 `monkeyai-render` 的 MCP 服务都在主进程里。

**缺的全局 API**：`fetch` 一族（`Request`/`Response`/`Headers`/`FormData`/`Blob`）、`WebSocket`（P1 已将 `CapabilityHostOptions.WebSocket` 改为必填，现代桌面和设计进程显式传全局实现，兼容桌面由平台注入 ws）、全局 Web Streams 和 `TextDecoderStream`（ACP SDK 的 `ws-stream`、MCP 客户端）、`structuredClone`（Node 17）、`AbortSignal.any`（20）、`AbortSignal.timeout`（17.3）。用到的地方集中在 `main/browser/*` 和 `apps/design-provider/src/*`。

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
| `color-mix()`（111） | CSS 里 287 处，分布在 24 个文件，基线其中 271 处带 `var()`；P1 将 1 处 `currentColor` 改为变量，CSS 源码仍保留 8 处；TSX 里 1 处（`button.tsx:14`） | 边框、背景、悬停态大面积失效 |
| Tailwind `/透明度` 修饰 | dist 里有 92 个 `@supports (color: color-mix(...))` 回退块，回退值是不带透明度的实色 | 半透明遮罩、弱化色变成实色 |
| 运行时强调色 | `theme.css:129-310`，共 8 种强调色、16 组明暗规则（`[data-accent]` / `.dark[data-accent]`），设置页色块也在子树上挂这个属性 | 构建时只能按选择器展开，不能只算一套 |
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
| `monkeyai-browser-host` | P1 已将 -4 伪句柄改为 `OpenCurrentProcessToken()`，并用 `defer token.Close()` 关闭。SID、管道地址与访问控制不变；Win7 目标机尚未验证 |
| `monkeyai-dpapi` | 干净（`CryptUnprotectData`） |

初次审计时，旧引擎曾移除 `os.Root.RemoveAll` 的调用方，要求所有产物都链接修正代码会误报。当前门禁只在存在调用时检查句柄相对删除实现。4.5 节的 Librazy SDK 已包含该实现，不再依赖本地删除补丁。

### 3.5 Rust 程序

- **内嵌 ripgrep 14.1.1**：上游产物导入了 `WaitOnAddress`。老分支的 Rust 1.77.2 重编方案可以继续用；当前引擎的 `asset_windows.go`、`rg_windows_amd64.gz` 摘要与锁文件逐字节一致。
- **office-preview-server**：Rust 1.77 的路子走不通。依赖里 `image` 0.25.10 要求 1.88，`hashbrown`、`indexmap`、`tiff`、`subsetter`、`hyper-util` 等要求 1.85 / edition 2024，自家代码也用了 1.82 的 `is_none_or`、`repeat_n`。现有产物导入了 `ProcessPrng`、`WaitOnAddress`、`GetSystemTimePreciseAsFileTime`（都来自 Rust 标准库），并且动态链接 CRT。

### 3.6 PowerShell 2.0

- 引擎：老分支的 overlay（编码构造改 `New-Object`、工具说明改成 2.0 基线、剪贴板改 Windows Forms）在当前引擎上仍然逐字节适用。变化是 `internal/cli` 现在已经链接进 `cmd/ohmyagent`，剪贴板这处改写成了真正生效的代码。除此之外引擎没有新增 5.x 专有语法；Windows 默认 shell 已经改为 Cmd 工具。
- 主进程：P1 已将 `fonts.ts` 的 `::new()` 和成员枚举改为 `Add-Type`、`New-Object`、`ForEach-Object`。逐行输出和解析不变；PowerShell 2.0 目标机尚未执行。
- 更新验签：见 3.2 节。老分支的严格验签适配（`update-signature.ts`、`publisher-dn.ts`、`update-file-lock.ts`）要保留。（4.27 起只保留打包校验用的 `publisher-dn.mts`）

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

接口位于 `apps/desktop/src/platform/index.ts`，现代实现位于同目录的 `modern.ts`。P2 增加了实际宿主所需的配置与安全回调；业务仍不按版本分支：

```ts
type ProtocolHandler = (request: Request) => Response | Promise<Response>

interface DesktopPlatform {
  features: HostFeatures
  appName: string
  appScheme: string
  developmentAppScheme: string
  webDist: string
  updateUrlEnvironment: string
  userDataEnvironment: string
  WebSocket: typeof WebSocket
  designProviderEntry?: string
  terminalOptions?: { useConpty?: boolean; useConptyDll?: boolean }
  updateSecurity?: UpdateSecurity
  createView(ownerId: number, partition: string, options?: { detachWhenHidden?: boolean }): NativeView
  registerAppProtocol(scheme: string, handler: ProtocolHandler): void
  registerPreviewProtocol(partition: string, scheme: string, handler: ProtocolHandler): void
  protectFrames(contentsId: number, allow?: (url: string) => boolean): void
  fetch(input: string, init?: RequestInit): Promise<Response>
}
```

`NativeView` 暴露 `webContents`、bounds、圆角、可见性、释放与前进后退方法。浏览器指定 `detachWhenHidden`，隐藏时摘下，保留主线后台加载不抢焦点的行为；预览保持原挂载策略。圆角接口来自当前三个视图宿主的 `setBorderRadius` 调用；抽取时一并保留。Win7 使用 BrowserView，圆角接口无操作；可见性由挂载与摘下实现。

协议接口接受完整的 Request/Response 处理器。原草案的“路径或状态码解析器”无法直接保留 `247c77cf` 新增的资源重试、请求取消和错误响应释放，所以由 `main/web-protocol.ts` 继续维护这些行为，平台只注册处理器。

`protectFrames` 不传谓词时沿用主窗口规则：主 frame 交给业务导航，子 frame 仅允许 about:blank/srcdoc。传入谓词时检查所有 frame：HTML 预览传恒假谓词，Office 预览按来源放行。原 `main/preview-navigation.ts` 已移动为 `platform/frame-navigation.ts`。

HTML 导出使用 `offscreen: true` 的独立隐藏窗口，保持像素尺寸与透明度约定。页面就绪最多等待 20 秒；CDP 截图路径和 capturePage 备用路径各有五秒期限，失败携带具体阶段并回收窗口。平台烟测在切换临时窗口后重新激活宿主，核对导出图像的实际尺寸；本机构建机结果仍需 Windows CI 和 Win7 实机复验。

现代入口 `src/main-entry.ts` 先导入 `platform/install-modern`，再导入 `main/index`。前者在模块求值时安装平台，后者求值时平台已就绪。electron-vite 显式将入口命名为 `index`；`package.json` 的 `./out/main/index.js` 和产物路径均不变。平台读取与重复安装都有显式检查。

preload 的 `bridge.ts` 导出 `exposeHostApi(getPathForFile)`。现代 `preload/index.ts` 注入 `platform/preload-modern.ts` 的实现；沙箱 preload 仍构建成单文件。

不增加 `runtimeEntry` 或 `flavor`；运行时已是 Go，业务不需要版本标识。P2 的能力开关控制进程、MCP 注册与界面入口。`UpdateSecurity` 提供下载验签和锁内复验安装，并在启动安装器前调用宿主回收运行时。

`platform-boundary.test.mjs` 通过 TypeScript 符号检查 main/preload：禁止直用原生视图、导航历史、协议处理、网络 fetch、文件路径读取、frame 导航事件和 `WebFrameMain.isDestroyed`。平台返回的 NativeView 同名方法允许使用；别名、解构和下标访问纳入检查。

Win7 的 `protectFrames` 已用 `webRequest.onBeforeRequest` 实现。一个 session 只能挂一个监听，同一 session 的规则须合并；主窗口默认例外、HTML 全拒绝与 Office 来源白名单都须保留。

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
   - 收集所有定义主题变量的规则：`:root`、`.dark`、8 种强调色的 16 组 `[data-accent=…]` / `.dark[data-accent=…]`，以及组件 CSS 里静态定义的变量（如 `styles.css:388` 的 `--mk-muted`）。
   - 每个不同的 `color-mix(...)` 表达式换成 `var(--w7-mix-<hash>)`。
   - 同一元素上的变量先一起求值，再向子元素继承。子树覆盖底色时保留父级已求值的别名，不能把根上的 `--primary-text` 按子树的 `--primary` 重算。
   - 深色子树同时依赖本地底色与继承强调色时，按根主题补充混色规则。用 `:where` 限定根主题，保留子树强调色选择器的优先级。
   - 变量逐级继承，这样根元素上的强调色切换、设置页子树里的色块预览都能取到正确颜色。`--primary-hover` 这类本身由 `color-mix` 定义的主题变量，也按同样方式处理。
3. **Tailwind `/透明度`**：保留条件结构，把条件内静态混色换成受支持的 RGB，声明按第 2 步展开。这样保留组合条件与原有级联次序，不退回实色。
4. **无法静态求值的直接报错，不静默放过**：`currentColor`、内联 `style` 动态设置的变量、带回退值的 `var(--x, #...)` 里引用了未知变量。P1 仅将颜色来源和各状态均确定的 1 处改用显式变量。其余 8 处保留，原因见 4.9.1；P3 不能将它们算成固定颜色。

   混色依赖的同名变量跨越多个层（包括无层样式）、或来自匿名/嵌套层时，构建直接失败。当前求值器不实现完整 CSS 层叠；保留明确边界，避免按源码顺序算出错误颜色。单层定义与同层重开仍可转换。

5. **回退样式**（`legacy/`）：`::-webkit-scrollbar` 实现细滚动条；`field-sizing` 用老分支的 `useFieldSizing` hook；`subgrid` 两处仅在兼容产物换成独立四列网格；`lh` 换成固定 `em`。
6. **JS polyfill**：Win7 入口引入 `URL.canParse`；Vite `build.target` 设为 `chrome108`。

P1 已新增 `pnpm check:win7-css`，扫描 `apps/web/dist` 的全部 CSS，不改写产物：

- 默认打印摘要，写 `.cache/win7-css-report.json`，发现兼容问题或扫描错误也退出 0。
- `--strict` 在发现项、解析错误、读取错误或缺少 CSS 产物时退出 1。
- `--input <目录>` 和 `--output <文件>` 可覆盖默认路径。
- 固定特性表覆盖 oklch/oklab、color-mix、scrollbar-width/color、field-sizing、subgrid、lh 和原生 popover 选择器。
- color-mix 的互斥分类为 `static`、`variables`、`current-color`、`unknown-variables`。currentColor 优先，但仍保留同时发现的未知变量。
- `@supports` 等条件与声明分开标记；字符串、注释、URL 内容不误计入特性。

`win7-css.mjs` 导出特性表、`collectCustomProperties`、`classifyColorMix` 与 `analyzeStylesheets`。P3 的 PostCSS 后处理器可以直接复用 AST 输入与分类。JSON `schemaVersion` 为 1，保存发现项、表达式范围、文件位置、选择器与条件链、变量候选定义及递归缺失/循环原因。

“带变量”只代表 CSS 中找到了候选定义。报告不证明完整级联可求值，也不扫描 JS 内联 style。它没有引入浏览器兼容数据全集，不构成全量 Chromium 108 兼容证明。完整主题求值、CSS 转换和未覆盖特性的扩展检查留到 P3。

日常 CI 的 quality job 额外构建 Web、生成并归档报告，两个步骤都设置 `continue-on-error: true`。本地分类与 CLI 回归加入 `test:package`，随 `pnpm check` 执行。依赖只有已有 PostCSS 8.5.26 的直接声明和新增的轻量 `postcss-value-parser` 4.2.0。

### 4.5 Go 工具链

- 随包 Go 程序为引擎与 runtime；浏览器连接程序和 DPAPI 不进入兼容包。Win7 固定使用 [Librazy/go-legacy-win7 v1.27.3-1](https://github.com/Librazy/go-legacy-win7/releases/tag/v1.27.3-1)，发布提交为 `8b9d9bdc1884381aad9f0dcbd265efaff22eb5b7`。参数：`GOOS=windows GOARCH=amd64 GOAMD64=v1 CGO_ENABLED=0 GOTOOLCHAIN=local`。
- `go-win7.lock.json` 锁定仓库、发布提交、五种宿主归档、解包目录与九份源码/版本/许可摘要。macOS、Linux 读取 tar.gz，Windows 读取 ZIP；统一使用 `go-legacy-win7/` 顶层目录。每轮构建核验归档后解包到临时 SDK，不再修改标准库源码。
- `toolchains.mjs` 按 flavor 读取版本：Win7 使用独立 GOROOT 的 `go1.27.3`，现代版继续读取自身 go.mod。构建记录与组包门禁共用完整 SDK 来源校验，拒绝旧 SDK 或混合来源。
- 引擎继续使用 PowerShell 2.0 与 ripgrep overlay；不修改子模块，并锁定前后摘要。引擎升级导致 overlay 源码变化时，构建要求重新审查锁文件。
- SDK 已包含 Root 句柄相对删除、[Go 上游 Openat 回退](https://go.googlesource.com/go/+/59ea07ba27f521de41bbfab78a6a12f71c2fb17c) 与目录枚举兼容实现，移除原三份本地 Go 补丁。存在 Root.RemoveAll 调用时检查 `rootRemoveAll`、`removeAllFrom` 和 `root_openat.go` 链接；存在 Openat 调用时检查回退函数链接。
- `go-win7.mjs` 用同一临时 SDK 构建引擎和 runtime，各自保留来源记录。构建、组包和验收探针复用 `win7-toolchain.mjs` 的检查。

目录枚举另有独立兼容缺口。FAT32、exFAT 或卷信息查询失败时，Go 会请求 `FileFullDirectoryRestartInfo`；[微软文档](https://learn.microsoft.com/en-us/windows/win32/api/minwinbase/ne-minwinbase-file_info_by_handle_class) 明确该类型从 Win8 起支持。工作区文件列表、搜索、技能扫描和历史记录读取均调用目录枚举，因此需要修复。

SDK 内的目录兼容实现来自 [go-legacy-win7 的 0005 补丁](https://github.com/thongtech/go-legacy-win7/blob/d1a1ccbd047c3da1af53ca34e39e8a7b0b4f795b/patches/0005-os-fall-back-to-file-id-both-dir-info-when-reading-directories.patch)。只有新类型返回 `ERROR_INVALID_PARAMETER` 时才切换到 `FileIdBothDirectoryRestartInfo`。回退复用原目录句柄，继续使用原有分批读取与元数据解析；对应源码摘要进入 SDK 锁文件与构建记录。

Root 探针的独立 overlay 禁用 File ID 优先选择，并让系统调用对新目录类型返回参数错误。这样现代 Windows CI 也会经过实际失败和重试分支。探针检查超过 64 KiB 的目录数据、三种分批读取接口、中文名称、大小、类型和空目录；可通过 `--directory-only --base-dir` 在指定卷或共享目录运行。真实 Win7 与各文件系统的验收仍需单独执行。

### 4.6 Rust 工具链

两个 Rust 程序支持 Windows/MSVC 原生构建，也支持 Mac/LLVM 交叉编译。交叉构建通过 xwin 0.7.0 解出固定的微软 CRT 14.29.16.10 与 SDK 10.0.19041；不复用老分支 `vendorOriginVerified: false` 的 SDK 归档。`msvc-win7.lock.json` 固定微软 HTTPS 清单的实际摘要和 37 个安装包的官方摘要，解包缓存另记文件树摘要。两条路径均执行静态 CRT、PE 版本与 Win7 API 门禁。xwin 首次安装修复见 4.22。

| 程序 | 工具链 | 参数 |
| --- | --- | --- |
| ripgrep 14.1.1 + PCRE2 | Rust 1.77.2（最后一个默认目标支持 Win7 的稳定版） | `x86_64-pc-windows-msvc`，`+crt-static`，`_WIN32_WINNT=0x0601`；源码、`Cargo.lock` 摘要沿用 `ripgrep-win7.lock.json` |
| office-preview-server | nightly-2025-08-01（rustc 1.90.0-nightly） | `x86_64-win7-windows-msvc`（tier 3），`-Zbuild-std=std,panic_abort`，`+crt-static` |

两者产物都要跑 `win7-imports.mjs`，检查 PE 导入里没有 Win8+ API。tier 3 目标没有上游 CI 保障，所以 nightly 必须锁定日期，升级时重跑导入检查和 Win7 验收。nightly 构建不通过的备选是：stable 1.89 加 YY-Thunks 这类导入垫片库，由它补上缺失的 API。

### 4.7 安装、更新与数据隔离

沿用老分支的设计：

- 产品名 `MonkeyAI Legacy`，appId `com.chaitin.monkeyai.win7`，数据目录 `%APPDATA%\MonkeyAI Legacy`；与现代版数据不共享，也不自动迁移。
- 构建共用 `MONKEYAI_UPDATE_BASE_URL` 根地址；Win7 自动追加 `/win7/x64/`，现代 Windows 追加 `/win/x64/`。运行时覆盖完整更新地址仍用 `MONKEYAI_WIN7_UPDATE_URL`。
- 严格验签：只用 PowerShell 2.0 能执行的命令输出结果，验签、读取产品信息和 SHA512 在同一把文件锁下完成，安装前重新核对 feed 摘要。发布者配置缺失就失败，不放行。（4.27 起移除）
- 签名证书与现代版相同，`publisherName` 统一读取 `apps/desktop/electron-builder.yml`。公司名匹配证书 CN，DN 配置逐项匹配指定属性；Win7 机器必须先装 SHA-2 补丁。
- 版本号与现代版一致，同一个 tag 出两个 Windows 包。

Electron 22 有两项安全能力上的缺口，要写进交付说明：没有 `GrantFileProtocolExtraPrivileges` fuse；Windows 上的 asar 完整性校验不生效。

### 4.8 打包与 CI

在 `scripts/package.mjs` 上加 `--win7` 目标，改动集中在下面几个点：

1. `package-config.mjs`：解析 `win7` flavor。
2. `package-config.mjs` 统一桌面目录、产品名、产物前缀和更新路径；原独立的 `package-target.mjs` 已在 4.19 收回。
3. `toolchains.mjs`：Go 工具链按 flavor 取（4.5 节）。
4. `package-manifest.mjs`：清单按 flavor 取。Win7 首版的 bin 是引擎、运行时、office 预览及其字体映射；构建记录放进白名单里固定的 `build/` 条目。
5. `package-fuses.mjs`：期望的 fuse 集合按 flavor 取。
6. `package-native.mjs`：Win7 走老分支的 `native-win7.mjs`（只要 winpty 三个文件，核对锁定摘要）；首版不带 sharp 和 vectorizer。
7. `update-feed.mjs`、`verify-release.mjs`、`version.mjs`：多一个桌面包。
8. `desktop.yml` 加一个 Win7 矩阵项：Windows runner 上先构建 Rust（4.6 节），再构建 Go、前端、宿主，打出 NSIS 包，跑 `verify-win7-package.mjs`。现代 Windows runner 上的检查不能当作 Win7 验收。

日常 CI（`ci.yml`）已接入 `check:win7-css` 报告。Win7 宿主类型检查已接入；新增 Windows Win7 job 原生编译 Rust，并用固定 Go SDK 编译引擎和 runtime，组装目录并执行 Electron 22 smoke。该 job 尚未在本轮实际运行，不能视为 Win7 通过。

### 4.9 先合进主线的改动

这些改动以现代版行为保持不变为约束。方案文档先单独提交为 `0c6ac714`；各项实施分别提交。

| 项 | 状态 | 实施与提交 |
| --- | --- | --- |
| 1. Windows 令牌 | 已实施 | `ipc_windows.go` 显式打开并关闭进程令牌；补齐本机桥接地图与头部。`e729aaa1` |
| 2. 字体枚举 | 已实施 | `fonts.ts` 改用 PowerShell 2.0 写法；输出和解析不变。`0f6d4261` |
| 3. SQLite 加载 | 已实施 | `chrome-login.ts` 在 `readProfileCookies` 内同步 require；保留同步接口，增加无 SQLite 加载回归。`525b0896` |
| 4. 平台接口 | 已实施 | 新增 `src/platform` 与 `main-entry.ts`；迁移三个视图宿主、index/accounts/images 的调用；preload 分出可注入桥接；适配测试并增加符号门禁与真实平台烟测。`47124029` |
| 5. WebSocket 注入 | 已实施 | `CapabilityHostOptions.WebSocket` 必填；desktop/runtime、design-provider/index 和测试调用方显式注入，集成测试核对注入构造器实际参与连接。`418a8ced` |
| 6. currentColor | 已完成本轮审查 | 安全替换任务列表悬停的 1 处；其余 8 处保留，见下表。`ae9dc70b` |
| 7. CSS 检查 | 已实施 | 新增分类模块、CLI、测试与 pnpm 命令；CI 报告不阻断。`a1bafa6a` |
| 8. OhMyAgent 上游 | 本轮未做 | PowerShell 编码与剪贴板改写应在上游单独提交；本轮未修改子模块。 |

第 8 项继续按原方案在上游改写 PowerShell 编码构造与剪贴板；合入后 overlay 只剩工具说明与 ripgrep。工具说明宜按 `$PSVersionTable` 实际版本生成，使 overlay 最终只保留 ripgrep。

### 4.9.1 保留的 currentColor

唯一替换项是 `entities/session-task/task-list.css` 的 `.task-list-item:hover`。TaskList 只有 SubagentMenu 这一调用方，行继承 PopoverContent 的 `--popover-foreground`，状态颜色只作用于后代。

| 文件（相对 apps/web/src） | 保留数量 | 原因 |
| --- | --- | --- |
| `entities/session-task/task-list.css`，`.task-list-output` | 1 | 正常输出继承弹层文字色，`data-failed` 改为 destructive。 |
| `entities/image-preview/attachment-image.css`，thumb/inline 的普通、hover/focus 与 pending 边框 | 5 | 共享图片组件明确 `color: inherit`，被多个消息和输入场景复用，父级颜色没有统一契约。 |
| `features/design-canvas/design-canvas.css`，`.design-global-compose-menu` | 1 | 工具栏普通状态为 foreground，禁用状态为 muted-foreground。 |
| `features/sessions/execution-trace.css`，`.subagent-status` | 1 | 普通、运行和错误状态分别为 muted-foreground、primary-text、destructive。 |

这些表达式不能直接替换为同一个主题变量。P3 须按状态或调用方建立显式颜色契约，或保留人工适配阻断。

### 4.9.2 P1 阶段验证

验证环境为 macOS arm64、Node 24.16.0、pnpm 11.5.0。改动前先执行 `corepack pnpm install`，完整 `pnpm check` 基线通过。验证日志保存在当前 worktree 的 `node_modules/.cache/win7-validation/`；Go 项的命令结果保留于会话工具输出。CSS JSON 位于 `.cache/win7-css-report.json`。

| 范围 | 已执行验证 | 结果 |
| --- | --- | --- |
| 项 1 | browser-native-host 的本机 vet/test；GOOS=windows GOARCH=amd64 vet/build | 通过；未在 Windows 运行产物。 |
| 项 2、3 | 各自执行 desktop test/typecheck/build | 通过；第 3 项另扫描全部 out/main JS，唯一 SQLite 引用位于函数内。 |
| 项 4 | desktop test/typecheck/build、check:layers、desktop 源码 lint；平台边界测试 | 通过。 |
| 项 4 烟测 | html-preview、platform、resource-runtime、web-payload、branding-http、edit-commands、updater-http | 通过；HTML 键盘测试曾超时一次，单独复跑通过，项 5 再跑也通过。 |
| 项 5 | desktop test/typecheck/build、capability-kit 与 design-provider typecheck；设计能力测试；注入构造器回归 | 通过；设计能力 262 项通过。 |
| 项 5 烟测 | html-preview、platform、resource-runtime、workspace | 前三项通过；workspace 仍为下述基线故障。 |
| 项 6 | Web build/test；真实 Electron 加载产物比较改前/改后的计算颜色 | 936 项测试通过；8 强调色 × 两种主题 × 3 状态，共 48 组颜色相同。 |
| 项 7 | 分类/CLI 11 项测试、test:package 131 项测试、Web 重建、默认与 strict 命令、CI YAML 解析、冻结锁文件安装 | 通过；默认退出 0，strict 对当前不兼容产物退出 1，符合预期。 |
| 最终检查 | 完整 pnpm check | 退出 0；脚本 131、契约 67、真实引擎契约 14、设计能力 262、Web 936、浏览器扩展 19 项通过；desktop 380 通过、1 跳过；Go vet/test 与全仓类型、分层、lint 均通过。 |

`workspace-smoke.mjs` 在改动前、项 4 后和项 5 后均失败，临时夹具无法解析工作区包。按本轮约束未修复既有故障；本轮只给夹具补上平台安装：

```text
AssertionError [ERR_ASSERTION]: App threw an error during load
Error: Cannot find module '@monkeyai/protocol'
Require stack:
- .../monkeyai-workspace-smoke-.../browser-url.cjs
- .../monkeyai-workspace-smoke-.../browser-host.cjs
- .../monkeyai-workspace-smoke-.../main.cjs
null !== 0
```

平台 smoke 补充覆盖真实视图、前进后退、分区、协议、网络与释放，但不代表原 workspace smoke 的 PTY 场景已通过。desktop 单元与集成测试中的终端用例通过。当前 desktop 测试还有 1 个原生浏览器桥接用例因未构建本机 helper 跳过；基线还缺引擎产物，另跳过了真实引擎场景，本轮只读引擎源码构建后该场景已通过。

当前产物共 685 个特性出现点：声明 592、条件 92、选择器 1。计数包含能力探测条件，不等同于 685 个独立视觉故障：

| 特性 | 次数 |
| --- | ---: |
| oklch / oklab | 197 / 0 |
| color-mix | 453（静态 98、带变量 340、currentColor 10、未知来源 5） |
| scrollbar-width / scrollbar-color | 23 / 5 |
| field-sizing / subgrid / lh / popover | 1 / 2 / 3 / 1 |

产物的未知变量均为 `--success`，扫描器未在 CSS 中找到定义。产物的 currentColor 计数还包含工具类，不能与源码保留的 8 处直接等同。JSON 包含每个出现点的位置和候选定义。

P1 阶段未运行 Win7、PowerShell 2.0 或 Windows 命名管道验证，也未实现兼容宿主、打包和 CSS 后处理。后续阶段的实施与验证见 4.10–4.14；上游修改仍未执行。

### 4.10 P2 与 G0 当前进度

新增 `apps/desktop-win7`，固定 Electron 22.3.27。真实运行版本为 Node 16.17.1 / Chromium 108。宿主复用 `apps/desktop/src/main`，未复制业务。

- 主入口先安装 Node 兼容和平台，再同步加载独立的 `application.js`。静态 import 的外部依赖会被 Rollup 提前 require；独立业务产物消除了 MCP/Hono 先于全局 Request 加载的问题。
- 兼容层补齐 Fetch、流转换、组合取消、URL.canParse 与 HTTP 关闭接口。实际 MCP 工具调用已通过，未降级到另一套 MCP 传输。WebSocket 由 ws 注入，不挂全局。
- BrowserView 在挂载后重放缓存边界；未挂载时 Cocoa 没有父视图高度。保存 WebContents 和窗口 ID，避免析构后读取失效属性。Electron 22 的 BrowserView close 不能实际回收，此处使用固定版本的 destroy 绑定；有原生回收测试。
- HTTP fetch 使用 Electron 网络栈保留系统代理；文件响应在成功打开后返回，保留主包重试。frame 规则按 session 合并，默认地址策略与现代版共用。
- 使用 `monkeyai-legacy` / `monkeyai-legacy-dev` 返回协议，Go 登录严格白名单已补齐。数据目录覆盖只读取 `MONKEYAI_WIN7_USER_DATA`；更新覆盖只读取 `MONKEYAI_WIN7_UPDATE_URL`，不读取现代版同名配置。
- 首版关闭设计进程、扩展控制与 Chrome 导入；前端隐藏入口。保留 Office 与手动内置浏览器。终端显式选择 WinPTY，便于在现代 Windows runner 上检查同一后端。
- 更新在锁内校验共享配置的发布者、产品名和 feed 摘要；安装授权前回收 Go runtime，失败释放暂停。禁止 SDK 的退出自动安装以避免绕过锁内复验；用户通过“重启安装”执行受保护路径。现代版的 SDK 安装流程不变。
- Turbo 的兼容宿主任务显式跟踪共享主进程源码，防止相对导入导致缓存失效条件遗漏。

已在 macOS arm64 的真实 Electron 22 验证：MCP 往返、登录页与 preload、独立 profile、网络缓存／凭据／取消、协议、视图导航与分区、HTML 存储与隔离、普通与离屏截图、PTY、视图释放。现代 desktop 测试 384 通过、1 跳过；Web 测试 941 通过；构建、类型检查、分层与 lint 通过。兼容宿主纯测试覆盖 19 项；Go 登录白名单的 vet/test 和 Windows amd64 交叉编译通过。

上述验证不等于 Windows 7 验收。P2 最初使用复制的现代 CSS；P3 已改用真正兼容产物重跑启动及视觉烟测，见 4.11。Windows 文件锁、PowerShell 2.0、安装、签名和企业环境仍待目标机执行。

G0 Go 结果：已校验并使用 XTLS patched-1.27.1 的 darwin-arm64 SDK，交叉编译当前 runtime。PE 为 x64，OS/subsystem 均为 6.0，已知 Win8+ 静态导入检查通过；尚未在 Win7 执行。

源码依据：[Electron 22 WebContents 销毁绑定](https://github.com/electron/electron/blob/v22.3.27/shell/browser/api/electron_api_web_contents.cc)、[BrowserView 生命周期](https://github.com/electron/electron/blob/v22.3.27/shell/browser/api/electron_api_browser_view.cc)。具体差异以原生烟测为准。

### 4.11 P3 前端实施与本机验证

- 现代 Vite 配置增加 `win7` mode；入口先装 URL.canParse，输出 `dist-win7`，JS/CSS 目标 Chromium 108。现代 `dist` 不经过转换。
- PostCSS 复用 P1 分类与来源索引；Culori 4.0.2 只在构建期负责颜色空间和预乘 alpha。没有第二套 Tailwind 或浏览器运行时颜色库。
- 219 个变量混色表达式生成稳定变量，覆盖根主题、子树主题与强调色。根别名在定义元素求值，局部 `.dark` 不重新求值继承别名；Markdown 的 HSL 三元组保持原本无效颜色语义。
- `--success` 经 CSS 与应用赋值审查确认没有定义，因此允许原字面量回退；以后新增定义会阻断构建。其他未知变量、动态赋值或未审查的继承色直接失败。颜色定义处于条件规则、注册属性或带 important 时，同样要求显式适配，不能直接展开成全局值。
- 图片继承色边框用独立透明度伪元素绘制，其他状态按原组件选择器取色。用户消息 MentionChip 的边框明确取 primary-foreground。原生 placeholder、滚动条、lh、popover 选择器与两处网格均有明确回退。
- 网格回退采用独立四列，保证列对齐和内容可见，不宣称与 subgrid 的内在列宽完全相同。Textarea 仅在不支持 field-sizing 时启用 hook；保留增高、缩短、最大高度与 form reset。
- Vite 文件名包含转换源码、样式和锁文件的配方摘要。转换器先校验全部 CSS 再写入，配方变更要求完整重建，避免浏览器复用旧缓存。

验证环境仍为 macOS arm64。现代 Web build/test、lint、转换器 9 项测试通过；严格扫描从 685 处降至 0。真实 Electron 44 / 22 对比 15,768 次混色，最大通道偏差 1/255，无超阈值项。两套浏览器各完成 54 个布局场景（默认与 8 强调色 × 明暗 × 100/125/150%），覆盖网格、图片外框、真实共享 Textarea；截图保存在 `.cache/win7-layout`。真正兼容 CSS 下的主入口／登录页 smoke 通过。

转换记录为 `.cache/win7-css-build.json`，像素记录为 `.cache/win7-css-visual.json`。截图夹具使用实际随包字体；额外比较静态声明支持性，mask 与 box-decoration-break 已有有效 WebKit 前缀，text-wrap 的 pretty/balance 在 108 退回普通换行。它不代表真实 Win7 字体、DPI、整页交互或企业镜像验收。Windows 的 W07/W15 仍待执行。

2026-10-27 补充：兼容版已将同一颜色求值器打包到浏览器，支持八项自定义主题色及壁纸透明度。透明度未写入时显式取零，不能当作永远缺失的静态变量。百分比 `calc` 支持带单位约束的四则运算与括号；主题和壁纸根属性按类、类型优先级及源码顺序组合。自定义主题色或壁纸启用时重算混色，关闭两者后清除覆盖。现代产物仍使用原生 CSS。

本次实际执行 `build:win7`，严格扫描从 888 处降至 0；38 项 CSS 回归通过。macOS 上以 Chrome 156 对照 Electron 22.3.27 / Chromium 108，88 组状态、1144 个颜色采样及输入框高度均通过，包含预设与自定义色、壁纸开关、透明度变化和恢复。此结果只验证兼容前端，不代替完整 Windows 7 安装包验收。

### 4.12 P4 工具链与发行接入

代码已接入独立 `pnpm package --win7` 目标；仅允许 x64 NSIS（本机目录检查可用 `--dir`）。现代目标的命令、目录、资源和更新路径保持原值。

- Go runtime 已在本机真实交叉编译。引擎采用组合 overlay，使用当前 `syncEngineModels`，Root.RemoveAll 检查仅在实际链接时生效；构建记录移到白名单 `build/`，不混入 bin。
- ripgrep 不复用旧 SDK 归档；Windows 使用原生 MSVC，Mac 从固定微软安装包构建独立 SDK。Office 固定 nightly-2025-08-01，官方清单 SHA256 已核对；使用 rust-src 与 build-std，静态 CRT 和 PE 导入门禁共用。
- WinPTY 的 DLL 与 agent 从锁定的 node-pty npm 归档取出，只随 runtime 放在 `bin/winpty`；应用归档不再含 pty.node 或任何 Node 原生模块。Go、ripgrep 与 WinPTY 许可随包。
- 组装和最终校验逐个核对 Go/Office/原生负载、源码记录、官方 Electron 执行节、CSS 和 Web 文件摘要；关闭能力的二进制与资源不得混入。
- Electron 22 的七个 fuse 均设置并读回。没有第八个文件协议 fuse；Windows asar 完整性不能作为有效防篡改保证。验收不得再借发行主程序的 RunAsNode 执行脚本。
- `version:date` 与发布准备同步两个宿主，tag 校验拒绝版本不一致。Win7 与其他目标共用 `MONKEYAI_UPDATE_BASE_URL`，目录仍固定 `/win7/x64/`，见 4.21。发布者改为复用现代 Windows 的 `win.signtoolOptions.publisherName`；发行与更新均按同一公司名或 DN 配置核对，见 4.20。
- `desktop.yml` 新增 Win7 矩阵；日常 CI 新增独立 Windows Win7 构建，并保留现代 CSS 的不阻断报告、增加兼容产物的严格检查。不推送、不触发远端工作流。

本机验证：157 项打包／工具链／CSS 测试通过；冻结锁文件安装通过；三个 WinPTY 文件摘要、PE、N-API 8 检查通过；官方 Windows Electron 归档 SHA256、七个 fuse 改写及执行节不变检查通过；当前引擎 PowerShell overlay 的源摘要匹配。

完整 `pnpm check` 在 P4 接入后退出 0。

未验证：Windows MSVC 原生构建、Windows 安装/CHECKONLY、签名服务和 Windows CI。Mac 上的 ripgrep、Office、组合引擎和完整 NSIS 已通过，详见 4.16；真实 Win7 验收仍阻塞 G0/G2/G3。

### 4.13 P5 验收准备与剩余阻塞

新增 [WIN7-ACCEPTANCE.md](WIN7-ACCEPTANCE.md)，列明工具包操作、三套镜像和 W01–W15 的证据要求。`prepare-win7-acceptance.mjs` 已在本机生成 `.cache/win7-acceptance`：包含固定 SDK 编译的 Windows x64 Root 探针、官方 Electron 22 独立探针、PS2 入口、脚本和逐文件摘要。

老分支验收脚本依赖发行主程序的 `ELECTRON_RUN_AS_NODE`，与本轮关闭 RunAsNode fuse 冲突，因此改用工具包内的官方 Electron。安装主程序的执行节仍与官方摘要核对。自动项目包括 Go/Office 健康与鉴权、ACP 初始化、中文路径、嵌入 ripgrep、WinPTY 与根目录删除边界；Office 文档转换、GUI、真实账号与更新仍须人工验证。

本机已执行 Root 探针的 vet 和现代 macOS 夹具，报告明确 `win7=false`。Windows 探针交叉编译、Root 补丁链接与 PE 导入检查通过；CJS 夹具通过真实 Node 16.17.1 语法检查。NSIS 前置宏在 macOS 的 makensis 通过语法编译，未在 Windows 执行；新增安装器 smoke 要求 CHECKONLY 退出且不创建目标安装目录。真实 Node 16.17.1 调用当前 macOS Go runtime 的启动、HTTP 鉴权、ACP 初始化和关闭通过；本轮未把该结果记成 Windows Go 或 Office 通过。日常 Windows 与 tag 工作流已接入 `-AllowModern` 夹具执行，但工作流本轮未触发。

剩余交付阻塞：

1. Mac 交叉编译、NSIS 生成与完整包静态校验已通过；Windows 安装、CHECKONLY 与真实签名仍待执行。
2. 提供 Win7 SP1 x64 基线、裸 SP1 与企业镜像，逐项完成 W01–W15；现有本机 smoke 不能替代。
3. 确认首版裁减范围、补丁基线、维护期限与独立更新源；沿用现代 Windows 的签名服务和发布者配置。无需在会话中提供令牌或密码。
4. 使用签名服务测试真实升级及失败路径后，才能声明自动更新可交付。

最初接入时的平台阻断输出（后续已由 4.15–4.16 修正）：

```text
node scripts/office-win7.mjs
Error: Win7 Rust builds require a Windows x64 MSVC runner; cross-SDK archives are not accepted

pnpm package --win7 --dir --unsigned
[package] Win7 完整打包须在 Windows x64 MSVC runner 执行；本机可单独校验 Go、Web、宿主和锁定原生文件。
```

两条命令均退出 1，发生在编译或清理输出之前。没有跳过门禁拼装伪造产物。

截至初次接入阶段，P1 已完成，P2/P3 已实现并通过本机验证；P4 代码接入完成但 Windows 构建未验证，P5 只完成工具与清单准备。G0/G2/G3 均不能标记通过。未 push，未修改 OhMyAgent 子模块或其他 worktree。

### 4.14 首次收尾检查

本节记录 Mac 交叉构建修正前的验证，后续结果见 4.16。当时源码执行 `pnpm check` 退出 0；日志位于 `node_modules/.cache/win7-validation/final-check.log`。以下记录只代表实际执行范围。

| 检查 | 结果 |
| --- | --- |
| 全仓类型、分层、lint、Go vet/test | 通过 |
| 打包／工具链／CSS 单测 | 158 通过 |
| 契约／真实引擎契约／设计能力 | 67 / 14 / 262 通过 |
| Web | 941 通过；现代和 Win7 构建通过 |
| 现代 desktop | 384 通过，1 个原生浏览器 helper 用例因本机未构建 helper 跳过；类型与构建通过 |
| Win7 宿主纯测试 | 19 通过；1 个要求 Windows PowerShell 的安装器用例跳过；类型与构建通过 |
| 浏览器扩展 | 19 通过；本机 Go browser-native-host 测试通过 |
| 真实 Electron smoke | 现代 HTML 预览通过；Electron 22 的 MCP/流/取消、平台、主入口和登录页通过 |
| CSS | 严格扫描 0 处；15,768 次混色最大偏差 1/255；布局明暗/强调色/三档缩放共 108 场景通过 |
| Root 探针 | 本机与 Windows 目标 vet 通过，macOS 夹具通过；Windows x64 交叉编译与补丁链接检查通过，未执行 Windows 二进制 |
| NSIS 前置宏 | macOS 语法编译通过；Windows 执行与完整安装包仍未验证 |

原 workspace smoke 的基线失败保留，输出见 4.9.2；后续阶段没有将它标记通过。现代与 Win7 主包的 SQLite 引用仍只位于调用函数内。已检查改动文件的 L3 与目录地图；许可文件保持原文。

验收工具包已生成：`.cache/win7-acceptance.zip`，摘要见 `.cache/win7-acceptance.sha256.txt`。该文件只用于目标机验证，不是可交付的 MonkeyAI 安装包。工具包与所有 smoke 均不替代 4.13 的阻塞项。

本轮后续提交：`a1249996` 登录返回协议、`f3ae4302` 独立宿主、`b35cc9ef` Go SDK/runtime、`56dfd4c6` CSS 与布局、`97ddcb17` 原生构建与发行门禁、`56d8179c` 验收准备、`246fb79b` 条件颜色级联门禁。未 push；OhMyAgent 子模块保持锁定源码，无文件改动。

### 4.15 修正 Mac 组包范围

本节记录 `adf76e32` 阶段的状态；源码交叉构建的后续结果见 4.16。

早期实现把 4.6 的 Rust 构建要求扩大为整个 Win7 包必须在 Windows 构建，这是过宽限制。已删除总入口的主机拦截，改为在清理输出之前校验具体 Rust 输入。

- ripgrep 沿用 `MONKEYAI_WIN7_RIPGREP_DIR`；Office 增加 `MONKEYAI_WIN7_OFFICE_DIR`。默认缓存分别为 `.cache/ripgrep-win7/output` 与 `.cache/office-win7/output`。
- Office 在 Windows 构建后把程序、字体和记录保留到独立缓存；其他主机只能暂存校验后的输入。源码、Cargo.lock、工具链、PE、文件摘要或字体不一致都会拒绝。
- 输入不得位于即将清空的构建输出目录中。Windows 显式复用输入时也执行该检查。
- Windows job 导出 `monkeyai-win7-rust-inputs`，Mac 下载后可复用。工作流尚未触发，当前仍缺真实 Rust 产物。

完整 Mac 源码交叉构建尚未完成。调查已在当前 worktree 的缓存中准备 Rust 1.77.2、固定 nightly、xwin，并补齐本机 LLVM 19 缺少的 Z3 运行依赖；未修改系统工具链。微软下载连接多次断开；SDK 候选下载未通过公布的 SHA256 校验，因此没有采用。没有沿用旧的来源未核验 SDK，也没有关闭摘要或导入门禁。

4.13 中“必须在 Windows 完整打包”的输出是修正前的历史记录。当前 Mac 会报告缺少具体 Rust 输入；这不代表完整 Mac 打包已经验证成功。

本次修正验证：163 项打包/工具链测试与完整 `pnpm check` 通过；日志为 `node_modules/.cache/win7-validation/mac-packaging-check.log`。在 Mac 实际重试 `pnpm package --win7 --dir --unsigned`，在清理之前按缺失输入失败：

```text
[package] Win7 可在 darwin 组包，但缺少已验证的 ripgrep 输入。提供独立目录并设置 MONKEYAI_WIN7_RIPGREP_DIR：…/.cache/ripgrep-win7/output
```

源码交叉构建的 SDK 调查仍未通过：清单要求包摘要 `fb642c3f891b70947e0152275e1722ffb3cca7e8700eea0f0fa0f3a7645584cc`，候选下载实际为 `406969c30f4eb8bf0075a0850e339340ac83942705b76269156bb5b70f01b631`；文件大小也不符。候选只保留在调查缓存，未进入构建。


### 4.16 Mac 源码交叉构建实测

已编出 Windows x64 的 ripgrep、Office 和最终引擎。两个 Rust 程序的 PE 子系统版本均为 6.1，静态 CRT 与禁用 API 门禁通过。真实 Win7 执行仍待验收。

- `rg.exe`：Rust 1.77.2，4,769,280 字节，SHA256 `c6af86c9ba0b4a0f734582c1e02d9bb104c0ae47448e95b92d292212bf421e1d`。
- Office：nightly-2025-08-01，SHA256 `d2345b504f1cbfdb5e63487fc4c2de462712a8a2b740dd5971a4c2c85d39e296`。
- 引擎：已通过组合 overlay 的嵌入负载与 Go/PE 校验，28,946,496 字节。

上次 SDK 调查把通道内的 vsman 摘要当成下载文件摘要，这是判断偏差。[xwin 0.6.7 的实现](https://github.com/Jake-Shadle/xwin/blob/0.6.7/src/manifest.rs#L161) 明确记录两者不一致。本轮通过微软原域名 HTTPS 重新下载，锁定实际清单 SHA256 `406969c30f4eb8bf0075a0850e339340ac83942705b76269156bb5b70f01b631`，并将 37 个安装包逐一与清单的官方摘要核对。原调查中的替代连接与未核验归档没有进入构建。

原 nightly-2025-05-21 的标准库尚未稳定 AVX-512 接口，当前 crc32fast 依赖因此出现 E0658。改用固定的 nightly-2025-08-01，并从 Rust 官方核对清单摘要；没有改依赖源码或关闭编译诊断。LLVM 使用 Rust 自带 rust-lld，补齐 llvm-mt/llvm-rc 别名；发行构建关闭 PDB 输出，避免缺少微软调试符号导致 LNK4099。头文件路径经 INCLUDE 传入，以保留空格。

默认构建会复用与源码、配方和摘要匹配的 Rust 缓存；失效后重新编译。显式指定的输入无效时直接报错。工具链与 SDK 缓存均位于当前 worktree 的 `.cache`，现代构建流程保持原值。

完整打包已实际通过：`pnpm package --win7 --no-update --unsigned` 退出 0。产物为 `apps/desktop-win7/dist/MonkeyAI-26.1015.1-win7-x64.exe`，146,713,882 字节，SHA256 `6870bcf86b3c579fbdd5fb6642a270812c2b50c7c7edfec8193f9b96c6270e4f`。构建代码提交为 `26ac2f53`，包内构建记录为 local。

已核对应用/资源白名单、原生负载、Go 工具链、Office 来源、Web 摘要、7 项 fuses 和最终整包记录。NSIS 安装器的静态导入也通过 Win7 禁用 API 检查；安装器是正常的 32 位启动桩，应用与原生负载为 x64。Mac 的 Electron 22 登录页启动 smoke 通过。`pnpm check` 与 166 项打包/工具链/CSS 回归通过；新增 SDK 回归纳入 `test:package`。没有执行 Windows 安装器、CHECKONLY、真实 Win7 或签名更新验收。

测试包未签名，保留占位更新地址，仅供目标机试装。当前机器空间不足以同时长期保留全部编译缓存和安装包，因此在确认两个 Rust 产物可复用后，清理了 worktree 内的 Rust 工具链、SDK 解包和编译中间目录；原始锁定安装包、二进制与来源记录保留，缺少的工具链可以由脚本重新准备。打包实际复用了经校验的本机交叉编译输入。本机日志保存在 `node_modules/.cache/win7-validation/mac-*.log`。

### 4.17 Rebase 至 main 14da3aab

2026-10-17 获取 `origin/main` 后，将本分支 20 个提交重放到 `14da3aabc526bf240be9e8392e20cd7ea964e563`。保留回退分支 `backup/feat-win7-compat-before-rebase-20261017-2a415f7a`。现代与兼容宿主版本均为 `26.1016.8`；OhMyAgent 指针未变，未修改子模块工作目录或其他 worktree，未 push。

冲突按两侧行为合并：

- 平台视图增加 `detachWhenHidden` 策略，保留主线后台浏览器不挂载、不抢键盘输入的修复。
- 共享 preload 保留 `saveFile` 与 `dataLocation`。数据启动解析使用宿主自己的名称和环境变量，兼容版的存储位置记录继续独立。
- 设置分区以纯函数接收平台和能力；Win7 保留存储入口，关闭浏览器控制入口。主线的存储页测试不依赖运行时宿主模块。
- 更新控制器保留现代安装器的主动进度参数和迁移重启跳过安装的逻辑；Win7 保留严格验签与锁内安装（4.27 起移除）。
- Win7 未签名文件名采用主线的 `-unsigned` 后缀；命名模板、校验清单、更新索引和安装器 smoke 共用命名规则。
- WebDAV 按 flavor 选择宿主目录、版本及 `win7/x64` 目标。现代目标保留主线签名降级和上传流程；Win7 tag 保持严格签名。

验证：冻结锁文件安装、全仓类型/分层/lint、打包/工具链回归通过；现代与 Win7 的 desktop/Web 构建通过，兼容 CSS 从 764 处转换为 0。现代桌面单测 463 通过、1 跳过；兼容宿主单测 19 通过、1 个 Windows 用例跳过。真实 Electron 验证覆盖现代/22 平台、22 登录页、HTML 预览、资源运行时、16 MiB 文件保存，以及现代/22 的数据迁移、取消、恢复与重新开始。

全仓检查中的两处画布音频测试失败已在 `origin/main` 的独立源码副本复现，未改动这些无关失败：

```text
canvas-lock-isolation.test.ts:200
  audio separation is isolated per video and one completion cannot unlock another job
  AssertionError: assert.ok(f.audioJobs.has('video-a'))
canvas-lock-isolation.test.ts:222
  local media task locks distinguish identical node IDs across sessions
  TypeError: Cannot read properties of undefined (reading 'reject')
```

日志：`node_modules/.cache/win7-validation/rebase-verified-check.log`、`rebase-final-web-tests.log` 与 `rebase-main-canvas-baseline.log`。基线副本只解出到本 worktree 的 `.cache/rebase-main-baseline`，没有切换主检出或创建其他 worktree。

本轮未重新生成 NSIS 安装包。4.16 的 `26.1015.1` 安装包对应 rebase 前的代码，不能作为当前分支的交付证明；主线升级了 Office 的 Cargo.lock，后续出包会使旧 Office 缓存失效并重新编译。

### 4.18 重打 26.1016.8 试装包

2026-10-17 在 Mac 上，以当前代码 `aecdefdf0563fb2c827014b21bde44ab5e52e0f0`（main 基线 `0960344769d55d3a4a280231f9a3c606c572157e`）执行 `pnpm package --win7 --no-update --unsigned`，退出 0。没有修改业务源码或子模块，没有上传或 push。

- 安装包：`apps/desktop-win7/dist/MonkeyAI-26.1016.8-win7-x64-unsigned.exe`，146,838,515 字节。
- SHA256：`120fa56c45768c0e731da34ff0bc0af441476f4589a27c612708a7272fe174b2`，已与 `SHA256SUMS-win7-x64.txt` 核对。
- Office 因主线源码及 Cargo.lock 更新而重新编译，SHA256 为 `272c392d66ebb735f8393a9daf17de5e5891409371ae0a5ba039e155c9b8ef9d`；通过静态 CRT、PE 版本和禁用 API 检查。ripgrep 的固定来源缓存校验后复用。
- 前端、宿主类型与构建通过；组装及最终整包校验通过，7 项 fuses 读回通过。安装器静态导入检查与 Mac 上的 Electron 22 登录页启动 smoke 通过。

磁盘空间曾低于构建入口要求的 4 GiB。仅清理当前 worktree 的可再生成目录与已保留归档的解包副本，保留旧安装包、归档和验证日志；Office 完成后释放编译中间文件。现代 Web 构建产物已重新生成。

日志位于 `node_modules/.cache/win7-validation/repackage-26.1016.8.log`、`repackage-office-26.1016.8.log` 与 `repackage-startup-26.1016.8.log`。本轮验证范围为重新编译、打包和上述 smoke；4.17 的主线测试基线记录仍保留。安装包未签名，使用占位更新地址，仅供 Win7 SP1 x64 目标机试装；真实安装、运行及签名更新仍待验收。

### 4.19 审查修复与构建收敛

本轮修复审查发现的五项问题，保留 MonkeyAI Legacy 名称和数据身份。

| 审查项 | 实施结果 |
| --- | --- |
| quality 未检出子模块却运行源码测试 | `test:package` 只保留独立测试；`test:win7-source` 对真实子模块执行 5 项回归，接入完整 check、integration 和 Win7 tag |
| Windows 原生命令失败被后续成功覆盖 | 单测、兼容层、平台、启动、颜色、布局、安装器和验收准备分别占一个步骤；配置回归约束独立执行与失败阻断 |
| 子树混色错误重算父级别名 | 先在声明元素求值，再继承；补充根主题下的深色子树规则。颜色 smoke 增加普通深色子树 |
| 跨层变量按源码顺序求值 | 对跨层、匿名层及嵌套层颜色来源明确报错；没有引入完整层叠解释器，原因见 4.4 |
| 已删除资源残留到后续包 | 重建字体和托盘镜像；Turbo 补齐字体输入、字体和 NSIS 探针输出；重复准备资源的回归通过 |

颜色和布局 smoke 已接入日常 Win7 job 及 Win7 tag。布局 smoke 曾在后台等待动画帧超时；仅测试窗口关闭后台节流后重跑，108 个场景通过，没有放宽尺寸断言或超时。

构建收敛：删除 `engine-win7.mjs`、`runtime-win7.mjs`、`package-target.mjs`，新增 `go-win7.mjs`，脚本目录代码文件净减少 2 个。两个 Go 程序同轮只准备一次 SDK；组包复用统一 Go 校验。路径和命名规则收回 `package-config.mjs`，去掉转发接口。两个 workflow 删除重复 Rust 准备和默认中转上传；Mac 直接交叉编译。显式复用经校验的 Rust 目录仍可使用。没有新增依赖或测试脚本文件。

本机验证：

| 检查 | 结果 |
| --- | --- |
| 类型、分层、lint、Go vet/test | 通过 |
| 独立打包/工具链/CSS 测试 | 194 通过；禁止读取真实子模块的隔离运行也通过 |
| Win7 源码测试 | 5 通过 |
| 契约 / 真实引擎契约 / 设计能力 | 67 / 14 / 360 通过 |
| Web | 1266 通过，保留 4.17 的两项画布基线失败；两套构建通过 |
| 现代 desktop | 463 通过，1 个原有 helper 用例跳过；构建通过 |
| Win7 宿主 | 19 通过，1 个 Windows PowerShell 用例跳过；类型与构建通过 |
| 浏览器扩展及本机 Go host | 19 项扩展测试及 Go 测试通过 |
| CSS 颜色 | 23,850 次比较，0 处超差，最大通道差 1/255 |
| CSS 布局 | Electron 44/22 各 54 场景通过 |
| Electron 22 | 兼容层、平台、登录页启动 smoke 通过 |
| 现代 Electron | 平台、HTML 预览、资源运行时 smoke 通过 |
| 验收工具准备 | 新入口生成工具包及交叉编译 Root 探针通过，未在目标机执行 |

`pnpm check` 退出 1，仅出现已确认的两项画布基线失败。因该步骤中止而未运行的现代 desktop、Win7 宿主和浏览器测试均已单独补跑。失败输出保持为：

```text
canvas-lock-isolation.test.ts:206  assert.ok(f.audioJobs.has('video-a'))
canvas-lock-isolation.test.ts:234  Cannot read properties of undefined (reading 'reject')
```

首次基线检查使用过长的 worktree 临时路径，使契约金样中的工具标题被截断。临时目录缩短为本 worktree 的 `.cache` 后，67 项契约测试通过；没有修改契约或运行时代码。

以源码 `e76892816e90` 在 Mac 重新执行 `pnpm package --win7 --no-update --unsigned`，退出 0。组装和最终整包校验、来源记录、资源清单、CSS 与 7 项 fuses 读回通过。

- 测试包：`apps/desktop-win7/dist/MonkeyAI-26.1016.8-win7-x64-unsigned.exe`，146,839,395 字节。
- SHA256：`400d0f30d227410364774ea270e3c6cf6c104ba22c1441f09037159804da478d`，与 SHA256SUMS 一致。
- 4.18 的旧测试包保存在 `.cache/win7-before-review/`，原摘要未变；当前 dist 下同名文件已更新。
- 生成安装包后仅调整布局 smoke 的后台节流与文档，不改变随包代码。

日志位于 `node_modules/.cache/win7-validation/fix-*.log`。远端 Actions、Windows 安装器执行、真实 Win7 及签名更新未执行；原有目标机验收边界保持不变。没有 push，未修改主检出、其他 worktree 或 OhMyAgent 子模块。

### 4.20 共用 Windows 发布者配置

按用户要求删除 `MONKEYAI_WIN7_PUBLISHER`。两版签名包统一读取 `apps/desktop/electron-builder.yml` 的 `win.signtoolOptions.publisherName`，当前值为 `北京长亭未来科技有限公司`。Win7 构建将该值传给 electron-builder，CI 不再额外注入发布者变量。

公司名按证书 CN 匹配；配置为 DN 时逐项匹配给定属性。证书有效性、产品名、SHA512、文件身份与父目录锁、安装前复验和运行时回收保持启用。缺失发布者、畸形 DN、重复属性和错误签名仍拒绝。现代版原有更新路径不变。

已有 `WIN_SIGN_SERVER`、`WIN_SIGN_TOKEN` 时，在当前 worktree 打带签名的本地试装包：

```sh
env -u MONKEYAI_UPDATE_BASE_URL corepack pnpm package --win7 --no-update
```

正式发行继续要求更新根地址，以及干净、带版本 tag 且已合入 main 的提交。

验证：195 项打包测试、5 项源码测试通过；现代 desktop 463 通过、1 跳过；Win7 宿主 20 通过、1 个 Windows 用例跳过；两版类型与构建通过，Electron 22 启动 smoke 通过。`pnpm check` 仍只在 4.17 记录的两项画布基线测试失败；后续 desktop、Win7 和浏览器测试已单独执行。日志位于 `node_modules/.cache/win7-validation/publisher-*.log`。

本轮未调用真实签名服务，也未生成新安装包。4.19 的测试包保留原摘要，不包含本节源码调整。没有新增脚本或依赖，未 push，未修改主检出、其他 worktree 或 OhMyAgent 子模块。

### 4.21 共用更新服务器根地址

按用户要求删除 `MONKEYAI_WIN7_UPDATE_BASE_URL` 及其选择函数。所有打包目标和 tag CI 统一读取 `MONKEYAI_UPDATE_BASE_URL`；Secret 优先于同名 Variable。

更新目录仍由目标决定：现代 Windows 使用 `<根地址>/win/x64/`，Win7 使用 `<根地址>/win7/x64/`。预检和实际 builder 参数共用同一地址计算；更新元数据、上传目录及 Win7 产物校验继续保持隔离。

已有更新根地址、`WIN_SIGN_SERVER` 和 `WIN_SIGN_TOKEN` 时，正式发行使用 `corepack pnpm package --win7`，原有 main/tag 门禁继续生效。本地带签名试装使用 4.20 的命令，临时移除共享根地址以生成占位更新配置。

195 项打包回归通过，覆盖同一个根地址生成两个独立目录、缺失配置拦截、builder 参数及 CI 共用配置。完整 `pnpm check` 仍仅在 4.17 的两项画布基线测试失败；现代 desktop 463 通过、1 跳过，Win7 宿主 20 通过、1 跳过，浏览器及 Go host 测试已单独补跑通过。日志位于 `node_modules/.cache/win7-validation/update-base-*.log`。

没有改应用源码，没有增加脚本或依赖；本轮未重新出包或调用真实签名服务。未 push，未修改其他 worktree 或 OhMyAgent 子模块。

### 4.22 修复 xwin 首次安装

从空的 xwin/Cargo 缓存执行 `prepare-win7-rust.mjs`，复现 `cannot install package xwin, it has been yanked`，退出 1。[crates.io 的 0.6.7 审计记录](https://crates.io/api/v1/crates/xwin/0.6.7) 显示该版本于 2026-01-08 被撤回。此前实际出包复用了已准备的工具链与 Rust 产物；这些记录没有证明自动安装入口可从空缓存完成。

将宿主工具 xwin 固定到未撤回的 0.7.0，继续使用 `cargo install --locked`。准备脚本核对实际版本，版本不符时重装。锁文件更新会使旧 SDK 解包记录失效，并从已核验的微软安装包重新解包；同一锁版本下的文件篡改仍报错。

上游 0.6.7 至 0.7.0 的源码变化主要是依赖更新与 `--winsysroot` 目录大小写修正。本仓没有启用该选项。Win7 的 Rust、CRT、SDK 与目标参数保持不变；没有新增脚本或项目依赖。

本机验证：在当前 main 主检出重新执行准备脚本，从无 xwin 和 crate 包缓存完成安装，退出 0。复用已安装的两个固定 Rust 工具链；xwin 使用 nightly-2025-08-01 编译。195 项打包回归通过。37 个微软安装包的摘要校验与 SDK 实际解包通过，文件树 SHA256 为 `ee4357befa6e6478326c52868ec2a74fa3a5225990b0097d91b0a4e750023f10`。将 SDK 记录换成旧锁摘要后，自动重建得到相同文件树；同锁缓存篡改被拒绝，有效缓存不再调用 xwin。

日志位于 `.cache/xwin-fix-prepare.log`、`.cache/xwin-fix-tests.log`、`.cache/xwin-fix-sdk.log` 与 `.cache/xwin-fix-sdk-cache.log`。本轮未重新编译随包 Go/Rust 程序、生成 NSIS 或调用签名服务，未重跑完整 `pnpm check`。未 push，未移动发行 tag，未修改 OhMyAgent 子模块。

### 4.23 签名包与模块类型警告

用户在 macOS 完成 26.1017.1 签名包，构建源码为 `d027aec39ff9`。安装包为 `apps/desktop-win7/dist/MonkeyAI-26.1017.1-win7-x64.exe`，146,919,272 字节，SHA256 为 `ffb41c78c3a463d9c99f8723faf1d12b49a51d3a4b22634f75b28c052cf82157`。签名服务已实际调用；本轮重新校验五个文件的发布者及完整包，退出 0。Windows 安装、真实 Win7 与签名升级仍未验收。

完成后的 `MODULE_TYPELESS_PACKAGE_JSON` 来自构建用 Node 直接加载 `publisher-dn.ts`。将共享模块改名为 `publisher-dn.mts`，显式声明 ESM，更新打包、运行时和测试引用。应用根包保持原模块配置，Electron 22 的 `out/main/index.js` 仍为 CommonJS；发布者匹配逻辑未变。

验证：Win7 宿主 20 项通过、1 个 Windows 用例跳过；类型、分层检查与 195 项打包回归通过。使用现有 electron-vite 配置将宿主构建到独立缓存；四个 JavaScript 产物去掉注释后与原包输入一致。完整包校验日志无该警告，原签名安装包没有重写。日志位于 `.cache/win7-module-*.log`；本轮未重新签名、上传或执行 Win7 目标机验收。

### 4.24 关闭设计能力时创建普通任务

用户试装时，新任务返回 `-32602`，原因是 `capability_unavailable`，缺失能力为 `design`。会话 store 无条件发送 `_meta.capabilities.design = { profile: 'media' }`；Win7 的设计进程已关闭，因此运行时按原有规则拒绝创建。之前只隐藏了设计入口，未覆盖普通任务默认启用媒体 profile 的请求。

创建入口改为读取宿主能力。`design: false` 时不点名设计能力；现代宿主及未声明开关的旧宿主仍保持原来的媒体与完整设计 profile。运行时的能力缺失拒绝逻辑不变，现代版设计进程临时离线仍报错。媒体模型选择器同步遵循此开关，Win7 的首页和已有任务均隐藏该入口。

回归覆盖默认与指定目录、首条消息和附件、现代媒体 profile、显式设计选择、现代能力离线，以及媒体入口隐藏。另用真实前端 store 连接本机 Go runtime，且不注册设计能力：旧请求复现相同错误，修复后的两类目录均成功建会话并收到假引擎的首轮回复。这验证了创建协议，不等于 Win7 实机或真实模型验收。

两版 Web 构建通过，Win7 CSS 严格扫描仍为 0；新增 5 项回归通过，Web 全套为 1273 通过、2 项原画布基线失败。本轮修改文件的 lint、工作区类型与分层检查通过。Go vet/test、DPAPI、打包与 Win7 源码回归、契约、真实引擎契约、设计进程和浏览器测试均通过。Win7 宿主 20 通过、1 个 Windows 用例跳过。

完整 `pnpm check` 在两处桌面 lint 报错后退出 1。将修改前 HEAD `73f0df97` 导出到独立快照，在同一依赖环境重跑 lint，复现相同错误；未改这些文件。补跑 Web 测试仍只有已记录的画布基线失败：

```text
apps/desktop/src/main/browser/setup.ts:129:5  Unexpected await of a non-Promise (@typescript-eslint/await-thenable)
apps/desktop/src/main/secure-storage-dialog.ts:152:9  Unexpected await of a non-Promise (@typescript-eslint/await-thenable)
canvas-lock-isolation.test.ts:206  assert.ok(f.audioJobs.has('video-a'))
canvas-lock-isolation.test.ts:234  Cannot read properties of undefined (reading 'reject')
```

现代桌面首次并行运行时，`data-storage.test.mjs:327` 的“退出期间不开始删除”时序断言失败；单例复验与完整串行套件均通过，后者为 486 项。没有修改断言或桌面业务。

验证日志位于 `.cache/win7-session-*.log`。本轮签名服务配置未提供，没有重新生成安装包；4.23 的包仍需用包含此修复的源码重打。未 push，未修改引擎子模块。

### 4.25 检查更新时的主 frame 存活检测

用户点击检查更新后，`update:check` 返回 `mainFrame.isDestroyed is not a function`。异常来自 `updater.ts` 广播状态时调用的 `liveWindows()`；公共 `rendererAlive()` 使用了 Electron 22 没有的 `WebFrameMain.isDestroyed()`。同一检测还用于浏览器控制广播和主窗口崩溃恢复。

改用两版共有的 `mainFrame.url` getter 检测 frame 是否失效。窗口与 WebContents 已销毁时先返回 false；getter 抛错也返回 false，空 URL 仍视为有效 frame。发送方身份校验保持不变。没有新增版本分支或平台方法；[Electron 22 的 URL getter](https://github.com/electron/electron/blob/v22.3.27/shell/browser/api/electron_api_web_frame_main.cc) 与[现代版的存活检查](https://github.com/electron/electron/blob/v44.1.1/shell/browser/api/electron_api_web_frame_main.cc) 都检查底层 frame 的释放状态。门禁新增对主进程直接使用 `WebFrameMain.isDestroyed` 的检查。

补充单测覆盖没有该方法的旧版 frame、空 URL、窗口与 WebContents 销毁、frame 崩溃及恢复。更新测试的窗口替身改成旧版可用的接口。原 Electron 22 平台 smoke 增加真实渲染页面的 `update:check` 请求和状态广播，并在强制崩溃、重新加载后再次检查；更新结果由替身提供，不访问真实更新源或调用安装器。

验证：现代 desktop 489 项通过；Win7 宿主 20 通过、1 个 Windows 用例跳过；两版类型检查与构建通过。macOS 上真实 Electron 22 平台及启动 smoke 通过；Electron 22/44 的实际存活检测在创建、加载、崩溃、恢复、销毁五种状态均符合预期，现代版结果与原检测一致。修改文件 lint 通过；完整 `pnpm check` 仍在 4.24 已复现的两处桌面 lint 基线报错退出，未改这些文件。

日志位于 `.cache/win7-frame-*.log`。本轮未验证 Win7 实机、真实更新源、签名下载和安装；没有重打安装包、移动现有 tag 或 push。旧包的检查更新入口受影响，须手动安装包含此修复的新包后再验收自动更新。

### 4.26 下载后验签在 PowerShell 2.0 上挂起

兼容版第一次在真实 Win7 上走完应用内更新：26.1017.2 差分下载 26.1019.1 成功，随后报 `Unable to verify the update signature`，下载完约 20 秒才出现。

实机诊断（Win7 SP1 x64，PowerShell 2.0，奇安信天擎）：在 PowerShell 里原样执行客户端的验签命令，10.3 秒正常退出，签名有效、发布者与产品名一致，输出经客户端自己的解析和发布者比对也全部通过；刚写出的副本 3.9 秒。按 Node `execFile` 的方式让 stdin 保持为打开的管道，同一命令输出完全部 6 行结果后不退出，30 秒后仍在运行；加上 `-InputFormat None` 后 3.5 秒退出。安装前的授权握手（`[Console]::ReadLine()` 读 `INSTALL`）在 `-InputFormat None` 下照常工作。

原因：PowerShell 在 stdin 被重定向时把它当作命令输入，等它关闭才退出。`execFile` 给子进程的 stdin 是一直开着的管道，客户端 20 秒后杀掉进程并报这句笼统的错误，退出码、是否超时和错误输出都被丢掉。electron-updater 自带的验签和本仓的安装前置检查都传了 `-InputFormat None`，`update-signature.ts` 移植时漏掉了；现有单测全部使用执行替身，从没经 Node 真实运行过这段 PowerShell。

修复：验签命令（下载后与安装前两种模式）加 `-InputFormat None`；下载后验签的执行器立即关闭 stdin，失败时在错误里写明超时、退出码或错误输出摘要；时限从 20 秒放宽到 60 秒，冷启动的实测已用掉一半。宿主把下载后验签的失败记进日志，界面改用 `update_verification_failed` 的中文说明。单测断言命令参数，用等待 stdin 关闭的子进程验证执行器，去掉关闭 stdin 后同一用例按超时失败；Windows CI 上新增经 Node 真实执行验签的用例。

影响：验签在已安装的客户端里执行，26.1017.2 和 26.1019.1 的兼容版都无法应用内更新，需要手动安装一次带此修复的版本，之后自动更新才恢复。

### 4.27 放弃客户端验签，兼容版改走标准更新流程

4.26 修复后，26.1019.2 在真实 Win7 上下载并核对成功，点「重启安装」却失败：安装前复验启动的 PowerShell 立即崩溃（`powershell 已停止工作`，最深帧 `ConsoleControl.GetActiveScreenBufferHandle`），应用报 `Update verifier exited before starting the installer`。原因是安装前复验用 `detached` 启动 PowerShell，Windows 上这意味着没有控制台，PowerShell 2.0 的控制台宿主起不来。同一段代码里传给安装器的参数全部加了引号，NSIS 只认后面跟空格或行尾的 `/S`，带引号的 `"/S"` 不会静默安装。这条安装路径此前从未在真实 Win7 上跑到过。

决定：兼容版不再在客户端核对签名，改走与普通版相同的 electron-updater 下载与安装流程。electron-updater 自带的核对在 Windows 6.1 上会记一条警告并跳过，安装包完整性靠 HTTPS 与更新源里的 sha512；electron-builder 的 `verifyUpdateCodeSignature` 与 `publisherName` 保留，打包时仍核对产物签名者。删除 `update-signature.ts`、`update-file-lock.ts`、共享主进程的 `UpdateSecurity` 与受保护安装、运行时的更新暂停，以及对应测试与错误码。兼容版当时也启用了退出时安装；2026-11-04 两版 Windows 均改为主动安装，当前策略见[更新加固方案第 12 节](WINDOWS-UPDATE-HARDENING-PLAN.md#12-主动安装取消与缓存恢复2026-11-04)。

影响：安装前复验同样在已安装的客户端里执行，26.1019.3 及更早的兼容版都装不上更新，用户需要手动安装一次本版本之后的任何版本。再要恢复签名核对，应在 Go 运行时里直接调用系统接口，不再经过 PowerShell。

## 5. 从 feat-win7 搬什么

| 处理 | 内容 |
| --- | --- |
| 照搬（锁定摘要已核对与当前主线一致） | `build/toolchains/` 下 Go、Electron、node-pty、PowerShell、ripgrep 的锁文件和补丁，以及 `LICENSE.go`；`scripts/` 下 `win7-toolchain`、`powershell-win7`、`win7-imports`、`pe-file`、`native-win7` 及其测试；`.gitattributes`；`installer.nsh`、`powershell-probe.ps1`；`win7-acceptance.ps1` 和目标机探针；`update-file-lock.ts` 及其测试；`patches/undici@5.29.0.patch` |
| 改造 | `update-signature.ts` / `publisher-dn.mts`（共享 Windows 发布者配置，保留锁内复验）；`go-win7.mjs`（合并原 engine/runtime 两个构建入口；`engine-thinking` 已改为 `syncEngineModels`；RemoveAll 链接检查改为有条件；扩展到运行时，按随包清单编译 Go 程序）；`ripgrep-win7.mjs`（原生 MSVC 或 LLVM 交叉构建）；`verify-win7-package.mjs`（按新清单核验）；`apps/desktop-win7/*`（版本、builder 配置、入口、平台实现）；平台接口（迁到 `apps/desktop/src/platform/`，补齐 4.2 节的方法）；`runtime-compat`（迁到 `apps/desktop-win7/src/compat/`，只服务主进程）；`use-field-sizing.ts`；`win7.yml` 并入 `desktop.yml`；Win7 兼容性列表和运维说明（按新版本重写） |
| 作废 | `apps/web/build/tailwind.win7.mjs`、`win7-classes.mjs`、`win7-css.mjs` 和 `tailwindcss-legacy` 依赖（改为 4.4 节的后处理）；`win7-sdk.mjs` 和旧 SDK 归档（改为官方清单及安装包逐项锁定）；`packages/runtime` 的相关改动和 `runtime-entry.ts`（TS 运行时已删除）；`oauth.ts` 的改动（登录已移到 Go 运行时）；`runtime.ts` 里的 `utilityProcess` 启动方式；`docs/research/WIN7-*`（作为历史证据留在分支上） |

## 6. 实施阶段与工作量

以下是工程估算，不是承诺。G0 结束后按实测结果修订。

| 阶段 | 产出 | 人日 |
| --- | --- | --- |
| G0 可行性 | 按 2.1 节的补丁基线做好 Win7 虚拟机镜像；引擎和运行时用补丁工具链编出后在 Win7 上跑通；Electron 22 外壳加载当前主进程并到达登录页；hono / MCP SDK 在 Node 16 上的结论；office-preview-server 的 nightly Win7 构建与导入检查 | 4–6 |
| P1 主线前置 | 本轮已实施 4.9 节的 1–7 项；8 处 currentColor 保留；第 8 项另交 OhMyAgent 上游 | 2–3 |
| P2 宿主与 Node 16 | `desktop-win7` 移植、平台实现、兼容层、preload、严格验签、能力开关与界面隐藏 | 6–9 |
| P3 前端 | CSS 后处理器（含主题选择器镜像）、回退样式、`check:win7-css`、Electron 22 下的视觉回归（两种主题、8 种强调色、100% / 125% / 150% 缩放） | 6–9 |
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
| W15 | 强调色与主题 | 8 种强调色 × 两种主题，与现代版截图逐项比对，颜色差异在阈值内；设置页色块预览正确 |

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
