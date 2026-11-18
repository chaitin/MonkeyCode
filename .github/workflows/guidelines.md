# .github/workflows/

> L2 | 父级: [guidelines.md](../guidelines.md)

desktop 的现代目标先由 signing-mode.mjs 探测签名凭据：WIN_SIGN_SERVER/WIN_SIGN_TOKEN 或 MAC_CSC_LINK 缺失即降级为 `--unsigned`，artifact 带 `-unsigned` 并打 warning，不阻断出包；六个目标均为 `unsigned: false`，不再有强制未签名；matrix 的 unsigned 只作为强制开关保留，需要临时出未签名包时把它改成 true；凭据齐全时按原严格流程签名并核验 Windows Authenticode。未签名时安装包文件名也带 `-unsigned`（脚本覆盖 electron-builder 的 artifactName），GitHub Actions 的 artifact 名再加一层 `-unsigned`。
desktop 在两项 Electron 冒烟前先跑 desktop-session.mjs：macOS 无 GUI 登录会话（/dev/console 属于 root）时 Electron 连不上 WindowServer 会崩溃，此时写 available=false；两项冒烟仍会执行，但 continue-on-error 由该 output 决定——无 GUI 时冒烟步骤以 rc=1（--require 守卫）明确失败并被放行，job 继续；有 GUI 时照常验证，冒烟失败仍然让 job 失败。Linux（xvfb）与 Windows 恒为可用。判定只看会话是否存在，不看冒烟输出，不会掩盖真实失败。

成员清单：

移动端 APP_RELEASE_URL Variable 使用公开 HTTPS 目录地址（如 `https://download.example.com/mobile/`），不带 release.json 或 release-<platform>.json 文件名；Babel 补末尾斜杠。Android/iOS 分别读取 release-android.json/release-ios.json，单文件内嵌版本详情；更改地址或协议需重编安装包。

- `build.yml`：main 推送、`v*` tag 与手动 `workflow_dispatch` 的 self-hosted 测试包构建；PR 不再自动触发。`RUSTUP_DIST_SERVER`/`RUSTUP_UPDATE_ROOT` 配在 workflow 级 env：桌面端的 office 预览服务、Win7 的 ripgrep 与 xwin、鸿蒙的 vectorizer 都要装 Rust，只配 desktop job 会让其余 job 直连 static.rust-lang.org。`scripts/prepare-win7-rust.mjs` 里手写的那次 nightly 清单下载不经过 rustup，因此单独按 `RUSTUP_DIST_SERVER` 推导镜像地址（路径照搬只换 host，摘要仍按锁校验），并在独立 CARGO_HOME 里写 rsproxy 的 sparse 索引。Android 与 iOS 都跑在 `[self-hosted, macOS, ARM64]` 上（不经容器）：Android 生成临时调试签名的 ARM64 prod/release APK，SDK 与 Gradle 缓存落在 `$HOME` 下持久复用，JDK 取清华 Adoptium 镜像的 aarch64 归档（macOS 的 bash 3.2 没有 mapfile、没有 sha256sum，JSON 交给 node、摘要交给 shasum）；iOS 构建 Release archive（有签名材料才导出 IPA），鸿蒙镜像构建桌面/手机 HAP 与双端 unsigned .app（默认跳过，需手动 `workflow_dispatch` 勾选 `build-ohos`），desktop job 在现代五目标（mac-arm64、mac-x64、win-x64、linux-x64、linux-arm64）与 win7-x64 上出桌面安装包；linux-arm64 与 linux-x64 共用同一批 `[self-hosted, linux, x64]` runner，靠交叉编译出包。WebDAV 必须配置，凭据只给上传步骤；tag 发行统一落在 `release/<tag>/<平台>/<架构>/`，main 落在 `builds/main/<包版本>/<平台>/<架构>/`，同一分支 / tag 只留最新一份，重跑直接覆盖（不再按 run 分目录）。

鸿蒙 job 的 `if` 只放行手动触发且 `inputs.build-ohos` 为真，main/tag 一律 skipped（`workflow_dispatch` 只跑默认分支或指定 ref 的代码）。手动触发会让整条 workflow 重跑，因此 Android/iOS/desktop 也会跟着出包；只想看鸿蒙构建时可接受这一浪费。build.yml 内没有 job 依赖 ohos，跳过不会连带阻塞其他 job。

