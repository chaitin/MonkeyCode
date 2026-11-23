# 四、手机端注入实现

> 依赖 [02-PROFILE-CONTRACT.md](02-PROFILE-CONTRACT.md)。涉及仓库：`mobile/`（React Native 手机控制端）。
> Android、iOS、HarmonyOS 三端机制完全不同，因此分节写；JS 层是共用的，放最后。

## 4.0 与桌面端的根本差别

桌面端可以把所有产物放进 gitignore 目录再 `--config` 指向；**手机端做不到**，原因是三端的图标与名称
只能由各自的工程系统读取固定路径：

| 端 | 固定路径 | 为什么不能外置 |
|---|---|---|
| Android | `app/src/main/res/` | Gradle 按目录约定收集资源，overlay 目录的同名资源优先级不直观 |
| iOS | `Images.xcassets/`、`*.lproj/` | Xcode 按工程文件里的 folder reference 读取 |
| HarmonyOS | `AppScope/resources/`、`entry/src/main/resources/` | hvigor 按模块目录收集 |

因此手机端采用**原地重写 + 三道命令**，与现有 `syncNativeVersions`（`mobile/scripts/build.mjs:148-214`）
「直接改 tracked 文件、改不到就 fail」的做法同源：

```sh
oem:apply   --target mobile --brand bankx   # 写入
oem:verify  --target mobile --brand bankx   # 断言当前文件就是这个品牌
oem:restore --target mobile                 # git checkout -- 还原
```

`oem:verify` 是防「忘了 apply」的关键：构建脚本**开工前**核对，不一致直接失败。
这与 `build.mjs:207-209` 的风格一致——匹配不到版本号就拒绝发出未注入的包。

## 4.1 M1：Android

### 注入点

| 项 | 现状位置 | 生成内容 |
|---|---|---|
| 显示名（默认语言） | `res/values/strings.xml` 的 `app_name` | `names.en` |
| 显示名（中文三档） | `res/values-zh-rCN/strings.xml`、`values-zh-rHK`、`values-zh-rTW` | `names.zh` |
| 传统图标 | `res/mipmap-{m,h,xh,xxh,xxxh}dpi/ic_launcher.png` | 源图按五档缩放 |
| 圆形图标 | 同目录 `ic_launcher_round.png` | 圆形裁切 |
| 自适应前景 | 同目录 `ic_launcher_foreground.png` | 内容缩到 66.7% 的透明画布 |
| 自适应背景 | `res/mipmap-xxxhdpi/ic_launcher_background.png` | 源图四角主色纯色 |
| 启动页底色 | `res/drawable/splash_background.xml` | 品牌色渐变（可选） |
| 窗口底色 | `res/values/colors.xml` 的 `app_background` | 品牌底色（可选） |

**不改**：`res/mipmap-anydpi-v26/ic_launcher.xml`（引用资源名）、`AndroidManifest.xml`
（`:17-18`、`:62` 已经用 `@string/app_name` 与 `@mipmap/ic_launcher`）。

### 为什么不用资源 overlay

`sourceSets.main.res.srcDirs += [...]` 看似更干净，但两个问题：

1. AGP 对多 `res` 目录的同名资源优先级依赖配置顺序，错了不报错，只会**静默**出成默认品牌。
2. 自适应图标的 `mipmap-anydpi-v26` XML 与 `mipmap-*` PNG 必须成对出现，分散在两个目录时更难排查。

原地重写是确定性的，且与现有版本号同步同一套路。

### 图标生成

复用 `mobile/scripts/generate-icons.py` 的算法，把输出根目录改为可配置：

| 函数 | 现状 | 用途 |
|---|---|---|
| `downsample` | `:70-72` | Lanczos 缩放 |
| `adaptive_foreground` | `:84-94` | 66.7% 内容 + 透明画布 |
| `uniform_background` | `:97-118` | 取四角主色做纯色背景 |

这些函数已经在生产使用，不需要重写；OEM 脚本只需要传入不同的源图与输出路径。

