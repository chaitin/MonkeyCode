# 打包环境变量

> 本文只讲「跑打包要配哪些变量」。各平台的完整出包流程见
> [BUILDING.md](BUILDING.md)（桌面端）与 [OHOS-HAP-PACKAGING.md](OHOS-HAP-PACKAGING.md)（鸿蒙），
> 手机端结构见 [MOBILE.md](MOBILE.md)。

两份来源，含义相同：

- **本地**：`export` 到当前 shell，或用 `*.env` 自行加载。
- **CI**：写在 GitHub 的 **Settings → Secrets and variables → Actions**。
  Secret 与同名 Variable 并存时 **Secret 优先**，回退写法统一为
  `${{ secrets.X || vars.X }}`。

## 一、什么时候读签名材料

`build.yml`（PR / main / `v*` tag）与 `desktop.yml`（`v*` tag）都遵守同一条规则：
**只有 tag 构建把签名凭据交给打包脚本**。PR 与 main 拿到的是空串，等同未配置。

| 触发 | 桌面端 | Android | iOS | 鸿蒙 |
| --- | --- | --- | --- | --- |
| PR / push main | 未签名 | CI 临时调试签名（`-ci`） | 未签名 archive | unsigned |
| `v*` tag，凭据齐全 | 签名 + 公证 | 正式签名 | 签名 IPA | 签名 HAP + `.app` |
| `v*` tag，凭据缺失 | 降级未签名 + warning | 退回调试签名 + warning | 未签名 archive + warning | unsigned + warning |

降级**不阻断出包**。发布前必须确认日志里没有降级 warning，产物名带 `-unsigned`
或 `-ci` 的一律不能对外分发。判定实现是 `scripts/signing-mode.mjs`。

## 二、通用

| 变量 | 用途 | 缺省 |
| --- | --- | --- |
| `APP_BUILD_MODE` | 应用模式 `dev` / `prod`；prod 隐藏开发入口 | `prod`（打包脚本注入） |
| `APP_VERSION` | 注入 JS 的版本号；实际取自 `apps/desktop/package.json` | — |
| `OHOS_BUNDLE_NAME` | 覆盖鸿蒙包名，默认 `com.chaitin.monkeyai` | 仓库值 |
| `CI` | `true` 时允许 pnpm 在无 TTY 环境下重建 `mobile/node_modules` | 未设置 |
| `GOPROXY` / `GOSUMDB` | Go 模块代理；国内 runner 必设 | 官方源 |
| `PNPM_CONFIG_REGISTRY` / `NPM_CONFIG_REGISTRY` | npm 镜像。pnpm 11 起只认 `PNPM_CONFIG_*`，`NPM_CONFIG_*` 留给 npm CLI | 官方源 |
| `electron_config_cache` | `electron` 包 postinstall 的下载缓存；`install.js` 读的就是这个全小写名字 | `~/.cache/electron` |
| `ELECTRON_BUILDER_CACHE` | electron-builder 下载 electron 与辅助二进制的缓存；必须是绝对路径，否则被忽略 | 平台默认缓存目录 |
| `ELECTRON_MIRROR` | electron 二进制镜像根地址；国内 runner 用 `https://mirrors.huaweicloud.com/electron/` | 官方 GitHub release |
| `ELECTRON_BUILDER_BINARIES_MIRROR` | electron-builder 辅助二进制（nsis、nsis-resources、winCodeSign 等）的镜像根地址；国内 runner 用 `https://mirrors.huaweicloud.com/electron-builder-binaries/` | 官方 GitHub release |

## 三、桌面端

本地入口：`pnpm package:win` / `pnpm package:mac` / `pnpm package:linux` /
`pnpm package:win7`；完整发行编排是 `node scripts/package.mjs`。
electron-builder 负责签名，打包脚本只把凭据透传给子进程。

