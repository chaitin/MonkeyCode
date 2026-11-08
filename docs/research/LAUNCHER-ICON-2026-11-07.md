# 三端启动器图标切换可行性调查

> 2026-11-07 · 只读调查。未修改任何源码、资源或工程配置，也未在真机/模拟器上验证。

结论：三端都能做「在 App 设置里让用户换桌面图标」，但代价和限制各不相同。Android 要重构清单里的启动入口；iOS 每次切换都必然弹系统 alert，绕不开；鸿蒙要求设备 API ≥ 26，本仓最低兼容是 API 20，必须做运行时降级。

| 平台 | 可行性 | 系统门槛 | 用户可见副作用 | 主要工作量 |
| --- | --- | --- | --- | --- |
| Android | 可行 | 无（minSdk 24 足够） | 桌面图标可能换位、短暂消失；个别厂商桌面刷新延迟 | 新增 N 组图标资源 + 把 LAUNCHER 入口改成 activity-alias + 原生模块 |
| iOS | 可行 | iOS 10.3+（本仓 16.6，满足） | **每次切换都会弹「已更改图标」系统 alert** | 新增 N 个 `.appiconset` + 构建设置 + 原生模块 |
| 鸿蒙 | 可行 | **API 26.0.0**（本仓 compatibleSdk 20） | 使用自定义主题时切换会失败（17700310） | 备用图标资源 + `app.json5` 的 `alternateIcons` + TurboModule + 双 HAP 打包核对 |

## 一、现状

图标资源目前由 `mobile/scripts/generate-icons.py` 从 `mobile/assets/app-icon-1024.png` 单一源图生成三端尺寸，没有「变体」概念：一个 App 只有一套品牌图。

- Android：`android/app/src/main/res/mipmap-*dpi/ic_launcher.png`、`ic_launcher_round.png`，以及 `mipmap-anydpi-v26/ic_launcher.xml`（自适应图标，前景 + 纯色背景）。清单里 `application` 用 `@mipmap/ic_launcher` / `@mipmap/ic_launcher_round`。
- iOS：只有一个 `Images.xcassets/AppIcon.appiconset`（9 个尺寸，无 alpha），构建设置 `ASSETCATALOG_COMPILER_APPICON_NAME = AppIcon`。
- 鸿蒙：已改为**分层图标**（`layered_image`），前景/背景各 1024，`app.json5` 与 `module.json5` 的 `icon` 都指向 `$media:layered_image`。这是应用市场审核标准 2.1.4.3.1 的硬性要求（前景/背景 1024、禁止预切圆角与内边距、背景层无透明）。详见 `mobile/docs/NATIVE-NAVIGATION.md` §应用图标用分层图标。新增备用图标同样必须是分层图标。

版本基线：Android minSdk 24 / compile+target 36；iOS 部署目标 16.6；鸿蒙 `compatibleSdkVersion 6.0.0(20)`、`targetSdkVersion 26.0.0`，实际编译用的是 HarmonyOS SDK 26.0.0（已构建 HAP 的 `module.json` 里 `compileSdkVersion: 26.0.0.105`、`minAPIVersion: 60000020`、`targetAPIVersion: 260000026`）。

## 二、Android

### 机制

系统没有「改图标」的公开 API。唯一稳定做法是多声明几个带 `android.intent.category.LAUNCHER` 的 `<activity-alias>`，各自指向同一个 `.MainActivity`、各带一套 `android:icon` / `android:roundIcon` / `android:label`，运行时用 `PackageManager.setComponentEnabledSetting` 启停：

- 相关 API 在 android-36 的平台接口里存在：`setComponentEnabledSetting(ComponentName, int, int)`、`COMPONENT_ENABLED_STATE_ENABLED / DISABLED / DEFAULT`、`DONT_KILL_APP`。
- 不存在 `setActivityIcon` 这类接口（未公开）。
- `<activity-alias>` 的可配属性已在 `platforms/android-36/data/res/values/attrs_manifest.xml:3519`（`AndroidManifestActivityAlias`）确认包含 `targetActivity`、`icon`、`roundIcon`、`label`、`enabled`、`exported`。