### Gradle 侧必须加一行

`mobile/android/app/build.gradle:58-65` 已有同类写法，追加一条：

```gradle
tasks.configureEach { task ->
    if (task.name.startsWith("createBundle") && task.name.endsWith("JsAndAssets")) {
        task.inputs.property("appReleaseUrl", System.getenv("APP_RELEASE_URL") ?: "")
        task.inputs.property("appBuildMode", System.getenv("APP_BUILD_MODE") ?: "")
        task.inputs.property("appVersion", System.getenv("APP_VERSION") ?: "")
        task.inputs.property("appOtaRequired", System.getenv("APP_OTA_REQUIRED") ?: "")
        task.inputs.property("appOemId", System.getenv("APP_OEM_ID") ?: "")     // ← 新增
    }
}
```

不加这条，self-hosted runner 上残留的 `app/build/` 会让 Gradle 判定 bundle 任务 up-to-date，
**装出来还是上一个品牌的 JS**。

## 4.2 M2：iOS

### 注入点

| 项 | 现状位置 | 生成内容 |
|---|---|---|
| 显示名（英文/兜底） | `Info.plist:9-10` 的 `CFBundleDisplayName` | `names.en` |
| 显示名（简/繁中文） | `zh-Hans.lproj/InfoPlist.strings`、`zh-Hant.lproj/InfoPlist.strings` | `CFBundleDisplayName` + `CFBundleName` 双键 |
| 图标 | `Images.xcassets/AppIcon.appiconset/` 九种尺寸 | 去 alpha 后缩放 |
| 启动页图标 | `Images.xcassets/LaunchLogo.imageset/LaunchLogo.png` | 品牌图标 |
| 启动页名称 | `Base.lproj/MonkeySplashScreen.storyboard:31`（`launch-name`） | 占位符替换 |
| 启动页标语 | 同文件 `:39`（`launch-tagline`） | 占位符替换 |
| 启动页本地化名称 | `zh-Hans.lproj/MonkeySplashScreen.strings` 的 `launch-name.text` | `names.zh` |

**不改**：`PRODUCT_NAME = MonkeyAI`、`PRODUCT_BUNDLE_IDENTIFIER`、URL scheme。

### 启动页用占位符，不用事后还原

storyboard 是**改一次 tracked 文件，之后零写入**的位置。把两个文本改成占位符：

```xml
<label ... text="__OEM_LAUNCH_NAME__" id="launch-name">
<label ... text="__OEM_TAGLINE__" id="launch-tagline">
```

再在 `mobile/scripts/build-ios-launch.mjs` 里扩展。该文件已有成熟写法可直接照抄：

```js
// :12-20 的 versionedLaunchScreen：模板 + 唯一标记 + 替换 + 标记不唯一就报错
export function versionedLaunchScreen(template, version) {
  if (template.split(marker).length !== 2) throw new Error('原生启动页必须包含唯一的 MARKETING_VERSION 占位符')
  return template.replace(marker, version)
}
```

同样加两个标记（`__OEM_LAUNCH_NAME__`、`__OEM_TAGLINE__`），值从 `APP_OEM_LAUNCH_NAME` /
`APP_OEM_TAGLINE` 环境变量读。这样仓库里的 storyboard 永远是模板，打客户包不会把它变脏。

### `InfoPlist.strings` 与 `AppIcon` 只能原地写

这两处没有「编译阶段」可以插入替换，必须由 `oem:apply` 直接覆盖文件。
因此 `oem:restore --target ios` 必须能还原它们（`git checkout --` 即可，前提是它们不发散）。

### 为什么 `InfoPlist.strings` 要写两个键

`CFBundleDisplayName` 只影响主屏与 Finder 显示；系统「设置 → 应用」列表与推送标题读 `CFBundleName`。
只写一个会出现「图标下改了、通知里没改」。现网文件已经同时写两个键，OEM 生成时保持。

## 4.3 M3：HarmonyOS

### 注入点