build.yml 也接受 `v*` tag：只有 tag 构建才把签名凭据交给脚本，main 一律出未签名包（Android 用临时调试签名，产物名带 `-ci`；tag 上用正式密钥库时去掉该后缀）。Android 的正式签名走 `ANDROID_KEYSTORE_BASE64` / `ANDROID_KEYSTORE_PASSWORD` / `ANDROID_KEY_ALIAS` / `ANDROID_KEY_PASSWORD` 四个 Secret，解码到 `$RUNNER_TEMP` 后经 `-Pandroid.injected.signing.*` 交给 AGP；缺任一项时 tag 构建退回临时调试签名并打 warning。判定写在步骤内（`github.ref_type == 'tag'`）而不是 job 级 `if`，因为同一套 job 两种构建都要跑；非 tag 时凭据表达式取空串，等同于未配置。WebDAV 目录相应分成 `release/<tag>/`（tag 发行，与 desktop.yml 同目录）与 `builds/main/`。

Android/iOS/鸿蒙手机端构建步骤仅在 tag 注入公开 Variable `APP_RELEASE_URL` 并设置 `APP_OTA_REQUIRED=1`；缺地址使 tag bundle 失败，main 为空且不启用 OTA。鸿蒙组包通过 buildEnvironment → mobile/scripts/build.mjs 透传两个变量；暂时停用的 desktop.yml 鸿蒙步骤同样保留映射，不启用 job，且不增加鸿蒙安装能力。Android checkout 获取完整历史与 tags；Android job 的目录准备步骤把 `ANDROID_HOME`/`ANDROID_SDK_ROOT`/`GRADLE_USER_HOME` 写进 `GITHUB_ENV`（job 级 env 不做 shell 展开），不跑 sudo；setup-android 之后先核对 `aapt2`/`apksigner`/`cmake` 存在且可执行（NDK r27、build-tools 36 与 CMake 3.22.1 在 macOS 上都是 arm64 原生，cmake 与 ninja 是 universal binary，不需要 Rosetta）；仅正式签名 tag 用 mobile-release-info.mjs 读取 release-notes/mobile/<version>.md 生成候选，无手机变更可为空文件/[]，APK/Markdown 先上传，`release/<tag>/.mobile-release-info/release-entry.json` 最后上传。CI 不写 OSS、不自动标注公开平台；人工阿里云分发说明见 mobile/docs/OTA.md。

build.yml 的 desktop job 与 desktop.yml 的 build job 同源，但只保留构建：checkout（递归子模块 + 完整历史和 tag）、setup-node/pnpm、固定 Rust 工具链、Win7 的 MSVC 激活、打包入口与 WebDAV 上传，不搬类型检查、`test:package`、引擎契约测试、Electron 冒烟与 Win7 验收工具包。矩阵覆盖现代五目标与 win7-x64，Win7 的产物来自 `apps/desktop-win7/dist`，上传时加 `--win7`。linux-arm64 不单独占一台 arm64 机器：Go 程序关 CGO 交叉、office 预览服务的 Rust 目标在容器里 `rustup target add aarch64-unknown-linux-gnu` 后走 cargo zigbuild、Electron 的 arm64 运行时由 electron-builder 下载，整个构建过程不执行 arm64 程序，因此 x64 runner 足够；产物里的每个二进制仍由 `scripts/package-native.mjs` 按 ELF 机器类型读回核对。非 tag 构建不注入 `MONKEYAI_UPDATE_BASE_URL`，打包脚本因此按 `--unsigned --no-update` 出带占位更新地址的测试包，产物名带 `-unsigned`；只有 tag 才有更新根地址，走 `package-ci.mjs` 的公证密钥落地、发行环境校验与发行门禁。Win7 不参与缺凭据降级：tag 上缺 `WIN_SIGN_SERVER`/`WIN_SIGN_TOKEN` 直接失败，与 desktop.yml 的严格签名口径一致；现代目标仍按 signing-mode 降级并打 warning。job 级 `defaults.run.shell` 固定 bash：Windows 的默认 shell 是 pwsh，而签名判定与打包分支都是 bash 语法。Linux 目标跑在 monkeyai-ci 容器里，因此 workflow 申请 `packages: read` 拉私有镜像。

