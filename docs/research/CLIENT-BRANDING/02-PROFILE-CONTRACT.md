# 二、Profile 契约与注入工具

## 当前构建契约（v2）

以 [示例 brand.json](../../../oem/chaitin-tavern/brand.json) 为模板。顶层版本为 `schema: 2`；删除 `tagline`、`support`、`identity`、`winkLogo`，原有主题字段整体移入 `theme`。没有定制外观时写 `"theme": {}`。定制包隐藏设置 → 更新 → 联系我们整个区域，默认包和反馈入口不变。

**按目标客户端版本选择契约**：从该客户端的发布标签读取 [主题 JSON Schema](../../../oem/schemas/theme-v1.schema.json)。当前源码固定消费 v1，构建不会联网获取最新 schema，也不允许 profile 自行声明支持新字段。今后扩展主题时新增 schema 版本并在支持它的客户端切换；不要回改已发布的 schema。可以用标准 JSON Schema 工具单独校验 `brand.json` 的 `theme` 对象，也可以运行 `node scripts/oem.mjs verify --brand <id> --strict` 校验整份配置与素材。

下文的配置示例均为可直接校验的 v2 输入；生成清单和运行时常量不是 profile 格式。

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

```json
{
  "schema": 2,
  "id": "chaitin-tavern",
  "names": {
    "zh": "长亭酒肆",
    "en": "Changting Tavern"
  },
  "team": {
    "zh": "长亭",
    "en": "Changting"
  },
  "server": {
    "url": "https://work.chaitin.net"
  },
  "update": {
    "url": null
  },
  "theme": {
    "accent": "#A67C00",
    "background": {
      "file": "background.webp",
      "opacity": 22,
      "blur": 2
    },
    "allowUserAccent": false,
    "allowUserBackground": true
  }
}
```

| 字段 | 类型 | 必填 | 语义 | 约束 |
|---|---|:--:|---|---|
| schema | 整数 | ✓ | 品牌契约版本 | 固定为 2 |
| id | 字符串 | ✓ | profile 标识 | 小写字母或数字开头，可含下划线、连字符；须等于目录名 |
| names.zh / names.en | 字符串 | ✓ | 显示名 | 非空、最多 32 字符，不含双引号、美元符号、花括号或控制字符 |
| team.zh / team.en | 字符串 | | 团队名 | 最多 64 字符；空串表示未指定 |
| comment.zh / comment.en | 字符串 | | Linux 应用菜单副标题 | 与启动页文案无关 |
| server.url / update.url | 字符串或 null | | 登录默认地址 / 更新源目录 | 见 §2.7 |
| theme | 对象 | ✓ | 目标客户端允许的外观配置 | 无定制时写 {}；未知键报错 |
| theme.accent | 字符串或 null | | 默认强调色 | 六位十六进制颜色，带 # |
| theme.background | 对象或 null | | 默认背景 | 非空时须指定 file：同目录的 .png 或 .webp；opacity 为 0–100（默认 25），blur 为 0–20（默认 3） |
| theme.allowUserAccent / theme.allowUserBackground | 布尔值 | | 是否允许用户更改对应外观 | 两者默认均为 true |

### 字段设计取舍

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

应用标识始终沿用客户端本身的值，不提供按 profile 切换的开关。独立标识的发布影响见 [09](09-BUNDLE-ID-SPLIT.md)。

## 2.3 素材要求

| 文件 | 规格 | 说明 |
|---|---|---|
| `icon-1024.png` | 1024×1024，带 alpha 通道的方图，不要预切圆角 | 交给 `scripts/brand.mjs` 派生各平台图标，它会自行测圆角并裁切 |
| `icon-foreground.png` | 1024×1024，RGBA，必须有透明区 | 鸿蒙分层图标前景；**主体满画布交付**，不要在脚本里缩到 2/3 |
| `icon-background.png` | 1024×1024，RGB，不能有 alpha | 鸿蒙分层图标背景；有透明像素会被应用市场驳回 |
| `background.webp` | ≤1600px 长边，≤1.4 MB | 桌面与手机的默认背景；超过上限无法通过严格校验 |
| `logo.png` | 512×512，RGBA，透明背景 | **应用内 Logo 的构建期值**（桌面与手机同源）。缺省时由 `icon-1024.png` 派生，见 2.3.1 |

### 2.3.1 后续素材方案：应用内 Logo 走独立文件，不复用启动器图标

应用内 Logo 与启动器图标是**两个不同尺寸场景的产物**，不能共用一份：

| 用途 | 文件 | 规格 | 原因 |
|---|---|---|---|
| 启动器 / 安装包图标 | `icon-1024.png` → 各平台派生 | 1024，满幅，无透明边距 | 系统会自行裁圆角，留边距会让图标显小 |
| 应用内 Logo | `logo.png` | 512，RGBA，透明背景 | 界面里是叠在背景色上的图形，必须能透出底色 |

直接用启动器图标当应用内 Logo 有两个问题：方形底块在浅色/深色主题下都会露出硬边；1024 的满幅图缩到 24–32 px 的界面位置会糊成一团。

拟议生成规则（不是 v2 输入字段；未来由 `oem:apply` 执行）：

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
| 基础（总是执行） | 校验版本与顶层字段、id 与目录名、名称和团队名；使用目标客户端的主题 schema 校验整个 theme 对象，包括类型、范围及未知键 |
| 严格（--strict） | 基础校验之外，检查 URL、三张图标素材及主题背景文件的存在性、尺寸与体积 |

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

## 2.8 设置页的联系区域

桌面设置 → 更新页按构建时的 profile id 决定是否渲染「联系我们」：default 保留标题与全部入口，其他 id 隐藏整个分区。切换账号、服务器品牌或界面语言不会改变这一判断。反馈弹窗仍使用内置联系入口。手机设置页不新增 OEM 联系方式，反馈与社群入口沿用各自的显示条件。

## 2.9 `oem/default/` 必须零行为变化

`default` 的内容就是现网品牌：

```json
{
  "schema": 2,
  "id": "default",
  "names": {
    "zh": "百智办公",
    "en": "MonkeyAI"
  },
  "team": {
    "zh": "",
    "en": ""
  },
  "server": {
    "url": null
  },
  "update": {
    "url": null
  },
  "theme": {
    "accent": null,
    "background": null,
    "allowUserAccent": true,
    "allowUserBackground": true
  }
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