| 项 | 现状位置 | 生成内容 |
|---|---|---|
| 应用名（4 档语言） | `AppScope/resources/{base,zh_CN,zh_TW,zh_HK}/element/string.json` 的 `app_name` | `names.en` / `names.zh` |
| 入口名 | `entry/src/main/resources/{base,zh_CN,zh_TW,zh_HK}/element/string.json` 的 `EntryAbility_label` | 同上 |
| 托盘名 | 同文件 `StatusBarEntryAbility_label` | 同上 |
| 模块描述 | 同文件 `module_desc`、`EntryAbility_desc` | 含产品名 |
| 分层图标 | `AppScope/resources/base/media/{foreground,background}.png` + `layered_image.json` | 客户交付的前景/背景 |
| 启动图标 | `entry/src/main/resources/base/media/startIcon.png`（216） | 源图缩放 |

**不改**：`app.json5` 的 `icon` / `label` 声明、`module.json5` 的同类声明——它们引用资源名，
资源名不变就不用动。

### 分层图标是审核硬约束

`mobile/scripts/generate-harmony-icons.py:15-23` 已写明：应用市场审核 2.1.4.3.1 要求前景与背景
各 1024×1024、禁止预切圆角、禁止加内边距、背景层不允许透明像素。该文件 `:63-72` 已有断言：

```python
if background.mode != "RGB": raise SystemExit("背景不能带 alpha 通道")
if foreground.getchannel("A").getextrema()[0] != 0: raise SystemExit("前景必须有透明区域")
```

OEM 校验直接复用这两条。**客户必须同时提供前景与背景两张源图**，这一项不能让客户省。

### 两处声明都要一致

`AppScope/app.json5:13-14` 与 `entry/src/main/module.json5:76-77` 各声明一次 `icon` 与 `label`，
`module.json5` 优先级更高。OEM 脚本不碰声明，只改资源，因此天然一致；
但校验脚本应显式断言「两处声明指向同一个资源名」，防止有人手改。

## 4.4 M4：React Native JS 层

### 注入方式：复用现有 Babel 内联

`mobile/babel.config.js:16-21` 已经把 `APP_BUILD_MODE` / `APP_VERSION` / `APP_RELEASE_URL` 内联成字面量（Hermes 没有完整的 `process` 实现）。加一项即可：

```js
const values = {
  APP_BUILD_MODE,
  APP_VERSION,
  APP_RELEASE_URL,
  APP_OEM_JSON: (process.env.APP_OEM_JSON || '{}').trim(),   // ← 新增
}
```

消费侧 `mobile/src/oem.ts` 已经存在，`OEM` 常量可直接用。

### 背景图的静态引用

Metro 只认静态 `require`，不能用运行时拼路径。做法：把背景图放在 `mobile/assets/oem/background.png`（tracked 的默认图由 `oem:apply` 覆盖），

```ts
export const OEM_BACKGROUND = require('../assets/oem/background.png')
export const OEM_BACKGROUND_URI = Image.resolveAssetSource(OEM_BACKGROUND)?.uri ?? null
```

再喂给现有的 `ConversationBackground`（`mobile/src/components/ConversationBackground.tsx:79-87`）。

⚠️ **技术风险最高的一项**：1.4 MB 静态图在 Android assets / iOS bundle / 鸿蒙 rawfile 三端的打包与读取行为需真机验证。建议首版只做 Android + iOS，鸿蒙降级为纯色/强调色。

### 应用内 Logo：与背景图同一套静态引用

`oem:apply --target mobile` 把 profile 的 `logo.png`（见 02 §2.3.1）写到 `mobile/assets/oem/logo.png`，用静态 `require` 引入：

```ts
// mobile/src/oem/logo.ts
export const OEM_LOGO = require('../../assets/oem/logo.png')
```

`default` profile 的 `assets/oem/logo.png` 就是现网的 `splash-icon.png` 副本（见 02 §2.9 的零行为变化要求）。

