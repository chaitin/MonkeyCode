# 二、Profile 契约与注入工具

## 当前构建契约（v2）

以 [示例 brand.json](../../../oem/chaitin-tavern/brand.json) 为模板。顶层版本为 `schema: 2`；删除 `tagline`、`support`、`identity`、`winkLogo`，原有主题字段整体移入 `theme`。没有定制外观时写 `"theme": {}`。定制包隐藏设置 → 更新 → 联系我们整个区域，默认包和反馈入口不变。

**按目标客户端版本选择契约**：从该客户端的发布标签读取 [主题 JSON Schema](../../../oem/schemas/theme-v2.schema.json)。当前源码固定消费 v2，构建不会联网获取最新 schema，也不允许 profile 自行声明支持新字段。今后扩展主题时新增 schema 版本并在支持它的客户端切换；不要回改已发布的 schema。可以用标准 JSON Schema 工具单独校验 `brand.json` 的 `theme` 对象，也可以运行 `node scripts/oem.mjs verify --brand <id> --strict` 校验整份配置与素材。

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
    "acceptBrandOverride": false,
    "allowCustomUrl": true,
    "url": "https://work.chaitin.net"
  },
  "update": {
    "url": null
  },
  "theme": {
    "accent": "#A67C00",
    "background": {
      "desktop": "background.webp",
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
| `server.allowCustomUrl` | 布尔值 | | `true` 固定到 `server.url`；`false` 可编辑 | 默认 false。与服务端品牌覆盖、OTA 均独立 |
| `server.acceptBrandOverride` | 布尔值 | | 允许服务端覆盖产品名、团队名和 Logo | 默认 false；更改后需重新构建，与 server.url 独立 |
| theme | 对象 | ✓ | 目标客户端允许的外观配置 | 无定制时写 {}；未知键报错 |
| `theme.brandLogo` | 对象或 null | | 新对话标题图 | 桌面替换整块标题；手机仅替换新对话页图标，保留问候语。省略时保持原样，不替换启动器或登录页 Logo。图片与 brand.json 同目录，支持 PNG/WebP，长边 ≤1600px、文件 ≤1.4 MB。 |
| theme.accent | 字符串或 null | | 默认强调色 | 六位十六进制颜色。解锁时桌面把品牌色插在预设首位，手机以它替换首位；用户可改选并保存。锁定时两端隐藏选择器，忽略但不清除历史选择。 |
| theme.background | 对象或 null | | 默认背景 | 配置背景时必须填写 `desktop`，`mobile` 可省略，省略时手机用桌面图。两者都是同目录下的 PNG/WebP 文件名，各自长边 ≤1600px、文件 ≤1.4 MB。两端共用 opacity（0–100，默认 25）和 blur（0–20，默认 3）。 |
| theme.allowUserAccent / theme.allowUserBackground | 布尔值 | | 是否允许用户更改对应外观 | 两者默认均为 true |
| theme.forceColorTheme | 可选，`light` 或 `dark` | | 强制浅色或深色，隐藏明暗主题选择入口 | 省略时恢复用户偏好；不影响强调色和背景的独立设置 |

### 字段设计取舍

**服务器地址与更新地址成对出现，但语义不同。** `server.url` 是「登录页第一次打开时填什么」，
是否可改由 `server.allowCustomUrl` 决定；`update.url` 是「这台设备去哪个源取新版本」，用户改不了。前者是登录策略，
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
  restore                  检查工作区已还原；绝不丢弃本地改动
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

`apply` 和 `restore` 均要求整个工作树干净：暂存、未暂存或未忽略的未跟踪文件都会使操作在写入前退出。
手机注入会改写原生资源，所以只在一次性 checkout 或独立 worktree 里执行；即使仅剩 OEM 自己的修改，`restore` 也不会替用户清理。干净时它是空操作。
默认 profile 的配置和图标由 VCS 管理；生成目录不提交。无 profile 的桌面构建读取受控默认配置，但 OTA 仍使用仓库统一源。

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
| `server.url` | 登录页、手机扫码配对 | 仅非固定模式可改 | 首次登录 / 添加账号 |
| `update.url` | electron-updater 的 feed 地址、手机 OTA 的 `APP_RELEASE_URL` | 不能 | 每次检查更新 |

### 登录服务器的两种模式

| `server.allowCustomUrl` | 桌面登录 | 手机登录 |
|---|---|---|
| `true` | 不显示地址框；按钮按当前语言显示「登录到 {产品名}」，始终提交到配置地址 | 新登录只接受指定服务器的二维码，不开放长按手输地址；系统相机打开的配对链接也要检查 |
| `false` 或省略 | 保留地址框和原按钮文案 | 保留扫码和手输入口；没有历史地址时预填 `server.url` |

固定模式必须配置有效的 `server.url`。校验的是二维码载荷中的服务器，而非承载二维码的网页域名；协议、主机、端口和部署路径须匹配，尾斜杠不影响判断。不匹配时先提示错误，不登记信任、不发送配对请求。非固定模式下，历史地址优先于 profile 预填值。

### OTA 更新源：三种模式

以构建时是否显式指定 `MONKEYAI_OEM_PROFILE` 为准，不按品牌名称、tag 或安装包签名推断。

| 构建输入 | 桌面端与手机端行为 |
|---|---|
| 不指定 profile | 使用仓库统一源：桌面用 `MONKEYAI_UPDATE_BASE_URL`，手机用 `APP_RELEASE_URL`。原有正式发行门禁不变。 |
| 显式指定 profile，`update.url` 有效 | 只使用该 profile 的更新根目录。仓库地址和桌面运行时环境变量都不能覆盖。 |
| 显式指定 profile，地址缺失、为空或无效 | 可以构建；禁用 OTA。启动不检查，手动检查沿用“本安装包未配置自动更新”状态，不尝试仓库地址。 |

显式传 `default` 也属于后两种。地址应为不含凭据、查询、片段的 HTTPS 目录，而不是 JSON/YAML 索引文件；末尾斜杠自动补齐。桌面追加平台和架构并保持现有通道，手机直接在目录下取 `release-<platform>.json`。地址有效但网络不可达属于检查失败，不属于未配置。

验收时始终给仓库配置一个有效地址，再分别测试不指定 profile、客户专用地址、显式 default、空值与非法地址；后两类禁用情形即使在 tag 上也不得回退。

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
    "acceptBrandOverride": true,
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

安装图标、启动器名和原生资源不因覆盖策略而变化。内置的 default profile 显式允许服务端覆盖应用内品牌；其他 profile 若省略该字段，仍使用客户端固化的内容。

### 2.9.1 验收运行期品牌策略

用同一台返回明显不同品牌的服务器验证两种构建。省略开关或设为 false 时，连接前后、切换账号和重启后均显示本地品牌；显式设为 true 时，沿用各端已有的运行期品牌能力。移动端仍执行登录所需的服务器身份探测，不把探针成功等同于允许更换品牌。


> 冷知识：Electron 的 `app.getName()` 在打包后读的是 `package.json` 的 `name` 或
> `productName`，而系统钥匙串用它给条目命名——所以"只改显示名"这条路能成立，
> 前提是 `productName` 不动；一旦按品牌改 `productName`，老用户升级后钥匙串里会多出一条新记录，
> 表现为"要重新登录"，且旧密码条目留在系统里。
