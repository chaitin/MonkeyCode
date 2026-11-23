# 九、按 profile 独立 Bundle ID 的影响评估

> 依赖 [02](02-PROFILE-CONTRACT.md) 的 `identity.inherit`。本文只记录影响，**不做改动**。
> 结论来自静态阅读 `scripts/`、`apps/desktop`、`mobile/` 与 `app-builder-lib@26.16.1` 的源码，未实际打包。

## 9.1 需求与当前设计的关系

需求：每个 profile 带独立标识，例如

```text
com.chaitin.monkeyai.cust.chaitin-tavern
```

方案 02 §2.2 把 `identity.inherit` 定为「首版只支持 true」，理由写在 02 §2.2 的第四条取舍里。
本文是把那条理由展开成可评估的清单，供后续决策，不构成实施计划。

## 9.2 一句话结论

**桌面端只有 macOS 会因 appId 不同而真正变化；Windows / Linux 的 appId 几乎不影响安装与更新，
但会让卸载标识、钥匙串与数据目录分叉。手机端 appId 是硬绑定，改了等于换一个新产品——
必须重新签名、新建应用记录、重新备案。**

## 9.3 桌面端

### macOS：当前会直接失败

`scripts/package.mjs:199` 有一行硬编码的要求表达式：

```js
const MAC_RELEASE_REQUIREMENT = 'identifier "com.chaitin.monkeyai" and anchor apple generic and ...'
```

它是 `codesign --verify -R` 的 requirement，`identifier` 必须等于产物的 Bundle ID。
`verifyMacSigning()`（`:201-211`）用它在发行时核对签名，而 `:208` 的错误文案也写死了同一个字符串。

| 环节 | 是否受影响 | 说明 |
|---|---|---|
| codesign 签名 | 否 | Developer ID 证书不限制 Bundle ID |
| `verifyMacSigning` | **是** | requirement 不匹配，发行包验证失败 |
| 公证（notarization） | 否 | 只核对证书与 Team ID，不核对 Bundle ID |
| Gatekeeper | 部分 | Bundle ID + Team ID 是应用身份，影响「记住此应用」 |

### Windows / Linux：影响卸载与更新，不影响安装位置

查 `node_modules/.pnpm/app-builder-lib@26.16.1/.../out` 的实际实现：

| 机制 | 依赖 appId | 出处 |
|---|---|---|
| NSIS 卸载注册表键 | **是** | `targets/nsis/NsisTarget.js:170` 用 `UUID.v5(appInfo.id, ELECTRON_BUILDER_NS_UUID)` 生成 GUID |
| 安装目录 / exe 名 | 否 | 由 `productName` / `productFilename` 决定（`:177-178`） |
| `app-update.yml` 的 `updaterCacheDirName` | **否** | `appInfo.js:126-127`：`sanitizedName.toLowerCase() + '-updater'` |
| electron-updater 找更新源 | 否 | 只读 `Resources/app-update.yml` 的 `publish.url` |
| Linux deb 包名 | 否 | `appInfo.linuxPackageName`（`appInfo.js:118-122`），来自 `name` 或 `packageName` |

### 核心矛盾：appId 变了但 productName 没变

```text
身份 A: com.chaitin.monkeyai
身份 B: com.chaitin.monkeyai.cust.chaitin-tavern
productName: 都是 MonkeyAI
安装目录:     同一个
userData:     同一个（由 app.getName() 决定）
钥匙串服务名:  同一个
更新缓存目录:  同一个（monkeyai-updater）
```

结果：两个品牌在同机互相覆盖数据目录与安装目录；控制面板出现两条卸载记录，
各自指向同一目录，卸载其中一个会删掉另一个的文件。

真正隔离需要同时改 `productName`（或至少 `executableName` + 数据目录），
而这会撞上 01 §1.2 记录的边界：`scripts/package.mjs` 有十五处靠 `productName` 定位产物路径。

## 9.4 手机端

### Android

```gradle
namespace "com.chaitin.monkeyai"        // 决定 R 类与 BuildConfig 的包名
applicationId "com.chaitin.monkeyai"    // 决定应用身份
```

**只能改 `applicationId`，不能动 `namespace`**——后者改了就等于重建 `mobile/android/app/src/main/java/com/chaitin/monkeyai/`
整个目录并改所有 import。

| 项 | 影响 |
|---|---|
| 签名证书 | 不变，仍是同一个 keystore |
| 应用市场记录 | 视为**全新应用**，需要新建 |
| 老用户升级 | 收不到该包的更新（市场按 applicationId 识别）；可并存安装 |
| 用户数据 | 完全隔离，需重新登录 |
| 推送 / 渠道包 / 加固 | 按新包名重新配置 |
| 国内上架 | 单独软著、备案、审核 |

### iOS

`PRODUCT_BUNDLE_IDENTIFIER = com.chaitin.monkeyai` 在 `mobile/ios/MonkeyAI.xcodeproj/project.pbxproj:345,384`
（Debug / Release 各一处）。

