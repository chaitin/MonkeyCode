# 三、桌面端注入实现

> 依赖 [02-PROFILE-CONTRACT.md](02-PROFILE-CONTRACT.md) 的 `brand.json` 与 `oem:apply --target desktop`。
> 涉及仓库：`apps/web`、`apps/desktop`、`apps/desktop-win7`、`packages/host-bridge`、`scripts/`。

## 3.0 三层结构与核心约束

```text
oem/<id>/brand.json
   │
   ├─ D1 Web 渲染层 ──→ Vite define + emitFile（apps/web/dist）
   ├─ D2 主进程 ─────→ electron-vite define（out/main、out/preload）
   ├─ D3 打包配置 ───→ 生成的 electron-builder.yml 副本
   ├─ D4 安装器 ────→ 生成的 generated-branding.nsh
   └─ D5 图标 ──────→ 生成的 resources 目录
```

**核心约束：不改任何 tracked 文件。** 桌面端所有注入产物落到
`oem/generated/<brand>/desktop/`（gitignore），打包时用 `--config` 指向生成副本。
这样 `scripts/release-gate.mjs:27` 的「工作区必须干净」门禁在 OEM 路径下继续成立。

## 3.1 D1：Web 渲染层

### 注入方式

`apps/web/vite.config.ts` 增加一个 OEM 插件，提供两件事：

1. **标量用 `define`**——名称、团队名、强调色、锁定开关。
2. **背景图用 `emitFile`**——1.4 MB 的图不能塞进 `define`，那会变成一个巨型 JS 字符串，
   让首包体积与解析都失控。

```ts
// apps/web/vite.config.ts（示意）
const oem = readOemProfile(process.env.MONKEYAI_OEM_PROFILE || 'default')

define: {
  __MONKEYAI_OEM__: JSON.stringify({
    id: oem.id,
    names: oem.names,
    team: oem.team,
    accent: oem.accent,
    allowUserAccent: oem.allowUserAccent,
    allowUserBackground: oem.allowUserBackground,
    backgroundUrl: oem.background ? '/oem/background.webp' : null,
  }),
}

// 插件 generateBundle 里
this.emitFile({ type: 'asset', fileName: 'oem/background.webp', source: readFileSync(oemBackgroundPath) })
```

固定路径不需要 hash：产物在 `app://monkeyai/` 的 asar 内，不跨版本共用缓存。

### 类型声明

新建 `apps/web/src/oem/types.d.ts`：

```ts
interface OemBrand {
  id: string
  names: Record<'zh-CN' | 'en-US', string>
  team: Record<'zh-CN' | 'en-US', string>
  accent: string | null
  allowUserAccent: boolean
  allowUserBackground: boolean
  backgroundUrl: string | null
}
declare const __MONKEYAI_OEM__: OemBrand
```

**不用生成 TS 文件。** `declare const` + `define` 的好处是：新 clone 里没有 profile 时
`tsc` 不会因为缺文件报错，开发态也不需要先跑 `oem:apply`；Vite 在 dev 下同样注入
`default` profile 的值。

### 逐项替换

| 项 | 现状 | 改法 |
|---|---|---|
| 兜底产品名 | `packages/host-bridge/src/branding.ts:18-25` 的 `DEFAULT_BRANDING` / `DEFAULT_BRANDING_ZH` | `defaultBranding(locale)` 改为读 `__MONKEYAI_OEM__.names` |
| 兜底团队名 | `workspaceName: ''`（空表示未指定） | 改为 `__MONKEYAI_OEM__.team` |
| 默认强调色 | `apps/web/src/shared/prefs/store.ts:67` `accent: 'ink'` | 见 [05-DEFAULT-APPEARANCE.md](05-DEFAULT-APPEARANCE.md) |
| 默认背景 | `store.ts:65` `customBackground: null` | 同上 |
| 锁定开关 | 无 | 条件渲染，见 05 §5.4 |
| `<title>` | `apps/web/index.html:6`、`apps/web/src/app/main.tsx:41,62` | 读 OEM 名称 |
| 默认服务器地址 | `apps/web/src/features/auth/servers.ts:9` `DEFAULT_SERVER_URL = 'https://demo.work.baizhi.cloud'` | 改为 `__MONKEYAI_OEM__.serverUrl`；null 时保留现值 |
| 设置页联系区域 | UpdatesSection | 仅 default 包显示，见 §3.7 |

