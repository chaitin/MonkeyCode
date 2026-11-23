# 二、Profile 契约与注入工具

## 当前构建契约（v2）

以 [示例 brand.json](../../../oem/chaitin-tavern/brand.json) 为模板。顶层版本为 `schema: 2`；删除 `tagline`、`support`、`identity`、`winkLogo`，原有主题字段整体移入 `theme`。没有定制外观时写 `"theme": {}`。定制包隐藏设置 → 更新 → 联系我们整个区域，默认包和反馈入口不变。

**按目标客户端版本选择契约**：从该客户端的发布标签读取 [主题 JSON Schema](../../../oem/schemas/theme-v1.schema.json)。当前源码固定消费 v1，构建不会联网获取最新 schema，也不允许 profile 自行声明支持新字段。今后扩展主题时新增 schema 版本并在支持它的客户端切换；不要回改已发布的 schema。可以用标准 JSON Schema 工具单独校验 `brand.json` 的 `theme` 对象，也可以运行 `node scripts/oem.mjs verify --brand <id> --strict` 校验整份配置与素材。

以下为 v1 研究记录；与以上契约冲突处不再适用于当前构建。

> 依赖：无。下游 03、04、05、06、07 全部消费本文定义的文件与命令。

## 2.1 目录布局

profile 是**要交付的资产**，因此入库（不像 `oem/generated/` 那样被忽略）。

```text
oem/
  README.md                    约定与命令说明
  default/                     现网品牌；保证零行为变化
    brand.json
    icon-1024.png              唯一图标源图
    icon-foreground.png        鸿蒙分层前景（设计交付）
    icon-background.png        鸿蒙分层背景（RGB，无 alpha）
    background.webp            默认背景图
  <customer>/
    brand.json + 同名素材
  generated/                   全部由 oem:apply 产出，gitignore
    <brand>/
      desktop/                 electron-builder.yml、icons/、mac/、installer/
      android/                 按目标生成的中间产物（通常不需要落盘）
      manifest.json            profile 规范化结果 + 素材摘要
```

## 2.2 `brand.json`

```jsonc
{
  "schema": 1,
  "id": "bankx",
  "names":  { "zh": "某某银行办公", "en": "BankX Work" },
  "tagline":{ "zh": "企业级 AI 办公工作台", "en": "Enterprise AI Workbench" },
  "team":   { "zh": "某某银行", "en": "BankX" },
  "server": { "url": "https://ai.bankx.example" },
  "update": { "url": "https://updates.bankx.example/monkeyai" },
  "support": {
    "zh": "**技术支持**\n\n| 渠道 | 联系方式 |\n|---|---|\n| 电话 | 400-000-0000 |\n| 邮箱 | support@bankx.example |\n| 工单 | [提交工单](https://support.bankx.example) |",
    "en": "**Support**\n\n| Channel | Contact |\n|---|---|\n| Phone | +86 400-000-0000 |\n| Email | support@bankx.example |"
  },
  "accent": "#1F5FA9",
  "background": { "file": "background.webp", "opacity": 20, "blur": 3 },
  "logo": { "file": "logo.png" },
  "allowUserAccent": false,
  "allowUserBackground": false,
  "winkLogo": false,
  "identity": { "inherit": true }
}
```

