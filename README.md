# MonkeyAI

桌面 Agent 客户端单体仓库。架构见 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)。

## 目录

```
apps/web                 前端，独立 Vite + React 应用，浏览器里能单独跑
apps/desktop             Electron 宿主：main / preload，加载 web 的 dev server 或产物
packages/runtime         Agent 运行时（utilityProcess 里跑，独立入口）
packages/protocol        ACP 扩展、事件类型
packages/host-bridge     宿主能力接口（preload 实现，浏览器降级）
packages/config-schema   bootstrap 文档 schema
packages/ui              组件、主题、i18n
```

分层与依赖方向见 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) 第 9 节，前端内部分层见 [docs/UI-ARCHITECTURE.md](docs/UI-ARCHITECTURE.md)。

## 运行

```bash
pnpm install
pnpm dev          # 同时起前端 dev server（5180）和 Electron 壳，带 HMR
pnpm dev:web      # 只起前端，在浏览器里开 http://localhost:5180（宿主降级为 browser）
pnpm typecheck
pnpm build        # 前端构建到 apps/web/dist，壳构建到 apps/desktop/out
pnpm package      # 先构建前端，再打安装包到 apps/desktop/dist
```

不带 dev server 直接跑壳时，壳经 `app://` 协议加载 `apps/web/dist`（先 `pnpm --filter @monkeyai/web build`）。

本机没有签名证书时跳过签名：

```bash
CSC_IDENTITY_AUTO_DISCOVERY=false pnpm package
```

### 版本号与产物名

版本号格式 `YY.MDD.N`：年（两位）、月日（月不补零、日补零）、当天第几个包。`26.904.2` 就是 2026 年 9 月 4 日的第 2 个包，`26.1004.1` 是 10 月 4 日，`26.101.1` 是 1 月 1 日。所有地方只有这一种写法：package.json、产物文件名、关于页、tag、各平台元数据。它是 semver 允许范围内唯一能直接带日期并且一天多发的形态：合法 semver、数值单调递增、Windows 四段文件版本每段不超过 65535、electron-updater 能正确比较。

```bash
pnpm version:date                # 今天（UTC）；当前版本已是今天则序号加一，否则从 1 开始
pnpm version:date --build 7      # 指定序号
pnpm version:date 2026-09-04     # 指定日期
pnpm version:date v26.904.2      # 直接指定，CI 从 tag 传入
pnpm version:date --print
```

产物名统一为 `MonkeyAI-<版本>-<平台>-<架构>.<后缀>`，架构名沿用各平台惯例：

```
MonkeyAI-26.904.2-mac-arm64.dmg
MonkeyAI-26.904.2-win-x64.exe
MonkeyAI-26.904.2-linux-x86_64.AppImage
MonkeyAI-26.904.2-linux-amd64.deb
```

发版打 tag `vYY.MDD.N`；手动触发 CI 时序号取 GitHub 的 run_number，同一天多次触发也唯一且递增。

### 升级包（自动更新）

自动更新用 electron-updater，更新源是任意静态 HTTP 目录（generic provider）。`pnpm package` 已带 `--publish never`：只生成元数据，不上传。每个平台产物里带更新用的文件：

| 平台 | 更新器要的文件 | 说明 |
|---|---|---|
| macOS | `*-mac-arm64.zip`、`.zip.blockmap`、`latest-mac.yml` | 更新用 zip 不用 dmg；应用必须签名并公证，否则 updater 拒绝安装 |
| Windows | `*-win-x64.exe`、`.exe.blockmap`、`latest.yml` | blockmap 用于差量下载；未签名会弹 SmartScreen |
| Linux | `*.AppImage`、`latest-linux.yml` | 只支持 AppImage 原地替换；deb 走 apt |

发布就是把这些文件按平台放到更新源目录下，客户端启动时和每 4 小时拉一次 `latest*.yml`，有新版本就后台下载，退出时安装：

```
https://updates.example.com/
  mac/    latest-mac.yml  MonkeyAI-26.904.2-mac-arm64.zip  MonkeyAI-26.904.2-mac-arm64.zip.blockmap
  win/    latest.yml      MonkeyAI-26.904.2-win-x64.exe    MonkeyAI-26.904.2-win-x64.exe.blockmap
  linux/  latest-linux.yml  MonkeyAI-26.904.2-linux-x86_64.AppImage
```

更新源地址在 `electron-builder.yml` 的 publish.url（`${os}` 会替换成 mac / win / linux），打包时写进应用的 `app-update.yml`。运行时可用环境变量 `MONKEYAI_UPDATE_URL` 覆盖，私有化部署时由团队控制面下发。本地验证：把 dist 目录用 `python3 -m http.server 8765` 起个静态服务，`MONKEYAI_UPDATE_URL=http://127.0.0.1:8765` 启动打包后的应用，日志里能看到 `[updater]` 的检查结果。

版本比较按 semver，所以 `26.904.2` 之后只能发更大的号；灰度可在 `latest*.yml` 里加 `stagingPercentage`。

### 打 Windows 和 Linux 的包

在 macOS 上可以直接交叉打包，electron-builder 会自动下载对应平台的 Electron 和 NSIS：

```bash
cd apps/desktop
pnpm build
CSC_IDENTITY_AUTO_DISCOVERY=false pnpm exec electron-builder --win --x64      # dist/MonkeyAI-<版本>-win-x64.exe
CSC_IDENTITY_AUTO_DISCOVERY=false pnpm exec electron-builder --linux --x64    # dist/MonkeyAI-<版本>-linux-x86_64.AppImage 与 -linux-amd64.deb
CSC_IDENTITY_AUTO_DISCOVERY=false pnpm exec electron-builder --mac --win --linux --x64 --arm64   # 一次全出
```

正式出包走 `.github/workflows/desktop.yml`：三平台矩阵，在各自的原生系统上构建，产物作为 artifact 上传；手动触发或 push `v*` tag。

测试方式：Windows 用 UTM / Parallels 里的 Windows 11 跑 Setup.exe（未签名会弹 SmartScreen，点"仍要运行"）；Linux 把 AppImage `chmod +x` 后直接运行（需要 FUSE，Ubuntu 22.04+ 装 `libfuse2`），或 `sudo apt install ./MonkeyAI-<版本>-linux-amd64.deb`。

应用标识：`com.chaitin.monkeyai`。

## UI 组件（shadcn）

shadcn 按 monorepo 方式接入：组件、主题、`cn` 工具都在 `packages/ui`，应用只引用。
主题来自 preset `bIkfIDw`（Vega 风格、neutral、hugeicons、JetBrains Mono），已应用到 `packages/ui/src/styles/globals.css`。

```bash
# 在 apps/web 下执行，组件会落到 packages/ui/src/components/
pnpm dlx shadcn@latest add button -c apps/web

# 重新应用或换 preset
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
- `apps/desktop/resources/icon.png`：Windows / Linux 应用图标，1024 整幅。
- `apps/desktop/resources/icon-mac.png`：macOS 应用图标，1024 画布、824 内容居中、四周透明。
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

前端的 Vite 配置在 `apps/web/vite.config.ts`；shadcn CLI 和 Vitest 也用它。