> `packages/host-bridge` 是纯 TS workspace 包（`"exports": "./src/index.ts"`），没有自己的构建步骤，
> 所以无法直接吃 Vite 的 `define`。两种做法：`(a)` 新增 `packages/host-bridge/src/oem.ts`
> 用 `declare const`，由消费方的打包器注入；`(b)` 让 `defaultBranding` 接受参数，调用方传 OEM 值。
> 推荐 `(a)`——`defaultBranding(locale)` 签名不变，现有调用点（`useBranding.ts:22`、`main.tsx:41`）
> 零改动。但它的 Node 测试（`apps/desktop/scripts/branding.test.mjs`）要能加载这个模块，
> 所以文件里必须给一个 `typeof __MONKEYAI_OEM__ !== 'undefined'` 的运行时兜底。

### 服务端覆盖：三字段统一三态，且必须先识别「未配置」

默认不接受运行期品牌：无论服务器返回什么，界面都保留客户端固化的产品名、团队名与 Logo，也不复用旧的服务端品牌缓存。以下覆盖流程仅适用于 `server.acceptBrandOverride` 显式为 true 的构建。

`useBranding.ts:23` 现在只对 `productName` 做「服务器留空则回落」，`workspaceName` 与 `logoDataUrl` 都直接采用服务端值。
而服务端在**未配置**时返回的是非空默认值（`workspace_name = "Monkey AI"`、`product_name = "MonkeyAI"`，见
`internal/identity/branding.go:14-15`），所以 OEM 包连到一台没配品牌的服务器，界面会显示「MonkeyAI / Monkey AI」而不是客户品牌。

合并逻辑要同时做两件事：**识别「未配置」** + **三字段都回落**。

```ts
// apps/web/src/entities/branding/merge.ts（新增，纯函数，便于单测）

/** 服务端「未配置」时返回的内置值；与服务端 defaultProductName / defaultWorkspaceName 对齐。
 *  这是过渡方案：服务端改为返回空串后，这张表可以整体删除。 */
const SERVER_DEFAULTS = {
  productName: ['monkeyai', '百智办公'],
  workspaceName: ['monkey ai'],
}

export function mergeBranding(stored: Readonly<Branding> | undefined, fallback: Readonly<Branding>): Branding {
  if (!stored) return fallback
  const productName = stored.productName.trim()
  const workspaceName = stored.workspaceName.trim()
  return {
    // 服务端值与内置默认相同时视为「没配」，回落构建期值
    productName: productName && !SERVER_DEFAULTS.productName.includes(productName.toLowerCase())
      ? stored.productName : fallback.productName,
    workspaceName: workspaceName && !SERVER_DEFAULTS.workspaceName.includes(workspaceName.toLowerCase())
      ? stored.workspaceName : fallback.workspaceName,
    // Logo 只在服务端真的给了可用图片时覆盖
    ...(stored.logoDataUrl ? { logoDataUrl: stored.logoDataUrl } : {}),
  }
}
```

`useBranding` 改为调用它，`branding` 恒为非空（`fallback` 保底），调用方不再需要判空。

⚠️ 三点：

1. **比较用小写。** 服务端存的是管理员输入的原文，可能写成 `MonkeyAI` / `monkeyai` / `Monkey AI`，逐字比较会漏。
2. **`logoDataUrl` 用展开而非三元表达式。** 服务端没 Logo 时保持 `fallback` 的字段缺失语义，不要写成 `logoDataUrl: undefined`——
   那会让「有没有 Logo」这个判断从 `'logoDataUrl' in branding` 变成永远为真。