| 字段 | 类型 | 必填 | 语义 | 约束 |
|---|---|:--:|---|---|
| `schema` | number | ✓ | 契约版本 | 当前只接受 `1` |
| `id` | string | ✓ | profile 标识 | `^[a-z0-9][a-z0-9_-]*$`，且等于目录名 |
| `names.zh` / `names.en` | string | ✓ | 应用显示名 | 1–32 字符；不得含 `"`、`$`、`{`、`}`、换行 |
| `tagline.zh` / `tagline.en` | string | | 启动页标语 | 0–48 字符，同上字符限制 |
| `team.zh` / `team.en` | string | | 应用内团队名的构建期值 | 0–64 字符；空串表示未指定，此时界面隐藏团队名 |
| `server.url` | string \| null | | 默认服务器地址，登录页预填 | HTTPS（或 `http` + 本机回环）；无凭据、查询、片段；末尾不留斜杠；null 表示不预填 |
| `update.url` | string \| null | | 客户端更新服务根目录 | HTTPS（或 `http` + 本机回环）；无凭据、查询、片段；**不得**带 `release*.json` 文件名；null 表示沿用环境变量 |
| `support.zh` / `support.en` | string | | 技术支持联系方式（Markdown） | 每种语言 ≤ 8 KiB；只允许受限语法子集（见 2.8）；`support` 为 null 或字段缺失/空串时沿用内置联系卡片 |
| `accent` | string \| null | | 强调色 | `^#[0-9a-fA-F]{6}$`；null 表示不指定 |
| `background.file` | string | | 背景图文件名 | 必须位于同目录；扩展名 `.webp` / `.png` / `.jpg` |
| `background.opacity` | number | | 背景不透明度（百分比） | 0–100，默认 25 |
| `background.blur` | number | | 模糊半径（px） | 0–20，默认 3 |
| `logo.file` | string | | 应用内 Logo 文件名 | 必须位于同目录，`.png`；规格见 2.3.1；null 或缺失时由 `icon-1024.png` 派生 |
| `allowUserAccent` | boolean | ✓ | 是否允许用户在设置里改强调色 | — |
| `allowUserBackground` | boolean | ✓ | 是否允许用户改背景 | — |
| `winkLogo` | boolean | | 应用内 Logo 是否保留悬停眨眼动效 | 默认 `true`（与现网一致）；仅桌面有此动效 |
| `identity.inherit` | boolean | ✓ | 是否沿用现网 appId / bundle id / scheme | 首版只支持 `true` |

### 五条字段设计取舍

**服务器地址与更新地址成对出现，但语义不同。** `server.url` 是「登录页第一次打开时填什么」，
用户随时可以改；`update.url` 是「这台设备去哪个源取新版本」，用户改不了。前者是便利性，
后者是分发通道，因此后者的约束更严（见 2.7）。两个对象都可以整体省略，或把 `url` 写成 null，
这样做是为了让 `default` profile
保持现网行为——现网登录页预填 `https://demo.work.baizhi.cloud`（`apps/web/src/features/auth/servers.ts:9`），
更新地址来自打包参数而不是写死的值。

**强调色用 hex，不用预设名。** 桌面预设是 `ink/clay/green/teal/blue/indigo/purple/pink`
（`apps/web/src/shared/prefs/store.ts:15`），手机是 `ink/clay/green/teal/blue/indigo/violet/pink/amber`
（`mobile/src/ui/palettes.ts:356`）——**两边集合本身就不一致**（`purple` vs `violet`，手机多 `amber`）。
用预设名会立刻产生跨端不一致；hex 两端都能吃，且两端本来就有任意色值能力
（桌面 `custom-accent.ts:57` 的 `customAccentVars`、手机 `palettes.ts:479` 的 `withPrimary`，
后者的注释就写明"以后加调色盘时直接把选中的颜色传进来"）。

**不做背景不透明度/模糊的客户配置入口**，只允许 profile 给一组默认值。这是本机观感问题，
客户给不准；而且桌面侧这两个值会写进 CSS 变量（`ThemeBackground.tsx:33-34`），
给错会让整页对比度下降。

**`identity.inherit` 首版只允许 true。** 独立 appId 才是真正的多品牌隔离方案，但它牵连
数据目录、钥匙串访问组、推送 topic、更新通道与 `publisherName` 校验（Windows 更新包的签名者核对）。
字段先占位，实现留到后续版本；各端签名与发布链路的完整影响见
[09-BUNDLE-ID-SPLIT.md](09-BUNDLE-ID-SPLIT.md)。

**联系方式用 Markdown，不用结构化字段。** 替代方案是 `support: { phone, email, ticketUrl, qq }` 这类
固定字段，但客户给的东西千差万别：有的只留电话，有的要列三个工单系统，有的还要写服务时间与
响应等级。结构化字段迟早要加 `extra` 数组，最后仍然变成「在 JSON 里拼一段有格式的文本」。
直接收 Markdown 把这个自由度交出去，代价是必须在构建期做语法白名单校验（2.8）而不是只校验类型。

## 2.3 素材要求

| 文件 | 规格 | 说明 |
|---|---|---|
| `icon-1024.png` | 1024×1024，不透明方图，不要预切圆角 | 交给 `scripts/brand.mjs` 派生各平台图标，它会自行测圆角并裁切 |
| `icon-foreground.png` | 1024×1024，RGBA，必须有透明区 | 鸿蒙分层图标前景；**主体满画布交付**，不要在脚本里缩到 2/3 |
| `icon-background.png` | 1024×1024，RGB，不能有 alpha | 鸿蒙分层图标背景；有透明像素会被应用市场驳回 |
| `background.webp` | ≤1600px 长边，≤1.4 MB | 桌面与手机的默认背景；超过上限会在运行时被丢弃 |
| `logo.png` | 512×512，RGBA，透明背景 | **应用内 Logo 的构建期值**（桌面与手机同源）。缺省时由 `icon-1024.png` 派生，见 2.3.1 |

