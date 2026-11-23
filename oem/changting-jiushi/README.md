# 长亭酒肆 OEM Profile

> 示例 profile，用于验证 [CLIENT-BRANDING 方案](../../CLIENT-BRANDING/README.md) 的 profile 契约。
> 品牌设定与联系方式均为虚构示例，服务器地址与域名未实际部署。

## 用法

```sh
node scripts/oem.mjs verify --brand changting-jiushi --strict
node scripts/oem.mjs apply  --target desktop --brand changting-jiushi
node scripts/oem.mjs apply  --target mobile  --brand changting-jiushi   # 会写 tracked 文件
node scripts/oem.mjs restore --target mobile                            # 用完必须还原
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
| 显示名 | 长亭酒肆 / Changting Tavern |
| 标语 | 一壶酒，一段事 / A jug of wine, a tale to tell |
| 团队名 | 长亭酒肆 / Changting Tavern |
| 服务器地址 | `https://jiushi.chaitin.net`（示例） |
| 更新源 | 未设置（`null`）——该 profile 不支持应用内更新 |
| 强调色 | `#A67C00`（旧金） |
| 背景 | 22% 不透明度，2px 模糊 |
| 允许改强调色 | 否（锁定） |
| 允许改背景 | 是 |
| 眨眼 Logo | 关闭（客户只提供静态图） |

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

`support.zh` / `support.en` 是受限 Markdown：只有**加粗、斜体、删除线、行内代码、
链接（http(s)）、表格、列表、1–3 级标题、引用、分隔线**会被渲染。图片、代码块、公式、
mermaid、原始 HTML 一律拒绝——构建期按 token 类型卡，不是靠正则扫原文。

两个刻意的写法：

- **电话与邮箱用行内代码，不用 `mailto:` / `tel:`**。桌面端 `shell:openExternal` 只放行 `http(s)`，
  `[发邮件](mailto:…)` 在那里点了没反应且错误被吞掉；写成行内代码两端表现一致。
- **工单链接是唯一的 `http(s)` 链接**，指向示例域名，实际交付时要换成客户真实地址。

总长度 251 字节（中文），远低于 8 KiB 上限。

## 已知未做

- 未实际打包。`scripts/oem.mjs` 与各端注入点仍是方案（见 [CLIENT-BRANDING](../../CLIENT-BRANDING/README.md)），
  本文档目录内的 profile 是按其契约手写的，未经脚本校验器验证。
- 图标未经真机/启动器确认，尤其是 Android 自适应图标裁切后的观感。
- `update.url` 为空意味着该 profile 不能走 `APP_OTA_REQUIRED=1` 的发行路径。