3. **`fallback` 的来源不变**，仍是 `defaultBranding(locale)`（`packages/host-bridge/src/branding.ts`），它已经读了 `__MONKEYAI_OEM__`。

### D1.1 应用内 Logo

服务端有可用 Logo 时显示该图片；当前组件在缺失或解码失败时使用内置图。悬停动效是组件行为，不是品牌配置。构建期静态 Logo 属于后续素材接线方案（见 02 §2.3.1）。

## 3.2 D2：Electron 主进程

已有同类先例：`apps/desktop/electron.vite.config.ts:15` 的
`__MONKEYAI_RUNTIME_DISTRIBUTION__`。照抄一套：

```ts
define: {
  __MONKEYAI_OEM__: JSON.stringify({ id: oem.id, names: oem.names, team: oem.team }),
}
```

**只需要名称相关字段**——主进程不渲染背景与强调色（那是 renderer 的事）。

### 一处改，五处跟随

`apps/desktop/src/main/locale.ts:13` 是主进程产品名的唯一来源：

```ts
const PRODUCT_NAME: Record<Locale, string> = { 'zh-CN': '百智办公', 'en-US': 'MonkeyAI' }
```

改成读 `__MONKEYAI_OEM__.names` 之后，下列位置**一行都不用改**：

| 面 | 位置 | 为什么自动跟随 |
|---|---|---|
| 窗口标题、辅助窗口标题 | `index.ts:139,189` | 调 `productName(resolveLocale(...))` |
| 托盘提示 | `index.ts:297` | 同上 |
| 托盘菜单 | `tray-menu.ts` | 同上 |
| 应用菜单（关于/隐藏/退出/官网） | `app-menu.ts:15-18` | 模板里的 `{name}` 占位符由 `label()` 替换 |
| 更新通知标题 | `updater.ts:145` | 同上 |

### 需要单独处理的两处

`apps/desktop/src/main/desktop-entry.ts` 里是两个独立常量，不经过 `productName()`：

| 常量 | 现状 | 改成 |
|---|---|---|
| `NAME_ZH`（`:33`） | `'Name[zh]=百智办公'` | 由 `__MONKEYAI_OEM__.names['zh-CN']` 拼接 |
| `COMMENT`（`:37`） | `{ en: 'MonkeyAI - Enterprise AI Workbench', zh: '百智办公 · 企业 AI 办公工作台' }` | 使用独立的 comment 文案 |

### 不动的部分

- `index.ts:322` 的开发版名称 `app.setName(platform.appName + ' Dev')`——只影响开发态。
- 打包态的 `app.getName()` 读 `productName`，保持 `MonkeyAI`。这是数据目录与钥匙串的基础，
  见 [02-PROFILE-CONTRACT.md](02-PROFILE-CONTRACT.md) 末尾的冷知识。

## 3.3 D3：electron-builder 配置

### 为什么生成副本而不是改原文件

1. `release-gate` 要求干净工作区。
2. `electron-builder` 对数组字段（`extraResources`）的合并语义随版本变化，用 `extends` 不可靠。
3. 每次从**原始 YAML** 重新生成，不存在「生成物漂移后被当成新基线」。

```sh
oem:apply --target desktop --brand bankx
  → 读 apps/desktop/electron-builder.yml
  → js-yaml load → 结构化替换 → dump
  → 写 oem/generated/bankx/desktop/electron-builder.yml
```

### 替换字段