### 2.3.1 应用内 Logo 走独立文件，不复用启动器图标

应用内 Logo 与启动器图标是**两个不同尺寸场景的产物**，不能共用一份：

| 用途 | 文件 | 规格 | 原因 |
|---|---|---|---|
| 启动器 / 安装包图标 | `icon-1024.png` → 各平台派生 | 1024，满幅，无透明边距 | 系统会自行裁圆角，留边距会让图标显小 |
| 应用内 Logo | `logo.png` | 512，RGBA，透明背景 | 界面里是叠在背景色上的图形，必须能透出底色 |

直接用启动器图标当应用内 Logo 有两个问题：方形底块在浅色/深色主题下都会露出硬边；1024 的满幅图缩到 24–32 px 的界面位置会糊成一团。

生成规则（由 `oem:apply` 执行）：

```text
有 oem/<id>/logo.png  → 校验规格（512、RGBA、有透明区、≤256 KiB）后直接使用
没有                  → 由 icon-1024.png 派生：等比缩到 512、不裁圆角、保持原有透明边缘
                        客户图若是白底方图，派生结果会带白底块，oem:verify 给 warning 提示补 logo.png
```

派生统一复用 `scripts/brand.mjs` 的 `kind: 'tile'` 缩放路径，不新增图像算法。

> 鸿蒙分层图标是应用市场审核 2.1.4.3.1 的硬性要求，因此**客户必须同时提供前景与背景两张**。
> 这一项不能让客户省，逻辑与断言已在 `mobile/scripts/generate-harmony-icons.py:63-72`。

## 2.4 校验规则（`oem:verify`）

校验分两级，`--strict` 打开全部：

| 级别 | 检查 |
|---|---|
| 基础（总是执行） | `brand.json` 可解析；`id` 与目录名一致；必填字段存在且类型正确；字符集与长度限制 |
| 严格（`--strict`） | `accent` 为合法 hex；背景文件存在、扩展名合法、尺寸与体积在限内；三张图标源图规格正确（复用鸿蒙分层断言）；`logo.png` 若存在则校验 512/RGBA/有透明区/≤256 KiB；`names` 不含 NSIS 敏感字符；`server.url` / `update.url` 通过 URL 校验（见 2.7）；`support.*` 通过语法白名单（见 2.8） |

```sh
node scripts/oem.mjs verify --brand bankx --strict
node scripts/oem.mjs verify --target android --brand bankx   # 只校验已注入的原生文件
```

## 2.5 命令行契约

```sh
node scripts/oem.mjs <command> [options]

command:
  verify                   校验 profile（默认 --target profile）
  apply                    按平台生成/写入注入产物
  restore                  还原 mobile 端被原地写入的 tracked 文件
  list                     列出可用 profile 与摘要

options:
  --brand <id>             profile 标识，缺省 default（也接受 MONKEYAI_OEM_PROFILE）
  --target <t>             profile | all | desktop | android | ios | harmony | mobile
  --strict                 启用严格校验（verify 用）
  --check                  只比对不写入；有差异退出码非 0（apply 用，等同 verify --target）
  --json                   机器可读输出（供 CI 与测试消费）
```

### 各 target 的写入范围

| target | 写入位置 | 被写入的 tracked 文件 |
|---|---|---|
| `profile` | 无（只读校验） | 无 |
| `desktop` | `oem/generated/<brand>/desktop/` | 无 |
| `android` | `mobile/android/app/src/main/res/` | `values*/strings.xml`、`drawable/`、`mipmap-*/` |
| `ios` | `mobile/ios/MonkeyAI/` | `Info.plist`、`*.lproj/InfoPlist.strings`、`Images.xcassets/` |
| `harmony` | `mobile/harmony/AppScope/resources/`、`entry/src/main/resources/` | `string.json`、`media/` |
| `mobile` | 上述三端 + `mobile/app.json` | 同上 |

`restore` 只处理 `mobile/` 下被 `apply` 写过的路径，用 `git checkout --` 还原；
桌面端不参与（`oem/generated/` 在 gitignore 里）。