### 本仓改造点

1. **把 LAUNCHER 入口从 `MainActivity` 挪到 alias。**
   `AndroidManifest.xml` 里 `MainActivity` 现在同时承担三件事：桌面入口（MAIN/LAUNCHER）、OAuth 回调深链（`monkeyai-mobile://oauth/callback`）、扫码配对深链（`monkeyai-mobile://pair/scan`）。图标切换只应影响启动入口，所以必须**保留 `MainActivity` 上的两个 VIEW 深链 filter 不动**，只把 MAIN/LAUNCHER 那条移到各 alias 上。alias 的 `targetActivity=".MainActivity"` 意味着 `launchMode="singleTask"`、`screenOrientation`、`windowSoftInputMode` 等仍由目标 Activity 决定，深链行为不变。
   `android:exported="true"` 必须给 alias（系统桌面要能启动它）；`MainActivity` 因为还持有深链 filter，仍需 `exported="true"`。

2. **默认入口只能有一个，且必须编译期就是 enabled。** `setComponentEnabledSetting` 之前，用户的桌面图标就是所有 enabled 的 LAUNCHER 入口——如果同时启用多个，桌面上会出现多个重复图标。所以每个 alias 默认 `android:enabled="false"`，其中「主图标」那个 `true`。

3. **切换顺序：先启用目标、再禁用旧入口，且带 `DONT_KILL_APP`。** 反过来会有一瞬间没有任何 LAUNCHER 入口，桌面图标消失，个别桌面会把图标位置直接抹掉。禁用当前正在运行的入口还可能结束任务，所以要么 `DONT_KILL_APP`，要么把切换放到切到后台之后做——本仓是单 Activity 应用，禁用「自己所在的那个 alias」时尤其要注意。

4. **把用户选择落盘并在启动时校正。** 组件启用状态虽然由系统记录，但历史上有升级后入口丢失、桌面未刷新的报告（社区实践文章，未在本仓验证）。启动时读本地偏好 → 对比 `getComponentEnabledSetting` 的实际状态 → 不一致就重设一次，是最省心的兜底。alias 的名字一旦发布就不能改，否则老用户的偏好会指向不存在的组件。

5. **图标资源。** 每个变体需要：5 档 `mipmap-*dpi` 传统图标 + 一份 `mipmap-anydpi-v26` 自适应图标 XML（`mipmap-anydpi-v26/ic_launcher_<variant>.xml`，前景/背景各自一套）。alias 的 `android:icon` 可以直接引用这个 XML。资源量按变体数线性增长，需要扩 `generate-icons.py` 让它接受「源图 + 变体名」。

6. **原生模块。** 形状照 `SystemBarsPackage` / `SystemBarsModule`：`ReactContextBaseJavaModule` + `ReactPackage`，在 `MainApplication.kt` 的 `packages.apply { ... }` 里注册（`MainApplication.kt:15-31` 是现成样板）。

### 风险

- **桌面图标位置/排序会变。** 切换本质是换一个组件，桌面把它当成新条目；用户手工摆的位置不保证保留。这是方案固有代价，不是实现 bug。
- **部分厂商桌面刷新延迟或需要重启桌面**（社区反馈；本仓无真机，未验证）。
- **Google Play 政策。** 图标本身不能欺骗用户（冒充别的应用），自选主题图标是允许的；上架说明里如实描述即可。这条对国内分发无影响。

## 三、iOS

### 机制

`UIApplication.setAlternateIconName(_:completionHandler:)`（iOS 10.3+），传 `nil` 回到主图标；当前值读 `alternateIconName`。Apple 官方文档（`Configuring your app to use alternate app icons`）明确：