CI 里 `build.yml` 的桌面端 job 也跑现代五目标（`mac-arm64`、`mac-x64`、
`win-x64`、`linux-x64`、`linux-arm64`）加 `win7-x64`，但只构建、不跑测试；macOS 的
`mac-arm64` / `mac-x64` 拆成两个 job，用 `needs` 严格串行、arm64 先出包。两个 linux
目标共用同一批 x64 runner，arm64 包靠交叉编译产出。linux 目标跑在容器里、
家目录不跨 job 保留，所以那一步把 `electron_config_cache` 与 `ELECTRON_BUILDER_CACHE`
都指到 `$(dirname $GITHUB_WORKSPACE)/.electron-cache/`（和 `PNPM_CONFIG_STORE_DIR`
同一块持久盘）：第一次仍要下载，之后每个 job 复用。非 tag 时传
`--unsigned --no-update`：产物名带 `-unsigned`，更新地址是 `electron-builder.yml`
里的占位值，只能试装；tag 才注入 `MONKEYAI_UPDATE_BASE_URL` 并走 `package-ci.mjs`
的发行门禁与公证。Win7 没有降级路径：tag 上缺 `WIN_SIGN_SERVER` / `WIN_SIGN_TOKEN`
直接失败，不会静默产出未签名发行包。`desktop.yml` 的同名 job 已用 `if: false`
临时停用，别再指望它构建。

### 3.1 Windows 签名

走公司签名平台的 HTTP 接口（`scripts/win-sign.mjs`），不持有证书文件。

| 变量 | 必需 | 说明 |
| --- | --- | --- |
| `WIN_SIGN_SERVER` | ✅ | 平台地址，带协议，如 `https://sign.example.com` |
| `WIN_SIGN_TOKEN` | ✅ | 平台令牌，原样进 `Authorization` 头 |
| `WIN_SIGN_CA` |  | 平台 TLS 证书的 CA 文件路径 |
| `WIN_SIGN_INSECURE` |  | `1` 时跳过平台 TLS 校验；默认校验 |
| `WIN_SIGN_DESC` |  | 接口 `desc` 字段，默认「产品 版本 文件名」 |
| `WIN_SIGN_BLOB` |  | 接口 `blob` 字段，默认 `false` |
| `WIN_SIGN_ALLOW_UNTIMESTAMPED` |  | `1` 时允许无时间戳签名，仅限确认后果后临时放行 |

`win.signtoolOptions.publisherName` 必须等于证书主题 CN；配了更新根地址的发行包
缺平台配置会在编译前直接失败。

### 3.2 macOS 签名与公证

CI 里 Secret 名与本地环境变量名不同，工作流做一次映射：

| CI Secret | 本机变量 | 说明 |
| --- | --- | --- |
| `MAC_CSC_LINK` | `CSC_LINK` | 含私钥的 Developer ID Application `.p12` 的 Base64 |
| `MAC_CSC_KEY_PASSWORD` | `CSC_KEY_PASSWORD` | 导出 `.p12` 时设置的密码 |
| `APPLE_API_KEY_P8` | `APPLE_API_KEY`（文件路径） | App Store Connect API 私钥 `.p8` 原文 |
| `APPLE_API_KEY_ID` | `APPLE_API_KEY_ID` | 10 位 Key ID |
| `APPLE_API_ISSUER` | `APPLE_API_ISSUER` | 团队密钥的 Issuer ID（UUID，不是 Team ID） |
| `APPLE_ID` | `APPLE_ID` | 未用 API Key 时的账号邮箱 |
| `APPLE_APP_SPECIFIC_PASSWORD` | `APPLE_APP_SPECIFIC_PASSWORD` | 应用专用密码 |
| `APPLE_TEAM_ID` | `APPLE_TEAM_ID` | 开发者 Team ID |

优先级：完整 API Key > 邮箱方式。只配证书 = 签名但不公证。
`scripts/notarization.mjs` 会校验 `APPLE_API_KEY_P8` 的格式（必须含
`BEGIN/END PRIVATE KEY`），写成受限临时文件后再把路径交给 electron-builder 的
`APPLE_API_KEY`，结束后清理；所以只填 `_P8` 这一项内容即可。

### 3.3 Linux

无签名配置。AppImage / deb 的打包参数由 `scripts/package.mjs` 决定。

## 四、手机端

`mobile/` 有独立 `packageManager`（pnpm 10.32.1）和锁文件，必须先
`npx --yes pnpm@10.32.1 --dir mobile install --frozen-lockfile`。

### 4.1 Android

`mobile/android/app/build.gradle` 的 `release` 仍指向 debug 配置，正式签名由
AGP 的注入式参数覆盖，CI 通过 `-Pandroid.injected.signing.*` 传入。