### 退出码

| 码 | 含义 |
|---|---|
| 0 | 成功 / 无差异 |
| 1 | 用法错误 |
| 2 | profile 不存在或校验失败 |
| 3 | `--check` 模式下发现差异 |
| 4 | 写入失败（权限、磁盘） |

## 2.6 `generated/manifest.json`

每次 `apply` 产出，用于溯源与门禁比对：

```jsonc
{
  "schema": 1,
  "id": "bankx",
  "appliedAt": "2026-11-23T06:12:44.000Z",
  "builder": "local",
  "sources": {
    "icon-1024.png": "sha256:…",
    "icon-foreground.png": "sha256:…",
    "icon-background.png": "sha256:…",
    "background.webp": "sha256:…"
  },
  "normalized": { /* brand.json 规范化后的完整值 */ }
}
```

打包后这份 manifest 会以 `Resources/oem-manifest.json` 的形式进产物，供读回比对（见
[06-BUILD-PIPELINE.md](06-BUILD-PIPELINE.md) 门禁 G2）。

## 2.7 服务器地址与更新地址

### 两个字段的语义边界

| 字段 | 谁消费 | 用户能否改 | 作用时机 |
|---|---|---|---|
| `server.url` | 登录页的地址输入框 | **能**，只是预填值 | 首次登录 / 添加账号 |
| `update.url` | electron-updater 的 feed 地址、手机 OTA 的 `APP_RELEASE_URL` | 不能 | 每次检查更新 |

`server.url` 是便利性预设，不是强制绑定——用户仍然可以连别的服务器。`update.url` 是分发通道，
一旦写死，这台设备只会从该源取更新。把两者混为一谈会带来安全与运维问题，所以分成两个字段。

### `server.url` 的落地

桌面与手机都已有「历史地址优先、无历史才用默认」的现成结构，只需把默认值换成 profile 值：

| 端 | 位置 | 现状 |
|---|---|---|
| 桌面 | `apps/web/src/features/auth/servers.ts:9` | `const DEFAULT_SERVER_URL = 'https://demo.work.baizhi.cloud'` |
| 桌面 | 同文件 `:15-17` `draftFrom()` | `server?.url ?? DEFAULT_SERVER_URL` |
| 手机 | `mobile/src/screens/IntroScreen.tsx:94` | `useState('')`，随后 `:110-117` 用 `lastServerUrl()` 回填 |

改法：

- 桌面：`DEFAULT_SERVER_URL` 改为读 `__MONKEYAI_OEM__.serverUrl`；为 null 时保留现网的
  `https://demo.work.baizhi.cloud`。
- 手机：`useState('')` 改为 `useState(OEM.serverUrl ?? '')`，**且 `lastServerUrl()` 回填仍然优先**——
  用户上次连过的服务器不能被 profile 覆盖，否则换服务器测试会被莫名拨回去。

### `update.url` 的落地

桌面与手机的机制不同，**都不能只改一个常量**。

#### 桌面：两条路径必须一致

`electron-updater` 的 `generic` provider 把 `url` 当**目录**用：它拼
`${channel}.yml`（如 `latest-linux.yml`）去取索引，再按索引里的相对路径取安装包
（见 `apps/desktop/node_modules/electron-updater/out/providers/GenericProvider.js:20-22`）。
所以 `update.url` 必须是**以平台/架构结尾的目录**，不能是文件名。

现有两个来源：

| 来源 | 位置 | 优先级 |
|---|---|---|
| 构建期写入的 `app-update.yml` | `electron-builder.yml:203-206` 的 `publish.url` | 兜底 |
| 运行时环境变量 | `apps/desktop/src/platform/modern.ts:72` `updateUrlEnvironment: 'MONKEYAI_UPDATE_URL'` | **覆盖兜底** |

`apps/desktop/src/main/updater.ts:100-106` 会先看 `override`（即环境变量），有则 `setFeedURL`；
没有才读 `app-update.yml`（`:108-112`）。而且 `app-update.yml` 里的占位地址
`updates.monkeyai.example.com` 会被判为 `unconfigured`（`:112`）。

因此 OEM 的 `update.url` 有两条实现路径，**建议同时做**：

```text
a) 打包期：electron-builder --config.publish.url=<update.url>   （写入 app-update.yml）
b) 运行期：宿主启动时若 __MONKEYAI_OEM__.updateUrl 非空，则作为 override 传给 setupUpdater
```

