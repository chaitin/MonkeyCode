# 构建与发布

Linux 图片与设计进程使用独立 Node 24.22.0。`scripts/node-runtime.mjs` 从官方归档准备 x64/arm64 二进制与许可，摘要锁定在 `build/toolchains/node-linux.lock.json`。`pnpm dev` 和 Linux 打包都会自动准备，不要求用户安装 Node。安装包将 worker 与生产依赖解包，但保留 ASAR 内的主入口。同架构 Linux 构建执行 `native-images-smoke.mjs --resources <Resources目录>`，由构建所用的 Electron 经 JSON IPC 请求包内 Node，通过 PNG、PPT 和设计 MCP 检测后才继续发行校验。该检查不需要桌面窗口；测试宿主使用开发 Electron 的 Node 模式，发行程序的 RunAsNode fuse 保持关闭。

> 打包要配的变量（含各平台签名凭据）见 [BUILD-ENV.md](BUILD-ENV.md)。

OhMyAgent 源码位于 `vendor/ohmyagent` Git submodule，主仓库记录经过验证的 commit。所有平台从同一指针构建，版本不会随引擎仓库的 `main` 自动漂移。

## main/tag 与手动测试包

`.github/workflows/build.yml` 在 main 推送、`v*` tag 与手动 `workflow_dispatch` 时运行；PR 不再自动触发（Android/iOS 已迁到 macOS runner，验证改在合并后或手动跑）。Android 与 iOS 都用 `[self-hosted, macOS, ARM64]`（宿主机，不经容器；Android SDK 与 Gradle 缓存落在 `$HOME` 下持久复用），鸿蒙 job 使用 `[self-hosted, linux, x64]` 容器；出于持久 runner 与凭据安全，fork PR 不自动执行。

1. 配置 `ARTIFACTS_WEBDAV`（建议仓库 Secret，支持 URL 编码后的用户名/密码），缺失即失败，不回退 GitHub artifact。手动 `workflow_dispatch` 可以选任意本仓库分支（PR 的来源分支就在列表里，fork PR 需先推到同仓分支），跑的是该 ref 的 build.yml，产物落到 `builds/manual/<分支 slug>/`；选 `main` 才落 `builds/main/`。`ARTIFACTS_WEBDAV_INSECURE` 沿用 desktop.yml 默认 `1`；受信任证书应显式设为 `0`。
2. Android runner（macOS ARM64）需能下载 JDK 17（清华 Adoptium 镜像的 aarch64 归档）与 Android SDK 36 / build-tools 36.0.0 / NDK 27.1.12297006 / CMake 3.22.1，这些组件在 macOS 上都有 arm64 支持，不需要 Rosetta；首次构建由 `setup-android` 把 SDK 装进 `$HOME/.cache/monkeyai/android-sdk`，之后跨 job 复用；鸿蒙 runner 需 Docker，且已登录现有 `ohos-hap-builder` 私有镜像仓库。私有子模块使用 `OHMYAGENT_TOKEN`（未配置则尝试 `github.token`）。
3. 桌面 runtime 下载能力沿用 `MONKEYAI_UPDATE_BASE_URL` 与 `MONKEYAI_RUNTIME_PUBLIC_KEY`；正式可用的下载配置应预先提供。工作流不注入正式 Android/鸿蒙签名材料。

产物包含 ARM64 Android prod/release APK、鸿蒙桌面/手机 release HAP、双端 unsigned `.app` 和 SHA256 清单。Android 每次临时生成调试签名并在结束时清理，因此不同构建及已有安装之间可能无法直接覆盖安装；鸿蒙需另行签名才能安装。

WebDAV 路径：main 使用 `builds/main/<version>/<android|ohos>/arm64/`，tag 发行统一 `release/<tag>/<平台>/<架构>/`（与 desktop.yml 同目录）；手动指定其他分支（含在 Actions 页面选 PR 的来源分支 Run workflow）落到 `builds/manual/<分支 slug>/`。执行 `pnpm test:build` 验证归档、工作流结构与本地模拟 WebDAV 上传。

## 本地准备

```sh
git clone --recurse-submodules git@github.com:chaitin/MonkeyAI.git
cd MonkeyAI
pnpm install --frozen-lockfile
```

已经克隆过仓库时，先运行：

```sh
git submodule update --init --recursive
```

安装 Node.js 24（`.nvmrc`）、pnpm 11、Go 和 Rust（rustup）后，可以运行 `pnpm package:mac`、`pnpm package:win` 或 `pnpm package:linux`。`pnpm package --mac --x64` 生成 Intel Mac 包。macOS 安装包需要在 macOS 上构建；首次准备 Linux 终端模块可能需要 Docker。工具链版本固定在仓库里：Go 看 `apps/runtime/go.mod` 的 `toolchain` 行（`apps/browser-native-host/go.mod`、`apps/dpapi/go.mod` 与它一致，测试核对），四个 Go 构建脚本都通过 `GOTOOLCHAIN` 使用它，本机没有就由 go 命令自动下载，引擎子模块没有 toolchain 行也按同一版本编；Rust 看 `vendor/docserver/office-preview-server/rust-toolchain.toml`，rustup 在该目录自动选用并安装。升级编译器只改这两处，CI 的安装步骤读同一份。

默认构建要求子模块的工作区干净，且 checkout 的 commit 与主仓库记录的指针一致。高级开发仍可通过 `MONKEYAI_OHMYAGENT_SRC=/path/to/OhMyAgent` 使用独立源码，有本地修改时版本标记为 `-dirty`。发行模式（配置了更新根目录）下 `pnpm package` 直接拒绝这种覆盖。