| 变量（CI Secret） | 说明 |
| --- | --- |
| `ANDROID_KEYSTORE_BASE64` | release keystore（`.jks` / `.keystore`）的 Base64 |
| `ANDROID_KEYSTORE_PASSWORD` | store 密码 |
| `ANDROID_KEY_ALIAS` | key alias |
| `ANDROID_KEY_PASSWORD` | key 密码 |

四项齐全时 tag 构建出正式签名 APK（`MonkeyAI-<版本>-android-arm64.apk`）；
缺任一项退回 CI 临时调试签名（`-ci.apk`，不能分发）。
`ANDROID_CI_KEYSTORE` 是工作流内部生成的临时文件名，不需要配置。

Gradle 发行包在 `mobile/android/gradle/wrapper/gradle-wrapper.properties` 里走
华为云镜像（`mirrors.huaweicloud.com/gradle`），并用 `distributionSha256Sum` 写死
官方 sha256：自托管 runner 直连 `services.gradle.org` 时多次下到截断的 zip，报
`zip END header not found` 和 checksum 不符。换镜像后 Gradle 不再自动校验，这一行
是唯一的内容保障。CI 的「预热 Gradle 发行包」步骤只对下载失败清缓存重试（3 次），
构建失败不重试。

### 4.2 iOS

构建入口是 `xcodebuild archive`，签名方式为手动签名 + Profile UUID。

| 变量（CI Secret） | 说明 |
| --- | --- |
| `IOS_CERT_P12_BASE64` | 证书 `.p12` 的 Base64 |
| `IOS_CERT_PASSWORD` | `.p12` 密码 |
| `IOS_PROVISIONING_PROFILE_BASE64` | `.mobileprovision` 的 Base64 |
| `IOS_EXPORT_METHOD`（Variable） | 导出方式，默认 `ad-hoc`，可选 `development` / `app-store-connect` |

工作流把 Profile 的 UUID 作为 `PROVISIONING_PROFILE_SPECIFIER`，因此不依赖
runner 上登录 Xcode 账号。Team ID 默认取 `mobile/ios/MonkeyAI.xcodeproj` 里的
`DEVELOPMENT_TEAM`（当前 `8Z56KX83T3`），可由 job 级 `IOS_TEAM_ID` 覆盖。

`ad-hoc` / `development` 要求目标设备 UDID 在 Profile 白名单里；
`app-store-connect` 只能上架，装不到设备。

### 4.3 鸿蒙（手机 HAP 与桌面 HAP）

同一套凭据覆盖两个 HAP，入口是 `scripts/package-ohos.mjs`
（或 `pnpm build:ohos:desktop` / `pnpm build:ohos:mobile` 单独出）。

| 变量（CI Secret） | 本机替代 | 说明 |
| --- | --- | --- |
| `OHOS_CERT_BASE64` | `OHOS_CERT_PATH` | 证书 `.cer` |
| `OHOS_PROFILE_BASE64` | `OHOS_PROFILE_PATH` | Provisioning Profile `.p7b` |
| `OHOS_KEYSTORE_BASE64` | `OHOS_KEYSTORE_PATH` | 密钥库 `monkeyai.p12` |
| `OHOS_KEY_PWD` | 同左 | 私钥密码 |
| `OHOS_STORE_PWD` | 同左 | 密钥库密码 |
| `OHOS_KEY_ALIAS` | 同左 | key alias，默认 `monkeyai` |

路径优先于 Base64；密码只走环境变量，不接受命令行参数。

本机打包还可以用文件布局，不必转 Base64：

```
signature/
├── monkeyai.p12
├── debug/    *.cer  *.p7b
└── release/  *.cer  *.p7b
```

此时 `node scripts/sign-ohos.mjs --mode debug|release|targeted` 直接按目录选材料。

**Profile 类型决定能不能装机**：

| Profile | 装设备 | 上架 AGC |
| --- | --- | --- |
| `release` + `app_gallery` | ❌ 9568322 | ✅ |
| `debug` | ✅（UDID 在白名单） | ❌ |
| `targeted` / internal testing | ✅（白名单设备） | ✅ |

鸿蒙还额外需要构建期工具链变量（不进签名）：

| 变量 | 作用 |
| --- | --- |
| `DEVECO_HOME` | DevEco command-line-tools 根目录；hvigorw、ohpm、两个 jar 都从这里取 |
| `DEVECO_SDK_HOME` | 一般等于 `$DEVECO_HOME/sdk` |
| `HARMONY_RUNTIME_DIR` | 含 `libs/` 与 `web_engine/` 的 Electron OHOS 运行时目录，stage 阶段铺进工程 |

