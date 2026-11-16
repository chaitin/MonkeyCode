# MonkeyAI

桌面 Agent 客户端单体仓库。架构见 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)。

## 目录

```
apps/web                 前端，独立 Vite + React 应用，浏览器里能单独跑
apps/desktop             Electron 宿主：main / preload，加载 web 的 dev server 或产物
apps/browser-extension   Chrome / Edge 浏览器控制扩展（MV3）
apps/browser-native-host 浏览器与 Desktop 的本地连接程序（Go）
apps/runtime             Agent 运行时（Go 内核，desktop 拉起的子进程，也负责登录）
apps/design-provider     设计能力进程（画布、媒体），经能力协议接入运行时
packages/protocol        ACP 扩展、事件类型
packages/host-bridge     宿主能力接口（preload 实现，浏览器降级）
packages/capability-kit  能力进程共用的能力连接与 MCP 服务端
packages/contract        运行时的黑盒契约套件（假引擎金样与真引擎场景）
packages/design-expert   内置设计专家包
packages/ui              组件、主题
vendor/ohmyagent         引擎子模块（Go），打包时编译进安装包
```

分层与依赖方向见 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) 第 9 节，前端内部分层见 [docs/UI-ARCHITECTURE.md](docs/UI-ARCHITECTURE.md)。

## 运行

```bash
pnpm install
pnpm dev          # 同时起前端 dev server（5180）和 Electron 壳，带 HMR
pnpm dev:web      # 只起前端，在浏览器里开 http://localhost:5180（宿主降级为 browser）
pnpm typecheck
pnpm lint         # 类型感知的 ESLint，只开 Promise 相关规则
pnpm check:layers # 包级依赖方向与前端分层规则
pnpm check        # 提交前跑这一条：类型检查、分层检查、lint、全部测试，与 CI 一致
pnpm browser:smoke # 使用隔离的 Chrome for Testing 验证浏览器工具及控制界面
pnpm build        # 前端构建到 apps/web/dist，壳构建到 apps/desktop/out
pnpm package      # 自动编译本机 agent、准备终端模块，再构建并打包到 apps/desktop/dist
pnpm package:linux # 一条命令打 Linux x64 的 AppImage 和 deb，附带 SHA256 校验文件
pnpm package:win   # Windows x64 的 exe 安装包
pnpm package:mac   # macOS 的 dmg 和 zip，默认当前机器架构
```

不带 dev server 直接跑壳时，壳经 `app://` 协议加载 `apps/web/dist`（先 `pnpm --filter @monkeyai/web build`）。

在工作区「浏览器 → 系统浏览器」或「设置 → 浏览器」点击「开始连接」，按引导安装扩展后，即可在对话中让 MonkeyAI 使用已登录的网页。「AI 使用的网页」可以查看、暂停或停止网页操作。开发和发行版本使用独立的扩展身份，安装及验证步骤见 [浏览器控制](docs/BROWSER-CONTROL.md)，架构、接口与实施路线见 [技术方案](docs/BROWSER-CONTROL-PLAN.md)。

本机没有签名证书、也不需要更新源时，生成目录用于测试：

```bash
CSC_IDENTITY_AUTO_DISCOVERY=false pnpm package --dir
```

打包一开始就检查 `MONKEYAI_UPDATE_BASE_URL`。Windows、Linux 的本地试装包可使用 `--no-update`；macOS 未签名测试使用 `--dir`，正式安装包必须签名。

### 版本号与产物名

版本号格式 `YY.MDD.N`：年（两位）、月日（月不补零、日补零）、当天第几个包。`26.904.2` 就是 2026 年 9 月 4 日的第 2 个包，`26.1004.1` 是 10 月 4 日，`26.101.1` 是 1 月 1 日。所有地方只有这一种写法：package.json、产物文件名、关于页、tag、各平台元数据。这是本项目约定的日期版本格式，兼容 SemVer 和 Windows 文件版本。按日期及当天序号递增发版，electron-updater 可正确比较新旧版本。

```bash
pnpm version:date                # 今天（Asia/Shanghai）；当前版本已是今天则序号加一，否则从 1 开始；新版本必须高于当前版本
pnpm version:date --build 7      # 指定序号
pnpm version:date 2026-09-04     # 指定日期
pnpm version:date v26.904.2      # 直接指定版本
pnpm version:date --print
```

产物名统一为 `MonkeyAI-<版本>-<平台>-<架构>.<后缀>`，架构名沿用各平台惯例：

```
MonkeyAI-26.904.2-mac-arm64.dmg
MonkeyAI-26.904.2-win-x64.exe
MonkeyAI-26.904.2-linux-x86_64.AppImage
MonkeyAI-26.904.2-linux-amd64.deb
```