| 字段 | 现状 | 替换为 |
|---|---|---|
| `mac.icon` | `resources/icon-mac.icns`（`:106`） | 生成目录下的同名文件 |
| `win.icon` | `resources/icon.png`（`:138`） | 生成目录 |
| `linux.icon` | `resources/icon-linux.png`（`:178`） | 生成目录 |
| `extraResources` → tray | `resources/tray`（`:45-48`） | 生成目录 |
| `extraResources` → icon | `resources/icon.png`（`:49-50`） | 生成目录 |
| `mac.extraResources` → InfoPlist | `resources/mac/InfoPlist.strings`（`:114-117`） | 生成的品牌版 |
| `linux.desktop.entry['Name[zh]']` | `百智办公`（`:190-191`） | profile 中文名 |
| 追加 `extraResources` | — | `{ from: oem/generated/<b>/desktop/oem-manifest.json, to: oem-manifest.json }` |

**不替换**：`appId`、`productName`、`artifactName`、`protocols`、`publish`、
`nsis.shortcutName`、`nsis.uninstallDisplayName`（后两者引用 `$(monkeyaiName)`，由 D4 提供实际值）。

### 调用方式

```sh
electron-builder --linux --x64 \
  --config oem/generated/bankx/desktop/electron-builder.yml \
  --publish never
```

⚠️ **需实测一次**：`--config` 指向副本时，`icon` 与 `extraResources.from` 的相对路径基准
是 app 目录还是配置文件目录，官方文档没写清楚。用 `pnpm package --dir --no-update` 单独验证，
结论写进 `oem/README.md`。若基准是配置文件目录，就在生成时统一改写成绝对路径
（脚本内已知仓库根，成本极低）。

## 3.4 D4：NSIS 安装器名

### 现状

| 文件 | 行 | 内容 |
|---|---|---|
| `apps/desktop/scripts/windows-installer.nsh` | `:291` | `!insertmacro MonkeyAILangStrings "MonkeyAI" "百智办公"` |
| `apps/desktop-win7/build/installer.nsh` | `:17` | `!insertmacro MonkeyAILangStrings "MonkeyAI Legacy" "百智办公兼容版"` |

宏本身在 `apps/desktop/scripts/windows-branding.nsh:10`，负责把两个参数展开成 26 种安装语言的
`LangString monkeyaiName`。electron-builder 的 `nsis.shortcutName: $(monkeyaiName)` 原样交给 NSIS
运行时展开，快捷方式与「应用和功能」条目名都从这里取。

### 改法（一次性，之后不再动）

```nsis
; 由 oem:apply 生成的品牌定义，gitignore
!include "${__FILEDIR__}\generated-branding.nsh"
!insertmacro MonkeyAILangStrings "${MONKEYAI_BRAND_EN}" "${MONKEYAI_BRAND_ZH}"
```

生成的 `generated-branding.nsh` 只有两行 `!define`。宏签名与 26 语言映射完全复用，不重写。
Win7 侧同理，但 profile 需要额外声明「兼容版名称」（默认在中文名后加「兼容版」后缀）。

### 必须同步改的测试

`apps/desktop/scripts/installer-fixtures.test.mjs:83` 现在用正则断言宏调用的字面量：

```js
const call = source.match(/!macro customHeader\s+!insertmacro MonkeyAILangStrings "([^"]+)" "([^"]+)"/)
```

改成断言「`!include` 一行存在 + `!insertmacro` 用的是品牌变量」。不改这条，改 NSH 后它立刻红。

### 字符集约束的来源

`names` 禁止 `"`、`$`、`{`、`}`——NSIS 的 `LangString` 用双引号包裹，`$` 是转义前缀，
`{}` 会与 electron-builder 的变量展开冲突。校验放在 `oem:verify --strict`，
不要指望 makensis 给出可读错误。

## 3.5 D5：图标与托盘

### 复用 `scripts/brand.mjs`

该脚本的 `TARGETS` 表（`:29-39`）已经是「改尺寸/加平台只改这张表」的设计。扩展两个参数：

```sh
node scripts/brand.mjs \
  --source oem/<id>/icon-1024.png \
  --out oem/generated/<id>/desktop/icons/
```