iOS job 与 Android 同口径：日常包不做正式签名。iOS 在「安装 Pods」之前先用 `ruby/setup-ruby` 装 Ruby 3.3 与 bundler 4.0.23（系统 Ruby 2.6 装不了锁文件要求的 4.x，CocoaPods 1.15 也要求 >= 2.7）；预编译 Ruby 的安装目录固定是 `/Users/runner/hostedtoolcache`，需要运维在 runner 上一次性建好，缺失时 job 直接报错并给出命令。`IOS_CERT_P12_BASE64` + `IOS_PROVISIONING_PROFILE_BASE64` 齐全时导入临时钥匙串、按 Profile UUID 走手动签名并导出 IPA（`vars.IOS_EXPORT_METHOD`，默认 `ad-hoc`）；缺任一项只产出未签名 archive 并打 warning，产物名带 `-unsigned`。归档后核对 `CFBundleShortVersionString` 与 `apps/desktop/package.json` 统一版本、`CFBundleVersion` 与 `versionCodeOf` 推导的 YYMMDDNN 整数一致，任一不符直接失败；pbxproj 中的 `MARKETING_VERSION` 与 `CURRENT_PROJECT_VERSION` 必须同步，避免编译成功却发出旧版本或错误 build code。签名材料与钥匙串在 `always()` 步骤里清除。

- `runtime.yml`：Linux 单文件的 tag 发行与手动测试构建，隔离 systemd 验收后发布，并验证用户下载地址。

- `ci-image.yml`：仅 main 分支上镜像相关文件变更时触发，在 Linux x64 self-hosted runner 上构建 CI 镜像，以 GITHUB_TOKEN 推送 GHCR 的 latest 与提交 SHA 标签；使用临时 Docker 凭据目录并在结束后清理。
- `ci.yml`：PR 与 main 的日常校验；quality、integration、ohos、windows、win7 并行，quality 额外输出不阻断的 Win7 CSS 报告，Windows 原生执行隔离安装夹具与 Electron 文件网络回归；打包脚本与 Web 测试覆盖 Linux 与 Windows，integration 扫依赖漏洞，ohos 预检鸿蒙工具链并编译原生组件，check 汇总全部结果。
- `desktop.yml`：build 与 ohos 两个 job 当前用 `if: false` 临时停用（同样的目标由 build.yml 在 main/tag 上统一构建，避免 tag 重复跑一遍），恢复时删掉 if 行并同步去掉 build.yml 的 desktop/ohos job；原本职责是：现代四目标、Win7 与鸿蒙 tag 构建；Windows 在独立应用标识下执行原生升级烟测，覆盖可见主动更新、后台静默和资源缺失失败；该步骤 `continue-on-error`，因为共享 runner 上原生弹窗的确认会超时（弹窗内容与退出码都对），失败只记 warning 不阻断发行，回归仍由 ci.yml 的 windows job 守，并在真实 Electron 里回归数据位置迁移（设置里只有 Windows 能更改数据位置）；预检与打包复用同一环境映射，不恢复缓存，产物按配置上传 WebDAV 或 GitHub artifact。

手机端补充：两个 ohos job 额外使用 pnpm 10.32.1 安装 mobile 独立依赖，运行手机类型检查、Jest 与双端脚本测试。
日常 CI 还构建手机 prod/release HAP；下文「不组装 HAP」仅指桌面 HAP。tag 的 package-ohos 同时构建两端并合成 .app；
unsigned 模式也输出双端未签名 .app，不再只输出单 HAP。版本同步同时覆盖 mobile 的包信息与 AppScope。

所有目标的更新根地址共用 MONKEYAI_UPDATE_BASE_URL，Secret 优先于同名 Variable；Win7 追加 /win7/x64/，现代 Windows 追加 /win/x64/。
runtime 使用同一公开根下的 /runtime/。发行使用一对密钥：MONKEYAI_RUNTIME_SIGNING_KEY 放 Secrets，MONKEYAI_RUNTIME_PUBLIC_KEY 放 Variables。签名私钥与上传凭据仅用于 runtime 的对应步骤；两版 Desktop 与独立 runtime 只内嵌公开的发行公钥；runtime 同时内嵌更新下载根。独立工作流配置专用上传根时才验证公开下载并更新 runtime/linux/x64/latest.json；沿用共享 WebDAV 时只暂存快照，配置见 BUILDING.md。Desktop 正式预检要求下载根与公钥，未签名模式也不豁免；鸿蒙在安装依赖前检查；组包入口使用同一环境重建共享桌面壳，编译子进程不接收鸿蒙签名凭据。
默认 macOS 发行要求正式签名，Windows 要求签名平台；未签名模式只豁免签名公证，不豁免版本与来源门禁。
签名凭据缺失只降级不失败，因此正式发版前要确认 job 日志里没有降级 warning。
签名与公证值仅交给签名模式的预检和打包步骤；打包脚本再只把它们交给 electron-builder 子进程。Windows 签名验证步骤只在签名模式运行。