CI 只在推送 `vYY.MDD.N` tag 时构建。推荐用一条命令完成发版准备：`pnpm release:prepare` 在干净、与 origin/main 一致的 main 上算出下一个版本，第一次运行会生成 `release-notes/<版本>.md` 的模板并停下；填好日志再运行一次，它提交版本号和日志、打上 tag，加 `--push` 直接推送，CI 随即出四个平台的包。手工流程仍然可用：`pnpm version:date` 升版本，填写日志，一起提交，再创建和推送同版本 tag。CI 会校验 tag、已提交版本和更新日志，并要求 tag 高于所有已有版本 tag、提交已在 main 上；任何不一致都会停止，不会修改版本号。已分发的版本使用新版本号发布修复。

### 升级包（自动更新）

客户端已接入 electron-updater：启动和每 4 小时检查一次，也可在“设置 → 更新”手动检查。
发现新版后弹窗展示紧凑的更新日志，可选择“下载更新”“跳过此版本”或“稍后提醒我”。默认经确认后下载，也可勾选“以后自动下载更新”。
跳过只针对该版本；稍后提醒延迟 24 小时，重启后仍有效。手动检查始终可以查看和下载被跳过的版本。
弹窗关掉之后，侧栏“设置”那行的快捷键左边留一个下载图标，点它重新打开更新弹窗（只开这一个窗口，不连带打开设置）：
选了“稍后提醒我”的版本图标变淡但还在，下载失败的也留着（点进去就是重试），“跳过此版本”的则直接收走，下一版再出现。
下载期间可关闭弹窗继续使用，完成后提示“重启并安装”；设置页保留版本、检查入口和更新偏好。
macOS、Windows 和 AppImage 默认在真正退出应用时安装（关窗收进托盘不算退出）；deb 等系统包下载后由用户显式安装，可能需要管理员授权。

更新源使用 HTTPS 静态目录（generic provider）。默认地址是占位值，未配置的安装包会显示“尚未配置更新服务”。
这种包装上后永远收不到更新，而且要等装完才看得出来，所以 `pnpm package` 一开始就要求 `MONKEYAI_UPDATE_BASE_URL`：
没设置就直接停下，只有明确加了 `--no-update` 或 `--dir` 的本地试装才放行（地址格式错误仍然一律拦下）。

配置了更新根目录的就是发行包，本地和 CI 走同一套门禁：工作区必须干净（含子模块和未跟踪文件），HEAD 必须打着与版本一致的 `v` tag，这个 tag 必须高于所有已有版本 tag，提交必须已在 origin/main 上，并且不接受 `MONKEYAI_OHMYAGENT_SRC` 覆盖引擎源码。打包会先清空目标平台的 `apps/desktop/resources/bin/<os>-<arch>` 以及前端、扩展、桌面的构建产物，再逐个编出来，所以别的分支或旧构建留下的文件进不了包。安装包里 `Resources/bin` 必须恰好是 `scripts/package-manifest.mjs` 清单上的文件，Resources 顶层多出一个清单外的条目就失败；新增随包程序要同时改清单和 `electron-builder.yml`，测试会核对两处一致。三个 Go 程序必须由 `apps/runtime/go.mod` 的 `toolchain` 行固定的编译器编出来（Windows 包里还有一个 DPAPI 解密程序，同样按这个版本编），office 预览服务由 `rust-toolchain.toml` 固定的 Rust 编出来，本机版本不符时 go 与 rustup 会自动下载。产物的 app.asar 里带 `out/build-info.json`，记录提交、tag、构建者和工具链版本，打包后会读回核对。配置了公证凭据的 macOS 包还要通过 `stapler validate` 与 `spctl --assess`。
在首次对外分发前设置真实地址：

```bash
pnpm version:date
# 按输出的版本号填写 release-notes/<版本>.md
MONKEYAI_UPDATE_BASE_URL=https://updates.example.com pnpm package:linux
# Windows 用 package:win；macOS 用 package:mac，正式包需配置签名证书。
```

`MONKEYAI_UPDATE_BASE_URL` 是统一根目录，脚本自动追加 `/linux/x64/`、`/win/x64/`、`/mac/arm64/` 等。
每次打包生成的可上传目录在 `apps/desktop/dist/updates/<平台>/<架构>/`。同一根地址下各架构分开，避免覆盖更新索引。
`pnpm package` 始终使用 `--publish never`，准备文件但不上传。各平台更新文件如下：

| 平台 | 更新器要的文件 | 说明 |
|---|---|---|
| macOS | `.dmg`、`.zip`、`.zip.blockmap`、`latest-mac.yml` | 自动更新使用 zip；应用必须签名，正式分发还需公证 |
| Windows | `*-win-x64.exe`、`.exe.blockmap`、`latest.yml` | blockmap 用于差量下载；未签名会弹 SmartScreen |
| Linux x64 | `.AppImage`、`.deb`、`latest-linux.yml` | AppImage 原地替换；deb 通过系统包管理器安装 |
| Linux ARM64 | `.AppImage`、`.deb`、`latest-linux-arm64.yml` | 独立的 ARM64 更新目录和索引 |

