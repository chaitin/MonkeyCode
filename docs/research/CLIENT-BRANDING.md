# 客户端品牌定制与 iOS 分发可行性

> 2026-11-22 · 只读梳理。未修改源码、资源或工程配置，未在真机、App Store Connect 或 Apple Business Manager 中验证。

范围：Web（`apps/web`）、桌面端（`apps/desktop`、`apps/desktop-win7`）、移动端（`mobile`，Android / iOS / HarmonyOS）和运行时（`apps/runtime`）中与产品品牌相关的内容，以及 iOS 定制图标/名称后的构建与分发边界。

结论：客户端品牌分为两条独立链路——**服务端运行时下发**（产品名、团队名、Logo，只作用于渲染层）和**构建期静态资源**（图标、应用显示名、启动页、安装器、托盘等）。iOS 的桌面图标与显示名只能在构建期确定，所以“每个客户一套图标和名称”必然对应独立构建、独立 Bundle ID 和独立分发记录；不存在一个 IPA 面向所有客户通用的通道。

## 一、客户端品牌内容清单

### 1.1 服务端下发、运行时生效

公开接口 `GET /api/auth/v1/branding`，桌面由宿主桥无凭据读取，登录前即可用（`packages/host-bridge/src/branding.ts`）。

| 字段 | 用途 | 约束 |
|---|---|---|
| `product_name` | 产品名 | 空串时按界面语言兜底：`zh*` → 百智办公，其它 → MonkeyAI |
| `workspace_name` | 团队名 | 空串表示未指定，界面隐藏 |
| `logo_url` | 公开 PNG Logo | 只接受以 `/api/auth/v1/branding/logo` 结尾的地址；≤8 MiB，校验 PNG 签名后转 data URL；图片失败只回退图标，不影响名称 |

请求约束：不携带凭据、不跟随重定向、禁用 HTTP 缓存；JSON 上限 64 KiB，整次查询超时 5 秒。UI 结果按服务器地址缓存 60 秒，失败保留同服务器最后一次成功值。

实际露出位置（Web 与桌面渲染层）：

| 位置 | 引用 |
|---|---|
| 登录页 Logo、产品名、团队名 | `apps/web/src/pages/LoginPage.tsx` |
| 侧栏顶部 Logo、产品名、团队名 | `apps/web/src/app/shell/SidebarBrand.tsx` |
| 首页新建会话标题 | `apps/web/src/pages/HomePage.tsx` |
| 更新设置页、更新弹窗 | `apps/web/src/pages/settings/sections/UpdatesSection.tsx`、`apps/web/src/features/updates/UpdateDialog.tsx` |
| 账号设置里的团队名 | `apps/web/src/pages/settings/sections/AccountSection.tsx` |
| 模型分组的团队名称 | `apps/web/src/widgets/session-controls/SessionControls.tsx` |
| 账号头像缺失时的回退图标 | `apps/web/src/entities/account/AccountAvatar.tsx` |
| 浏览器标签 / 页面标题 | `useBrandingTitle()`、`apps/web/src/app/main.tsx` |
| 服务器品牌组件入口 | `apps/web/src/entities/branding/BrandLogo.tsx`、`useBranding.ts`、`store.ts` |

运行时还会独立读取同一个接口，把 `product_name` + `team_name` 拼成完整身份说明，通过 `resource_config.identity` 注入引擎（`apps/runtime/internal/controlplane/branding.go`、`docs/RESOURCE-CONFIG.md`）。这是服务端品牌唯一的非界面效果。

移动端目前只消费名称：`mobile/src/api/branding.ts` 只解析 `product_name` / `workspace_name`，没有 `logo_url`，且只用于登录探针和配对页显示团队名。App 自身的界面名和图标完全不跟服务器变。

### 1.2 桌面端构建期固定内容