| 产物 | 尺寸 | 用途 |
|---|---|---|
| `icon.png` | 1024 | Windows 应用图标 / Linux 窗口图标 |
| `icon-linux.png` | 256 | Linux 打包图标源图（hicolor 最高 256 档） |
| `icon-mac.png` | 1024 画布，824 内容 | macOS 应用图标源图（Apple 图标网格） |
| `tray/tray.png` | 18 | 托盘 1x |
| `tray/tray@2x.png` | 36 | 托盘 2x |

### macOS `.icns` 只能在 macOS 上生成

`electron-builder.yml:106` 直接指向 `.icns`（不在打包时现场转换，避免下载 `icons@*` 工具集）。
生成步骤见 `apps/desktop/resources/guidelines.md` 的 `iconutil` 片段。

这与「macOS 包只能在 macOS 上打」（`scripts/package.mjs:456`）的既有约束一致，不构成新问题。
CI 里由 `desktop-mac-*` job 在打包前跑一次。

### 图形层失败要早于打包

`oem:verify --strict` 在 `prepare` job 就检查三张源图规格。等到打包第 40 分钟才发现图标尺寸不对，
是这类流水线最常见的浪费。

## 3.6 D6：默认服务器地址与更新源

两个字段的语义与约束见 [02-PROFILE-CONTRACT.md](02-PROFILE-CONTRACT.md) §2.7，这里只写桌面端落地。

### 默认服务器地址

`apps/web/src/features/auth/servers.ts:9` 是唯一来源：

```ts
const DEFAULT_SERVER_URL = 'https://demo.work.baizhi.cloud'

export function draftFrom(server: ServerConfig | null | undefined): string {
  return server?.url ?? DEFAULT_SERVER_URL
}
```

改成读 `__MONKEYAI_OEM__.serverUrl`，为 null 时保留现值：

```ts
const DEFAULT_SERVER_URL = __MONKEYAI_OEM__.serverUrl ?? 'https://demo.work.baizhi.cloud'
```

⚠️ **只改「没有历史地址」这一档。** `draftFrom` 的 `server?.url ?? …` 结构不能动——
用户上次登录过的服务器必须优先，否则验证多环境时会被莫名拨回 profile 地址。

登录页的校验仍走 `resolveServer`（`:29`）与 `normalizeServerUrl`（`:39`），
OEM 值不需要额外放行；如果 profile 给了非法地址，`oem:verify --strict` 在打包前就该失败。

### 更新源：打包期与运行期两处都要写

`electron-updater` 的 `generic` provider 把 `url` 当**目录**用——它拼 `${channel}.yml`
（如 `latest-linux.yml`）取索引，再按索引里的相对路径取安装包
（`apps/desktop/node_modules/electron-updater/out/providers/GenericProvider.js:20-22`）。

现有优先级（`apps/desktop/src/main/updater.ts:96-115`）：

| 来源 | 位置 | 作用 |
|---|---|---|
| `options.override` | 来自 `process.env[platform.updateUrlEnvironment]`，即 `MONKEYAI_UPDATE_URL`（`modern.ts:72`） | 有则 `setFeedURL` 覆盖 |
| `app-update.yml` | `electron-builder.yml:203-206` 的 `publish.url` 打包时写入 | 兜底 |

且 `app-update.yml` 的占位地址 `updates.monkeyai.example.com` 会被判为 `unconfigured`（`:112`）。

#### 打包期

`scripts/package.mjs:68` 已经支持传 `--config.publish.url`（现在由 `feedUrl` 决定）。
OEM 需要新增一档优先级：

```text
MONKEYAI_UPDATE_BASE_URL（现有发行参数，最高）
  > brand.json 的 update.url（OEM 默认）
  > electron-builder.yml 的占位地址（本地试装）
```