将 `dist/updates/` 的内容上传到更新根目录，保持层次。先上传安装包与 blockmap，最后上传 `latest*.yml`；
索引建议禁用长期缓存，并保留旧版本的 blockmap 供差分更新使用：

```
https://updates.example.com/
  mac/arm64/  latest-mac.yml  MonkeyAI-<版本>-mac-arm64.zip  …
  mac/x64/    latest-mac.yml  MonkeyAI-<版本>-mac-x64.zip    …
  win/x64/    latest.yml      MonkeyAI-<版本>-win-x64.exe    …
  linux/x64/  latest-linux.yml  MonkeyAI-<版本>-linux-x86_64.AppImage  …
```

更新地址会写进安装包的 `app-update.yml`；已分发的占位地址测试包需要先手动换成正确配置的版本。
本地验证可在 `apps/desktop/dist/updates` 下运行 `python3 -m http.server 8765 --bind 127.0.0.1`，然后用
`MONKEYAI_UPDATE_URL=http://127.0.0.1:8765/linux/x64/` 启动一个较旧的安装版。
这个运行时变量是完整的目标目录，不再自动追加平台；开发模式本身不启用更新。

更新日志默认读取 `release-notes/<版本>.md`，打包后嵌入更新索引的 `releaseNotes`。也可用 `MONKEYAI_RELEASE_NOTES` 指定文件。
配置了真实更新根目录的构建必须有日志，防止误发空白或其他版本的内容。

GitHub Actions 优先读取仓库 Secret `MONKEYAI_UPDATE_BASE_URL`，兼容同名 Variable；两者同时配置时 Secret 优先。签名通过 `MAC_CSC_LINK` / `MAC_CSC_KEY_PASSWORD`、
`WIN_CSC_LINK` / `WIN_CSC_KEY_PASSWORD` secrets 配置。macOS 公证使用 `APPLE_API_KEY_P8`、`APPLE_API_KEY_ID`、`APPLE_API_ISSUER`，或完整的 `APPLE_ID`、`APPLE_APP_SPECIFIC_PASSWORD`、`APPLE_TEAM_ID`。
macOS 要发布可自动升级的版本，不能继续使用 `CSC_IDENTITY_AUTO_DISCOVERY=false` 的未签名测试流程。
macOS 发行必须配置正式 Developer ID 签名。Windows 证书可选；未签名包的更新只有 sha512 校验，没有发布者校验。artifact 包含 `updates/` 和 `SHA256SUMS-*.txt`。
tag 工作流在安装依赖前检查版本、更新根地址、签名和公证配置；预检与打包使用同一份环境映射。该流程只归档 artifact，不部署更新服务器。
除了 tag 触发的打包，`ci.yml` 会在每个 PR 和 main 的每次推送上运行类型检查与全部测试。

版本比较按 semver，所以 `26.904.2` 之后只能发更大的号；灰度可在 `latest*.yml` 里加 `stagingPercentage`。

### 按平台打包

在仓库根目录运行即可。入口会把目标平台和架构同时传给 agent 编译、终端模块准备和 electron-builder：

```bash
pnpm package:linux                               # Linux x64：AppImage + deb
pnpm package -l --x64                             # 同上；--linux 也可以
CSC_IDENTITY_AUTO_DISCOVERY=false pnpm package:win # Windows x64
pnpm package:mac                                 # macOS，默认本机架构；需要正式签名
pnpm package -m --x64                            # 指定 Intel Mac
pnpm package -m --arm64                          # 指定 Apple Silicon Mac
pnpm package -l --x64 --dir                       # 只生成未封装的安装目录
pnpm package -l --x64 --no-update                 # 不配更新源的本地试装包
```

发行包需要设置 `MONKEYAI_UPDATE_BASE_URL`。`--dir` 和 `--no-update` 仅用于本地测试，tag 流程不接受这两个参数。
一次指定一个平台和架构；不指定时使用本机平台和架构。仍需安装 Go 与 Rust（rustup），版本分别由 `apps/runtime/go.mod` 的 `toolchain` 行和 `vendor/docserver/office-preview-server/rust-toolchain.toml` 固定。OhMyAgent 已作为 `vendor/ohmyagent`
子模块锁定到经过验证的 commit，首次使用先运行 `git submodule update --init --recursive`，或克隆时加 `--recurse-submodules`。
默认构建要求子模块干净且与记录的版本一致；高级开发可通过 `MONKEYAI_OHMYAGENT_SRC` 使用独立源码，改动版本标记为 `-dirty`。
本地准备、子模块升级和私有仓库 CI 权限配置见 [构建与发布](docs/BUILDING.md)。