鸿蒙是独立的 `ohos` job，不并进 desktop 的 build matrix：容器镜像是 `ohos-hap-builder`（内含 DevEco command-line-tools 与官方 Electron OHOS 运行时），打包工具是 hvigor 而不是 electron-builder，产物是 HAP 与 AGC 用的 .app。镜像名编码 DevEco 与 Electron 的版本，因为 `compatibleSdkVersion`、签名 `compatibleVersion` 与运行时三者必须配套。签名凭据缺 `OHOS_CERT_BASE64`/`OHOS_PROFILE_BASE64`/`OHOS_KEY_PWD`/`OHOS_STORE_PWD` 任一项即降级为 `--unsigned`，只出未签名 HAP。版本不在这里设：`package-ohos.mjs` 从 `apps/desktop/package.json` 的 version 推导 `versionName` 与 `versionCode`，发版时同一个值已由 `pnpm release:prepare` 写进 `harmony/AppScope/app.json5`，以及 `harmony/oh-package.json5` 和 `harmony/electron/oh-package.json5` 的 `version`。打包时再写一次 ohpm 清单，与发版脚本共用 `writeHarmonyOhpmVersions`。
ci 的 ohos job 与 desktop 的 tag 发行复用同一个镜像 `chaitin-registry.cn-hangzhou.cr.aliyuncs.com/monkeyai/ohos-hap-builder:latest`，直接写死在两个 workflow 里，不从 Variable/Secret 读：镜像里的 DevEco、SDK 兼容级别、Electron 运行时与签名 compatibleVersion 必须配套，升级时改两处并重建镜像。两个 ohos job 的 `container` 都不带 credentials，镜像在阿里云私有仓库，凭据由 runner 上的 `docker login` 提供；runner 需预先登录该仓库，否则 job 在 Set up job 阶段拉取镜像失败。runner 对 job 级容器无条件执行 `docker pull`（本地已有镜像只省下载，不省 pull），所以本地预放镜像不能替代登录。两个 ohos job 的容器不写 `--user`，运行身份由镜像决定：`ohos-hap-builder` 用 `USER ${RUNNER_UID}:${RUNNER_GID}`（默认 1001:1001）以数字指定，与 runner 和 monkeyai-ci 镜像一致；不用 `USER <用户名>`，因为基础镜像里若已有同号用户，`usermod -l` 只改名字、uid 不变，登录名解析会落到别的 uid 上。uid 没有对应的 passwd 条目时镜像会建一个 ci，sudo 规则按 `#<uid>` 写。镜像构建参数 RUNNER_UID/RUNNER_GID 可覆盖，但必须与 runner 用户相同，否则会在共享 workspace 里写出别的属主，同一台 runner 上后续 job 连 checkout 的 git clean 都做不了；`ohos-env.mjs` 会比对当前 uid 与 workspace 属主并直接失败。镜像不在 Dockerfile 里 chmod `/opt/harmonyos`：华为归档是 root:root、目录 0700、文件 0600，非 root 读到的是「文件不存在」（existsSync 返回 false）；但 chmod 会触发 overlayfs copy-up，把 13 GB 文件再存一层、镜像体积翻倍。权限改由 `.github/ci-image/pack-hap-builder-vendor.sh` 在重打 vendor 归档时用 `tar --owner/--group/--mode` 写死（目录与已有执行位保留执行位，其余一律 o+r），Dockerfile 只做校验：归档还不是 a+rX 就直接失败。`ohos-env.mjs` 区分「缺少」与「没有访问权限」。两个 ohos job 在 checkout 后仍执行 `git config --global --add safe.directory "$GITHUB_WORKSPACE"` 兜底。只在 PR 与 main 上做环境预检和原生组件编译，不组装 HAP：`scripts/ohos-env.mjs` 核对 SDK 的 clang、node_api.h、hap-sign-tool、Electron OHOS 运行时关键文件、SDK API 与 `compatibleSdkVersion`/签名 `compatibleVersion`、Go 固定版本、两条 Rust 工具链及其 OHOS target、hvigor 与 ohpm；随后编译 Go 内核、office 预览服务、四个 N-API 模块并解出 ripgrep、拉取 sharp wasm；`--artifacts` 再核对产物均为 aarch64，且 `.node` 不含 `R_AARCH64_TLSDESC`。类型、lint 与打包脚本测试已由 quality 覆盖，HAP 组装留给发版 job，避免每个 PR 重复整套打包。该 job 不挂载 `/ci-cache`：鸿蒙编译只跑一次，容器内的临时缓存够用，也避免与 monkeyai-ci 共用目录时两边 store 布局互相干扰。
ci.yml 顶层 env 给所有 job 设 GOPROXY=https://goproxy.cn,direct、GOSUMDB=sum.golang.google.cn、PNPM_CONFIG_REGISTRY 与 NPM_CONFIG_REGISTRY（都指向 https://repo.huaweicloud.com/repository/npm/）：国内 runner 到官方源不稳（proxy.golang.org 超时、registry.npmjs.org 断流）。两者都保持校验开启——goproxy.cn 代理 sumdb，华为云镜像同步上游 tarball 的 integrity，关掉只会掩盖投毒；pnpm 的 minimumReleaseAge 依赖 packument 的 time 字段，镜像同步延迟可能让解析结果与本地不同，出现 EINTEGRITY 时先怀疑这里。pnpm 11 起不再读 npm_config_ 前缀，只认 pnpm_config_/PNPM_CONFIG_，所以 pnpm 的镜像必须用 PNPM_CONFIG_REGISTRY；NPM_CONFIG_REGISTRY 留给 npm CLI（ohos-sharp-wasm 的 npm pack）。cargo 没有等价环境变量（[source] 表不支持 env），只有 ohos 镜像内置了 config.toml，其余 job 走官方源。
Go 按 apps/runtime/go.mod 的 toolchain 行安装，Rust 按 rust-toolchain.toml 安装；发行任务关闭 pnpm 与 Go 缓存。
契约、设计和真实引擎在 race 构建上各执行一次；桌面测试仍使用普通 runtime。
Linux 在 Node 安装后执行终端 race、Chromium 界面及校准链路压力测试。现代 Windows 验证 ConPTY 界面与强制 WinPTY；win7 job 验证强制 WinPTY 和 Electron 22 界面。真实 Web 服务经 WS/yamux 驱动原生 PTY；这些 CI 定义仍须运行，不能代替 Win7 目标机验收。
当前 `[self-hosted, windows, x64]` runner 是低于 Windows 10 1809 / Server 2019 的现代 Windows，kernel32 没有 CreatePseudoConsole。`pnpm test:runtime-go` 的 `go test ./...` 不带构建标签、必然选择 ConPTY，因此 `internal/terminal/pty` 的两个后端用例和 `internal/remote` 的两个终端能力用例会失败并报 `terminal_unavailable`；这是 runner 能力缺口，不是行为回归（同套件在 macOS 通过）。在同一 runner 上，owner 探针还会把子进程的 `--- FAIL:` 行当 JSON 解析，报 `invalid character '-'`，同样源于后端不可用。关闭条件是换到 1809+/Server 2019+ 的 Windows runner，不放宽断言、不给 ConPTY 用例加跳过条件。
浏览器扩展与 Native Host 构建一次，烟测复用产物。
quality 无需引擎子模块；test:package 只运行独立测试。
integration 与 Win7 tag 的 test:win7-source 核对真实子模块的 PowerShell overlay 和 ripgrep 导入。
quality 构建 Web 后执行 check:win7-css 并保存 JSON 报告；报告与归档均不阻断现有门禁。
quality 的 lint 单独设置 4096 MiB 的 Node 老生代堆上限。
测试并发按「每 job 4 路」封顶：runner 是 32 核、同一台机器最多并行 5 个 job，所以各 job 的测试套件统一加 `--test-concurrency=4`（Go 用 `-p 4`），最坏情况占 20 个核，其余留给编译、lint 与原生构建。不封顶时 `node --test` 与 `go test` 都按 availableParallelism（32）起进程，5 个 job 叠加到 160 路会让单个 200ms 的用例撞上 Jest 默认 5s 超时——真机表现为 `conversation-drawer` 这类纯 JS 用例随机超时。mobile 的 Jest 固定 `--runInBand`（1 路）。
check 使用 always 条件，任何依赖失败或跳过都不能通过。
浏览器烟测失败时才上传截图，保留 7 天；诊断归档失败不改变测试结果。
tag 安装包上传仍为必过步骤：scripts/artifact-webdav.mjs 只在上传步骤接收 ARTIFACTS_WEBDAV（Secret 优先，兼容同名 Variable），配置后将更新目录内容与校验清单上传到 `<WebDAV 根 URL>/release/<tag>/<平台>/<架构>/`（main 为 `builds/main/<包版本>/...`），自动 MKCOL 并流式 PUT，URL 内凭据转为 Basic Auth 且日志不回显。脚本输出 configured；只有未配置时才执行 actions/upload-artifact，上传失败直接阻断，不切换后端。无需额外上传 CLI。
ARTIFACTS_WEBDAV_INSECURE 从同名 Secret 优先读取，兼容 Variable，只注入上传步骤；未配置时默认 `1`，即跳过 WebDAV HTTPS 证书校验（内网 WebDAV 常用自签证书）。要重新校验，把它显式设成 `0` 或其他非 1 的值。该开关不注入构建步骤，也不修改全局 TLS 设置。
ci 的 Linux 任务（check、quality、integration、ohos）和 desktop 的 linux-x64 只跑带 linux/x64 标签的 self-hosted runner，不回退 ubuntu-latest。
上述 Linux 任务使用 chaitin-registry.cn-hangzhou.cr.aliyuncs.com/monkeyai/ubuntu-ci-runner:latest 的 job 容器，凭据由 runner 上的 `docker login` 提供，container 不带 credentials——用 GITHUB_TOKEN 登录阿里云 registry 会直接失败；ohos 改用 ohos-hap-builder 镜像，ci-image 构建任务仍在宿主机执行。
ubuntu-ci-runner 镜像内置 Go（golang:1.27）与 Node（node:24），quality、integration 与 desktop 的 linux-x64 因此不再跑 setup-node/setup-go——国内到 github.com/actions/go-versions 与 nodejs.org 经常断流，曾让 job 在第一步就失败。编译用的 Go 版本仍由 apps/runtime/go.mod 的 toolchain 行经 GOTOOLCHAIN 固定，由 goproxy.cn 下载到持久化的 GOMODCACHE。integration 在 Go 测试前读取同一锁定版本并写入 GITHUB_ENV，让后续测试、两项模块扫描、引擎扫描与构建共用该工具链，不使用镜像里较新的默认 Go。Windows 与 ohos 的 job 不在该镜像里，仍由各自的 setup 动作或镜像提供。
Linux job 容器使用 --init 回收孤儿进程，避免进程退出测试被僵尸 PID 阻塞。
日常 Windows CI 与 Windows x64 发行使用 [self-hosted, windows, x64]；macOS 双架构发行均使用 [self-hosted, macOS, ARM64]，没有 Windows ARM 构建任务。
mac-x64 在固定 Rust 工具链（当前 1.89.0）安装 x86_64-apple-darwin target；构建保持 ARM64 Node，打包后下载同版本 x64 Electron 到 RUNNER_TEMP 并切换 x64 Node，两项原有 smoke 均经 Rosetta 执行。runner 必须预装 Rosetta，Node/Electron 架构探测失败直接阻断；不依赖保留的 ARM64 binaries，不修改共享 Electron 安装目录。
发行构建不再使用代理：matrix 里没有 proxy 字段，job 级也不注入 HTTP_PROXY/HTTPS_PROXY/ALL_PROXY/NO_PROXY 与 ELECTRON_GET_USE_PROXY，六个目标都直连（包括两个 macOS 目标）。若将来恢复代理，注意只有 HTTP CONNECT 能走通：builder-util 用 https-proxy-agent、@electron/get 用 undici EnvHttpProxyAgent（旧版经 global-agent），都不认 socks5，且 @electron/get 默认完全不读代理变量，需要 ELECTRON_GET_USE_PROXY；builder-util 不读 NO_PROXY，@electron/get 会读。
日常 Linux CI 将宿主机 /opt/monkeyai-ci-cache 挂载为 /ci-cache，持久化 pnpm store、Go 模块与编译缓存、Cargo 下载与工具缓存；初始化目录为当前容器用户所有，关闭 Linux pnpm/Go 的 Actions 远程缓存。
Windows 任务不使用 Actions 缓存（pnpm 的 post 步骤每次要打包上传几十 MB，自托管 runner 上不划算），pnpm 也由 pnpm/action-setup 每次现装、没有可依赖的全局配置，因此 store 位置统一用环境变量 `PNPM_CONFIG_STORE_DIR` 指定——pnpm 11 读 `PNPM_CONFIG_*`/`pnpm_config_*`，已不再读 `npm_config_*`。路径取 `${{ github.workspace }}/../.pnpm-store`：`%LOCALAPPDATA%` 下的默认 store 在这台 runner 上不跨 job 保留（实测连续两次 reused 0 / downloaded 1088），而 workspace 所在盘是持久的（上一轮 node_modules 还在），且 checkout 的 `git clean` 只清仓库目录，放在仓库外才不会被删。ci 的 windows 与 win7 指向同一份 store，同一台 runner 上的 job 因此可以互相复用；desktop 只有 `matrix.platform == 'win'` 的目标设这个变量，macOS 与 linux 保留各自的平台默认值（macOS `~/Library/pnpm/store`、Linux `~/.local/share/pnpm/store`），空串会被 pnpm 当作未设置。
self-hosted runner 需支持免密 sudo（setup-chrome 装依赖），desktop 的 Linux 冒烟还需 xvfb-run。macOS runner 要由运维一次性建好 `/Users/runner/hostedtoolcache` 并 chown 给 runner 用户：setup-ruby 的预编译 Ruby 把这个路径写死在二进制里，不认 `RUNNER_TOOL_CACHE`，CI 只检查可写、不跑 sudo。
desktop 的 Linux job 容器禁止 Chromium 创建 namespace，设置 chrome-sandbox 的 owner/setuid 无法解决；仅资源与 payload smoke 命令显式设置 MONKEYAI_TEST_NO_SANDBOX=1，不传给打包步骤，macOS/Windows 保持默认参数，产品与发行 sandbox 保持启用。不为测试增加 SYS_ADMIN 或 privileged 容器权限。

