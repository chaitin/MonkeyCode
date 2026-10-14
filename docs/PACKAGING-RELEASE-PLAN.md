# 打包与发布流水线方案

状态：第一阶段已实现（2026-10-12）。第二、三阶段待做，见末尾。

## 1. 问题

打包与发布反复出事，不是某个脚本写错，而是发行流水线不封闭。标准 Electron 项目的做法是：每个平台在自己的系统上由 CI 从干净 checkout 构建，产物由同一次运行产生并直接发布，人不碰中间文件。本项目在 2026-10-11 之前每一条都反着做：

- **发行不封闭。** 四个平台的包都在一台 Mac 上交叉打出。安装包的输入来自被 git 忽略、跨分支累积、从不清理的 `apps/desktop/resources/bin/<os>-<arch>`，`extraResources` 又把它整目录拷进包，只靠一条黑名单。26.1011.2 mac-arm64 的包就这样带上了功能分支前一晚编出的 `office-preview-server`，而那次 tag 的代码并不引用它。
- **CI 发行通道坏了，于是没人用。** tag 流水线在 Windows 上必跑 `pnpm test:package`，其中十几处断言写死了 POSIX 路径，日常 CI 又不在 Windows 上跑这组测试，所以 Windows 包只能本地出。发行一回到本地，CI 的干净 checkout、固定工具链、签名核验就全部失效。
- **校验只看“能不能用”，不看“有什么、从哪来”。** 十来项核验都在找缺失的文件和错误的架构，没有一项拒绝多出来的文件，也不核对编译器版本。
- **版本与提交之间没有机器保证。** 版本脚本按 UTC 算日期而团队按北京时间发版，凌晨运行会算出更低的版本号；tag 校验不与已有 tag 比大小，也不核对提交在 main 上。
- **工具链跟着机器走。** Go 用本机装的版本，那批二进制全是带已知漏洞的 1.26.5；Rust 刚加进来，没有固定版本，CI 也没有安装步骤。

## 2. 原则

1. 发行包的输入只来自当前 checkout 和固定的工具链。
2. 产物按清单核验：多一个文件、少一个文件、编译器不对，都失败。
3. 版本只能往前走，并且与打了 tag 的主干提交绑定。
4. 本地和 CI 走同一套门禁；本地出包不禁止，但要满足同样的条件。
5. 签名与公证凭据只有 electron-builder 看得到。

## 3. 已实现（第一阶段）

### 3.1 发行门禁（`scripts/release-gate.mjs`）

发行模式指配置了 `MONKEYAI_UPDATE_BASE_URL` 且不带 `--dir` 或 `--no-update`。进入发行模式先检查：工作区干净（含子模块与未跟踪文件）；HEAD 打着与 desktop 版本一致的 `v` tag；这个 tag 高于所有已有的日期版本 tag；HEAD 已在 `origin/main` 上；未设置 `MONKEYAI_OHMYAGENT_SRC`。`pnpm package` 和 tag 流水线的 `release-preflight` 共用同一实现，流水线的 checkout 因此改为拉完整历史和 tag。

### 3.2 构建输入与清单（`scripts/package-manifest.mjs`）

- 打包开始先清空目标平台的 bin 目录、`apps/web/dist`、`apps/browser-extension/dist`、`apps/desktop/out`。
- 清单定义 bin 的精确内容：`ohmyagent`、`monkeyai-runtime`、`monkeyai-browser-host`、`office-preview-server`（Windows 带 `.exe`）与 `font_subtitution.yaml`，以及各平台 Resources 顶层允许的条目。`electron-builder.yml` 的 bin 过滤器逐个列出文件名，测试核对与清单一致，并用真实的 FileMatcher 验证残留文件不会被复制。
- design-expert 排除测试文件、Python 缓存和占位文件；fonts 只收字体文件。
- electron-builder 开工前核对 bin 恰好等于清单；打包后核对 Resources 顶层与 bin。

