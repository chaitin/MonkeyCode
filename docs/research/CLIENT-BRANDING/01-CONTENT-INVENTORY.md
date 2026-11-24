# 一、可自定义内容与注入时机

> 依赖：无。本文是范围定义，字段形状见 [02-PROFILE-CONTRACT.md](02-PROFILE-CONTRACT.md)。

## 1.1 安装期固化（构建期唯一决定）

| 编号 | 内容 | 桌面 | 手机 | 运行期可否覆盖 | 实现见 |
|---|---|---|:--:|---|---|
| A1 | 应用图标 | Win / mac / Linux | Android / iOS / HarmonyOS | 否 | 03 §D5、04 §M1–M3 |
| A2 | 应用显示名（启动器 / Finder / 菜单） | Win 快捷方式、mac Dock、Linux 菜单 | 三端启动器 | 否 | 03 §D3–D4、04 §M1–M3 |
| A3 | 安装器显示名（安装、卸载、快捷方式） | NSIS，26 种安装语言 | — | 否 | 03 §D4 |
| A4 | 托盘图标与提示文字 | 三平台 | — | 否 | 03 §D2、D5 |
| A5 | 启动页（图标 + 名称） | 无独立启动页，直接进主窗口 | 三端 | 否 | 04 §M1–M4 |
| A6 | 应用内产品名 | 构建期值 | 构建期值 | **是**（服务端；未取到或未配置时显示构建期值） | 03 §D1、04 §M4 |
| A7 | 应用内团队名 | 构建期值 | 构建期值 | **是**（服务端；同上） | 03 §D1、04 §M4 |
| A8 | 默认强调色 | 是 | 是 | 是（服务端 / 用户，受锁） | 05 |
| A9 | 默认背景图 | 是 | 是 | 是（服务端 / 用户，受锁） | 05 |
| A10 | 锁定开关（禁止用户改外观） | 是 | 是 | 否 | 05 §5.4 |
| A11 | 应用内 Logo | 构建期值 | 构建期值 | **是**（服务端；未取到或未配置时显示构建期值） | 03 §D1、D5 |
| A12 | 默认服务器地址（登录页预填） | 是 | 是 | 是（用户可改 / 历史地址优先） | 02 §2.7、03 §D6、04 §4.5 |
| A13 | 客户端更新服务地址 | 是 | 是 | 否（构建期与运行时环境变量除外） | 02 §2.7、03 §D6、04 §4.5 |

### 为什么图标与显示名必须在构建期定

- **桌面**：Electron 的应用图标在打包时写进可执行文件与 `.app` 资源；NSIS 在编译时生成快捷方式与
  「应用和功能」条目名。运行时没有任何接口能改。
- **iOS / Android / HarmonyOS**：启动器图标与名称由系统缓存，只能随安装包更新。
  iOS 有 `setAlternateIconName` 可以在运行时换图标，但**名称无法改**，且系统会弹提示（见
  [CLIENT-BRANDING.md](../CLIENT-BRANDING.md) §2.5），不适合作为正式白标方案。

## 1.2 明确不做

| 项 | 现状位置 | 为什么不动 |
|---|---|---|
| `productName` / exe 名 / 安装目录 / mac `.app` 名 | `apps/desktop/electron-builder.yml:6`、`apps/desktop/package.json` | `scripts/package.mjs` 十五处靠它定位产物（`webPayloadDir:236`、`electronBinary`、`artifactNamePrefixes`…）；改了要同步改全部校验器与更新链 |
| `appId` / Bundle ID / Android 包名 / 鸿蒙 bundleName | `electron-builder.yml:5`、`mobile/ios/.../project.pbxproj:345,384`、`mobile/android/app/build.gradle:91`、`mobile/harmony/AppScope/app.json5:3` | 牵连数据目录、钥匙串、推送 topic、更新通道 |
| URL scheme `monkeyai` / `monkeyai-mobile` | `electron-builder.yml:7-10`、`mobile/ios/MonkeyAI/Info.plist:33-38` | OAuth 回调与服务端客户端登记耦合；两个品牌共用同机会互抢 |
| OAuth client id / redirect URI | `mobile/src/config.ts:34-35` | 需服务端同步登记，不能只改客户端 |
| 命名主题 `century-blue` / `textured-gray` | `apps/web/src/shared/prefs/store.ts:13` | 设计资产，按客户开主题会失去设计一致性 |
| 背景不透明度 / 模糊值的客户配置 | `packages/host-bridge/src/theme-background.ts:8` | 属于「这张图在本机是否合适」，客户给不准；由客户端按默认值决定 |
| 模型厂商 Logo（Claude / OpenAI 等） | `mobile/src/components/ModelIcon.tsx` 等 | 第三方素材，不是产品品牌 |
| Win7 品牌背景（首版） | `scripts/win7-css-runtime.mjs` | Win7 走静态 CSS 配方，需另做一遍；首版只支持强调色 |

## 1.3 应用内随服务端变化的部分

默认不接受运行期品牌：无论服务器返回什么，界面都保留客户端固化的产品名、团队名与 Logo，也不复用旧的服务端品牌缓存。以下覆盖流程仅适用于 `server.acceptBrandOverride` 显式为 true 的构建。