- 备选图标必须在 asset catalog 里，由构建设置 `ASSETCATALOG_COMPILER_ALTERNATE_APPICON_NAMES`（Xcode 里叫 "Alternate App Icon Sets"）声明，空格分隔；Xcode 自动往 `Info.plist` 写 `CFBundleIcons → CFBundleAlternateIcons`，**不要手改 Info.plist 的这几个键**。
- 「The system automatically displays an alert notifying people of the change.」——**这个 alert 无法通过公开 API 关闭**，只能在 App 内先做一次自己的确认，用户确认后接受系统再弹一次。

### 本仓改造点

1. **新增 N 个 `.appiconset`**，放在 `ios/MonkeyAI/Images.xcassets/` 下，每个都要完整尺寸（和现有 `AppIcon.appiconset` 一致：20@2x/3x、29@2x/3x、40@2x/3x、60@2x/3x、1024）。iOS 应用图标不能有 alpha（现有 `generate-icons.py` 里的 `without_alpha()` 已经处理这条，扩到变体即可）。
2. **构建设置**：`project.pbxproj` 的 Debug / Release 两个 `XCBuildConfiguration` 里都加 `ASSETCATALOG_COMPILER_ALTERNATE_APPICON_NAMES = "AppIcon-Dark AppIcon-Light ..."`（现有 `ASSETCATALOG_COMPILER_APPICON_NAME = AppIcon` 在 `project.pbxproj:316` 与 `:355`）。
3. **原生模块**：本仓 iOS 侧一律走本地 pod（`Podfile` 里 `pod 'MonkeyQrScanner', :path => './MonkeyQrScanner'` 等），新增 `ios/MonkeyAppIcon/MonkeyAppIcon.swift` + `.m`（`RCT_EXTERN_MODULE` 转发）+ `.podspec`，在 `Podfile` 加一行。理由和 `MonkeyQrScanner.m` 文件头一样：不手改 pbxproj，文件注册交给 CocoaPods。
4. 只有 `setAlternateIconName` 需要在主线程调用；completion 回到 JS 时把 `error` 转成可识别字符串（例如 `icon_not_declared`）。

### 风险

- **系统 alert 不可省略**，这是产品体验上的硬约束：用户会看到两次确认（App 内 + 系统）。
- iOS 没有「列出所有备选图标」的 API，只有当前 `alternateIconName`。可选图标清单必须在 JS 侧静态定义（构建期常量），不能运行时枚举。
- 切换图标不会重启 App，也不会影响通知、后台任务；但桌面/Spotlight 缓存刷新有短暂延迟（系统行为）。

## 四、鸿蒙

### 机制

HarmonyOS 6 / API 26 起提供应用级备用图标（`alternateIcons`），这是**三方应用可用**的正规接口：

- `app.json5` 的 `alternateIcons`：`{name, icon}` 数组，`icon` 形如 `$media:xxx`，最多 1024 个、name ≤ 255 字节、仅 `bundleType: app` 生效、同一时刻只启用一个、**分身应用不支持**（`quick-start/app-configuration-file.md` §alternateIcons标签；`quick-start/layered-image.md` §配置备用图标）。
- 运行时接口（`ets/api/@ohos.bundle.bundleManager.d.ts:1420/1437`）：`getAlternateIcons(): Promise<Array<AlternateIconInfo>>`、`setAlternateIcon(alternateIconName: string): Promise<void>`，**since 26.0.0**。传空字符串取消备用图标。`AlternateIconInfo` 为 `{iconName, iconId, enabled}`（`ets/api/bundleManager/BundleInfo.d.ts:387`）。
- 错误码（`reference/apis-ability-kit/errorcode-bundle.md`）：17700308 名称不匹配、17700309 当前没有备用图标（传空串取消时若无备用图标会抛）、17700310 设置失败（**包含「用户使用了自定义主题」**）、17700311 查询失败（分身应用）。
- 另一组 17700304–17700307 是系统级「动态图标」，三方不可用，不要和备用图标混淆。
- 配置校验：SDK 的 `toolchains/modulecheck/app.json` 里 `app.properties.alternateIcons` 已定义（数组、maxItems 1024、uniqueItems、name≤255、icon 校验 `^[$]media:...`），说明打包阶段会校验这个字段。