只做 `a`，运行时的 `MONKEYAI_UPDATE_URL` 仍可覆盖（保留给私有化部署与联调，这是现有设计）；
只做 `b`，则未注入环境变量时（例如用户从文件管理器双击启动）会退化到 `app-update.yml`。
两条都写才既有正确默认、又保留人工覆盖的能力。

⚠️ `updater.ts:104` 的校验必须复用，不要另写一套：只允许 HTTPS，仅本机回环允许 `http`。
`oem:verify --strict` 里对 `update.url` 的规则应与它逐条一致。

#### 手机：`APP_RELEASE_URL` 是目录，不是 release.json

`mobile/src/update/service.ts:102` 会拼 `${APP_RELEASE_URL}release-${platform}.json`，
所以 `update.url` 也必须是以 `/` 结尾的目录。`mobile/babel.config.js:68-74` 已有校验：

```js
if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash
    || /\/release(?:-(?:android|ios|harmonyos))?\.json\/?$/.test(url.pathname)) {
  throw new Error('APP_RELEASE_URL 必须是无凭据、查询参数或片段的 HTTPS 目录地址，不要带更新文件名')
}
```

OEM 的 `update.url` 直接作为 `APP_RELEASE_URL` 注入即可，校验逻辑复用上面这段——
`oem:verify --strict` 只需断言「`update.url` 能通过同一组规则」。

而且 `babel.config.js:75-77` 还有一条发行约束：`APP_OTA_REQUIRED=1` 时必须有 `APP_RELEASE_URL`。
OEM 包如果走 tag 发行，这条会强制 `update.url` 非空，是好事——它挡住了「打了发行包却没有更新源」。

### 为什么 `update.url` 不进服务端 branding

更新源的信任模型与品牌配置完全不同：它决定「谁能给我推一个会执行的新版本」。
把这件事交给服务端接口，等于让一个可配置的 HTTP 响应能改变客户端的更新来源。
`scripts/package-config.mjs:84-88` 的地址校验（禁止凭据、查询、片段，非本机必须 HTTPS）
就是为了让这条链路上的每一步都可审计。构建期固化是这条思路的延伸。

## 2.8 技术支持联系方式（Markdown）

### 语法白名单

`support` 收的是**受限 Markdown**，不是完整 Markdown。允许与禁止按解析出的 token 类型判定，
而不是靠正则扫原文——正则挡不住 `![x](y)` 里嵌套的括号，也判不出表格单元格里的图片。

| 允许 | 说明 |
|---|---|
| `paragraph` / `text` | 正文 |
| `strong` / `em` / `s` | 加粗、斜体、删除线 |
| `code_inline` | 行内代码（用于工单号、域名） |
| `link` | 超链接，目标必须是 `http(s)` |
| `table` / `thead` / `tbody` / `tr` / `th` / `td` | 表格 |
| `bullet_list` / `ordered_list` / `list_item` | 列表 |
| `heading`（1–3 级） | 小标题；4–6 级降级或拒绝，见下 |
| `blockquote` | 引用（用于服务时间、响应等级这类备注） |
| `hr` | 分隔线 |
| `softbreak` / `hardbreak` | 换行 |

| 禁止 | 原因 |
|---|---|
| `image` / `image_ref` | 图片要占位、要处理 404、要防跟踪像素；客户素材走 `icon-*` 与 `background.*` |
| `fence` / `code_block` | 支援信息里没有代码块的位置，且高亮器会把首包再放大一截 |
| `math_inline` / `math_block` | 需要 KaTeX；且 `$` 在工单号、金额里常见，误判代价高 |
| `mermaid` | 需要 mermaid 运行时不小于 1 MB，只为一张联系卡片不值 |
| `html_block` / `html_inline` | 直接进 DOM，等于允许任意注入 |
| `link` 的目标不是 `http(s)` | 见下面的 `mailto:` 说明 |

### 两个必须提前确定的边界

**桌面端只接受 `http(s)` 链接。** `apps/desktop/src/main/accounts.ts:537-541` 的
`shell:openExternal` 在参数校验阶段就拒绝非 `https?://` 的地址（抛 `invalidUrl`），
而渲染层的 `Markdown.tsx:88` 把点击交给 `host.openExternal`。所以：