运行时是 Go 内核（`apps/runtime`）：`pnpm runtime:go` 把它编到 `apps/desktop/resources/bin/<os>-<arch>/monkeyai-runtime`（与引擎同目录；`--os`/`--arch` 可交叉编译；Windows 目标还会把锁定的 WinPTY 放进旁边的 `winpty/`，1809 一代系统没有可用的 ConPTY 时 runtime 用它）。`pnpm dev` 先执行 `pnpm engine`，再执行 `pnpm runtime:go`，防止切换分支或 rebase 后复用旧引擎；默认引擎取仓库锁定提交，显式源码覆盖遵循上文规则。`pnpm package` 按目标编译并校验两份产物。`pnpm test:runtime-go` 核对方法表并跑 `go vet` 与 Go 单元测试；`pnpm contract` 先构建再让契约套件对它跑一遍。

Windows 上导入 Chrome 登录状态要解开被 DPAPI 保护的密钥，这一步由 `apps/dpapi` 完成：零依赖的 Go 程序（`pnpm dpapi` 编成 `monkeyai-dpapi.exe`，只有 Windows 目标的包里会带上），主进程只经 stdin/stdout 与它交换 base64 密文，不再调 PowerShell——受限语言模式或安全软件会拦掉那条路。`pnpm test:dpapi` 跑它的 `go vet` 与单元测试，Windows CI 上还会真跑一次 `CryptProtectData`/`CryptUnprotectData` 往返。这条路的边界是 Chromium 自己的两种加密格式：`Local State` 里的密钥和 cookie 值都以 `v10`/`v11` 开头时才由本机用户密钥（DPAPI）保护，Chrome 127 起默认启用的 App-Bound Encryption 写的是 `v20`，密钥由 Chrome 自己的提权服务持有，这个程序解不开——那样的用户会导入到 0 条 cookie（界面显示未导入到登录状态）而不是报错，此时不要当成解密故障排查。

仓库里的几个进程各自独立：`apps/runtime` 是运行时（Go 二进制，main 用 `child_process` 拉起），`apps/design-provider` 是设计能力进程，`packages/capability-kit` 是 main 与设计能力共用的能力连接与 MCP 服务端，后两者由 `apps/desktop` 的 electron-vite 构建打进 `out/main`（`turbo.json` 把这些源码算进桌面构建的缓存依据，改了它们会重新构建）。`packages/contract` 是对运行时的黑盒契约套件：`pnpm contract` 先编 Go 内核再用假引擎跑 26 个场景，`pnpm contract:engine` 跑 `engine/` 下真引擎的场景（引擎没编出来就跳过，CI 用 `MONKEYAI_REQUIRE_ENGINE=1` 要求必须跑）。设计能力的测试（`pnpm --filter @monkeyai/design-provider test`）与桌面端的能力进程测试起的也是 Go 内核，先 `pnpm runtime:go` 编出二进制。`pnpm contract:race` 用 `-race` 编一个运行时，让契约场景与设计能力测试（加 `--engine` 再带上真引擎场景）对着它跑，运行时报出数据竞争就失败；CI 的 Linux job 带 `--engine` 跑它。

office 预览服务是 Rust 程序（`vendor/docserver/office-preview-server`），`pnpm package` 按目标平台编译并放进 `Resources/bin`。Windows 与 macOS 的本机目标只需要 rustup 装好固定版本；交叉编译、以及所有 Linux 目标都多两样东西，缺了打包会在编译它那一步停下并说明怎么装：

- rustup 的 target 按工具链分别安装，装在 stable 上的对固定版本不可见。每个交叉目标都要 `rustup target add <三元组> --toolchain <rust-toolchain.toml 里的版本>`，比如 `x86_64-apple-darwin`、`x86_64-pc-windows-msvc`、`x86_64-unknown-linux-gnu`。
- 从 macOS 或 Linux 交叉到 Windows 走 `cargo xwin build`：`cargo install cargo-xwin`，再 `brew install llvm lld`。这两个包是 keg-only，不进 PATH，脚本会自己找到它们的 bin 目录并优先使用带版本号的那份。第一次会下载 Windows SDK 到 xwin 缓存。
- Linux 目标一律走 `cargo zigbuild`（Linux 主机也不例外，宿主编译会把 glibc 上限拉到宿主版本，产物就只能在新系统上跑）：`brew install zig`（Linux 主机可用 `pip install ziglang`），再 `cargo install cargo-zigbuild`。glibc 下限固定为 2.28，作为 Office 预览服务的 Linux 兼容基线，统信 UOS 20 / Debian 10 起可运行。CI 镜像已内置 zig 与 cargo-zigbuild。
- Windows 主机用原生 MSVC，macOS 上的两种 Mac 架构直接 `cargo build`。

浏览器控制组件随 `pnpm package` 构建：独立 Go native host 放入目标平台的 `Resources/bin`，MV3 扩展放入 `Resources/browser-extension`。`pnpm dev` 自动准备开发版组件；单独构建使用 `pnpm browser:prepare:dev`，发行版使用 `pnpm browser:prepare`。开发与发行版本的扩展身份和本地管道独立。安装、调试和 `pnpm browser:smoke` 端到端验证见 [浏览器控制](BROWSER-CONTROL.md)。

## 安装包文件范围