| 内容 | 来源 / 位置 |
|---|---|
| 应用图标 | 单一源图 `packages/ui/src/assets/brand/logo-1024.png`，`pnpm brand` 派生：界面 logo 512、Win/Linux 图标 1024、Linux 打包图标 256、macOS 图标 1024、托盘 18/36（`scripts/brand.mjs`） |
| macOS 图标 | `apps/desktop/resources/icon-mac.icns` 需在改完 PNG 后手动 `iconutil` 重生成（`apps/desktop/resources/guidelines.md`） |
| 界面内 Logo | `packages/ui/src/assets/logo.png`，悬停切 `logo-wink.png`，统一由 `BrandLogo` 使用 |
| 产品名 | `apps/desktop/src/main/locale.ts`：中文 百智办公 / 英文 MonkeyAI |
| 窗口标题、辅助窗口标题 | `apps/desktop/src/main/index.ts` |
| 托盘提示与菜单 | `apps/desktop/src/main/index.ts`、`tray-menu.ts` |
| 应用菜单（关于/隐藏/退出/官网） | `apps/desktop/src/main/app-menu.ts` |
| 更新通知标题 | `apps/desktop/src/main/updater.ts` |
| macOS Finder/Dock/启动台显示名 | `apps/desktop/resources/mac/{zh_CN,zh_TW}.lproj/InfoPlist.strings`，可执行文件仍是 `MonkeyAI.app` |
| Windows 安装器显示名 | NSIS LangString `$(monkeyaiName)`，中文安装器为 百智办公（`apps/desktop/scripts/windows-installer.nsh`）；Win7 为 百智办公兼容版 |
| exe / 安装目录 / 包标识 | `apps/desktop/electron-builder.yml`：`productName: MonkeyAI`、`appId: com.chaitin.monkeyai`、`executableName: monkeyai`、deb 包名 `monkeyai` |
| 发布者 | `publisherName: 北京长亭未来科技有限公司` |
| Linux 菜单入口 | `resources/linux-desktop-entry.json` 提供中文名称和十语简介，AppImage 的 `desktop-entry.ts` 使用同一配置写用户级入口 |
| Web 初始标题 | `apps/web/index.html` 的 `<title>MonkeyAI</title>`，挂载前按语言覆盖 |
| 官网 / 咨询 / 仓库链接 | `apps/web/src/shared/links.ts`（`work.baizhi.cloud`、GitHub） |
| 支持二维码 | `apps/web/src/shared/support/wechat-group.png` |

Win7 没有独立的图标源：打包前 `prepare-resources.mjs` 会把 `apps/desktop/resources` 的 `icon.png`、`tray`、`fonts` 复制过去，所以改主桌面图标即可。

### 1.3 移动端构建期固定内容

| 内容 | 来源 / 位置 |
|---|---|
| 应用图标 | 源图 `mobile/assets/app-icon-1024.png` → `mobile/scripts/generate-icons.py` 生成 Android 五档 + 圆形/自适应前景背景、iOS 九种尺寸 |
| HarmonyOS 图标 | 另需 `app-icon-foreground.png`、`app-icon-background.png`，由 `generate-harmony-icons.py` 生成分层图标与 216 启动图标 |
| JS 侧应用名 | `mobile/src/lib/app-name.ts`：中文 百智办公，其余 MonkeyAI |
| Android 显示名 | `mobile/android/app/src/main/res/values/strings.xml` + `values-zh-rCN/rHK/rTW/strings.xml` 的 `app_name` |
| iOS 显示名 | `Info.plist` 的 `CFBundleDisplayName` 默认 MonkeyAI，`zh-Hans` / `zh-Hant` 的 `InfoPlist.strings` 覆盖为 百智办公 |
| HarmonyOS 显示名 | `mobile/harmony/AppScope/resources/{base,zh_CN,zh_TW,zh_HK}/element/string.json` 的 `app_name`；入口和托盘名另有 `EntryAbility_label` / `StatusBarEntryAbility_label` |
| 启动页 | `SplashScreen.tsx`：`splash-icon.png` + `appName()` + i18n 标语 + 版本号；原生层 iOS 是 `MonkeySplashScreen.storyboard` + `LaunchLogo.imageset`，Android 是 `splash_background.xml` 深色渐变 |
| 任务首页空状态 Logo | `mobile/src/components/TaskHomeContent.tsx` 复用 `splash-icon.png` |
| 新建任务页标题 | `mobile/src/screens/NewTaskScreen.tsx` 用 `appName()` |
| 启动页标语 | `mobile/src/i18n/locales/*.ts` 的 `app.tagline`（8 种语言），iOS 原生 storyboard 里另写死了一份中文 |
| 隐私政策页 | `harmony/electron/src/main/resources/rawfile/privacy.html` 中的“百智办公” |