### 双 HAP 实测（本仓关键未知项）

本仓的鸿蒙产物是两个 HAP 合成一个 `.app`：手机 `entry`（deviceType `phone`）+ 桌面 `electron`（deviceType `2in1/tablet`），`scripts/harmony-hap-sign.mjs` 调 `app_packing_tool.jar --mode multiApp`。需要确认「只在手机工程里加 `alternateIcons` 会不会被拒/被丢」。

用现有产物实做了三轮（`/tmp/altprobe`，全部未签名、`--force true`）：

1. 原样重打包两个 HAP 成 `.app` → 成功。
2. 只往手机 HAP 的 `module.json` 注入 `app.alternateIcons`（`$media:app_icon` 占位），再与未改动的桌面 HAP 合包 → **打包成功**，没有 10016002「HAP 或 HSP 属性不同」。
3. 解开产出的 `.app` 复查：手机 HAP 的 `module.json` **保留了** `alternateIcons`，桌面 HAP 没有；`pack.info` 不变。

另外，基线产物本身两个 HAP 的 `app` 块就已经不一致——桌面工程有 `"configuration": "$profile:configuration"`，手机没有。也就是说打包工具在实际行为上并没有强制「两个 HAP 的 app 配置逐字相同」，尽管 `modulecheck/app.json` 的 `app` 描述写的是「Different .hap files of the same application must use the same app configuration」。

结论与必要的推断：

- `multiApp` 不会剥离或校验 `alternateIcons`，只在手机工程里加**技术上可行**。
- 手机设备上按 `pack.info` 的 deviceType 只会安装 `entry` HAP，因此系统能看到的 `app` 块就是带 `alternateIcons` 的那一份；桌面端不需要这个能力，也不需要跟改。
- 但「设备上究竟以哪个 HAP 的 app 块为准」是运行期行为，**没有设备无法证实**；官方文档又要求各 HAP 的 app 配置一致。稳妥做法是**在两边 AppScope 同步声明同样内容的 `alternateIcons` 与同名图标资源**（`mobile/harmony/AppScope` 与 `harmony/AppScope`），代价是桌面工程也要加一套备用图标图和 `app.json5` 字段。这条需要产品/设计先定「桌面端要不要也支持换图标」。

### 本仓改造点

1. `mobile/harmony/AppScope/app.json5` 增加 `alternateIcons`（图标资源放 `AppScope/resources/base/media/`，随应用级资源打进 HAP）；按项目约定**继续用单层图标**，不要为了备用图标切成分层图标。
2. 新增 `entry/src/main/ets/appicon/MonkeyAppIconTurboModule.ets`（`AnyThreadTurboModule`，`NAME = 'MonkeyAppIcon'`）、`MonkeyAppIconPackage.ets`，并在三处登记：`PackageProvider.ets` 的数组、`cpp/MonkeyNativePackage.h` 的工厂分支、`src/native/app-icon.ts` 的模块名常量。三处名字必须逐字一致，漏一处不编译失败、只在运行时拿不到（`KeychainPackage.ets` 文件头已写明这条坑）。
3. 运行时降级：`compatibleSdkVersion` 是 20，低版本设备上 `bundleManager.setAlternateIcon` 不存在。判断用 `deviceInfo.sdkApiVersion >= 26`（官方注解文档也建议这种写法以消除编译告警），不满足时 JS 隐藏入口，而不是调用失败再提示。
4. 错误映射：17700310 → 「当前主题不支持更换图标，请改用官方主题」；17700311 → 分身应用不支持；17700309 → 视作已回到主图标，静默成功。

### 风险

- API 26 设备覆盖度：鸿蒙 6/7 正在分批推送，低版本设备上功能必须整块隐藏。
- 自定义主题会让切换失败（17700310），这不是我们能修的系统行为，只能给出可理解提示。
- 分身应用不支持（17700311）。
- 如果桌面端也声明 `alternateIcons`，桌面端图标在 2in1 上是否跟随切换未验证。