| 项 | 影响 |
|---|---|
| 证书 | 可复用（Developer ID / Apple Distribution 不绑定 Bundle ID） |
| **Provisioning Profile** | **必须新建**，profile 与 Bundle ID 一一对应 |
| App Store 记录 | 新建；名称全局唯一，需重新审核（同质应用有 4.3 风险，见 [CLIENT-BRANDING.md](../CLIENT-BRANDING.md) §2.2） |
| APNs | topic = Bundle ID，需在开发者后台为每个 ID 单独开启 Push |
| Universal Links | AASA 文件要按 Bundle ID 配置 |
| 钥匙串访问组 | 随 Bundle ID，老数据不可迁移 |
| 中国区上架 | 单独 APP 备案 |

### HarmonyOS

`bundleName` 在两处：`mobile/harmony/AppScope/app.json5:3`、`harmony/AppScope/app.json5:3`（桌面 2in1 工程）。

| 项 | 影响 |
|---|---|
| 证书 | 可复用 |
| Profile（`.p7b`） | **必须新建**，AGC 按 bundleName 签发 |
| 上架 | 新建应用记录并重新审核 |

CI 侧 `OHOS_BUNDLE_NAME`（`.github/workflows/build.yml:493`）已经是环境变量，
`mobile/scripts/build.mjs:202-204` 会写进 `app.json5`——这条路已通，只差按 profile 取值。

## 9.5 签名成本汇总

| 平台 | 证书可复用 | 还需什么 |
|---|---|---|
| macOS 桌面 | 是 | 改 `MAC_RELEASE_REQUIREMENT`；公证无需改 |
| Windows 桌面 | 是 | 无需改（`publisherName` 不变） |
| Linux 桌面 | — | 无签名概念 |
| Android | 是 | 新建市场记录、重新备案 |
| iOS | 是（但要新 Profile） | 新 App 记录、APNs 开启、重新审核 |
| HarmonyOS | 是（但要新 Profile） | 新应用记录、重新审核 |

桌面三端签名成本几乎为零；手机三端每加一个 profile 都是一次完整上架流程。

## 9.6 发布链路的断点

| # | 文件 | 现状 | 影响 |
|---|---|---|---|
| 1 | `scripts/package.mjs:199` | `MAC_RELEASE_REQUIREMENT` 写死 Bundle ID | macOS 发行包验证必然失败 |
| 2 | `scripts/package.mjs:208` | 错误文案写死 | 报错误导 |
| 3 | `scripts/publish-mobile-release.mjs:58` | `IOS_BUNDLE_ID` 常量 | 导出 IPA 时 profile 匹配失败 |
| 4 | `scripts/publish-mobile-release.mjs:120` | Android `applicationId` 校验写死 | 新包被拒 |
| 5 | `scripts/mobile-release-info.mjs:94` | 同上 | 报「APK 与 tag 的版本、包名或架构不一致」 |
| 6 | `.github/workflows/build.yml:259` | `IOS_BUNDLE_ID: com.chaitin.monkeyai` | CI 导出 IPA 失败 |
| 7 | `.github/workflows/build.yml:493` | `OHOS_BUNDLE_NAME`（已是变量） | 只需按 profile 取值 |

此外 `scripts/publish-mobile-release.mjs` 的 OSS 路径、`versions/*.json`、`published.json`
都按**单一产品**建模。多 Bundle ID 后需要按 ID 分区，否则两个 profile 的 APK 会写进同一个
`apk/MonkeyAI-latest.apk` 别名。

## 9.7 如果要做，建议的两步

### 第一步：桌面端支持 appId 后缀（低风险）

```jsonc
"identity": { "inherit": false, "appIdSuffix": "cust.chaitin-tavern" }
```

只做四件事：

1. 生成版 `electron-builder.yml` 的 `appId` 加后缀
2. `MAC_RELEASE_REQUIREMENT` 改为读实际 appId
3. **同时**给 `executableName` 与数据目录加后缀（否则同机互相覆盖）
4. 更新缓存目录分开（`updaterCacheDirName` 由 `package.json` 的 `name` 派生，或显式配置）

第 3、4 条会撞上「十五处靠 productName」的边界。若不改，则必须明确：
**同机只能装一个品牌**，且 OEM 包不做自动更新（`update.url: null`），避免更新缓存互相污染。

### 第二步：手机端只在真正需要独立上架的客户上做

不建议把「每 profile 一个 Bundle ID」做成流水线的默认能力：每个 ID 都要独立的商店记录、
备案与审核，三套签名材料按 ID 管理后凭据数量线性增长，发布脚本要按 ID 分区重构。

## 9.8 待决策

1. 桌面端是否接受「同机只能装一个品牌」（只改 appId，不改 productName 与数据目录）？
2. 手机端是否真的需要独立 Bundle ID，还是「桌面 OEM + 手机沿用统一包」就够？
3. 后缀格式是否固定为 `cust.<profile-id>`，以便由 profile id 直接派生而无需额外字段？

> 冷知识：`NsisTarget.js:170` 用 `UUID.v5(appInfo.id, ELECTRON_BUILDER_NS_UUID)` 生成卸载 GUID——
> 也就是 appId 的 UUIDv5 哈希。appId 变一个字符，卸载记录就是另一条；两条记录指向同一个安装目录时，
> 卸载其中一个会把另一个的文件删掉，Windows 上因此出现「装了 A、卸载 B、A 打不开」，
> 而控制面板里剩一条指向空目录的僵尸记录。