### 3.3 固定工具链（`scripts/toolchains.mjs`）

Go 版本写在 `apps/runtime/go.mod` 的 `toolchain` 行（`apps/browser-native-host/go.mod`、`apps/dpapi/go.mod` 保持一致），四个 Go 构建脚本通过 `GOTOOLCHAIN` 使用它，引擎子模块也按同一版本编，本机没有就自动下载。Rust 版本写在 `vendor/docserver/office-preview-server/rust-toolchain.toml`。Node 由 `.nvmrc` 和 `engines` 约束。打包用 `go version` 读回四个 Go 程序的编译器版本核对。CI 的 setup-go 读 go.mod 并开 `check-latest`，发行工作流按 rust-toolchain.toml 安装 Rust。

### 3.4 构建溯源（`scripts/build-info.mjs`）

`apps/desktop/out/build-info.json` 记录版本、提交、tag、是否发行、构建者及运行链接、目标、工具链版本、时间，随 `out/**` 进 app.asar。打包后从 asar 读回核对。

### 3.5 版本（`scripts/version.mjs`、`scripts/release.mjs`）

日期按 Asia/Shanghai 算。新版本必须高于当前版本：自动取日期时若当前版本日期更晚就沿用它把序号加一，显式参数产生更低版本直接报错。`pnpm release:prepare` 在干净的 main 上算版本、生成并要求填好日志、提交并打 tag，`--push` 直接推送。

### 3.6 CI

- 日常 CI 的 Windows 任务跑 `pnpm test:package`；脚本测试的路径断言改用 `join`。
- integration 任务用 govulncheck 扫运行时与浏览器连接程序（引擎只提醒不阻断），用 cargo audit 扫 Rust 依赖。
- 发行工作流不恢复 pnpm 与 Go 缓存；签名与公证变量在 `scripts/package.mjs` 里只交给 electron-builder 子进程。
- 配置了公证凭据的 macOS 包要通过 `stapler validate` 与 `spctl --assess`；Windows 签名核验覆盖五个随包程序（含 Windows 专有的 DPAPI 解密程序）。
- 更新索引里的历史日志最多保留 15 个版本。

## 4. 待做

### 第二阶段

- 发行工作流增加 publish 任务：四个平台都成功后，把 `updates/` 按“先安装包、后索引”的顺序上传到更新服务器，创建 GitHub Release 附 SHA256SUMS。需要对象存储的 OIDC 角色或一把只能写更新目录的密钥。
- “关于”页读取 build-info.json 展示提交与构建者。
- ~~Windows 代码签名~~ 已完成：Windows 包经公司签名平台签名（`scripts/win-sign.mjs`，钩子 `apps/desktop/scripts/win-sign.cjs`），发行预检要求平台配置，`publisherName` 写进更新元数据并与产物的实际签名者核对，发行包要求签名带时间戳。
- Docker 镜像按 digest 固定（`scripts/package-native.mjs`）。

### 第三阶段

- `package.mjs` 里八个 verify 函数收敛成按清单核验的一个实现。
- 给 `vendor/docserver` 补上游来源、版本与 LICENSE，和 ohmyagent 子模块一样可追溯。
- 交叉编译保留给本地试装，文档标明尽力支持；发行一律走 CI。

## 5. 验收

- 推送 tag 后四个平台 artifact 全部产出，Windows 任务不再在脚本测试处失败。
- 在 bin 目录放一个清单外的文件再 `pnpm package --dir`，文件被清掉；在产物 Resources 里多放一个文件，核对失败。
- 工作区有改动、HEAD 没打 tag、tag 低于已有版本、提交不在 origin/main 上，发行模式一律拒绝，错误信息指出原因。
- 版本脚本在任何时刻运行都给出高于当前版本的版本号。
- 四个 Go 程序的 `go version` 等于 go.mod 固定的版本；产物 asar 里的 build-info 与本次构建一致。