服务端 `GET /api/auth/v1/branding` 提供 `product_name` / `workspace_name` / `logo_url`。
构建期品牌是**第一态**，不是最后的兜底——界面首帧就要显示它，不等网络：

```text
构建期 OEM 值（同步可得）  →  服务端有可用值则替换  →  服务端值缺失/未配置则保持构建期值
```

| 面 | 构建期 OEM | 服务端 branding | 生效规则 |
|---|---|---|---|
| 应用内产品名 | 第一态 | `product_name` | 服务端有**非默认**值则赢，否则构建期值 |
| 应用内团队名 | 第一态 | `workspace_name` | 同上；两者都为空则隐藏该行 |
| 应用内 Logo | 第一态 | `logo_url` → 本地缓存 | 服务端有则赢，取不到则构建期值 |
| 桌面图标 / 启动器名 | 唯一来源 | — | 物理限制，服务端不参与 |
| 窗口标题 / 托盘 / 系统通知 | 第一态 | `product_name` | 同「应用内产品名」 |

⚠️ 关键细节：服务端**未配置**时返回的是非空默认值（`MonkeyAI` / `Monkey AI`），不是空串。
所以「服务端有值就用」会直接把 OEM 包的界面变成厂商默认品牌。完整判定规则见
[00-OVERVIEW.md](00-OVERVIEW.md) §1.3，两端共用同一份。

> 注意：手机端 `mobile/src/api/branding.ts` 的 `parseBranding` 目前只取两个名称字段，
> 不解析 `logo_url`。若品牌只靠服务端下发 Logo，手机端需要先补这条链路，与 OEM 无关。


## 1.4 现有硬编码分布（工作量来源）

这些位置是 03、04 两节要逐项覆盖的对象：

### 桌面

| 面 | 位置 |
|---|---|
| 产品名（主进程） | `apps/desktop/src/main/locale.ts:13` |
| 应用菜单标签 | `apps/desktop/src/main/app-menu.ts:15-18` |
| 窗口标题、辅助窗口 | `apps/desktop/src/main/index.ts:139,189` |
| 托盘提示 | `apps/desktop/src/main/index.ts:297` |
| 更新通知标题 | `apps/desktop/src/main/updater.ts:145` |
| Linux `.desktop` 名称与 Comment | `apps/desktop/src/main/desktop-entry.ts:33,37` |
| NSIS 安装器名 | `apps/desktop/scripts/windows-installer.nsh:291` |
| Win7 安装器名 | `apps/desktop-win7/build/installer.nsh:17` |
| macOS 中文显示名 | `apps/desktop/resources/mac/InfoPlist.strings` |
| Linux deb 菜单名 | `apps/desktop/electron-builder.yml:189-191` |
| Web 初始标题 | `apps/web/index.html:6`、`apps/web/src/app/main.tsx:41,62` |
| Web 兜底品牌 | `packages/host-bridge/src/branding.ts:18-25` |

### 手机

| 面 | 位置 |
|---|---|
| JS 侧应用名 | `mobile/src/lib/app-name.ts:9-21` |
| RN 配置名 | `mobile/app.json:2-3` |
| 上报客户端名 | `mobile/src/config.ts:28` |
| Android 显示名 | `mobile/android/app/src/main/res/values*/strings.xml` 的 `app_name` |
| iOS 显示名 | `mobile/ios/MonkeyAI/Info.plist:9-10`、`zh-Hans.lproj/InfoPlist.strings`、`zh-Hant.lproj/InfoPlist.strings` |
| 鸿蒙显示名 | `mobile/harmony/AppScope/resources/*/element/string.json`、`entry/src/main/resources/*/element/string.json` |
| 启动页内置文案（不可定制） | 来自客户端本地化资源，不读取 profile |
| iOS 启动页 | `Base.lproj/MonkeySplashScreen.storyboard:31,39`、`zh-Hans.lproj/MonkeySplashScreen.strings`、`zh-Hant.lproj/MonkeySplashScreen.strings` |
| 图标源图 | `mobile/assets/app-icon-1024.png`、`app-icon-foreground.png`、`app-icon-background.png` |
| 登录页默认服务器地址 | `apps/web/src/features/auth/servers.ts:9`（桌面）、`mobile/src/screens/IntroScreen.tsx:94`（手机） |
| 更新服务地址 | `apps/desktop/electron-builder.yml:203-206`（`publish.url`）、`apps/desktop/src/platform/modern.ts:72`（运行时覆盖）、`mobile/babel.config.js:67-74`（`APP_RELEASE_URL`） |
| 联系卡片 | `apps/web/src/shared/support/SupportContacts.tsx`（桌面，含微信群二维码 `wechat-group.png`）、`apps/web/src/pages/settings/sections/UpdatesSection.tsx:109-115`（追加官网/GitHub 两格）、`mobile/src/screens/SettingsScreen.tsx:333-350`（手机两行） |

> 冷知识：鸿蒙的应用图标在 `AppScope/app.json5` 与 `entry/src/main/module.json5` 各声明一次，
> 且 `module.json5` 优先级更高——只改 AppScope 那边不生效，这也是
> `mobile/scripts/generate-harmony-icons.py` 头注释里专门强调"两处必须一致"的原因。