## 五、统一接口建议

三端形状差异大（Android 是组件启停、iOS 是单值设置、鸿蒙是声明表 + 单值设置），建议只统一最小面，内部按平台分派，参照 `src/native/keychain.ts` 的写法（JS 侧判断平台，下游不感知）：

```ts
// src/native/app-icon.ts
export interface AppIconChoice { id: string; label: string }

/** 当前设备/系统是否支持换图标；不支持时设置页整块隐藏 */
export function appIconSupported(): Promise<boolean>;
/** 当前启用项；id 为主图标时返回 null */
export function getAppIcon(): Promise<string | null>;
/** null = 回到主图标。iOS 会弹系统 alert，调用方需先向用户确认 */
export function setAppIcon(id: string | null): Promise<void>;
```

要点：

- **可选清单在 JS 侧静态定义**（构建期常量，三端共用一份 id → 各平台资源名映射），因为 iOS 无法枚举。
- 平台实现：Android 按 `com.chaitin.monkeyai/.LauncherIcon<Id>` 启停组件；iOS 调 `setAlternateIconName`（`null` → `nil`）；鸿蒙调 `setAlternateIcon`（`null` → 空字符串，但空字符串在「当前没有备用图标」时会抛 17700309，需吞掉）。
- 选择只存本机（现有设置都已走本机存储），不同步账号——鸿蒙分身不支持、iOS/Android 也是设备级概念。
- 入口放在已有的「外观与主题」页（`mobile/src/screens/AppearanceScreen.tsx`，路由 `appearance`，`App.tsx:1311`），和主题模式、显示比例、主题色并列，符合现有信息架构。

## 六、待实测（本机无 iOS/Android 真机、无鸿蒙设备，全部未验证）

| 项 | 平台 | 验收方式 |
| --- | --- | --- |
| 切换后桌面图标真的变了、位置是否保留 | Android | 至少华为/小米/三星各一台；记录切换前后图标位置 |
| 禁用当前入口是否会结束任务、`DONT_KILL_APP` 是否够 | Android | 在 App 前台切换，观察是否被拉活/闪退 |
| 升级安装后入口是否丢失 | Android | 装 v1 切换图标，覆盖安装 v2（alias 名不变），检查桌面 |
| 系统 alert 文案与出现时机 | iOS | 真机；确认无法绕过 |
| 备用图标是否出现在 Spotlight/设置里 | iOS | 真机 |
| `alternateIcons` 在手机 HAP 生效、桌面 HAP 是否被要求一致 | 鸿蒙 | 装机后用 `hdc` + 系统日志观察 17700308/17700310；再试桌面工程也声明的版本 |
| 自定义主题下的失败提示 | 鸿蒙 | 装第三方主题后调用，确认 17700310 文案 |

## 七、参考

- 鸿蒙：`docs/zh-cn/application-dev/quick-start/app-configuration-file.md` §alternateIcons标签；`quick-start/layered-image.md` §配置备用图标；`reference/apis-ability-kit/js-apis-bundleManager.md`；`reference/apis-ability-kit/errorcode-bundle.md` 17700308–17700311；`tools/packing-tool.md`；`tools/unpacking-tool.md`；SDK 内的 `@ohos.bundle.bundleManager.d.ts`、`bundleManager/BundleInfo.d.ts`、`toolchains/modulecheck/app.json`。
- iOS：[Configuring your app to use alternate app icons](https://developer.apple.com/documentation/xcode/configuring-your-app-to-use-alternate-app-icons)（已核对 Apple 文档 JSON 原文）。
- Android：`<activity-alias>` 元素文档与 `attrs_manifest.xml` 的 `AndroidManifestActivityAlias`；社区实践 `https://xckevin.com/blog/dynamic-launcher-icon-entry-switching/`（入口治理）、`https://juejin.cn/post/7642259583248302121`（activity-alias 用法）。后两篇仅作背景，结论以上面的平台接口为准。