注意 `resolveUpdateFeed()`（`package-config.mjs:71`）会往地址后面拼
`${artifactPlatform(target)}/${arch}/`（`:88`）。所以 `update.url` 的语义应是
**不含平台段的上传根**，与 `MONKEYAI_UPDATE_BASE_URL` 完全一致——
不要在这两个地方用两种语义，否则 CI 与本地出包会写出不同的目录结构。

#### 运行期

把 `__MONKEYAI_OEM__.updateUrl` 传给 `setupUpdater`（`apps/desktop/src/main/index.ts:504`）：

```ts
updater = setupUpdater(applyTrayMenu, {
  // 环境变量优先：私有化部署与联调仍可覆盖
  override: process.env[platform.updateUrlEnvironment] ?? __MONKEYAI_OEM__.updateUrl ?? undefined,
  canInstall: () => migrationScheduled() ? ErrorCode.dataMigrationPending : undefined,
})
```

**为什么两处都要写**：

- 只做打包期：用户从桌面快捷方式启动时没有环境变量，走 `app-update.yml`，能工作；
  但一旦有人设了 `MONKEYAI_UPDATE_URL`（联调、私有化），就会静默指向别处——这是设计允许的，不算问题。
- 只做运行期：`app-update.yml` 留着占位地址，任何未注入该字段的构建都会被判 `unconfigured`，
  且外部工具（运维、审计）读 `app-update.yml` 时看到的是错的信息。

⚠️ 复用 `updater.ts:104` 的校验，不要另写：只允许 HTTPS，仅本机回环允许 `http`。
`oem:verify --strict` 对 `update.url` 的规则要与它逐条一致。

### 更新通道不变

`electron-builder.yml:207` 的 `channel: latest` 不动。多品牌靠**不同的 `url`** 隔离，
而不是靠 channel——`GenericProvider` 的 channel 只影响文件名（`latest.yml` / `beta.yml`），
不改变目录。用 channel 做品牌隔离会让同一个目录里堆多份索引，反而更难排查。

## 3.7 D7：设置 → 更新 → 联系我们

在 UpdatesSection 中用构建时的 profile id 判断：仅 default 渲染整个 section，包括标题、微信群、咨询购买、官网和仓库。不要在共享的 SupportContacts 内返回空内容，否则会留下空标题，或误伤反馈弹窗。更新操作与第三方许可仍正常显示。

## 3.8 桌面端注入点总表

| 层 | 输出 | 手段 | 改 tracked 文件 |
|---|---|---|---|
| Web | `apps/web/dist/` | Vite `define` + `emitFile` | 否 |
| 主进程 | `apps/desktop/out/main` | electron-vite `define` | 否 |
| 打包配置 | `oem/generated/<b>/desktop/electron-builder.yml` | `--config` 副本 | 否 |
| 安装器 | `oem/generated/<b>/desktop/installer/generated-branding.nsh` | NSH `!include`（一次性改两行） | 一次性 |
| 图标/托盘 | `oem/generated/<b>/desktop/icons/` | `brand.mjs` | 否 |
| mac 本地化 | `oem/generated/<b>/desktop/mac/InfoPlist.strings` | 生成 + yml 指向 | 否 |
| 更新源（打包期） | `app-update.yml` | `--config.publish.url` | 否 |
| 更新源（运行期） | 内存中的 feed 地址 | `__MONKEYAI_OEM__.updateUrl` → `setupUpdater({ override })` | 否 |
| 联系区域 | UpdatesSection | 按构建期 id 显隐整个分区 | 否 |

> 冷知识：`electron-builder` 的 `nsis.shortcutName: $(monkeyaiName)` 是「原样保留给 NSIS 运行时展开」，
> 不是在 YAML 里替换——所以快捷方式名称由**用户机器上的安装器语言**决定，而不是打包机。
> 这也是同一份安装包在不同语言系统上装出不同名字、且卸载时仍能正确找到旧快捷方式的原因。