⚠️ `splash-icon.png` 现在**不参与 OEM 注入**：它是一份独立的 tracked 文件，与 `oem/<id>/` 无关。
所以定制包的首页与启动页至今显示的还是现网图标。这一项必须随本轮一起修，否则「应用内 Logo 有构建期值」这条只对桌面成立。

### 三态取值：产品名、团队名、Logo

手机端目前**只有构建期值**，服务端值从未被消费（`appName()` 只返回 `OEM.names`）。要补上服务端覆盖，按 00 §1.3 的三态规则：

| 项 | 现状 | 改法 |
|---|---|---|
| 产品名 | `mobile/src/lib/app-name.ts:42` 的 `appName()` 只读 `OEM.names` | 新增 `mobile/src/oem/branding-store.ts`：`{ productName, workspaceName, logoUri }`，初值为 OEM 值；服务端值到达后按 §1.3 规则替换 |
| 团队名 | `mobile/src/store/account-groups.ts:122` 失败时回落 **host 字符串** | 回落改为 OEM 团队名（`oemTeam()`，`mobile/src/oem.ts:69` 已就绪），host 只在 OEM 团队名也为空时使用 |
| Logo | `TaskHomeContent.tsx:146`、`SplashScreen.tsx:97` 都 `require('../../assets/splash-icon.png')` | 改为读 store 的 `logoUri`；服务端 Logo 需先落盘再给 `Image`（`logo_url` 是网络地址，`Image` 不能直接用），见下 |

### 手机端的 Logo 需要先下载并缓存

桌面把服务端 Logo 转成 data URL 直接用（`packages/host-bridge/src/branding.ts` 的 `readLogo`）。手机不能照抄：

| 约束 | 影响 |
|---|---|
| RN `Image` 不接受 8 MB 的 data URL | 会占用大量内存，且 Hermes 里 base64 解码慢 |
| `logo_url` 带 `?v=` 版本号 | 可当作缓存键，换 Logo 自然失效 |
| 现有 `mobile/src/lib/file-cache.ts` 已按 sha256 存文件 | 可直接复用，不需要新机制 |

做法：`parseBranding` 只解析出 `logoUrl`（**不下载**），品牌 store 在后台把它下到 `file-cache`，成功后把本地 `file://` 给 `Image`。
下载失败不改变当前显示（仍是构建期 Logo），下次进页面再试。

⚠️ 这条链路是手机端新增的，`mobile/src/api/branding.ts:61` 的 `parseBranding` 目前只取两个名称字段，**不解析 `logo_url`**——
且它的严格判定要求两个名称字段都是字符串，扩展时要保持这个边界（否则旧服务端会蒙混过关）。

### 逐项替换

| 项 | 现状 | 改法 |
|---|---|---|
| JS 侧应用名 | `mobile/src/lib/app-name.ts:9-21` | 保留（启动器/系统层面用途），应用内显示改读品牌 store |
| RN 配置名 | `mobile/app.json:2-3` 的 `displayName` | `oem:apply` 直接重写（Metro 读它） |
| 上报客户端名 | `mobile/src/config.ts:28` | 由 `OEM.names.en` 拼（**不跟服务端**，避免上报口径随部署变化） |
| 启动标语 | `src/i18n/locales/*.ts` 的 `app.tagline`（10 语言） | 新增 `src/oem/tagline.ts` 覆盖 zh/en，其余语言回落 |
| 默认强调色 | `src/store/ui.ts:149` `DEFAULT_ACCENT` | 见 05 |
| 默认背景 | `src/store/ui.ts:150` `null` | 见 05 |
| 锁定开关 | 无 | 条件渲染，见 05 §5.4 |
| 登录页默认服务器地址 | `mobile/src/screens/IntroScreen.tsx:94` | `useState(OEM.serverUrl ?? '')`；`lastServerUrl()` 回填仍优先 |
| 更新服务地址 | 由 `APP_RELEASE_URL` 注入（`mobile/src/build.ts:36`） | `oem:apply` 时把 `update.url` 写进构建环境 |