`OHOS_PROFILE_IS_RELEASE=1` 只用于消掉「发布 Profile 才能上架」的提示，不参与判定。

## 五、上传与更新

| 变量（Secret / Variable） | 作用 |
| --- | --- |
| `ARTIFACTS_WEBDAV` | WebDAV 根地址；为空则回退 `actions/upload-artifact` |
| `ARTIFACTS_WEBDAV_INSECURE` | `1` 时跳过 WebDAV 的 TLS 校验；工作流默认注入 `1`（内网自签），本地未设置时按严格校验 |
| `ARTIFACTS_WEBDAV_PREFIX` | 目录前缀，工作流自动生成：tag 发行固定 `release/`，否则 `builds/main/`；同一目标只留最新一份，重跑覆盖 |
| `ARTIFACTS_WEBDAV_VERSION_DIR` | 版本目录名，默认取包版本（如 `26.1110.1`）；tag 发行传 tag 名（如 `v26.1110.1`），最终路径 `release/<tag>/<平台>/<架构>/` |
| `MONKEYAI_UPDATE_BASE_URL` | 更新根地址，写进应用与更新索引 |
| `MONKEYAI_RUNTIME_PUBLIC_KEY` | Ed25519 公钥，随包内嵌，用于验证 runtime 发行包 |
| `MONKEYAI_RUNTIME_SIGNING_KEY` | 对应私钥，仅 runtime 发行任务使用 |
| `MONKEYAI_RUNTIME_UPLOAD_URL` | runtime 单文件发行的上传地址 |

公钥必须是 `-----BEGIN PUBLIC KEY-----` 开头；误传私钥会直接拒绝。
上传凭据只注入上传步骤，不进入编译子进程。

## 六、本地 vs CI 对照

| 场景 | 需要配 |
| --- | --- |
| 只跑单测 / typecheck | 无需任何签名变量 |
| 本地出桌面安装包（不签名） | 无；产物请用 `--no-update` 或 `--dir` 试装 |
| 本地出 Windows 签名包 | `WIN_SIGN_SERVER` + `WIN_SIGN_TOKEN`，并保证 runner/本机能访问平台 |
| 本地出 macOS 签名 + 公证 | `CSC_LINK`、`CSC_KEY_PASSWORD` + 任一组公证凭据 |
| 本地出鸿蒙 HAP | `DEVECO_HOME`、`HARMONY_RUNTIME_DIR`；签名再加 `signature/` 或五个 `OHOS_*` |
| 本地出手机 APK（正式签名） | `ANDROID_KEYSTORE_*` 四项，或直接给 gradle 传 `--injected.signing.*` |
| 本地出 iOS IPA | `IOS_*` 三项 + Profile 白名单含目标设备 |
| CI tag 发行 | 全部签名 Secret + `MONKEYAI_UPDATE_BASE_URL` + `MONKEYAI_RUNTIME_PUBLIC_KEY` |

## 七、排错

| 现象 | 原因 |
| --- | --- |
| 日志出现 `::warning::…未配置…` | 凭据不全，该端降级为未签名；产物不可分发 |
| 装包报 `9568322` | 用了 release / app_gallery Profile，装机请换 debug 或 targeted |
| 装包报 `9568449 check bin file failed` | 桌面 HAP 声明了 `executableBinaryPaths`，该能力只在 PC/2in1 生效；平板/手机装不了 |
| 鸿蒙报 `未设置 HARMONY_RUNTIME_DIR` | 缺运行时目录，stage 阶段铺不进去 |
| 鸿蒙报 `未设置 DEVECO_HOME` | 连 `--unsigned` 也需要它来组 `.app` |
| 签名阶段报 `AAB`/`hvigorw` 找不到 | `PATH` 没带上 `$DEVECO_HOME/hvigor/bin` 与 `$DEVECO_HOME/ohpm/bin` |
| iOS 报 `No signing certificate` | `.p12` 未导入或密码错；确认 `IOS_CERT_PASSWORD` |
| iOS 导出失败 `does not include provisioning profile` | Profile 的 bundle id 或 UDID 与目标不匹配 |
| `pnpm install` 在容器里被拒 | 无 TTY，需 `CI=true` |
| Android 正式签名没生效 | 四项 Secret 有缺项，日志会打 warning 并退回调试签名 |
