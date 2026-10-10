# scripts/

> L2 | 父级: [guidelines.md](../guidelines.md)

成员清单：

- `brand.mjs`：一键更换所有图标：从一张源图派生界面 logo、三平台应用图标、托盘图标。
- `browser-native-host.mjs`：实现 browser-native-host 的模块边界。
- `browser-smoke.mjs`：启动 Web 预览服务，将夹具地址交给桌面浏览器烟测，转发退出状态并关闭服务。
- `check-layers.mjs`：层间依赖检查：把 docs/ARCHITECTURE.md 第 9 节和 docs/UI-ARCHITECTURE.md 第 6 节的规则变成 CI 门禁。
- `contract-race.mjs`：用 -race 编一个 Go 运行时，让起真运行时的测试对着它跑：契约场景（假引擎）、真引擎场景（引擎编好了才跑）、设计能力的集成测试。
- `engine-models.mjs`：实现 engine-models 的模块边界；入口 ENGINE_MODEL_COPIES、syncEngineModels。
- `engine-models.test.mjs`：引擎的模型能力表有两份副本：前端用的和 Go 内核嵌入的。pnpm engine 必须两份一起写，不然 pnpm test:runtime-go 的核对会失败。
- `engine-source.mjs`：实现 engine-source 的模块边界；入口 ENGINE_SUBMODULE、pinnedEngineRevision、resolveEngineSource。
- `engine-source.test.mjs`：验证 engine-source 的行为。
- `engine.mjs`：把 ohmyagent 从源码编成当前（或指定）平台的静态二进制，放到 apps/desktop/resources/bin/<os>-<arch>/。
- `gen-go-methods.mjs`：维护 TypeScript 方法表与 Go 路由的一致性；Go 方法参数校验表生成器。
- `layer-allowlist.json`：本目录的配置或资源文件。
- `model-brand-icons.mjs`：把用到的品牌图标从 @lobehub/icons-static-svg 抽成内联字符串。
- `notarization.mjs`：校验 API Key 或邮箱公证配置；准备临时私钥，并在成功或失败后清理。
- `package-ci.mjs`：校验正式发行配置，准备公证环境并执行打包；转发原始退出码。
- `package-ci.test.mjs`：验证 package-ci 的行为。
- `package-config.mjs`：纯 Node 打包输入规则；预检和打包共用参数、更新地址与签名条件。
- `package-contents.mjs`：只读 ASAR 目录，核验应用根白名单和开发缓存；检查原生解包目录范围。
- `package-contents.test.mjs`：经真实 builder 规范化与过滤器验证六个平台架构组合，并用临时 ASAR 验证污染拦截。
- `package-fuses.mjs`：打包后核对 Electron fuses：electron-builder 按 electron-builder.yml 的 electronFuses 改写二进制。
- `package-fuses.test.mjs`：验证 package-fuses 的行为。
- `package-icons.mjs`：读取 macOS 产物的 ICNS；检查容器长度与普通屏幕、Retina 小图标帧。
- `package-native-build.cjs`：本目录的配置或资源文件。
- `package-native-smoke.cjs`：本目录的配置或资源文件。
- `package-native.mjs`：完整镜像自带 C++/Python/Node headers，编译时无需临时 apt install。
- `package.mjs`：安装包构建与产物校验；文件白名单、图标与资源检查通过后整理更新目录。
- `package.test.mjs`：验证打包输入、资源完整性与 ICNS 兼容性；覆盖 Finder 花屏回归。
- `runtime-go.mjs`：把 Go 内核（apps/runtime）编成当前（或指定）平台的静态二进制，放到 apps/desktop/resources/bin/<os>-<arch>/。
- `release-preflight.mjs`：在安装依赖前检查 tag、更新地址、签名和公证配置；不构建或发布产物。
- `release-preflight.test.mjs`：验证四平台发行前置条件、无依赖启动和 workflow 的 Secret 环境映射。
- `sync-design-systems.mjs`：校验指定来源的设计系统清单，更新内置目录摘要和资源包 JSON。
- `update-feed.mjs`：实现 update-feed 的模块边界；入口 releaseNotesFile、releaseNotesHistory、updateFeedUrl、stageUpdateFeed。
- `update-feed.test.mjs`：验证 update-feed 的行为。
- `verify-release.mjs`：实现 verify-release 的模块边界；入口 verifyRelease。
- `verify-release.test.mjs`：验证 verify-release 的行为。
- `version-format.mjs`：版本号 YY.MDD.N 的唯一解析与校验：version.mjs 生成、verify-release.mjs 校验 tag，两边共用一套规则。
- `version.mjs`：统一版本号：YY.MDD.N —— 年（两位）. 月日（月不补零、日补零）. 当天第几个包。
- `version.test.mjs`：验证 version 的行为。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