`app-name.ts` 的文件头 `[PROTOCOL]` 已写明「改名时三处要同步：本文件、Android strings.xml、iOS InfoPlist.strings」。
OEM 脚本必须**一次生成全部三处**，不能让人手改。

### 必须同步改 Babel 缓存键

`mobile/babel.config.js:79`：

```js
api.cache.invalidate(() => `${APP_BUILD_MODE}:${APP_VERSION}:${APP_RELEASE_URL}`)
```

品牌 id 不参与缓存键，换品牌后会**命中上一次的转译结果**，装出来还是旧名字。改成：

```js
api.cache.invalidate(() => `${APP_BUILD_MODE}:${APP_VERSION}:${APP_RELEASE_URL}:${APP_OEM_ID || 'default'}`)
```


## 4.5 默认服务器地址与更新源

### 默认服务器地址

`mobile/src/screens/IntroScreen.tsx:94` 现在是空串：

```ts
const [server, setServer] = useState('');
```

随后 `:110-117` 用 `service.lastServerUrl?.()` 回填上次登录成功的地址。改法：

```ts
const [server, setServer] = useState(OEM.serverUrl ?? '');
```

⚠️ **回填优先级不能动**：`lastServerUrl()` 拿到的历史地址必须覆盖 profile 值。
这与 `IntroScreen` 的既有取舍一致——`:93` 的注释写着「首启不预填地址（T30）：只回填上次登录成功保存的那台服务器」。
OEM 只是把「完全空串」换成「客户默认地址」，不改变「历史优先」这条规则。

校验仍走 `readBranding`（`mobile/src/api/branding.ts:87`）的探针：地址填完先探品牌，
能读到合法响应体才继续授权。OEM 值如果连不上，用户会看到 `notBranded` / `unreachable` 的具体原因，
而不是笼统的「登录失败」——这条 `BrandingFailure` 四档分类（`:45`）在这里正好用得上。

### 更新源

手机的更新地址不由 JS 代码写死，而是构建期注入的 `APP_RELEASE_URL`：

| 环节 | 位置 |
|---|---|
| Babel 内联 | `mobile/babel.config.js:67-74`，校验 HTTPS、无凭据/查询/片段、不以 `release*.json` 结尾 |
| 运行时读取 | `mobile/src/build.ts:36` `APP_RELEASE_URL` |
| 拼接 release 索引 | `mobile/src/update/service.ts:102` `${APP_RELEASE_URL}release-${platform}.json` |
| 发行强制 | `babel.config.js:75-77`：`APP_OTA_REQUIRED=1` 且无 `APP_RELEASE_URL` 时直接抛错 |

OEM 只需在构建时把 `brand.json` 的 `update.url` 作为 `APP_RELEASE_URL` 注入，
**不要另写一套拼接逻辑**。`oem:verify --strict` 对 `update.url` 的规则与
`babel.config.js:68-74` 逐条一致即可。

⚠️ 两点必须注意：

1. `update.url` 是**目录**，不是 `release-android.json` 的完整地址。
2. 若某 profile 不打算支持 OTA（例如纯内网部署、靠重新分包升级），把 `update.url` 设为 `null`
   且**不要**设 `APP_OTA_REQUIRED=1`——否则 `babel.config.js:75` 会直接让构建失败。

## 4.6 技术支持联系方式

语法白名单、`mailto:` 的跨端差异、语言回退规则见 [02 §2.8](02-PROFILE-CONTRACT.md)，这里只写手机端落地。

### 注入通道

随 `APP_OEM_JSON` 一起内联，与名称、团队名同一条路（见 §4.4）。

### 插入位置

手机端没有 `SupportContacts` 这样的联系卡片组件，对应的是「诊断和反馈」分区里的两行
（`mobile/src/screens/SettingsScreen.tsx:333-350`）：「反馈问题」与「加入交流群」。

注入后新增一个分区，放在「诊断和反馈」之后、「关于与更新」之前，渲染受限 Markdown。