### 1.4 设计上不随品牌变化的标识

- `appId` / Bundle ID / 包名、数据目录、钥匙串、URL scheme、更新通道。
- `docs/ARCHITECTURE.md` 明确：安装包名称、应用 ID、钥匙串与数据目录不随品牌变化。
- 模型目录里的厂商 Logo（Claude / OpenAI 等）属于第三方素材，不属于产品品牌。

## 二、iOS 定制图标与产品名称

### 2.1 结论

可以定制，但 **iOS 没有“打一个 IPA 随便发”的通道**。安装包必须按分发方式签名，渠道决定了证书、描述文件、Bundle ID，以及能不能长期使用。

- iOS 的图标和桌面名称都是打包时写进安装包的，不能在运行时切换。
- 每个品牌需要独立 Bundle ID + 独立图标/名称 + 独立 App 记录。
- 同一个 Bundle ID 的两个包会互相覆盖安装；不同品牌可以同时存在，但数据、钥匙串、推送、更新通道都是独立的。

### 2.2 分发渠道对比

| 渠道 | 谁能安装 | 规模 / 有效期 | 审核 | 适合定制品牌吗 | 主要限制 |
|---|---|---|---|---|---|
| App Store 公开上架 | 所有人 | 长期 | App Review | 可以，但每个品牌一个 App 记录 | 名称全局唯一；同质换皮有 4.3 拒审风险；中国区需 APP 备案；每品牌单独维护 |
| App Store 非公开分发（Unlisted） | 拿到链接的人 | 长期 | App Review | 可以 | 不公开搜索，仍是独立 App 记录；不能限制到具体企业 |
| ABM 自定 App（Custom Apps） | 指定组织的 ABM 账号 | 长期，按组织授权 | App Review | 最匹配企业客户 | 客户要有 Apple Business Manager 组织账号；你方需组织开发者账号；每品牌仍需独立 Bundle ID 和 App 记录 |
| TestFlight | 内部/外部测试员 | 构建 90 天过期 | 外部测试需 Beta 审核 | 适合试点 | 不是长期分发；到期要重新发；外部上限 10,000 人 |
| Ad Hoc | 登记过 UDID 的设备 | 每种设备每年 100 台；描述文件 1 年 | 无 | 适合小范围试点 | 要收集 UDID；每年重签；不能公开下载 |
| Enterprise In-House | 本公司员工 | 无设备上限 | 企业计划审核 | 不能给客户用 | 仅限组织内部员工；给客户员工分发违反协议，可能被吊销证书 |
| MDM | 客户受管设备 | 长期 | 取决于 App 来源 | 适合企业批量交付 | 本质是推送渠道，不是独立签名方式；客户需有 MDM |
| 第三方企业签 / 超级签 / TF 签 | — | 随时掉签 | 无 | 不建议 | 违反 Apple 协议，证书随时吊销，已装 App 会打不开，存在安全风险 |
| 欧盟替代市场 / Web 分发 | 欧盟用户 | — | 需公证 | 不适用 | 仅限欧盟 DMA 场景，中国大陆不适用 |

补充：

- App Store 的 App 名称全局唯一，且公开上架后每次改图标/名称都要发新版。
- 企业私有工具型应用公开上架容易被拒（4.2 / 4.3），企业客户优先考虑 ABM 自定 App 或 Unlisted。
- 中国大陆区 App Store 上架需要完成移动互联网应用程序备案（APP 备案）；ABM / TestFlight 也建议按同样合规要求准备，具体以 Apple 与监管要求为准。
- 第三方签名、超级签、TF 签不符合 Apple Developer Program License Agreement，证书吊销后已安装应用无法启动，且存在数据与供应链安全风险。

### 2.3 每个定制包必须修改的内容

