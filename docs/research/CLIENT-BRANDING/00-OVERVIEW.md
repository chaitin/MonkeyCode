# 客户端 OEM 定制：总览

> 配置更新：本总览记录旧方案；当前字段、主题 schema 与联系区域行为见 [v2 契约](02-PROFILE-CONTRACT.md#当前构建契约v2)。

> 2026-11-23 · 把本目录[十份分册](README.md)压缩成一份可通读的总览；分册内容不做删改，两者有冲突时以分册为准。
> 这是**方案**，不是完成记录；实施状态以各分册正文标注为准。所有结论来自静态阅读源码，未做真机验证、未实际出包。

## 0. 一页纸结论

客户端品牌分两条**互不替代**的链路：

| 链路 | 决定什么 | 何时生效 | 谁能改 |
|---|---|---|---|
| **构建期固化**（`oem/<id>/` profile） | 图标、应用显示名、安装器名、托盘、启动页、默认服务器地址、更新源、锁定开关、技术支持信息 | 打包时写进安装包 | 只能重打包 |
| **运行期下发**（`GET /api/auth/v1/branding`） | 应用内产品名、团队名、Logo | 登录前后读服务端 | 部署方改配置 |

一句话：**图标、名字、安装器、更新源这些「系统能看到的东西」只能构建期定；界面里的产品名、团队名、Logo 交给服务端。**

原因是一个物理约束：桌面图标写在可执行文件与 `.app` 资源里，手机图标与启动器名由系统缓存，
运行时没有接口能改（iOS 的 `setAlternateIconName` 能换图标但**改不了名字**，且每次弹系统提示）。

交付形态：一个 profile 出全套安装包，再打成一个**资源包**交给服务端导入与分发，客户端凭**内嵌公钥**验证更新来源。

```text
oem/<id>/brand.json + 素材
        │  oem:apply 按平台注入
        ▼
  各端安装包（桌面 / Android / iOS / HarmonyOS）
        │  client-release 打包 + 签名
        ▼
  monkeyai-client-<id>-<version>.zip  →  服务端导入（验签）→ 分发 → 客户端（验签）
```

## 1. 能定制什么，明确不做什么

> 分册：[01-CONTENT-INVENTORY.md](01-CONTENT-INVENTORY.md)

### 1.1 可定制（14 项）

| # | 内容 | 桌面 | 手机 | 运行期可覆盖 |
|---|---|---|:--:|---|
| A1 | 应用图标 | Win / mac / Linux | Android / iOS / HarmonyOS | 否 |
| A2 | 应用显示名（启动器 / Finder / 菜单） | 三者 | 三端 | 否 |
| A3 | 安装器名（安装、卸载、快捷方式） | NSIS 26 种安装语言 | — | 否 |
| A4 | 托盘图标与提示 | 三平台 | — | 否 |
| A5 | 启动页（图标 + 名称 + 标语） | 无独立启动页 | 三端 | 否 |
| A6 / A7 | 应用内产品名 / 团队名 | 构建期值 | 构建期值 | **是**（服务端，见 [§1.3](#13-运行期链路先显示构建期值服务端有值再覆盖)） |
| A8 / A9 | 默认强调色 / 背景图 | 是 | 是 | 是（服务端 / 用户，受锁） |
| A10 | 锁定开关（禁止用户改外观） | 是 | 是 | 否 |
| A11 | 应用内 Logo | 构建期值 | 构建期值 | **是**（服务端，见 [§1.3](#13-运行期链路先显示构建期值服务端有值再覆盖)） |
| A12 | 默认服务器地址（登录页预填） | 是 | 是 | 是（用户可改，历史优先） |
| A13 | 客户端更新源 | 是 | 是 | 否（仅环境变量例外） |
| A14 | 技术支持联系方式（受限 Markdown） | 是 | 是 | 否 |

### 1.2 明确不做（改了会连带崩一串）

| 项 | 位置 | 为什么不动 |
|---|---|---|
| `productName`（exe 名 / 安装目录 / `.app` 名） | `apps/desktop/electron-builder.yml:6` | `scripts/package.mjs` 有十五处靠它定位产物；`writePackageChecksums` 与 `stageUpdateFeed` 又按 `artifactNamePrefixes` 过滤文件 |
| `appId` / Bundle ID / 包名 / `bundleName` | `electron-builder.yml:5`、`mobile/android/app/build.gradle:92` 等 | 牵连数据目录、钥匙串、推送 topic、更新通道、`publisherName` 校验 |
| URL scheme `monkeyai` / `monkeyai-mobile` | `electron-builder.yml:7-10`、iOS `Info.plist:33-38` | OAuth 回调与服务端登记耦合；两品牌同机会互抢深链 |
| OAuth client id / redirect URI | `mobile/src/config.ts:34-35` | 需服务端同步登记 |
| 更新**通道** `publish.channel` | `electron-builder.yml:207` | 固定 `latest`；多品牌靠**不同源目录**隔离，不靠 channel |
| 命名主题 `century-blue` / `textured-gray` | `apps/web/src/shared/prefs/store.ts:13` | 设计资产，按客户开主题会失去一致性 |
| 模型厂商 Logo | `mobile/src/components/ModelIcon.tsx` | 第三方素材，不是产品品牌 |

> 注意区分：更新**地址**可定制（`brand.json` 的 `update.url`），更新**通道**不可。
> `GenericProvider` 的 channel 只影响索引文件名，不改变目录——用 channel 做品牌隔离会在同一目录堆多份索引。

### 1.3 运行期链路：先显示构建期值，服务端有值再覆盖

三项（产品名、团队名、Logo）共用一条**三态**链路。关键在第一态：**不是空白，是构建期固化值**。

```text
启动 / 离线 / 探针失败   →  构建期 OEM 值（同步可得，首帧就画出来）
服务端有可用值           →  服务端值（in-place 替换，不出现空白再跳出）
服务端值缺失或等同内置默认 →  构建期 OEM 值
```

这条链路有一个**必须先处理的冲突**：服务端在「未配置」时返回的是**非空默认值**
（`internal/identity/branding.go:14-15`：`workspace_name = "Monkey AI"`、`product_name = "MonkeyAI"`），并不是空串。
所以「服务端有值就用」这句直译会得到反效果——**客户装了长亭酒肆的包、连到一台没配品牌的服务器，界面会显示「MonkeyAI / Monkey AI」**。

两种解法，建议都做：

| # | 做法 | 归属 | 说明 |
|---|---|---|---|
| A（过渡，客户端） | 把服务端值等于**内置默认集合**视为「未配置」，回落构建期值 | 本仓库 | 不动服务端，立即可用；默认值改动后要同步这个集合，须集中一处维护 |
| B（正解，服务端） | 未配置时返回空串，或加 `customized: bool` | 服务端仓库 | 语义干净；**需跨仓授权**，本轮只记录缺口不实施 |

下表是 A 的精确规则，两端共用同一份判定：

| 字段 | 采用服务端值的条件 | 否则 |
|---|---|---|
| 产品名 | `product_name.trim()` 非空 **且** 不在内置默认集合（`MonkeyAI`、`百智办公` 及其大小写变体） | 构建期 `names`（按界面语言） |
| 团队名 | `workspace_name.trim()` 非空 **且** 不等于 `Monkey AI` | 构建期 `team`；仍为空则**隐藏该行**（与现网一致） |
| Logo | `logo_url` 通过既有校验且解码成功 | 构建期 Logo（[02 §2.3](02-PROFILE-CONTRACT.md#23-素材要求) 新增的 `logo.png`；缺省由 `icon-1024.png` 派生） |

⚠️ 三条容易写错的地方：

1. **团队名不能只做 `||` 合并。** `useBranding.ts:23` 现在只对 `productName` 做「留空则回落」，`workspaceName` 与 `logoDataUrl` 都直接用服务端的——这就是「OEM 包显示出 Monkey AI」的直接原因。
2. **Logo 要分开判断「请求失败」与「服务端没有 Logo」。** 前者保留构建期 Logo 并允许下次重试；后者稳定使用构建期 Logo，不要每次进页面重探。
3. **不要为了「先显示构建期值」加阻塞式 loading。** 构建期值同步可得，界面首帧就该画出来；服务端值到了只做一次替换。

请求约束不变：不带凭据、不跟随重定向、禁缓存、JSON ≤64 KiB、总超时 5 秒，结果按服务器地址缓存 60 秒。

### 1.4 两端的现状差异

| 项 | 桌面 | 手机 |
|---|---|---|
| 构建期产品名 | `packages/host-bridge/src/branding.ts` 的 `defaultBranding(locale)` 已读 `__MONKEYAI_OEM__` | `mobile/src/lib/app-name.ts:12-13` 已读 `OEM.names` |
| 服务端产品名覆盖 | 已有（`useBranding.ts` 合并） | **没有**：`appName()` 只返回构建期值，服务端产品名从未被消费 |
| 构建期团队名 | `defaultBranding` 返回 `workspaceName: oem.team[...]` | `mobile/src/oem.ts:69` 的 `oemTeam()` 已就绪，**但界面没接** |
| 服务端团队名 | 有，但没有回落 | `account-groups.ts` 有，失败时回落到 **host 字符串**，不是 OEM 团队名 |
| 构建期 Logo | **没有**：`BrandLogo.tsx` 硬编码 `@monkeyai/ui/assets/logo.png`，与 profile 无关 | **没有**：`splash-icon.png` 是独立 tracked 文件，OEM 脚本不写它 |
| `winkLogo` | 声明在 `oem.ts:16`，`BrandLogo` 从未读取 | 未使用 |

这一轮实际要补的：

- **桌面**：`useBranding.ts` 的三字段合并（含内置默认集合判定）；`BrandLogo` 接受构建期 Logo 并接上 `winkLogo`。
- **手机**：`parseBranding` 扩展 `logo_url`；新增与 `account-groups` 同构的品牌 store；应用内产品名按三态取值；`accountTeamName` 的最后一档从 host 改为 OEM 团队名。
- **构建侧**：`oem:apply` 要把 profile 的 Logo 写到两端各自的读取路径（见 [03 §D1.1](03-DESKTOP-INJECTION.md#d11-构建期-logo-与-winklogo)、[04 §4.4](04-MOBILE-INJECTION.md#44-m4react-native-js-层)）。

## 2. profile 契约

> 分册：[02-PROFILE-CONTRACT.md](02-PROFILE-CONTRACT.md)

### 2.1 目录

```text
oem/
  default/                   现网品牌；必须零行为变化
  chaitin-tavern/            示例客户（已入库）
    brand.json
    icon-1024.png            唯一图标源图
    icon-foreground.png      鸿蒙分层前景（RGBA，必须有透明区）
    icon-background.png      鸿蒙分层背景（RGB，不能有 alpha）
    background.webp          ≤1600px 长边、≤1.4 MB
    logo.png                 512、RGBA、透明背景（应用内 Logo；缺省由 icon-1024 派生）
  keys/<keyId>.pub           更新信封公钥（公开，无秘密）
  generated/<id>/            oem:apply 产出，gitignore
    brand.json               构建期内联常量
    desktop/                 electron-builder.yml、icons/、mac/、nsis/、oem-manifest.json
```

profile 是**要交付的资产**，因此入库；`generated/` 全部由脚本产出并 gitignore。

### 2.2 `brand.json`

```jsonc
{
  "schema": 1,
  "id": "bankx",
  "names":   { "zh": "某某银行办公", "en": "BankX Work" },
  "tagline": { "zh": "企业级 AI 办公工作台", "en": "Enterprise AI Workbench" },
  "team":    { "zh": "某某银行", "en": "BankX" },
  "server":  { "url": "https://ai.bankx.example" },
  "update":  { "url": "https://updates.bankx.example/monkeyai" },
  "support": { "zh": "**技术支持**…", "en": "**Support**…" },
  "accent": "#1F5FA9",
  "background": { "file": "background.webp", "opacity": 20, "blur": 3 },
  "logo": { "file": "logo.png" },
  "allowUserAccent": false,
  "allowUserBackground": false,
  "winkLogo": false,
  "identity": { "inherit": true }
}
```

校验分两级：基础（可解析、id 与目录一致、必填与类型、字符集与长度）+ `--strict`（hex 合法、素材规格与体积、
NSIS 敏感字符、URL 规则、support 语法白名单）。`names` 禁止双引号、`$`、花括号与换行——
NSIS 的 `LangString` 用双引号包裹，`$` 是转义前缀。

### 2.3 CLI

```sh
node scripts/oem.mjs verify  --brand bankx --strict      # 校验 profile 与素材
node scripts/oem.mjs apply   --target desktop --brand bankx
node scripts/oem.mjs apply   --target mobile  --brand bankx
node scripts/oem.mjs restore --target mobile             # git checkout -- 还原
node scripts/oem.mjs list
```

| 退出码 | 含义 |
|---|---|
| 0 / 1 / 2 / 3 / 4 | 成功 / 用法错误 / profile 校验失败 / `--check` 有差异 / 写入失败 |

`apply` 会写 `oem/generated/<id>/oem-manifest.json`（含素材 sha256 与规范化后的 brand），
打包后以 `Resources/oem-manifest.json` 进产物，供读回比对。

### 2.4 两个地址字段的语义边界

| 字段 | 谁消费 | 用户能否改 | 落地 |
|---|---|---|---|
| `server.url` | 登录页地址输入框 | **能**，只是预填 | 桌面 `apps/web/src/features/auth/servers.ts:9`；手机 `IntroScreen.tsx:94`。**历史地址仍优先**，否则换环境验证会被莫名拨回 |
| `update.url` | electron-updater feed / 手机 `APP_RELEASE_URL` | 不能 | 桌面**两处都写**：打包期 `--config.publish.url`、运行期 `setupUpdater({override})`；手机一处：Babel 内联 |

`update.url` 必须是**目录**（不带 `release*.json`、不带平台段），拼接复用 `updateFeedUrl()`（`package-config.mjs:80`）
与 `releaseFileUrl()`（`mobile/src/update/protocol.ts:88`），不要另写一份。

### 2.5 `default` 必须零行为变化

用 `default` 出包，产物必须与改动前**逐文件摘要一致**（图标 PNG、NSH 展开结果、`InfoPlist.strings`、`string.json`）。
这条是所有后续分期工作的地基：任何偏差都说明注入逻辑改变了默认路径。逐文件清单见 [02 §2.9](02-PROFILE-CONTRACT.md#29-oemdefault-必须零行为变化)。

## 3. 桌面端注入（D1–D7）

> 分册：[03-DESKTOP-INJECTION.md](03-DESKTOP-INJECTION.md)

**核心约束：不改任何 tracked 文件。** 全部产物落 `oem/generated/<id>/desktop/`（gitignore），
这样 `scripts/release-gate.mjs:27` 的「工作区干净」门禁在 OEM 路径下继续成立。

| 层 | 手段 | 输出 |
|---|---|---|
| D1 Web | Vite `define`（标量）+ `emitFile`（背景图 1.4 MB 不能塞进 define） | `apps/web/dist/oem/background.webp` |
| D2 主进程 | electron-vite `define`，只传名称/标语/团队 | `out/main` |
| D3 打包配置 | `js-yaml` 读原 YAML → 结构化替换 → 写副本，`--config` 指向它 | `generated/<id>/desktop/electron-builder.yml` |
| D4 安装器 | NSH `!include` + 两个 `!define`，复用现有 26 语言宏 | `nsis/brand-installer.nsh` |
| D5 图标 | `scripts/brand.mjs --source --out` | `icons/`（含托盘 18/36） |
| D6 更新源 | 打包期 + 运行期两条 | `app-update.yml` 与内存 feed |
| D7 联系卡片 | `SupportContacts` 内部判断，命中则渲染受限 Markdown | — |

### 3.1 一处改，五处跟随

`apps/desktop/src/main/locale.ts:13` 是主进程产品名的唯一来源，改成读 `__MONKEYAI_OEM__.names` 之后，
窗口标题、托盘提示、托盘菜单、应用菜单、更新通知标题**一行都不用改**。

需要单独处理两处：`desktop-entry.ts` 的 `NAME_ZH`（`:33`）与 `COMMENT`（`:37`）是两个独立常量，不经过 `productName()`。

### 3.2 不可替换的字段

`appId`、`productName`、`artifactName`、`protocols`、`publish` 一律不动。
`nsis.shortcutName` / `uninstallDisplayName` 引用 `$(monkeyaiName)`，由 D4 提供的实际值在**运行时**展开——
所以同一份安装包在不同语言系统上装出不同名字。

⚠️ `electron-builder --config` 指向副本时，`icon` 与 `extraResources.from` 的相对路径基准（app 目录 vs 配置文件目录）
官方没写清楚，需用 `--dir --no-update` 实测一次，结论写进 `oem/README.md`；必要时生成绝对路径。

## 4. 手机端注入（M1–M4）

> 分册：[04-MOBILE-INJECTION.md](04-MOBILE-INJECTION.md)

手机端**做不到**像桌面那样全部外置：三端的图标与名称只能由各自工程系统从固定路径读取
（Android `res/`、iOS `Images.xcassets/` 与 `*.lproj/`、鸿蒙 `AppScope/resources/`）。
因此采用**原地重写 + 三道命令**：`apply` → 构建前 `verify` → 构建后 `restore`。

| 平台 | 写入的 tracked 文件 | 关键点 |
|---|---|---|
| Android | `res/values*/strings.xml`、`mipmap-*/`、`drawable/splash_background.xml`、`values/colors.xml` | 不改 `mipmap-anydpi-v26/ic_launcher.xml` 与 Manifest（它们引用资源名）。不用资源 overlay——同名资源优先级错了会**静默**出成默认品牌 |
| iOS | `Info.plist`、`*.lproj/InfoPlist.strings`、`Images.xcassets/` | storyboard 只改一次为占位符（`__OEM_LAUNCH_NAME__`），之后零写入 |
| HarmonyOS | `AppScope` / `entry` 的 `string.json`、`media/` | 分层图标**必须**前景+背景两张；两处声明（`app.json5` 与 `module.json5`）要指向同一资源名 |
| RN JS | `mobile/app.json`、`assets/oem/background.png` | Babel 内联 `APP_OEM_ID` / `APP_OEM_JSON`，**缓存键必须含 brandId** |

⚠️ 三条最容易踩的：

1. **`InfoPlist.strings` 要写两个键**：`CFBundleDisplayName` 只影响主屏与 Finder，系统「设置 → 应用」与推送标题读 `CFBundleName`。
2. **Gradle 任务输入要加 `appOemId`**：否则自托管 runner 残留的 `app/build/` 会让 bundle 任务 up-to-date，装出来还是上一个品牌的 JS。
3. **Android 改 `applicationId` 不能动 `namespace`**：后者改了等于重建整个 `java/com/chaitin/monkeyai/` 目录。

## 5. 默认外观与锁定

> 分册：[05-DEFAULT-APPEARANCE.md](05-DEFAULT-APPEARANCE.md)

```text
服务端 branding（若下发 accent / background）
   > 构建期 OEM 值
   > 用户显式选择（仅 allowUser* = true 时参与）
   > 内置默认
```

「锁」的语义是**不读用户值**，不是删除用户值；界面**隐藏**而不是灰显（灰显会让人反复点、以为是 bug）。

两个必须避开的静默失败：

| 坑 | 现象 | 正确做法 |
|---|---|---|
| 品牌 hex 写进 `data-accent` | 全部 `var(--primary)` 落到兜底值，界面失色 | 复用已有的 `data-accent='custom'` + 内联 CSS 变量通道（`theme.css` 的选择器只认八档预设） |
| 品牌背景塞进 `prefs.customBackground` | `sanitize()` 每次启动静默丢弃，「设置了重启就没」 | 新增独立字段 `brandBackground`，不走 `isCustomBackground` 校验 |

锁定开关**两端都不经过服务端**：这是构建决策。否则客户可以拿通用包 + 改服务器配置绕过去。
技术支持信息同理——它是客户对外的服务承诺，不该被部署方改掉。

## 6. 打包与 CI

> 分册：[06-BUILD-PIPELINE.md](06-BUILD-PIPELINE.md)、[07-CI-WORKFLOW-DISPATCH.md](07-CI-WORKFLOW-DISPATCH.md)

### 6.1 桌面出包顺序

`scripts/package.mjs` 在 `verifyDiskSpace` 之前插两步：`oem:verify --strict`（早失败，别浪费 40 分钟）→ `oem:apply --target desktop`；
随后 web build 与 desktop build 各加 `MONKEYAI_OEM_PROFILE`，electron-builder 加 `--config oem/generated/<id>/desktop/electron-builder.yml`。

更新源优先级：

```text
MONKEYAI_UPDATE_BASE_URL（发行参数，最高）
  > brand.json 的 update.url（OEM 默认）
  > 不传（沿用 yml 占位地址，只能本地试装）
```

### 6.2 手机只能走测试包路径

手机 `apply` 会写 tracked 文件，因此**不能**与 `release-gate`（要求干净工作区）共存。首版强制 `--no-update`、不打 tag。

### 6.3 五道产物门禁（G1–G5）+ 三道工作流门禁（W1–W3）

| 门 | 检查 | 现成工具 |
|---|---|---|
| G1 | profile 与素材（打包前，`--strict`） | `oem:verify` |
| G2 | 产物内嵌 manifest：读 `Resources/oem-manifest.json` 比对 `id` | 与 `build-info.mjs:53` 同套路；**两处白名单要加** `package-manifest.mjs:85` 的 `COMMON_ENTRIES` |
| G3 | 图标：`.icns` 容器 / `.exe` 资源 / APK 解包比对 | `package-icons.mjs:43`、`pe-file.mjs`、`aapt` |
| G4 | 显示名：PE 版本资源 / `PlistBuddy` / `aapt dump badging` / HAP `module.json` | 项目里都有 |
| G5 | **应用内三态**：连一台未配置品牌的服务端，断言界面显示 profile 的值 | 只能端到端跑；单测覆盖不到「服务端返回默认值」这个形态 |
| W1–W3 | prepare 阶段校验、构建前断言注入结果、上传前从产物读回 | `.github/workflows/build.yml` |

G4 是唯一能证明「装出来的确实是这个客户品牌」的检查；G5 是唯一能证明「服务端没配品牌时不会露出厂商默认值」的检查。

### 6.4 CI 触发

在现有 `build.yml` 加 `workflow_dispatch` 输入 `oem-profile`（用 `string` 而非 `choice`：加客户只需新增目录，不用改工作流）。六个改动点：

| # | 位置 | 改动 | 空值时 |
|---|---|---|---|
| 1 | inputs | 加 `oem-profile` | 无影响 |
| 2 | 工作流 `env` | `MONKEYAI_OEM_PROFILE` | 空串 = default |
| 3 | `concurrency.group` | 追加 profile 后缀 | **必须改**，否则 OEM 构建会取消正在跑的发行构建 |
| 4 | 四处签名判定 | 条件再要求 profile 为空 | 与现在一致 |
| 5 | 各 job | 前置 `oem:apply` + 平台 env | 等价 default |
| 6 | WebDAV 上传 | `ARTIFACTS_WEBDAV_PREFIX` 优先取 `builds/oem/<profile>` | 与现在一致 |

⚠️ 工作流**不要**把 profile 塞进版本号目录（`webdavDestination` 要求版本目录匹配 `^v?\d+\.\d+\.\d+$`），
**不要**改 `artifactName`（校验链与更新索引都按它过滤）。不同 profile 靠**目录**隔离。

## 7. 资源包与更新分发

完整设计见 [10-CLIENT-RESOURCE-PACK.md](10-CLIENT-RESOURCE-PACK.md)。这里是要点。

### 7.1 为什么需要它

两端现在都能从任意 HTTPS 目录取更新，但完整性与内容**同源**：源被换掉时 sha256 跟着换，校验必然通过。

| 端 | 现有兜底 | 实际强度 |
|---|---|---|
| Windows | Authenticode + `publisherName` 核对 | 好 |
| macOS | Team ID 核对 | 好 |
| Linux | 无 | **裸奔** |
| Android | 摘要 + 包名 + 版本码 | **签名兼容校验当前关闭**（`AppUpdateModule.kt:42` 的 `VERIFY_SIGNATURE_COMPATIBILITY = false`） |

所以要做的是把**凭证与内容分离**：哈希写在客户端内嵌公钥能验证的**签名信封**里。

### 7.2 三个信任根

> 看不懂「签名信封」是什么、为什么它能防篡改，先读 [10 §10.2 末尾的通俗版](10-CLIENT-RESOURCE-PACK.md#用大白话再说一遍)。


| 根 | 防什么 | 谁持有 |
|---|---|---|
| **ES256 签名信封**（流水线私钥） | 源被篡改/接管、跨品牌替换、跨 feed 替换、降级重放 | 只有 CI |
| **平台代码签名** | 装上一个不是我们签的可执行文件 | 公司/客户签名流程 |
| **内容寻址**（sha256 + `CHECKSUMS.sha256`） | 传输损坏、包内文件缺失 | 打包器 |

**服务端不持有私钥、永不签发。** 客户实例被完全接管时，攻击者最多让客户端收不到更新，无法推出一个客户端会接受的版本。

### 7.3 资源包结构

```text
monkeyai-client-<brand>-<version>.zip
├── release.json / manifest.json / CHECKSUMS.sha256
└── client/<brand>/
    ├── android/{trust.json, release-android.json, *.apk}   手机 feed 与产物
    └── win/x64/{trust.json, latest.yml, *.exe, *.blockmap}  桌面 feed 与产物
         linux/x64|arm64/、mac/arm64/、win7/x64/… 同构
```

四条硬规则：**包内相对路径就是分发 URL 的相对路径**（服务端不做重映射）；**一个 feed 一个目录**，feed 与它引用的产物同目录；
**信封与 feed 同目录，一律叫 `trust.json`**（不再有 `trust-<platform>.json` 后缀）；
**只装 Android 与桌面包，iOS / 鸿蒙不进包**——它们走 App Store 与应用市场，OEM 构建不要给它们注入 `APP_RELEASE_URL`。

`update.url` 语义**完全不变**——仍是不含平台段的上传根。这是能复用现有分发链的前提。

### 7.3.1 先看清它挡不住什么

这个机制保护的是**「已装客户端如何拿到下一个版本」**，不是「这个包本身是谁给的」。两类边界必须提前说清：

| 挡不住 | 说明 |
|---|---|
| **初次安装** | 用户第一次装的那个包，验签代码还没运行，什么都没验。只靠分发渠道 + 平台签名（Android 只校验「被某个证书签过」，不校验是不是我们的证书）。首包必须靠交付规范：客户内网 / 专属下载页 + 手工核对 SHA256 |
| **整条 feed 被删** | 只删一个平台目录（信封 + feed + 产物一起删）时，包内仍然自洽，服务端看不出少了一个平台。补救：信封 payload 里写 `release.feeds` 全集，导入时比对 |

完整的五类边界（含 blockmap 未绑定、旧信封重放、手动侧载）见 [10 §10.3.1](10-CLIENT-RESOURCE-PACK.md#1031-这个机制挡不住什么)。

### 7.4 信封

```jsonc
{
  "schema": 1, "alg": "es256", "key_id": "client-release-v1",
  "payload": "<base64(payloadJSON)>",
  "signature": "<base64(64 字节 r||s，P1363)>"
}
```

payload 绑定：`brand`、`feed`、`version` / `version_code`、`issued_at` / `not_after`、
`document{file,sha256,size}`、`artifacts[{name,sha256,sha512,size,signature}]`，外加 `build{workflow,run_id,commit}` 供溯源。

六条必须写死的规则：

1. **公钥内联，不从网络取。** 内联形态是 `{keyId: base64(SPKI DER)}`（PEM 在 Hermes 里转义易错）。
2. **一个 feed 一个信封**——否则只出 Windows 的包会把 Android 的信封顶掉。
3. **签名覆盖 `brand`**：多品牌共用一把密钥，不绑 brand 就能把 A 客户的签名喂给 B 客户的设备。
4. **三段哈希都要对上**：信封 → feed 文档字节 → 下载产物。缺一段就有空子。
5. **不降级**：只接受 `version_code > 已安装版本`，并落盘 `(version_code, issued_at)` 下限，挡住重放旧信封。
6. **有效期** `not_after = issued_at + 400 天`：让被塞进来的旧包在时间上自然失效。

### 7.5 验签算法：ES256，手机用系统能力

**手机端首版不引任何 JS 密码学库，一律用操作系统自带的验签。** 这条直接决定信封算法是 **ES256（ECDSA P-256 + SHA-256）**：
P-256 是三端系统 API 都原生支持、且不需要额外实现的唯一曲线。

本轮资源包只含 Android（iOS / 鸿蒙走商店），所以实际只有 Android 走这条路；但算法按**三端通用**来选，
以后要把这两端加回来时不用换钥、重签全部历史版本。

| 端 | 系统能力 | 可用性 |
|---|---|---|
| Android | `Signature.getInstance("SHA256withECDSA")` | 全部版本（API 1 起） |
| iOS | `SecKeyVerifySignature`（`.ecdsaSignatureMessageX962SHA256`） | iOS 10+ |
| HarmonyOS | `cryptoFramework.createVerify("ECC256|SHA256")` | API 9+ |
| 桌面 | `node:crypto` 的 `crypto.verify("sha256", …)` | 已有依赖 |

三个必须处理的差异：

1. **编码**：系统 API 要 **DER**，信封统一存 **P1363**（64 字节定长，无最短编码歧义），原生侧各转一次。
   转换只有十几行、零依赖，比引库更安全，也避开「r 高位为 1 时补 0 写错」这个典型坑。
2. **公钥**：统一 SPKI，但内联成 base64 DER（三端 API 最终都要 DER）。
3. **不要自己实现 ECDSA**——走系统实现正是这条路线的主要收益，验签逻辑随系统安全更新维护。

桌面不要为省事保留 Ed25519：两套算法就是两把私钥、两套流水线分支。

### 7.6 服务端导入

复用现有分块上传与 `preview → import` 事务链，新增 `internal/clientrelease` 分区（接口形状照 `DesignCatalog`）。

解析顺序本身就是防线：ZIP 安全 → 严格解码 → 身份 → **验签** → 载荷 ↔ manifest 头 → 逐文件哈希 → feed 自洽 → CHECKSUMS → 有效期。

| 类别 | 检查 | 失败码 |
|---|---|---|
| 来源 | 受信 keyId、`alg=es256`、sig 64 字节、payload 严格 base64 | `client_signature_invalid` |
| 内容 | 每个 document / artifact 的 size 与 sha256 相符，无多余或缺失文件 | `client_package_mismatch` |
| 一致性 | manifest 头 == 载荷；feed 文档 == `artifacts`；信封路径 ↔ feed | `client_package_inconsistent` |
| 完整性 | 每个载荷的 `release.feeds` 与 manifest 头列出的 feed 集合相等 | `client_package_incomplete` |
| 时间 | 有效期窗口 | `client_release_expired` |
| 幂等 | `(brand, descriptor_digest)` 已存在 → `already_imported` | — |

⚠️ **CHECKSUMS 必须自己校验**：服务端的 agent 分区并不校验它（`package_test.go:39` 直接把内容写成
`unchecked file checksums`），只有 design 分区逐文件核。client 分区按 design 那一档做，
否则「压缩包被截断一半」会一路走到存储层。

**导入后文件去哪了**：大文件（APK / exe / zip / AppImage / blockmap / 信封 / feed）进**对象存储**，
键为 `client/sha256/<hex>`（内容寻址，跨版本跨品牌天然去重，写一次即不可变）；
元数据与已验签载荷进 **PostgreSQL** 三张表 `client_releases` / `client_release_feeds` / `client_release_files`。
信封 payload 存在 `client_release_feeds.payload`（jsonb），分发时直接从库里取，不再回对象存储。
撤回是改 `status = revoked`，该 release 的所有路径立刻 404。详见 [10 §10.6](10-CLIENT-RESOURCE-PACK.md#106-服务端导入)。

### 7.7 服务端分发

```text
GET|HEAD /api/v1/updates/{brand}/*
```

不经过 `RequireAgent`（客户端登录前就要检查更新）。**用通配，不要写两条参数名不同的路由**——
chi 把同位置的 `{a}` 与 `{b}` 视为冲突模式，注册时会 panic。

取数**先按 feed 定 release，再在 release 内取路径**，而不是「按路径取最高版本」：后者会让
「信封来自 r2、feed 来自 r3」的跨版本拼接成为可能，表现是「检查更新一直报签名错」，很难排查。

| 路径 | Cache-Control |
|---|---|
| `trust.json`、`latest*.yml`、`release-*.json` | `no-cache` + ETag（换版本必须立刻可见） |
| 安装包与 blockmap | `public, max-age=31536000, immutable`（路径带版本） |

Range/条件请求**不要重写第三份**：`designcatalog/files.go:87` 的 `serveObject` 已处理单段/多段 Range、
`If-None-Match`、416 与 `Content-Range`。AppImage 差分下载依赖多段 Range 的正确性。

nginx 需在现有 catch-all 之前插一段 `location ^~ /api/v1/updates/`（`proxy_buffering off`、30m 超时、关日志）。

### 7.8 客户端取更新

| 端 | 做法 | 关键点 |
|---|---|---|
| 桌面 | `electron-updater` 的 `provider: 'custom'`（`providerFactory.js:56`），继承 `GenericProvider`，在 `getLatestVersion` 里先验信封再解析 | `resolveFiles` 与下载器的 sha512 校验都不动 |
| 手机 | 在 `decodeRelease` 之前加一层：取 `android/trust.json` → 原生验签 → 取 `android/release-android.json` → 比对文档哈希 → 交给 `decodeRelease` | `decodeRelease` 一行不改；feed 基址从品牌根改为 `android/`；信封与 feed 的 ETag 分开存 |

⚠️ 两个必须注意：

- `json()` 在 304 时复用的是缓存对象，**哈希要对实际交给 `decodeRelease` 的那份字节算**（缓存里一并存 sha256），
  不能对 `JSON.stringify` 的结果算——键序不稳定。
- 验签失败要成为**独立状态**（建议 `ErrorCode.updateUntrusted`），不能和「网络失败」混在 `state: 'error'`，
  否则运维无法区分「源挂了」和「有人在喂假包」。

兼容策略：`default` profile 继续指向旧的无签名目录，取信封会 404 → 退回现有行为并记一条日志。
是否允许退回由构建期开关 `requireSignedUpdate` 决定（OEM 包 `true`，现网包 `false`）。

## 8. 风险清单（按严重度取前 12）

> 分册：[08-RISKS-AND-ROLLOUT.md](08-RISKS-AND-ROLLOUT.md)

| # | 风险 | 缓解 |
|---|---|---|
| 1 | 两品牌共用 `appId` → 同机互覆盖安装、钥匙串与数据目录共用、更新 feed 抢同一个 | 首版明确「一机一品牌」 |
| 2 | 手机端写入 tracked 文件后忘记 restore | `oem:verify` 前置 + `oem:restore` + OEM 单独 CI |
| 3 | Babel / Metro 缓存 → 换品牌后名字图标不更新 | 缓存键加 brandId，`build.mjs` 默认 `--reset-cache` |
| 4 | 品牌 hex 写进 `data-accent` → 界面整体失色 | 复用 `custom` 通道 |
| 5 | 品牌背景塞进 `prefs.customBackground` → 每次启动静默丢弃 | 独立字段 |
| 6 | 客户只给一张图标 → 鸿蒙市场驳回 | `--strict` 强制三张 |
| 7 | 把 `update.url` 当完整文件地址 → 永远收不到更新 | 必须是目录；沿用 `updateFeedUrl` 拼接 |
| 8 | 只写 `app-update.yml` 不传运行时 override → 运维设了环境变量就静默指向别处 | 两处都写 |
| 9 | `server.url` 覆盖历史地址 → 换环境验证被拨回 | 只改「无历史」那一档 |
| 10 | support 里写 `mailto:` / `tel:` → 桌面点了没反应（`openExternal` 只放行 http(s) 且吞错误） | 构建期拒绝 |
| 11 | 给 profile 独立 Bundle ID 却没动 `productName` / 数据目录 → 同机互删文件 | 要么一起改，要么明确不共存 |
| 12 | 改了 Bundle ID 但没改 `MAC_RELEASE_REQUIREMENT` → 发行验证必然失败 | 见 [§9](#9-按-profile-独立-bundle-id评估未实施) |

## 9. 按 profile 独立 Bundle ID（评估，未实施）

> 分册：[09-BUNDLE-ID-SPLIT.md](09-BUNDLE-ID-SPLIT.md)

结论：**桌面只有 macOS 会真正受影响；手机改 appId 等于换一个新产品**。

- macOS：`scripts/package.mjs:199` 的 `MAC_RELEASE_REQUIREMENT` 写死 Bundle ID，改 ID 必然失败。
- Windows / Linux：安装目录由 `productName` 决定，更新源只读 `app-update.yml`；
  但 NSIS 卸载 GUID 是 appId 的 UUIDv5，所以 appId 变了会出现两条卸载记录指向同一目录——卸载一个会删掉另一个的文件。
- Android：只能改 `applicationId`，不能动 `namespace`；市场上视为全新应用，需新建记录、重新备案。
- iOS / 鸿蒙：证书可复用，**Provisioning Profile / `.p7b` 必须新建**，商店记录与审核重来。

建议分两步：桌面先支持 appId 后缀（同时改 `executableName` 与数据目录）；手机只在真正需要独立上架的客户上做。

## 10. 分期

> 分期与验收的完整版见 [08 §8.2](08-RISKS-AND-ROLLOUT.md#82-分期)。

| 阶段 | 内容 | 验收 |
|---|---|---|
| **P0** | `oem/` 契约 + `scripts/oem.mjs` + `default` profile | 用 `default` 出包，产物与改动前**逐文件摘要一致** |
| P1 | 桌面显示面：主进程名、配置副本、NSIS、图标 | 安装后图标/名称/托盘/安装器正确 |
| P2 | 桌面 Web 注入 + 默认外观与锁定 + **三态合并（名称/团队名/Logo）** | 设置页控件随 flag 显隐；服务端未配品牌时显示构建期值 |
| P3 | Android 最小集 | 启动器名称与图标正确 |
| P4 | iOS + HarmonyOS | 出 IPA / HAP |
| P4.5 | 技术支持 Markdown | 空值时与现在逐像素一致 |
| P5 | 手机品牌背景、Logo、锁定开关、三态品牌 store | 真机确认；服务端未配品牌时显示构建期值 |
| P6 | 门禁 G2–G5 / W1–W3 | `pnpm check` 绿 |
| P7 | CI 手动触发入口 | 出一个完整 profile |
| **C0** | `oem/keys/` + `client-release.mjs`（打包/签名/`--verify`）+ 负例 | 同输入两次打包字节一致；负例全部失败 |
| C1 | 服务端 `clientrelease` 分区 | 篡改包在预览阶段 400 |
| C2 | 分发路由 + Range/ETag + nginx | `Range` 返回 206；撤回后立刻 404 |
| C3 | 桌面自定义 provider | 伪签名进入 `updateUntrusted` |
| C4 | 手机系统 API 验签 | 三端真机；改一个字节被拒 |
| C5 | 撤回与运维页面 | 撤回后「已是最新」，不降级 |

**P0 必须是「零行为变化」**，否则后面每加一个品牌都在赌。

## 11. 验收口径

- [ ] `node scripts/oem.mjs verify --brand <id> --strict` 通过
- [ ] 桌面：图标、应用名、安装器名、托盘提示均为客户品牌；应用内名称仍随服务端变化
- [ ] 手机：三端启动器图标与名称正确
- [ ] 锁定时设置页不出现强调色/背景分区，并按 profile 默认值生效
- [ ] 登录页无历史地址时预填 `server.url`，有历史时仍用历史
- [ ] 更新检查指向 profile 的 `update.url`，`APP_OTA_REQUIRED=1` 时该字段非空
- [ ] 从产物读回的品牌与 profile 一致（G2–G5 / W3）
- [ ] 连一台**未配置品牌**的服务器，界面仍显示 profile 的产品名/团队名/Logo（G5）
- [ ] 冷启动首帧就显示构建期值，不出现空白或厂商默认名后再跳变
- [ ] `default` 产物与改动前逐文件摘要一致
- [ ] 资源包：`client-release --verify` 通过；篡改包在服务端预览被拒、在客户端被再拒

## 12. 待决策

| # | 问题 | 默认值 |
|---|---|---|
| 1 | `appId` / Bundle ID / URL scheme 是否按品牌独立？ | 继承（一机一品牌） |
| 2 | 手机端接受「原地写 tracked 文件 + verify/restore」？ | 接受 |
| 3 | 鸿蒙背景图首版降级为纯色？ | 降级 |
| 4 | OEM 签名路线 S1/S2/S3？ | S1（只出验收包） |
| 5 | Win7 兼容版纳入 OEM？ | 只支持强调色 |
| 6 | 客户是否自建更新源？ | 沿用公司统一更新根 |
| 7 | 技术支持信息只放设置页？ | 只放；反馈弹窗保留内置卡片 |
| 8 | 客户端更新是否强制要求签名信封？ | OEM 包强制；现网包允许退回无签名源 |
| 9 | 信封签名密钥全局一把还是每品牌一把？ | 全局一把 + keyId 轮换，品牌靠 payload 字段隔离 |
| 10 | 信封有效期？ | 400 天，随每次发布刷新 |
| 11 | 服务端「未配置」时返回非空默认值，客户端是否按默认集合判定为未配置？ | 是（选项 A）；同时记录服务端改成返回空串的缺口（选项 B，需跨仓授权） |
| 12 | 接受「服务端未配品牌的老部署，中文界面改显示客户品牌、团队名那行消失」这一行为变化？ | 接受（默认值泄漏不是有意设计） |

## 13. 未验证

全部结论来自静态阅读，以下均**未实测**：

- `electron-builder --config` 副本的相对路径基准
- `electron-updater` 的 `provider: 'custom'` 在本项目 Electron 39 / 6.8.9 下的实际行为（尤其与 `app-update.yml` 的优先级）
- 1.4 MB 静态背景图在三端 RN 的打包与读取
- 鸿蒙分层图标用客户素材后的实际审核结果
- 鸿蒙 RNOH 胶囊把 ArrayBuffer 透传给 `cryptoFramework` 的行为（是否需要 base64 中转）
- 三端系统验签 API 对 DER/P1363 的具体要求差异
- 1 GB 级资源包在 32 × 64 MiB 分块下的实际导入耗时
- 多段 Range 经客户 CDN 后的行为

## 附录：分册索引

| 文件 | 内容 |
|---|---|
| [01-CONTENT-INVENTORY](01-CONTENT-INVENTORY.md) | 可定制清单、注入时机、明确不做的项、硬编码分布 |
| [02-PROFILE-CONTRACT](02-PROFILE-CONTRACT.md) | 目录布局、`brand.json` 字段与校验、CLI 契约、地址语义、support 语法白名单 |
| [03-DESKTOP-INJECTION](03-DESKTOP-INJECTION.md) | 桌面 D1–D7 逐层落地 |
| [04-MOBILE-INJECTION](04-MOBILE-INJECTION.md) | 手机 M1–M4 逐层落地 |
| [05-DEFAULT-APPEARANCE](05-DEFAULT-APPEARANCE.md) | 优先级链、`custom` 通道、锁定传播 |
| [06-BUILD-PIPELINE](06-BUILD-PIPELINE.md) | 打包接线与五道产物门禁（G1–G5） |
| [07-CI-WORKFLOW-DISPATCH](07-CI-WORKFLOW-DISPATCH.md) | `workflow_dispatch` 出包、六个改动点、签名策略 |
| [08-RISKS-AND-ROLLOUT](08-RISKS-AND-ROLLOUT.md) | 26 条风险、分期、决策 |
| [09-BUNDLE-ID-SPLIT](09-BUNDLE-ID-SPLIT.md) | 独立 Bundle ID 的全链路影响 |
| [10-CLIENT-RESOURCE-PACK](10-CLIENT-RESOURCE-PACK.md) | 资源包结构、导入、分发、两端验签 |
| [../CLIENT-BRANDING.md](../CLIENT-BRANDING.md) | 品牌内容清单与 iOS 分发渠道对比（App Store / ABM / TestFlight / Ad Hoc…） |

> 冷知识：iOS 的 `CFBundleDisplayName` 只影响主屏与 Finder，系统「设置 → 应用」列表与推送标题读的是 `CFBundleName`。
> 所以品牌名必须在 `InfoPlist.strings` 里同时覆盖两个键，否则会出现「图标下改了、通知里没改」。