| 写法 | 桌面 | 手机 |
|---|---|---|
| `[提工单](https://support.bankx.example)` | 可点 | 可点 |
| `[发邮件](mailto:support@bankx.example)` | **点了没反应**（`catch` 吞掉错误） | 可点（`links.ts` 白名单允许 `mailto:`） |
| `[打电话](tel:4000000000)` | **点了没反应** | 可点（同上） |

两个选择：

1. **（推荐）** 邮箱与电话写成纯文本或行内代码，不用 `mailto:` / `tel:`。跨端表现一致，
   也符合「联系方式是给人看的信息，不是必须一键拨号」的实际使用。
2. 扩展桌面 `openExternal` 白名单。这会改动一个被所有外链共用的 IPC 边界，
   而它的严格性是刻意为之（见 `guidelines.md` 里对该 handler 的说明）。收益只有「少复制一次」，不建议。

由于构建期就能判定，`oem:verify --strict` 应对 `link` 目标做协议检查：
**桌面 profile 里出现 `mailto:` / `tel:` 直接失败**，而不是等到用户点了没反应。

**标题只用 1–3 级。** 联系卡片嵌在设置页的一个分区里，4–6 级标题比正文还小，视觉上反而像注脚。
校验时 1–3 级通过，4–6 级报错（不静默降级——客户看到报错才会改）。

### 渲染路径

两端都已有 Markdown 渲染器，**不新增依赖**，只是要用受限配置：

| 端 | 现有渲染器 | 需要做的事 |
|---|---|---|
| 桌面 | `apps/web/src/shared/markdown/Markdown.tsx`（markstream-react） | 新增一个 `customId`（如 `oem-support`），在该命名空间下不注册 `image` 与 `mermaid` 组件；`parser.ts` 已 `html:false` |
| 手机 | `mobile/src/components/markdown/Render.tsx:244` 的 `Markdown` | 传入 `blocks`（`parseMarkdown` 的结果）前过滤掉 `image` token；`parse.ts:43` 已 `html:false` |

桌面这层有现成先例：`Markdown.tsx:37-49` 的 `setCustomComponents(CUSTOM_ID, {...})` 就是按命名空间
注册组件表的。新增一个不带 `image`/`mermaid` 的表即可，不影响会话正文。

⚠️ 不要复用会话正文的 `customId`。会话正文需要图片与 mermaid；把两者从全局表里删掉会让
「模型输出一张架构图」变成空白。

### 覆盖范围与回退

| 端 | 位置 | 现状 |
|---|---|---|
| 桌面 | `apps/web/src/pages/settings/sections/UpdatesSection.tsx:109-115`「联系我们」分区 | `SupportContacts` 两格（微信群 / 咨询）+ 追加的官网、GitHub 两格 |
| 桌面 | `apps/web/src/features/feedback/FeedbackDialog.tsx` 右侧 | 同一组件的 `compact` 布局 |
| 手机 | `mobile/src/screens/SettingsScreen.tsx:333-350`「诊断和反馈」分区 | 「反馈问题」「加入交流群」两行 |

语义：**`support` 非空时整块替换，为空时保持现状。** 不做「合并」——合并意味着客户改了一行表格，
却还要面对我们追加的两格官网和 GitHub，最后视觉上是一堆来源不同的东西拼在一起。

桌面侧的具体做法：`SupportContacts` 内部判断 `__MONKEYAI_OEM__.support` 是否存在，存在则渲染
受限 Markdown 块替代默认格子网格；`placement` 与 `compact` 的语义保留（咨询链接的 UTM 仍按
placement 取）。手机侧在「诊断和反馈」分区追加一个可折叠的说明块，或直接用 Markdown 块替代那两行。

⚠️ 反馈弹窗（`FeedbackDialog`）是否需要跟着换，是一个产品决策：那里的联系入口是「反馈提交失败后
用户去哪求助」的兜底，与设置页「关于」的语义并不相同。建议**只有设置页跟随**，反馈弹窗保留内置卡片，
并在文档里写明这个差异。否则客户把支持信息写成「请致电 400…」之后，反馈失败的用户会被引导去打电话，
而不是重试提交。

### 语言回退

与 `names` 同构，按界面语言取 `support.zh` / `support.en`：

```text
locale 以 zh 开头 → support.zh
其余              → support.en
该字段缺失或空串  → 内置联系卡片
```