| 项目 | 当前仓库位置 |
|---|---|
| Bundle ID | `mobile/ios/MonkeyAI.xcodeproj/project.pbxproj` 的 `PRODUCT_BUNDLE_IDENTIFIER = com.chaitin.monkeyai` |
| 产品名 / 可执行名 | 同文件的 `PRODUCT_NAME = MonkeyAI` |
| 桌面显示名 | `Info.plist` 的 `CFBundleDisplayName`、`INFOPLIST_KEY_CFBundleDisplayName`，以及 `zh-Hans.lproj/InfoPlist.strings`、`zh-Hant.lproj/InfoPlist.strings` |
| 应用图标 | `mobile/ios/MonkeyAI/Images.xcassets/AppIcon.appiconset`，源图由 `mobile/assets/app-icon-1024.png` 经 `scripts/generate-icons.py` 生成 |
| 启动页图标 | `Images.xcassets/LaunchLogo.imageset` |
| 启动页文案 | `Base.lproj/MonkeySplashScreen.storyboard` 里的 `launch-name` / `launch-tagline`，以及两个语言的 `MonkeySplashScreen.strings` |
| JS 侧应用名 | `mobile/src/lib/app-name.ts` 写死“百智办公 / MonkeyAI” |
| RN 配置名 | `mobile/app.json` 的 `displayName` |
| URL Scheme | `Info.plist` 的 `monkeyai-mobile`，OAuth 回调和服务端登记都依赖它 |
| 上报客户端名 | `mobile/src/api/client-report.ts` 的 `client_name: 'MonkeyAI Mobile'` |

最容易被忽略的是 **URL Scheme 冲突**：如果两个品牌包都注册 `monkeyai-mobile`，同一台手机上后装的会抢占或行为不确定；OAuth 回调 `monkeyai-mobile://oauth/callback` 也会串。定制品牌应改成独立 scheme（如 `brandx-mobile`），并在服务端 OAuth 客户端登记对应的 redirect URI。扫码配对里的 `monkeyai-mobile://pair/scan` 同样要跟着改。

其他需要同步的：

- 推送 APNs topic（等于 Bundle ID）、Associated Domains / Universal Links（如果使用）。
- 钥匙串访问组、App 数据容器：Bundle ID 变化后默认隔离，用户需要在新品牌 App 里重新登录。
- 更新通道：每个品牌独立 App Store / TestFlight / ABM 授权，不能跨品牌更新。
- 隐私政策、备案主体、客服与官网链接：如果是独立品牌，需要各自准备。
- 版本号：`MARKETING_VERSION` / `CURRENT_PROJECT_VERSION` 可共用，但每个 App 记录独立管理。

### 2.4 当前仓库的改造成本

现状：

- `project.pbxproj` 里 Bundle ID、`PRODUCT_NAME`、`CFBundleDisplayName` 全是硬编码，没有 per-brand 的 `.xcconfig`。
- 没有 fastlane，也没有多 target / 多 scheme 的品牌构建入口。
- `app-name.ts`、启动页标语、`app.json` 都是写死的。
- 图标源图只有一套，生成脚本输出路径固定。

建议的改造方向（未实施）：

1. 新增 `ios/Brands/<brand>.xcconfig`：定义 `PRODUCT_BUNDLE_IDENTIFIER`、`PRODUCT_NAME`、`APP_DISPLAY_NAME`、`APP_URL_SCHEME`、`ASSETCATALOG_COMPILER_APPICON_NAME`、启动图资源名。
2. 图标和启动图按品牌放独立 asset catalog，或构建前用脚本从 `assets/brands/<brand>/` 生成。
3. `InfoPlist.strings`、`MonkeySplashScreen.strings` 由品牌配置生成，不再手写。
4. `app-name.ts` 改成从原生 `Info.plist` 读取，或构建时生成 `brand.ts`。
5. 用 `xcodebuild -scheme <brand> -xcconfig ...` 或 CI matrix 出包；按渠道用不同的 export method（`app-store-connect` / `release-testing` / `ad-hoc` / `enterprise` / `debugging`）。

这样每个品牌多一个配置文件、一套图标源图，构建流水线不用分叉。代价是 App 记录、证书/描述文件、审核/更新流水线会随品牌数量线性增长。

### 2.5 更轻的替代方案

如果需求只是“客户在 App 里看到自己的品牌”，**不一定要定制 IPA**。现有服务端接口已经支持 `product_name`、`workspace_name`、`logo_url`，桌面和 Web 端已经消费；移动端目前只用了名称，把 Logo 和主题接上即可，不用重新上架、不用备案、不用每客户一个 App。

如果要求是 **手机桌面上图标和名称都换成客户品牌**，那就绕不开独立构建和独立分发。

