# 百智办公 / MonkeyAI 手机端

React Native 0.84.1 + RNOH 0.84.4，覆盖 Android、iOS 和 HarmonyOS。
手机端只做远程控制：OAuth 登录、连接执行设备、创建任务、对话、审批与工作区查看；不内置 Go runtime 或 Electron。

## 安装与验证

同仓 PR 和 main 推送会由 `.github/workflows/build.yml` 自动构建 Android ARM64 APK 与鸿蒙双端未签名包，上传 WebDAV 的 `builds/pr-<number>|main/<run_id>-<attempt>/` 目录。Android 使用每次新建的临时调试签名，不保证能覆盖已有安装；鸿蒙需另行签名。runner 与 WebDAV 配置见 [构建文档](../docs/BUILDING.md#prmain-自动测试包)。

从仓库根目录运行。手机端独立管理依赖和锁文件，不加入根 pnpm workspace：

```sh
corepack pnpm@10.32.1 --dir mobile install --frozen-lockfile
corepack pnpm@10.32.1 --dir mobile typecheck
corepack pnpm@10.32.1 --dir mobile test --runInBand --forceExit
corepack pnpm@10.32.1 --dir mobile lint
```

不要给 install 加 `--ignore-workspace`：`mobile/pnpm-workspace.yaml` 包含必须应用的 screens 补丁。
不需要复制旧仓库的 node_modules、缓存、生成物、签名目录或个人配置。

## 目录与共享类型

`src/api/` 处理控制面，`src/acp/` 处理传输，`src/session/` 处理会话，
`src/store/` 保存客户端状态，`src/screens/`、`src/components/`、`src/ui/` 是 RN 界面。
`android/`、`ios/`、`harmony/` 是三端原生工程。

通过 `link:../packages/protocol` 直接使用上游协议包。`src/types.ts` 已复用
`SessionStatus`、`DeviceFileRef`；UI 归一类型仍留本地。纯类型用 `import type`，
不要把桌面 IPC 类型或整个协议包运行时导出直接加载进手机 bundle。
文件引用的 path 按上游契约是工作区相对路径，不能当作手机本地文件路径。

## 鸿蒙构建

需要 API 26 SDK、hvigorw、ohpm、Java 和 `DEVECO_HOME`（command-line-tools 根目录）。
两端 minAPI 20 / targetAPI 26；手机 HAP 是 `entry`，仅支持 `phone`；桌面 HAP 是
`electron`，支持 `2in1` 和 `tablet`。中文显示「百智办公」，英文显示「MonkeyAI」。

```sh
# 手机未签名 HAP：prod 界面 + release Hermes bundle + release 原生包
pnpm build:ohos:mobile
# harmony/entry/build/... 路径位于 mobile/ 下
# mobile/harmony/entry/build/default/outputs/default/entry-default-unsigned.hap

# 桌面构建需先准备 Web、引擎、runtime、Office 和 Electron OHOS 等资产
pnpm build:ohos:desktop

# 对已构建的两个 HAP 官方合包，再签内层与外层
pnpm sign:ohos --mode release

# 定向发布 Profile（文件名包含 targeted），共享 release 证书和密钥库
pnpm sign:ohos --mode targeted

# CI 完整双端构建 + 签名；正式发行默认有 tag / 工作区门禁
pnpm package:ohos
# 本地验证，不签名：仍输出双端 .app，但不可安装/上架
pnpm package:ohos --skip-gate --unsigned
```

签名密码只通过 `OHOS_KEY_PWD` / `OHOS_STORE_PWD` 注入，不写入仓库。
本地材料由上游 `sign-ohos.mjs` 从 `signature/` 约定位置解析；CI 沿用已有签名环境变量。
双端产物位于 `apps/desktop/dist/updates/ohos/arm64/`。
默认自动查找两端的未签名 HAP，找到的全部带上；只有一端时也输出对应的 .app。
`--bundle` 作为兼容别名保留，不必显式传。自动合包不接受 `--install`；装机时显式用 `--hap` 指定设备对应 HAP。

版本唯一来源是 `apps/desktop/package.json`，沿用 `YY.MDD.N` 和上游 `versionCodeOf`。
统一执行 `pnpm version:date` 或 `pnpm release:prepare`：同时更新 mobile/package.json、鸿蒙 AppScope、
Android versionName/versionCode 与 iOS 全部配置的 MARKETING_VERSION/CURRENT_PROJECT_VERSION。
构建时同一次注入 JS 与三端清单；不要使用旧仓库的百万位版本编码。
`prod/dev` 是功能开关，与 Metro/原生的 `release/debug` 不同；发行入口固定 prod + release。
iOS 的 `.xcode.env` 在 Release（包括 Archive）中注入 `APP_BUILD_MODE=prod`，
并将 `MARKETING_VERSION` 作为 `APP_VERSION` 传给 JS；Debug 不强制生产模式。
本机 `.xcode.env.local` 中的显式设置仍可覆盖这些共享默认值。
诊断日志默认仅在开发构建中开启，Release 中关闭。

## Android / iOS 开发

```sh
corepack pnpm@10.32.1 --dir mobile start
corepack pnpm@10.32.1 --dir mobile android
# iOS 需要 macOS、Xcode、CocoaPods
cd mobile
bundle install
bundle exec pod install --project-directory=ios
corepack pnpm@10.32.1 ios
```

iOS 支持登录页填写的 HTTP 服务器，不需要预设域名或 IP 白名单。
`Info.plist` 使用 `NSAllowsArbitraryLoads`；不要同时添加 `NSAllowsLocalNetworking`
等细分 ATS 例外，否则 iOS 会忽略全局放行，导致 HTTP 请求报 `NSURLErrorDomain -1022`。
修改此配置后必须重新构建安装，Metro 刷新不会更新原生配置。

启动入口先渲染 RN Splash，下一帧再加载业务模块；iOS 原生 loadingView
保留到 RN 首帧挂载，避免系统启动页与 RN 之间露白。启动不设固定停留时间，
登录态恢复使用本地凭据，令牌续期在后台完成；业务请求仍须等待有效令牌。
iOS 的原生启动页与 RN Splash 使用相同的深色品牌布局、默认尺寸和中文/英文应用名，
不受应用内外观偏好影响；静态进度条在 RN 接手后开始动画。
Splash 不再维护独立版本常量：Android/鸿蒙使用现有 Babel 构建注入的 `APP_VERSION`；
iOS 使用实际包内的 `CFBundleShortVersionString`，由原生启动参数传给 RN。
原生启动页模板的 `$(MARKETING_VERSION)` 在 Xcode 的 `Generate versioned launch screen`
阶段替换并编译到产物，不修改源码模板。统一升版仍使用仓库根目录的 `pnpm version:date`。

Android 开发签名文件不迁入，首次构建前自行生成标准 debug keystore 或配置自己的签名。
`@react-native/codegen`、`hermes-compiler` 显式锁定为开发依赖，避免 Gradle 在 pnpm 严格布局下找不到工具。
Android release 必须显式注入 `APP_BUILD_MODE=prod` 与上游 `APP_VERSION`；
统一升版入口已经同步三端清单，无需先构建鸿蒙包；版本同步不代表 Android/iOS 发行签名已验收。
迁移后已实测产出 ARM64 prod/release APK：`android/app/build/outputs/apk/release/app-release.apk`。
已用临时测试签名和原仓调试签名验证构建；工程当前 release 仍沿用 RN 模板的 debug 签名配置，正式发行需接入自己的签名，不能把这些测试包当作正式签名产物。

协议与原生适配补充见 [guidelines.md](guidelines.md)、[原生导航](docs/NATIVE-NAVIGATION.md)。
`docs/IMPLEMENTATION-NOTES.md` 与 `docs/REMOTE-DEVICE-CONNECT-RESEARCH.md` 保留迁移前联调依据，
其中旧仓路径、版本和构建命令以本文与[上游构建指南](../docs/BUILDING.md)为准。