不要替换那两行：反馈是产品功能入口，加入交流群是社群运营入口，与客户的「技术支持」语义不同，
三者可以并存。桌面端之所以整块替换，是因为那边的格子（微信群、咨询购买、官网、GitHub）
全部是厂商联系信息；手机端这两行不是。

### 复用现有 Markdown 渲染器

`mobile/src/components/markdown/Render.tsx:244` 导出的 `Markdown` 已支持 `blocks` 入参，
所以只需在 `parseMarkdown` 之后按 token 类型过滤后再传入。

`parse.ts:43` 已 `html: false`，不需要额外的 HTML 过滤。但行内图片
（`parse.ts:81` 的 `image` 类型）在 `InlineContent` 里会渲染，所以行内层也要过滤，
只过滤块级不够。构建期校验是主要防线（02 §2.8），运行时这里只是兜底。

### 与社群二维码的关系

「加入交流群」读的是 `work.baizhi.cloud/wecom-community-qr.png` 解码出的链接
（`mobile/src/store/community-link.ts`）。客户用 OEM 包时这个入口指向我们的社群，语义上不合适。
建议：设了 `support` 时隐藏「加入交流群」，客户社群入口完全由 `support` 里的链接承担，
这样不必再为二维码管线增加 profile 字段。

### 需要同步改的文档

`mobile/guidelines.md` 的「设置页」一节要补充：存在 profile 支持信息时新增联系方式分区，
并隐藏指向我们社群的「加入交流群」行。

## 4.7 手机端注入点总表

| 平台 | 手段 | 被写的 tracked 文件 |
|---|---|---|
| Android | 原地重写 `res/` + Gradle 任务输入 | `values*/strings.xml`、`drawable/splash_background.xml`、`values/colors.xml`、`mipmap-*/*.png` |
| iOS | 原地重写 plist/strings/资产 + storyboard 占位符 | `Info.plist`、`*.lproj/InfoPlist.strings`、`*.lproj/MonkeySplashScreen.strings`、`Images.xcassets/**`；storyboard 只改一次（占位符） |
| HarmonyOS | 原地重写 `string.json` + `media/` | `AppScope/resources/*/element/string.json`、`entry/src/main/resources/*/element/string.json`、`**/media/*.png` |
| RN JS | Babel 内联 + `assets/oem/` | `mobile/app.json`、`mobile/assets/oem/background.png` |
| 技术支持 | Babel 内联（`APP_OEM_JSON.support`）+ 现有 Markdown 渲染器 | `mobile/src/oem.ts` 消费；不写原生资源 |

## 4.8 与现有构建脚本的接线

`mobile/scripts/build.mjs` 是鸿蒙构建入口，`syncNativeVersions()`（`:148`）已经在改三端原生清单。
在它旁边加一个 `syncNativeBrand()`，共用「匹配不到就 fail」的写法：

```js
function syncNativeBrand() {
  const brand = process.env.APP_OEM_ID
  if (!brand) return                      // 未指定品牌时不写，保持现网
  const result = spawnSync(process.execPath, [join(root, 'scripts/oem.mjs'), 'verify', '--target', 'mobile', '--brand', brand], { stdio: 'inherit' })
  if (result.status !== 0) fail('原生资源与 OEM profile 不一致，请先运行 oem:apply')
}
```

Android 与 iOS 不走这个脚本（分别由 Gradle 与 xcodebuild 驱动），所以 CI 里需要独立的前置步骤，
见 [07-CI-WORKFLOW-DISPATCH.md](07-CI-WORKFLOW-DISPATCH.md) §7.7。

> 冷知识：Android 的自适应图标前景必须留出 66.7% 安全区，因为系统会按设备形状（圆/方/水滴/圆角矩形）
> 裁切外圈——同一张前景在 Pixel 与一加上的实际可见面积能差 10% 以上。这也是
> `generate-icons.py:84-94` 先把内容缩到 2/3 再补透明画布，而不是直接缩整张图的原因。