折中方案：一个 App 内置多套图标，登录后按服务器切换 alternate icon。但桌面名称仍然不能变，且系统会弹“已更改图标”提示，不适合作为正式白标方案。

## 三、建议

- **企业客户、要桌面图标 + 名称都定制**：走 **ABM 自定 App（Custom Apps）**，每客户一个 Bundle ID、一套品牌资源、一次构建；先确认客户有没有 ABM 组织账号。
- **试点 / 交付验证**：Ad Hoc（≤100 台/年，收 UDID）或 TestFlight（90 天），成本最低。
- **公开市场多品牌**：不建议按客户批量做。审核的 4.3 同质应用风险、每品牌 APP 备案、独立更新和维护成本都会线性增长。
- **Enterprise In-House**：只用于长亭自己员工，不要发给客户员工。
- **第三方签名/超级签**：不要用，掉签和证书吊销的代价远高于省下的流程。
- **只要求 App 内品牌**：优先完善移动端对现有 `/api/auth/v1/branding` 的消费（Logo、主题），不生成定制 IPA。

## 四、关键文件索引

服务端品牌与渲染层：

- `packages/host-bridge/src/branding.ts`
- `apps/web/src/entities/branding/{BrandLogo.tsx,useBranding.ts,store.ts}`
- `apps/web/src/app/main.tsx`、`apps/web/src/app/shell/{AppShell.tsx,SidebarBrand.tsx}`
- `apps/web/src/pages/{LoginPage.tsx,HomePage.tsx}`
- `apps/web/src/pages/settings/sections/{AccountSection.tsx,UpdatesSection.tsx}`
- `apps/web/src/features/updates/UpdateDialog.tsx`
- `apps/runtime/internal/controlplane/branding.go`
- `docs/RESOURCE-CONFIG.md`、`docs/ARCHITECTURE.md`

桌面端构建与原生壳：

- `scripts/brand.mjs`、`apps/desktop/resources/guidelines.md`
- `apps/desktop/src/main/{locale.ts,index.ts,app-menu.ts,tray-menu.ts,updater.ts,desktop-entry.ts}`
- `apps/desktop/electron-builder.yml`、`apps/desktop-win7/electron-builder.yml`
- [macOS 本地化名称](../../apps/desktop/resources/mac/guidelines.md)
- `apps/desktop/scripts/windows-installer.nsh`、`apps/desktop-win7/build/installer.nsh`
- `apps/web/index.html`、`apps/web/src/shared/links.ts`

移动端：

- `mobile/src/lib/app-name.ts`、`mobile/src/api/branding.ts`
- `mobile/ios/MonkeyAI.xcodeproj/project.pbxproj`
- `mobile/ios/MonkeyAI/Info.plist`
- `mobile/ios/MonkeyAI/{zh-Hans,zh-Hant}.lproj/{InfoPlist.strings,MonkeySplashScreen.strings}`
- `mobile/ios/MonkeyAI/Base.lproj/MonkeySplashScreen.storyboard`
- `mobile/ios/MonkeyAI/Images.xcassets/{AppIcon.appiconset,LaunchLogo.imageset}`
- `mobile/scripts/generate-icons.py`、`mobile/scripts/generate-harmony-icons.py`
- `mobile/android/app/src/main/res/values*/strings.xml`
- `mobile/harmony/AppScope/app.json5`、`mobile/harmony/AppScope/resources/*/element/string.json`
- `harmony/AppScope/app.json5`、`harmony/AppScope/resources/*/element/string.json`、`harmony/electron/src/main/resources/*/element/string.json`
- `mobile/src/lib/{oauth-url.ts,deep-link.ts,qr-payload.ts}`、`mobile/src/api/client-report.ts`

## 五、未验证事项

- 未在真机或模拟器上构建、安装、切换图标/名称。
- 未在 App Store Connect 创建 App 记录，未提交审核。
- 未在 Apple Business Manager 中验证自定 App 的授权流程。
- 未验证客户是否具备 ABM 组织账号、MDM 或受管设备。
- 未验证中国大陆区 APP 备案对 TestFlight / ABM 的具体执行口径。
- 未验证多个品牌使用独立 URL scheme 后，服务端 OAuth 客户端与扫码深链的兼容性。
- Apple 各计划的具体资格、审核时效和政策以 Apple 后台及协议为准。