Win7 tag 不参与缺凭据时的自动 unsigned 降级，保持严格签名；共用更新根地址，WebDAV 与 artifact 仍按独立宿主和 win7/x64 目录收集。
Win7 日常任务与 tag 矩阵均在 Windows x64 runner 激活 MSVC，安装固定 nightly/rust-src 与 Rust 1.77.2；原生编译 Office/ripgrep 后组装并校验独立目录。日常产物不签名且不发布；tag 使用独立更新目录，发布者复用现代 Windows 配置。两者都不能记成真实 Win7 验收。
Win7 工具链准备统一由 package 入口调用；Mac 直接交叉编译，不再默认上传跨机中转产物。
Win7 package 最终校验包含实包启动：将资源复制到临时目录，用独立 Electron 22 加载同一 app.asar，拒绝包外模块并验证登录页和 preload IPC。启动失败阻断校验和及更新目录生成；日常和 tag 构建共用此门禁，不允许跳过。win7-startup-verification.json 随现有验证报告归档；构建机通过不等于 Win7 实机验收。
日常 win7 job 设置 TAR_OPTIONS=--force-local，只解决 `-f` 的盘符误判；`-C` 仍会把 `C:\...` 当成远程归档（实测 tar 1.35 即使带该变量也报 Cannot open），所以解包统一走 `scripts/tar-extract.mjs`：归档复制进目标目录后用 cwd 加相对名调用，tar 参数里不出现盘符；ripgrep 源码里的 `HomebrewFormula -> pkg/brew` 用 `exclude` 跳过，Windows runner 默认没有创建符号链接的权限。
Win7 单测、兼容层、平台、启动、运行时 IPC、颜色和布局分别执行；任何命令失败都会阻断任务。IPC 使用真实工作台和 frame，验证端点、设备、广播及崩溃重载。设备存储烟测用 Electron 22 跨进程验证旧目录迁移和未确认记录保留。颜色和布局使用同一次检出的两版 Web 产物。
Win7 job 还在现代 Windows 执行验收夹具（报告 win7=false）；tag 附上独立验收工具包。不得借发行主程序的 Node 模式执行探针。
工具包使用补丁 SDK 编译 PTY、VT 与生命周期测试；完整模式另验证包内 runtime 的终端，旧 Node 终端单独记录。
现代发行在组包后执行 terminal-package；读取实际包内二进制，验证中文文件、尺寸、中断、续接和结束。mac-x64 在切换 x64 Node 后执行。Win7 agent 另进入 Windows 信任链检查。
quality 保留现代 CSS 的不阻断报告，另严格校验 dist-win7。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
