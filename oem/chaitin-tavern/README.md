# 长亭酒肆 OEM Profile

> 示例 profile，用于验证 [CLIENT-BRANDING 方案](../../CLIENT-BRANDING/README.md) 的 profile 契约。
> 品牌设定与联系方式均为虚构示例，服务器地址与域名未实际部署。

## 用法

```sh
node scripts/oem.mjs verify --brand chaitin-tavern --strict
node scripts/oem.mjs apply  --target desktop --brand chaitin-tavern
node scripts/oem.mjs apply  --target mobile  --brand chaitin-tavern   # 会写 tracked 文件
node scripts/oem.mjs restore --target mobile                          # 用完必须还原
```

## 素材

| 文件 | 规格 | 说明 |
|---|---|---|
| `icon-1024.png` | 1024×1024，RGBA，圆角方块居中（占画布 80%） | 桌面与手机图标源图；`scripts/brand.mjs` 按 alpha 找方块 |
| `icon-foreground.png` | 1024×1024，RGBA，主体居中且四周透明 | 鸿蒙分层前景；主体占 62%，符合满画布交付要求 |
| `icon-background.png` | 1024×1024，RGB，无 alpha | 鸿蒙分层背景，纯色 `#2A1512` |
| `background.webp` | 1600×1000，10 KiB | 宣纸质感；明度偏高，25% 不透明度下浅色主题呈纸纹、深色主题呈暖调 |

图标为脚本生成（SVG → sharp），不是设计交付件：

```text
深棕底 #2A1512 + 金色“酒”字 #E8C766 + 内描边 #C9A227
字体 Noto Serif CJK SC Bold，字形占图标 44%
```

正式交付前应由设计出图替换这三个 PNG，尤其鸿蒙分层前景需要设计在满画布上安排主体位置。

## 品牌参数

| 项 | 值 |
|---|---|
| profile id | `chaitin-tavern` |
| 产品名 | 长亭酒肆 / Changting Tavern |
| 团队名 | 长亭 / Changting（刻意与产品名不同） |
| 标语 | 一壶酒，一段事 / A jug of wine, a tale to tell |
| 服务器地址 | `https://jiushi.chaitin.net`（示例） |
| 更新源 | 未设置（`null`）——该 profile 不支持应用内更新 |
| 强调色 | `#A67C00`（旧金） |
| 背景 | 22% 不透明度，2px 模糊 |
| 允许改强调色 | 否（锁定） |
| 允许改背景 | 是 |
| 眨眼 Logo | 关闭（客户只提供静态图） |

## 产品名与团队名分开

两者在界面上是并列关系——侧栏顶部是「产品名 · 团队名」，浏览器标题是「产品名 · 团队名」，
登录页团队名单独一行。所以团队名不能等于产品名，否则会出现「长亭酒肆 · 长亭酒肆」。

`id` 用 `chaitin-tavern`（长亭 + 酒馆）而不是品牌中文名的拼音，是因为 profile id 会进目录名前缀
（`builds/oem/<id>/...`），英文 id 在不同系统和 URL 里都不会有编码问题。

## 强调色的选择依据

`#A67C00` 是刻意选深的那一档。金色系在深色底上很好看，但浅色底上容易掉到 2:1 以下——
`#E8B84B` 在浅色底只有 1.75:1，正文级别的链接会直接不可读。实测结果：

| 场景 | 结果 |
|---|---|
| 桌面主按钮填充 | `#ab840f`，字色 `#1a1a1a`，对比 5.00 |
| 桌面深色主题链接文字 | `#daa300`，对比 4.53 |
| 桌面浅色主题链接文字 | `#866400`，对比 4.54 |
| 手机主色上字色 | `#0a0a0a`，对比 5.19 |
| 手机浅色页面底 vs 正文 | 13.74 |

两端都会按对比度自动调整填充或文字色（桌面 `custom-accent.ts` 的 `readableFill` / `readableText`，
手机 `palettes.ts` 的 `foregroundFor`），所以只需保证源色本身不太浅。

## 支持信息（Markdown）

`support.zh` / `support.en` 的可用语法由**手机端渲染能力**决定，因为手机端是最受限的一端：
`mobile/src/components/markdown/parse.ts` 的 `convert()` 只处理六类块级语法——
**段落、标题（1–3 级）、代码块、列表、引用、表格**，外加行内加粗、斜体、删除线、行内代码与 http(s) 链接。
不在这个集合里的块级 token 会被**静默丢弃**（不报错、不显示）。

构建期按 token 类型校验（`scripts/oem.mjs` 的 `supportProblems`），基准是手机端实际在用的那个
`markdown-it`（`mobile/node_modules`），不是另装一份——版本漂移会让检查结果不再代表线上行为。

**分隔线 `---` 是这里最容易踩的坑**：桌面端会渲染出一条线，手机端整块消失。所以校验会直接拦掉它，
并提示可用的六类语法。

原始 HTML 不构成安全风险，两端本来就不进 DOM（桌面把 `html_block` 接管成纯文本，手机只遍历固定
token 集），所以这条不是校验的重点；重点是**看得见与看不见的差异**。

**本 profile 刻意不含邮箱与实体地址**，只保留工单、店内值守、内线电话三种渠道。原因：

- 邮箱与内线电话在两端都点不开（桌面 `shell:openExternal` 只放行 `http(s)`，手机 `Linking` 同样失败），
  写成行内代码又不如直接给工单入口——工单能带上下文（版本、账号、复现步骤），邮件不能。
- 邮箱在桌面端点不动（`shell:openExternal` 只放行 `http(s)`，且错误被吞），写成行内代码又不如
  直接给工单入口——工单能带上下文（版本、账号、复现步骤），邮件不能。
- 实体地址是线下信息，放进应用内的联系卡片没有行动价值，反而会随门店搬迁过期。

内线电话 `8001` 写成行内代码而非 `tel:` 链接，同样是因为桌面端不支持 `tel:`。

总长度：中文 208 字节、英文 246 字节，远低于 8 KiB 上限。

## 已知未做

- 未实际打包。`scripts/oem.mjs` 与各端注入点仍是方案（见 [CLIENT-BRANDING](../../CLIENT-BRANDING/README.md)），
  本文档目录内的 profile 是按其契约手写的，未经官方脚本校验器验证。
- 图标未经真机/启动器确认，尤其是 Android 自适应图标裁切后的观感。
- `update.url` 为空意味着该 profile 不能走 `APP_OTA_REQUIRED=1` 的发行路径。