**不做跨语言兜底**（例如中文缺失时用英文顶上）。联系方式写错语言的代价是用户打到不该打的电话，
比少显示一块内容严重得多。缺哪份就回退内置卡片，这在 `oem:verify --strict` 里也要检查：
设了 `support.zh` 却没设 `support.en` 时报警告（不失败，允许只服务单一语言市场）。

### 校验实现

```text
oem:verify --strict 对 support 的检查
  1. 长度 ≤ 8 KiB（每种语言）
  2. 用 markdown-it（html:false、linkify 关闭）解析，遍历 token 流
  3. token 类型必须在白名单内，否则报出类型与所在行
  4. link 目标必须以 https:// 或 http:// 开头（桌面 profile 拒绝 mailto:/tel:）
  5. heading 层级 ≤ 3
  6. 表格列数一致（markdown-it 缺列时会补空单元格，这里要显式拒绝）
```

第 2 步复用手机端同一份 `markdown-it` 语义（`mobile/src/components/markdown/parse.ts` 的配置），
但校验脚本跑在 Node 里，用仓库根已安装的 `markdown-it` 即可，不引入新依赖。

> 长度上限取 8 KiB 而不是更小：一张三列表格加几条备注大约 1–2 KiB，8 KiB 给客户留了写「服务时间、
> 响应等级、升级路径」的余地，同时不会让联系卡片变成一篇文档。超过这个量级说明客户想放的是帮助中心，
> 那应该给链接而不是正文。

## 2.9 `oem/default/` 必须零行为变化

`default` 的内容就是现网品牌：

```jsonc
{
  "schema": 1,
  "id": "default",
  "names":  { "zh": "百智办公", "en": "MonkeyAI" },
  "tagline":{ "zh": "企业级 AI 办公工作台", "en": "Enterprise AI Workbench" },
  "team":   { "zh": "", "en": "" },
  "server": { "url": null },
  "update": { "url": null },
  "support": null,
  "accent": null,
  "background": null,
  "logo": null,
  "allowUserAccent": true,
  "allowUserBackground": true,
  "winkLogo": true,
  "identity": { "inherit": true }
}
```

验收标准：用 `default` 出包，与改动前的产物**逐文件摘要一致**（图标 PNG、NSH 展开结果、`InfoPlist.strings`、`string.json` 全都要一致）。
这一条是后续所有分期工作的地基，任何偏差都说明注入逻辑改变了默认路径。

### 2.9.1 三态合并对 default 的行为

`default` 的 `team` 是空串、`names` 与现网一致，所以三态合并对现网**零影响**——但有两个具体情形要确认，否则会静默改掉现状：

| 情形 | 改动前 | 改动后（default） | 是否算行为变化 |
|---|---|---|---|
| 服务端返回 `product_name = 百智办公` | 显示「百智办公」 | 判定为「等同内置默认」→ 用构建期值「百智办公」 | 否（结果相同） |
| 服务端返回 `product_name = MonkeyAI`、界面语言中文 | 显示「MonkeyAI」 | 判定为默认 → 用构建期值「百智办公」 | **是** |
| 服务端返回 `workspace_name = Monkey AI` | 显示「Monkey AI」 | 判定为默认 → 构建期 `team` 为空 → 隐藏该行 | **是** |
| 服务端没配，取构建期 `team`（default 为空串） | 隐藏 | 隐藏 | 否 |

中间两行是**有意的行为变化**，但会改变现网观感：没配品牌的老部署，原来显示「MonkeyAI / Monkey AI」，改后中文界面显示「百智办公」、团队名那行消失。

两个选项：

1. **（推荐）接受这两行变化。** 「服务端没配品牌时显示厂商默认名」本身就不是有意设计，而是默认值泄漏；改后才是正确的兜底。
2. 若必须零变化，把默认集合判定做成构建期开关（`default` profile 关掉，OEM profile 打开）。代价是多一个配置项与一条分支。

⚠️ 无论选哪个，**必须在 CI 里跑一次 G5**（见 [06 §6.5](06-BUILD-PIPELINE.md)）——这两种情形单测都覆盖不到真实观感。


> 冷知识：Electron 的 `app.getName()` 在打包后读的是 `package.json` 的 `name` 或
> `productName`，而系统钥匙串用它给条目命名——所以"只改显示名"这条路能成立，
> 前提是 `productName` 不动；一旦按品牌改 `productName`，老用户升级后钥匙串里会多出一条新记录，
> 表现为"要重新登录"，且旧密码条目留在系统里。