两版 Desktop 已删除 node-pty 及其组包步骤，终端由 runtime 持有。[终端迁移方案](REMOTE-TERMINAL-PLAN.md#12-客户端迁移)已将 WinPTY 资源准备接入 `go-win7.mjs` 和 `runtime-go.mjs`：两版 Windows 包都把 DLL、agent 和许可放在 runtime 旁的 `winpty/`，Win7 包的来源记录写入 runtime-build.json，普通包由 runtime 按系统 build 号在 ConPTY 与 WinPTY 间选择。安装包过滤器、摘要、PE、许可及 agent 签名清单同步校验该目录。尚未完成新包的实际运行及签名验收。通用签名钩子及 Office 的 Linux 兼容基线保留。

runtime 的 VT 状态使用锁定的 xterm 无界面内核。`node scripts/terminal-vt.mjs --check` 校验嵌入资源、许可与实际 Web 依赖；加 `--source-only` 时只核对源码和精确版本声明，可在 pnpm 安装前执行。来源见 `build/toolchains/terminal-vt.lock.json`。普通构建按 go.mod 的 toolchain 取编译器，模块最低版本为 Go 1.26。包含解释器的完整程序已通过 Win7 补丁工具链编译与 PE 检查，仍须完成最终包和目标机验收。

`pnpm test:terminal --race` 验证真实 Web 客户端到 Go 中转及 PTY。Windows 的 `pnpm test:terminal --winpty` 在独立目录准备锁定资源、强制兼容后端，再执行原生与跨语言用例；不能把它在现代 Windows 上通过当作 Win7 验收。

`pnpm test:terminal --browser` 使用真实 Chromium；`--electron` 与 `--legacy` 分别使用两版 Electron，并加载实际工作台验证弹出和收回。`--pressure` 在 Unix 主机校准 100 Mbps/50 ms 链路，量测上传下载、SSE 和终端并发时的 ACP 延迟。运行证据与边界见方案第 13.1 节。

两版 runtime 构建均在二进制旁生成 `monkeyai-runtime-LICENSES.txt`。构建脚本按目标 Go 依赖图收集模块及嵌套许可，再加入编译器和锁定 xterm 许可。文件随 bin 白名单分发；打包后内容必须与本次输入相同。Win7 的 runtime-build.json 另记录摘要。

组包后执行 `node scripts/terminal-package.mjs --resources <Resources目录> --report <结果.json>`，直接启动包内 runtime 和引擎，验证终端能力、中文路径与文件、尺寸、Ctrl+C、断开保活、续接和结束。Node 与 runtime 的架构必须匹配；mac-x64 使用 x64 Node 与 Rosetta。报告包含二进制及许可摘要，测试 profile 独立于用户账号。该探针不代替应用登录、GUI 或双机验收。

2026-10-18，当前工作树通过 `pnpm package --mac --arm64 --dir --unsigned` 生成本地目录包，完成资源、原生模块、许可、构建信息和 fuses 校验。包内 runtime 的上述终端探针通过。产物位于 `apps/desktop/dist/mac-arm64/MonkeyAI.app`，仅作本机验收；没有签名、公证或发布。

应用归档只允许 `out/`、生产 `node_modules/` 和 `package.json`。
Web、运行时二进制和设计专家资源由 `extraResources` 单独复制。
各平台的 `files` 必须继承同一正向白名单；只有排除项会触发 builder 的 `**/*` 默认匹配，误收整个桌面目录。

Win7 的最终校验会启动实际 `app.asar` 的字节一致副本。独立 Electron 22 探针使用包内依赖、资源和元数据，验证登录页、preload IPC 与正常退出。探针拒绝包外模块，不注册系统协议，更新请求仅发往回环替身；替身按构建主机通道返回当前版本，不提供安装包。退出等待上限为 20 秒，覆盖宿主停止运行时的 13 秒预算；超时强杀、崩溃信号和非零退出均失败，报告保留代码、信号和等待耗时。发行程序及其 fuse 不变。检查失败时，`pnpm package --win7` 在生成校验和及整理更新目录前退出；日常 CI 和 tag 发行执行同一门禁。

已有目录包可用 `pnpm --filter @monkeyai/desktop-win7 smoke:package` 复验。报告位于 `apps/desktop-win7/dist/win7-startup-verification.json`，记录 ASAR 摘要、构建主机及探针版本。需要 GUI 会话；构建机验证不能代替 Win7 上运行最终 EXE 与原生功能的验收。

本机的 `.cache/dev-electron/` 可以保留多个开发包，不属于发布内容。
`scripts/package-contents.mjs` 在整理更新目录前读取 ASAR 目录，拒绝缓存、源码、测试脚本和其他应用根文件。
`pnpm test:package` 使用真实 builder 过滤器覆盖 macOS、Windows、Linux 的两种架构，核对正式代码及原生依赖筛选。

### 产物清单与构建输入

`Resources/bin` 的内容由 `scripts/package-manifest.mjs` 唯一定义：四个跨平台的随包程序（`ohmyagent`、`monkeyai-runtime`、`monkeyai-browser-host`、`office-preview-server`，Windows 带 `.exe`）、只在 Windows 随包的 `monkeyai-dpapi`（DPAPI 解密程序），加字体映射 `font_subtitution.yaml`。`electron-builder.yml` 里 bin 的 `filter` 逐个列出这些文件名，目录里其它任何文件都不会被复制，测试核对 YAML 与清单一致。新增随包程序只改这两处。

`pnpm package` 一开始先核对磁盘可用空间不少于 4 GiB：一次打包要写解包目录、安装包、更新目录和 fpm 的临时文件，空间不够只会在 `ar`、`hdiutil` 这类工具里留下一句 exit code 1，所以开工前就拒绝。随后清空目标平台的 `apps/desktop/resources/bin/<os>-<arch>`、`apps/web/dist`、`apps/browser-extension/dist` 和 `apps/desktop/out`，再逐个构建。bin 目录会跨分支累积旧构建，esbuild 的输出目录会留下改名前的文件，清空后进包的只有本次构建产出。electron-builder 开工前核对 bin 目录恰好等于清单，并用 `go version` 读回四个 Go 程序（Windows 目标含 DPAPI 解密程序）的编译器版本，必须等于 go.mod 固定的工具链。打包后核对 Resources 顶层没有清单之外的条目（各平台允许的条目见清单模块），bin 再核对一次。

`apps/desktop/out/build-info.json` 在桌面构建之后、electron-builder 之前写入，随 `out/**` 进 app.asar，受完整性校验和签名保护。它记录版本、提交、HEAD 上的 tag、是否发行、构建者（本地或 GitHub Actions 及其运行链接）、目标平台和 Node、Go、Rust、Electron、electron-builder 的版本。打包后从 app.asar 读回，版本、提交或目标对不上就失败。

### 发行门禁

配置了 `MONKEYAI_UPDATE_BASE_URL` 的就是发行包，`--dir` 与 `--no-update` 的本地试装不受限。发行包无论在本机还是 CI 构建，都要先过 `scripts/release-gate.mjs`：`git status --porcelain` 为空，包括子模块与未跟踪文件；HEAD 打着与 desktop 版本一致的 `v` tag；这个 tag 高于所有已有的日期版本 tag（electron-updater 不会降级）；HEAD 已在 `origin/main` 上；没有设置 `MONKEYAI_OHMYAGENT_SRC`。tag 流水线的预检同样执行这组检查，所以 checkout 拉完整历史和全部 tag。签名与公证的环境变量只交给 electron-builder 这一个子进程，go、cargo、vite、esbuild 拿不到。配置了公证凭据的 macOS 包在签名身份核对之后还要通过 `xcrun stapler validate` 与 `spctl --assess --type execute`。

## 开发版 OAuth 返回

macOS 的 `pnpm dev` 会在 `apps/desktop/.cache/dev-electron/` 准备独立的 `MonkeyAI Dev.app`。启动器保留 Electron 可执行文件名和原有账号名称，因此仍运行开发代码并复用开发账号数据。系统冷启动也会加载当前工程的入口。

开发版注册 `monkeyai-dev://open`，安装版注册 `monkeyai://open`。OAuth 回调页会请求打开发起登录的版本；浏览器拦截自动唤起时，点击页面上的“打开 MonkeyAI”。首次更新开发启动器后，需要停止旧的 `pnpm dev` 再启动一次，通用 Electron 进程无法在热更新中替换自己的应用包。

缓存按 Electron 版本、工程路径和启动配置区分。构建在独立临时目录完成签名后原子发布；并发启动复用先完成的缓存。源码热更新复用现有缓存；版本更新创建新包，不替换正在运行的包。此流程使用 macOS 自带的 `plutil`、`codesign` 与 LaunchServices，不修改 `node_modules` 中的 Electron 或 `/Applications/MonkeyAI.app`。

## 更新引擎版本

```sh
git -C vendor/ohmyagent fetch origin
git -C vendor/ohmyagent checkout --detach <经过验证的commit>
git add vendor/ohmyagent
pnpm engine
git add packages/protocol/src/engine-models.json apps/runtime/internal/models/engine-models.json
git commit -m "chore: 更新内置 Agent"
```

`pnpm engine` 同步模型能力表（思考档位、上下文、输出上限、图片输入），两份副本一起写：前端用的 `packages/protocol/src/engine-models.json` 和 Go 内核嵌入的 `apps/runtime/internal/models/engine-models.json`。子模块指针及这两份能力表应在同一次提交中更新；运行 `pnpm engine:check` 可只读核对两份副本与锁定引擎的修订及模型内容。PR、main 的 integration 检查和正式发版准备复用此规则。

## 更新模型品牌图标

```sh
node scripts/model-brand-icons.mjs
```

模型选择列表按上游型号显示品牌图标，图标取自 `@lobehub/icons-static-svg`（devDependency）。
官方的 `@lobehub/icons` 是 React 组件版，必需 peer 里有 antd 和 `@lobehub/ui`，与本项目的
Base UI + Tailwind 冲突，所以只用同一套图标的静态 SVG，匹配规则自己维护在
`apps/web/src/shared/model-brand.ts`。

脚本把用到的图标抽成 `apps/web/src/shared/model-brand-icons.ts` 随代码提交：几套前端测试各自
用自制的模块加载器直接跑 `.tsx`，直接 `import` `.svg` 会被 Node 当成 JS 解析。增删品牌改脚本
里的 `ICONS` 和 `model-brand.ts` 里的匹配规则，再重新运行脚本。

## macOS 应用图标

`apps/desktop/resources/icon-mac.png` 是 macOS 图标源图，`icon-mac.icns` 是它的转换产物，
打包配置直接用后者，不再让 electron-builder 现场转换。

不现场转换的原因：转换要下载 `icons@1.2.3` 工具集，地址取自 `ELECTRON_BUILDER_BINARIES_MIRROR`
（CI 指向华为云）。华为云只同步到 `icons@1.1.0`，`1.2.x` 全部缺失，请求返回 404 使 macOS 打包失败。
命中 `.icns` 时 electron-builder 原样返回该文件，完全跳过下载，也不再依赖镜像同步进度。
转换器下限为 26.16.1，具体版本由 `pnpm-lock.yaml` 锁定；
26.15.2、26.15.3 的转换器会使 Finder 的 16px、32px 图标花屏，大图与 Retina 图标可能正常，
上游问题与修复见 [electron-builder #9940](https://github.com/electron-userland/electron-builder/issues/9940)。
重新生成 icns（图标改动后必须做）见 `apps/desktop/resources/guidelines.md`。

打包后，`scripts/package-icons.mjs` 检查 ICNS 容器与普通、Retina 小尺寸帧。
检查失败会停止打包流程，产物不会写入更新目录。
更换图标或升级转换器后，在 macOS 上用 `iconutil -c iconset` 解码产物，检查各尺寸图像。
修复需要重新打包并安装；不要直接修改已签名应用内的 `icon.icns`。

## GitHub Actions

工作流只在推送 `vYY.MDD.N` tag 时启动。推荐 `pnpm release:prepare`：它要求在干净、与 origin/main 一致的 main 上运行，算出下一个版本（日期按 Asia/Shanghai，且必须高于当前版本和所有已有 tag），第一次运行生成 `release-notes/<版本>.md` 模板并停下，填好后再运行一次，先检查两份引擎模型表，再运行 Web 测试和完整 Win7 前端构建（含类型检查与 CSS 兼容转换），通过后才更新版本、提交 `chore: 准备 <版本> 发布` 并打 tag；失败不改版本、不创建提交或 tag。运行前须安装工作区依赖，加 `--push` 直接推送 main 和 tag。手工流程也须先通过 `pnpm engine:check`、`pnpm --filter @monkeyai/web test` 和 `pnpm --filter @monkeyai/web build:win7`，再执行 `pnpm version:date`，填写日志，提交版本号和日志，创建并推送对应 tag。CI 会检查三者一致、执行发行门禁，并递归检出子模块。

两个仓库为私有仓库时，创建一个可以读取 `chaitin/MonkeyAI` 和 `chaitin/OhMyAgent` 的 fine-grained PAT，仓库权限只需 `Contents: read`，将它保存为 MonkeyAI 的 Actions secret `OHMYAGENT_TOKEN`。也可以使用组织级同名 secret，并在访问策略中允许 MonkeyAI 使用。如果组织要求审批，需要先完成审批。

同一组织下的仓库也不会共享默认 `GITHUB_TOKEN` 的权限；该 token 只覆盖包含工作流的仓库。参见 [GitHub token 权限说明](https://docs.github.com/en/actions/concepts/security/github_token) 和 [checkout 私有仓库说明](https://github.com/actions/checkout#checkout-multiple-repos-private)。

配置入口：[仓库 Actions secrets](https://github.com/chaitin/MonkeyAI/settings/secrets/actions)。更新根地址优先读取 Secret `MONKEYAI_UPDATE_BASE_URL`，兼容同名 Actions Variable；两者同时存在时 Secret 优先。已有 Secret 无需搬到 Variables。

tag 工作流在安装依赖前运行 `scripts/release-preflight.mjs`，校验版本、发布说明、发行门禁、更新根地址和平台签名、公证配置。预检与打包复用同一份环境映射。缺少或错误的配置会直接停止该平台构建，错误信息不输出 Secret 内容。发行任务不恢复主干 CI 写入的 pnpm、Go 缓存，Go 按 `apps/runtime/go.mod` 的 `toolchain` 行安装，Rust 按 `rust-toolchain.toml` 安装；日常 CI 的 Windows 任务也跑 `pnpm test:package`，并用 govulncheck 与 cargo audit 扫描 Go、Rust 依赖的已知漏洞。

macOS 正式安装包必须使用指定团队的 Developer ID 签名，CI 需提供 `MAC_CSC_LINK`；证书有密码时同时配置 `MAC_CSC_KEY_PASSWORD`。Windows 正式安装包必须经公司签名平台签名，CI 需提供 `WIN_SIGN_SERVER` 与 `WIN_SIGN_TOKEN`（见下文「Windows 签名」）。Apple API Key 公证需要三个字段完整；邮箱方式需要 `APPLE_ID`、`APPLE_APP_SPECIFIC_PASSWORD`、`APPLE_TEAM_ID` 完整。只配置签名证书时不执行公证。tag 流程不接受本地试装参数 `--no-update` 或 `--dir`。

CI 会构建 macOS arm64、macOS x64、Windows x64、Linux x64 和 Linux arm64，每个平台与架构各有一个 artifact；Linux arm64 在 Linux x64 runner 上交叉编译（Go 关 CGO、Rust 走 zig、Electron arm64 运行时由 electron-builder 下载，构建过程不执行 arm64 程序），需要 `linux/arm64` 上的原生运行验收时另行在 arm64 机器上做。只上传 `dist/updates/` 中整理好的文件和 `SHA256SUMS-*.txt`，避免与 `dist/` 根目录的副本重复。macOS 的一个 artifact 同时包含 DMG、自动更新使用的 ZIP、blockmap 和更新索引。下载后保留 `<平台>/<架构>/` 目录层次；此流程不自动上传到更新服务。

正式 Desktop 打包还必须提供 `MONKEYAI_RUNTIME_PUBLIC_KEY`，与 runtime 发行私钥对应。缺失、空白、无效或误传私钥时，预检和本地打包入口均在编译前失败；`--unsigned` 不豁免这项校验。普通开发构建及无更新源的 `--no-update`／`--dir` 试装允许缺省配置。鸿蒙发行在安装依赖前检查同一下载根与公钥，组包入口再用本次环境重新编译共享桌面壳；补配环境后不能继续使用缺少公钥的旧 out。签名文件、证书内容和密码不传入编译子进程。

### WebDAV 产物上传

配置 Actions Secret `ARTIFACTS_WEBDAV` 即启用 WebDAV，兼容同名 Actions Variable，Secret 优先。例如：

```text
https://user:password@dav.example.com:8443/releases/
```

支持 `http://` 和 `https://`，可带用户名、密码、端口与多级目录；凭据中的特殊字符需分别做 URL 编码，例如密码 `p@ss:/word` 写成 `p%40ss%3A%2Fword`。脚本将 URL 凭据转换成 HTTP Basic Auth，日志不输出凭据；HTTP 不加密连接，公网应使用 HTTPS。

HTTPS 默认验证服务端证书。内网自签名证书需要跳过校验时，设置 Actions Secret 或 Variable `ARTIFACTS_WEBDAV_INSECURE=1`，两者同时配置时 Secret 优先；本地使用同名环境变量。该开关只作用于 WebDAV 的 HTTPS 请求，不修改 Node 全局 TLS 设置；它会一并跳过信任链、有效期和域名校验，连接仍加密但无法确认服务端身份。未设置或设为 `0` 时恢复严格校验。

产物目标为 `<WebDAV 根 URL>/<版本>/<平台>/<架构>/...`，例如 `https://dav.example.com:8443/releases/26.1016.5/win/x64/`。tag 发行统一带 `release` 前缀并用 tag 名作版本目录，即 `https://dav.example.com:8443/releases/release/v26.1110.1/win/x64/`（`ARTIFACTS_WEBDAV_PREFIX=release`、`ARTIFACTS_WEBDAV_VERSION_DIR=v26.1110.1`，本地上传可同样设置）。配置的根目录须已存在，脚本只在其下创建版本、平台、架构及产物子目录，不对 WebDAV 服务的路由前缀执行建目录操作。上传内容为更新目录中的文件（保留相对路径）及 `SHA256SUMS-win-x64.txt`，服务器需允许 `MKCOL` 和 `PUT`。安装包和校验清单先上传，更新索引最后上传。没有额外 CLI 依赖。

未配置或值为空白时沿用 GitHub artifact；配置错误、认证失败或上传失败会让 job 失败，不自动回退。原来的 `ARTIFACT_OSS_*` 配置不再使用。`ARTIFACTS_WEBDAV` 只注入上传步骤。

本地上传使用相同环境变量：`node scripts/artifact-webdav.mjs --os win --arch x64`。

### 平台校验

主分支和 PR 的类型检查与测试由 `.github/workflows/ci.yml` 承担，不打包；打包仍只在推送版本 tag 时进行。除 Linux 上的全量校验外，还有一个 Windows job：跑 Go 运行时与浏览器连接组件的单测、核对方法表，编出 Go 内核后跑桌面端测试，覆盖只有 Windows 才走到的分支（文件地址、停进程、`.exe` 路径、`cmd.exe` 起假引擎），DPAPI 解密程序也只有在这里能真正往返一次。

Windows 的签名流程见下文「Windows 签名」。tag 流水线在打包之后另用 `Get-AuthenticodeSignature` 核验主程序、五个随包程序（Windows 里多 `monkeyai-dpapi.exe`）和安装包的状态都是 Valid，缺一个就失败：Windows 的信任链只有 Windows 自己能判，macOS 上的核对补不了这一步。

## Windows 签名

Windows 安装包由公司的签名平台签名：持 EV 证书的 SafeNet 令牌接在平台那台机器上，打包机只通过 HTTP 把文件交给它、取回签好的文件，接口与其它产品共用的 `code_sign.py` 相同（`POST /upload` 传 file、desc、blob，返回 id；`GET /download?id=` 取回）。实现在 `scripts/win-sign.mjs`，不依赖 Python。配置两个环境变量就启用（值与 `code_sign.py` 的 `AGENT_SIGNATURE_PLATFORM_SERVER`、`AGENT_SIGNATURE_PLATFORM_TOKEN` 相同，这里按用途改叫 `WIN_SIGN_*`）：

| 变量 | 作用 |
| --- | --- |
| `WIN_SIGN_SERVER` | 平台地址，带协议，如 `https://sign.example.com` |
| `WIN_SIGN_TOKEN` | 平台令牌，原样放进 `Authorization` 头 |
| `WIN_SIGN_CA` | 可选，平台 TLS 证书的 CA 文件 |
| `WIN_SIGN_INSECURE` | 可选，`1` 时不校验平台的 TLS 证书；默认校验，令牌不能在不受信的连接上发出去 |
| `WIN_SIGN_DESC` | 可选，接口的 desc 字段；默认「产品 版本 文件名」 |
| `WIN_SIGN_BLOB` | 可选，接口的 blob 字段；默认 `false` |

签名由 electron-builder 的 `win.signtoolOptions.sign` 钩子 `apps/desktop/scripts/win-sign.cjs` 完成。electron-builder 对每个要签的文件调它：复制 extraResources 时签 `Resources/bin` 下的五个随包程序（ohmyagent、monkeyai-runtime、monkeyai-browser-host、monkeyai-dpapi、office-preview-server）、`Resources/bin/winpty` 里 runtime 的 winpty-agent.exe，改完主程序的图标和版本信息后签主程序，然后生成并签卸载程序和 elevate.exe，最后把这些签好的文件打进 NSIS 安装包，再签安装包本身。每个文件上传一次、轮询取回、校验是 PE 且带签名表后原地替换；已经带签名的文件直接跳过，所以不要再加 afterPack 之类的补签，重复把已签名文件送给平台会让它卡住。`signingHashAlgorithms` 只留 sha256，钩子对每个文件只调一次。

没配平台时钩子跳过，产物不签名，只能 `--no-update` 或 `--dir` 本地试装；配置了更新根地址的发行包在编译任何东西之前就要求平台配置和 `publisherName`，缺一个直接停。tag 流水线的预检同样要求这两个变量，runner 必须能访问平台地址。

`win.signtoolOptions.publisherName` 必须等于证书主题的 CN（或 `CN=…, O=…, C=…` 形式的子集）。electron-builder 把它写进 `app-update.yml`，装上的应用下载每个更新包后用 `Get-AuthenticodeSignature` 核对签名者，对不上就拒绝安装。所以它一旦随某个版本发出去，之后每个 Windows 包都必须用同一主题的证书签；证书续期只要主题不变就不受影响，公司名要变时先发一版 `publisherName` 同时列出新旧两个名字的过渡版本。第一次填写：配好两个变量后先 `pnpm package:win --no-update` 出一个试装包，全部文件照常签名，脚本结尾打印签名者和建议填的 CN；也可以拿任何一个平台签过的 exe 跑 `node scripts/win-sign.mjs inspect <文件>`。填错会在出包时失败而不是等用户更新时。

打包后脚本把主程序、五个随包程序和安装包逐个读回（macOS、Linux 用系统 openssl 解析 PE 签名表里的证书链，Windows 用 PowerShell）：都要有签名，签名者与 `publisherName` 一致，`app-update.yml` 带的也是这个名字。发行包还要求签名带时间戳：没有时间戳的签名在证书过期那天一起失效，已经发出去的安装包会被系统当成无效签名；平台没开时间戳时让它开，确认后果后可用 `WIN_SIGN_ALLOW_UNTIMESTAMPED=1` 放行一次。`node scripts/win-sign.mjs sign <文件>` 可以单独签一个文件来验证平台连通。

## macOS 签名与公证

在 MonkeyAI 的 **Settings → Secrets and variables → Actions → New repository secret** 中保存签名证书：

| Secret | 内容 |
| --- | --- |
| `MAC_CSC_LINK` | 包含私钥的 Developer ID Application `.p12` 证书的 Base64 内容 |
| `MAC_CSC_KEY_PASSWORD` | 导出 `.p12` 时设置的密码 |

在 macOS「钥匙串访问 → 我的证书」中选择 **Developer ID Application** 身份，导出包含私钥的 `.p12` 并设置导出密码。将证书转换为 Base64 并复制到剪贴板：

```sh
base64 -i /path/to/developer-id.p12 | pbcopy
```

把剪贴板内容填入 `MAC_CSC_LINK`，导出密码填入 `MAC_CSC_KEY_PASSWORD`。证书与密码保存在 Secrets，不提交到仓库。

公证支持以下两种认证方式。

### App Store Connect 团队 API Key

1. 登录 [App Store Connect](https://appstoreconnect.apple.com/)，选择与签名证书相同的开发者团队。
2. 打开「用户和访问 → 集成 → App Store Connect API → 团队密钥」。创建团队密钥需要账户持有人或管理员权限；如果显示「请求访问」，由账户持有人先申请 API 访问。
3. 创建密钥，例如命名为 `MonkeyAI CI Notarization`，角色选择 **App Manager**。
4. 下载 `AuthKey_<Key ID>.p8`，记录该密钥的 **Key ID** 和页面上的 **Issuer ID**。私钥只能下载一次。参见 [Apple 创建密钥说明](https://developer.apple.com/documentation/appstoreconnectapi/creating-api-keys-for-app-store-connect-api) 和 [Electron 公证要求](https://github.com/electron/notarize#usage-with-app-store-connect-api-key)。

再添加三个 Repository secrets：

| Secret | 内容 |
| --- | --- |
| `APPLE_API_KEY_P8` | `.p8` 文件完整原文，包括 `BEGIN/END PRIVATE KEY` 两行 |
| `APPLE_API_KEY_ID` | 该密钥的 10 位 Key ID |
| `APPLE_API_ISSUER` | 团队密钥页面的 Issuer ID（UUID，区别于 Team ID） |

可以直接复制 `.p8` 原文到剪贴板，填入 `APPLE_API_KEY_P8`：

```sh
pbcopy < /path/to/AuthKey_XXXXXXXXXX.p8
```

CI 使用 `scripts/package-ci.mjs` 将私钥写入 runner 临时目录中的受限文件，把文件路径传给 electron-builder 的 `APPLE_API_KEY`，并在打包成功或失败后清理。完整的 API Key 配置优先于邮箱方式；部分配置、错误格式或缺少签名证书会在打包前报错。签名证书的两个 Secret 仍然需要提供。

### Apple 账号与应用专用密码

未配置 API Key 时，可继续使用原有方式：

| Secret | 内容 |
| --- | --- |
| `APPLE_ID` | 所属开发者团队的 Apple 账号邮箱 |
| `APPLE_APP_SPECIFIC_PASSWORD` | 为公证生成的 Apple 应用专用密码 |
| `APPLE_TEAM_ID` | 与签名证书对应的开发者 Team ID |

应用专用密码在 [Apple 账号](https://account.apple.com/) 的「登录与安全 → 应用专用密码」中创建，参见 [Apple 操作说明](https://support.apple.com/en-us/102654)。

arm64 和 x64 共用签名证书和所选的公证配置。工作流检测到 `MAC_CSC_LINK` 后自动启用签名，现有配置已启用 hardened runtime 并包含内置 Agent 的签名。提供完整公证凭据后，electron-builder 会在签名后提交 Apple 公证并附加公证票据，再生成分发文件；参见 [Electron 公证说明](https://github.com/electron/notarize)。仅配置证书会签名，仍会跳过公证。

配置完成后推送新的版本 tag 即可运行。可从下载的 ZIP 解压应用并验证：

```sh
codesign --verify --deep --strict --verbose=2 /path/to/MonkeyAI.app
xcrun stapler validate /path/to/MonkeyAI.app
spctl --assess --type execute --verbose=4 /path/to/MonkeyAI.app
```

## 独立 runtime 单文件发行

Linux Server 使用一个内嵌 OMA、设计服务和 Linux 原生图片依赖的可执行文件。独立产物支持 Linux x64 和 ARM64；控制端可以是 Mac 或 Windows Desktop。安装行为见 [RUNTIME-INSTALLATION-PLAN.md](RUNTIME-INSTALLATION-PLAN.md)。

独立包的开发与正式构建均只使用仓库锁定的引擎。若环境中设置了 MONKEYAI_OHMYAGENT_SRC 或 MONKEYAI_OHMYAGENT_REV，组包在编译前明确拒绝；先取消覆盖配置再重跑。内嵌二进制、许可与 engineRevision 因此来自同一份源码。

```sh
pnpm package:runtime --development --arch arm64
pnpm test:runtime-install --arch arm64
pnpm test:cloud-design --arch arm64
```

若目标架构的默认目录已有签名索引，开发构建会停止。用 `--out dist/runtime-dev` 指定开发输出，再给两项验收传 `--artifact dist/runtime-dev/linux/<arch>/monkeyai-runtime-<version>-linux-<arch>`。给设计验收追加 `--previous <同架构旧程序>` 可用两版各自随附的引擎验证升级和回退。

构建及两项验收均接受 `--arch x64|arm64`。交叉构建时请显式传入同一架构。产物为 `dist/runtime/linux/<arch>/monkeyai-runtime-<version>-linux-<arch>`，内嵌引擎、设计组件和许可。同目录生成 `LICENSES-<version>.txt`、`SHA256SUMS.txt` 和 `release.json`；正式构建另生成签名索引 `latest.json`。构建先在独立临时目录完成，字节校验通过后仅替换所选的 `linux/<arch>/`；编译或校验失败不清空原输出，成功后待上传目录只包含本次版本。其他平台及 OSS 历史版本保留。开发构建在 bundle-info 中标记 development，不签发正式索引。安装测试分别启动隔离的 systemd 容器与普通无 systemd 容器，只复制测试程序及发行文件，不向宿主机安装服务；开发机须有 Docker；跨架构执行还需 Docker 已配置对应仿真。测试程序与容器使用相同架构。测试包含签名互通、授权、真实 OMA、升级、持久会话和卸载重装；systemd 另验重启，manual 另验前台 run 及运行中维护拒绝，后端和模型使用替身。

正式构建使用 `pnpm package:runtime`，继续要求干净工作区、版本 tag 与 main 来源。以下配置分开注入：

| 配置 | 使用位置 |
| --- | --- |
| `MONKEYAI_UPDATE_BASE_URL` | 公开下载根；runtime 追加 `/runtime/`，与 Desktop 平台目录分开 |
| `MONKEYAI_RUNTIME_SIGNING_KEY` | 仅 runtime 构建步骤读取的 Ed25519 PKCS#8 PEM 私钥 |
| `MONKEYAI_RUNTIME_PUBLIC_KEY` | 对应的 SPKI PEM 公钥；Desktop 正式打包和发布上传必填，runtime 组包若提供则核验与私钥匹配 |
| `MONKEYAI_RUNTIME_UPLOAD_URL` | 可选的 runtime 专用 WebDAV 根，直接对应公开的 `/runtime/` 文件集合；配置后发布才会校验公开下载 |
| `ARTIFACTS_WEBDAV` | 未指定专用上传根时，沿用此上传根并按触发方式分目录：tag 追加 `release/v<version>/runtime/`，main 追加 `builds/main/v<version>/runtime/`，其余分支追加 `builds/manual/<分支 slug>/v<version>/runtime/`（与 build.yml 的 `defaultArtifactPrefix` 同一套规则）；版本取自已验签的发行清单；只做暂存，不校验公开下载，公开发布由外部流程完成 |

发行只配置一对密钥。公钥在 Actions Variables 配置，私钥与上传凭据使用 Secrets。Desktop 工作流只接收公钥；签名私钥和上传凭据从 Go、引擎及前端构建子进程环境中剥离。不要将私钥写入 public key 配置。

正式 runtime 组包在编译前要求下载根和 Ed25519 私钥。误把公钥作为私钥，或同时配置的公私钥不匹配，都会直接失败。独立 runtime 的公钥从签名私钥导出，不要求本地重复配置公钥。

```sh
pnpm package:runtime --arch arm64
pnpm test:runtime-install --arch arm64
pnpm publish:runtime --arch arm64
```

`publish:runtime` 验证本地签名与文件摘要，首次联网前复制并核验私有快照；后续上传均读取该快照，原输出目录重建不改变本次发行。成功或失败都会清理快照。发布使用 `If-None-Match: *` 保护带版本号的程序和许可。如果同名文件已存在，脚本从 WebDAV 回读并比对大小和 SHA-256。内容冲突时发布失败，保留原索引。配置专用上传根时，随后从公开 URL 下载核对字节，最后只更新所选架构的 `linux/<arch>/latest.json`；沿用共享 `ARTIFACTS_WEBDAV` 时，先读公开索引以防版本降级，再暂存文件和签名索引。该 JSON 同时包含 keyId、base64 payload 和签名。共享 WebDAV 按触发方式分目录，规则与 `build.yml` 的 `defaultArtifactPrefix` 相同：tag 落 `release/v<version>/runtime/linux/<arch>/`，main 落 `builds/main/v<version>/runtime/linux/<arch>/`，其余分支落 `builds/manual/<分支 slug>/v<version>/runtime/linux/<arch>/`。以 tag `v26.1119.3` 为例，ARM64 归档到 `release/v26.1119.3/runtime/linux/arm64/`，x64 归档到同一 tag 的 `runtime/linux/x64/`；分支上的手动发布落进 `builds/`，不覆盖正式发行目录。每个版本保留各自的单文件程序、许可和 `latest.json`。CI 将设计组件内嵌于对应架构的程序。专用上传入口必须映射到公开下载源；只有内部归档不足以完成发布，公开路径错误时不更新索引。共享根只保证暂存快照完整，公开校验由外部发布流程负责。

例如公开根配置为 `https://release.monkeycode-ai.com/public/monkeyai/desktop`，则专用上传根应指向该公开根下 `/runtime/` 对应的 WebDAV 地址，并把 `dist/runtime/linux/x64/` 的文件上传到对应的 `runtime/linux/x64/` 目录。索引地址是其下的 `latest.json`；先上传程序与许可，再更新索引。公开目录沿用 Desktop 的“平台／架构目录 + 带版本文件名”规则；构建归档的版本目录不参与客户端下载寻址。

`.github/workflows/runtime.yml` 在版本 tag 发行和手动开发构建中均运行 x64、ARM64 两个任务。每个任务使用同一架构参数打包并验收。ARM64 任务在 x64 runner 上启用 QEMU 运行安装测试容器。发布时各自上传对应架构的产物。正式运行还需配置签名与上传凭据；Actions artifact 只用于留存测试产物，不能代替用户下载源。设备页显式选择目标设备的 x64 或 ARM64；核验对应频道、文件地址和目标服务端能力后，才开放复制安装命令与下载。

独立包的更新源与公钥编入 bundle-info 的 updates 字段。正式构建从签名私钥导出唯一公钥，签名标识固定为 `runtime-v1`。已安装命令 `sudo monkeyai-runtime upgrade` 使用该信任根检查当前运行架构的索引，下载校验完成后按安装模式升级。未发布索引或开发包缺少可信公钥时，可直接运行新文件，例如 `sudo ./monkeyai-runtime-26.1029.2-linux-x64 upgrade`。

# 手机端与鸿蒙双端包

手机端安装、三端开发与 prod + release 命令见 [mobile/README.md](../mobile/README.md)，
分层说明见 [MOBILE.md](MOBILE.md)。`pnpm build:ohos:desktop` 与 `pnpm build:ohos:mobile`
分别生成未签名 HAP；`pnpm sign:ohos --mode release` 默认收集找到的全部端并签名合成 `.app`。
`pnpm package:ohos` 保留完整发行入口与既有门禁；CI 需额外安装 mobile 的独立依赖。

完整的打包步骤、工具链对应关系、镜像内的本地构建、签名材料布局与排错见
[OHOS-HAP-PACKAGING.md](OHOS-HAP-PACKAGING.md)。