终端由随包的 Go runtime 持有，桌面宿主不再带需要编译的终端原生模块，打包也不再为它调用 Docker。
macOS 安装包需在 macOS 上构建。平台参数和原生模块回归测试：`pnpm test:package`。

正式出包走 `.github/workflows/desktop.yml`：推送版本 tag 后，在各自的原生系统构建 macOS arm64、macOS x64、Windows x64 和 Linux x64，产物按平台与架构作为 artifact 上传。

测试方式：Windows 用 UTM / Parallels 里的 Windows 11 跑 Setup.exe（未签名会弹 SmartScreen，点"仍要运行"）；Linux 把 AppImage `chmod +x` 后直接运行（需要 FUSE，Ubuntu 22.04+ 装 `libfuse2`），或 `sudo apt install ./MonkeyAI-<版本>-linux-amd64.deb`。

Linux / WSL 还需可用且已解锁的系统密钥库。AppImage 提示“系统安全存储不可用”时，参照 [WSL 的 Keyring 配置与启动步骤](docs/LOCAL-STORAGE.md#wsl--appimage-提示系统安全存储不可用)。

应用标识：`com.chaitin.monkeyai`。

## UI 组件（shadcn）

shadcn 按 monorepo 方式接入：组件、主题、`cn` 工具都在 `packages/ui`，应用只引用。
主题分三层，都在 `packages/ui/src/styles/`，应用只引入口 `@monkeyai/ui/styles.css`：

- `shadcn.css`：preset `bIkfIDw`（Vega 风格、neutral、hugeicons、JetBrains Mono）的产物，不手改；界面字体由 `theme.css` 换成 MiSans。
- `fonts.css`：字体文件注册。
- `theme.css`：团队的视觉决策，包括字族、字重刻度、字号档、滚动条和用户可选的主题色。它最后引入，同名定义以它为准。

```bash
# 在 apps/web 下执行，组件会落到 packages/ui/src/components/
pnpm dlx shadcn@latest add button -c apps/web

# 重新应用或换 preset，只会整份覆盖 shadcn.css；theme.css 里的设置不受影响。
pnpm dlx shadcn@latest apply --preset <code> -y -c apps/web
```

应用侧引用方式：

```ts
import { Button } from "@monkeyai/ui/components/button"
import { cn } from "@monkeyai/ui/lib/utils"
```

## 品牌资源

logo 是一个自带黑色圆角底的方块，浅色和深色界面通用，只有一份。

- `packages/ui/src/assets/logo.png`：512，圆角外透明，界面用。
- `packages/ui/src/assets/brand/logo-1024.png`：1024 原图（从源图裁出方块并做透明圆角）。
- `apps/desktop/resources/icon.png`：Windows 应用图标和 Linux 窗口图标，1024 整幅。
- `apps/desktop/resources/icon-linux.png`：Linux 安装包（deb / AppImage）的图标源图，256；electron-builder 按不超源图的档位切图，hicolor 最高 256 档。
- `apps/desktop/resources/icon-mac.png`：macOS 应用图标源图，1024 画布、824 内容居中、四周透明。
- `apps/desktop/resources/icon-mac.icns`：上者的 ICNS 产物，打包配置直接使用；用它可免去 electron-builder 现场转换所需的工具集下载。
- `apps/desktop/resources/tray/tray.png` 与 `tray@2x.png`：托盘图标，18 与 36，彩色，三平台共用，不走 macOS template 反色。打包时经 extraResources 复制到 Resources/。

关窗只是收进托盘，应用常驻；退出走托盘菜单或 Cmd+Q。

### 一键更换所有图标

```bash
pnpm brand ~/Downloads/new-logo.png --preview   # 从新源图重新生成上面全部产物
pnpm brand                                       # 不带参数：用 brand/logo-1024.png 重新生成派生物
pnpm brand new-logo.png --radius 0.22            # 圆角自动测量不准时手动指定比例
```

源图可以是画在纯色底上的圆角方块（允许软阴影），也可以是已经抠好的透明方块。脚本会找到方块、测圆角、裁切并加透明遮罩，然后按 `scripts/brand.mjs` 里的产物清单生成全部文件。改尺寸或加平台只改那张表。

应用图标要 `pnpm package` 重新打包才会更新；macOS 替换 app 后图标缓存可能要 `killall Dock` 才刷新。

前端的 Vite 配置在 `apps/web/vite.config.ts`；测试使用 Node.js 内置的 test runner，入口见各 package 的 `test` 脚本。
## 手机端

Android / iOS / HarmonyOS 控制端位于 [`mobile/`](mobile/README.md)，只连接远端执行设备。
开发、共享类型与鸿蒙双端 `.app` 构建流程见 [手机端说明](docs/MOBILE.md)。
