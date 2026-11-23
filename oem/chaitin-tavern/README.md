# 长亭酒肆 OEM Profile

> 示例 profile，使用 [v2 契约](../../docs/research/CLIENT-BRANDING/02-PROFILE-CONTRACT.md) 与[主题 schema](../schemas/theme-v1.schema.json)。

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
| 服务器地址 | `https://jiushi.chaitin.net`（示例） |
| 更新源 | 未设置（`null`）——该 profile 不支持应用内更新 |
| 强调色 | `#A67C00`（旧金） |
| 背景 | 22% 不透明度，2px 模糊 |
| 允许改强调色 | 否（锁定） |
| 允许改背景 | 是 |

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

## 联系我们

定制版本不显示「设置 → 更新 → 联系我们」，无需配置联系方式。

## 已知未做
- 图标未经真机/启动器确认，尤其是 Android 自适应图标裁切后的观感。
- `update.url` 为空意味着该 profile 不能走 `APP_OTA_REQUIRED=1` 的发行路径。
