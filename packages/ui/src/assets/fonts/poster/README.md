# 海报字体资源

本目录内置 24 款用于海报排版的字体，分组存放，避免把中文字体和英文字体混在一起：

- `cjk-display/`：得意黑、阿里妈妈东方大楷、站酷快乐体、站酷庆科黄油体、站酷小薇体
- `cjk-handwriting/`：霞鹜漫黑、马善政毛笔楷书、刘建毛草、志莽行书、龙藏体
- `cjk-serif/`：思源宋体、霞鹜文楷（Lite）
- `latin-display/`：Bebas Neue、Anton、Oswald、Archivo Black、Righteous、Bangers、Abril Fatface、Playfair Display、DM Serif Display
- `latin-handwriting/`：Pacifico、Lobster、Caveat

中文字体使用 woff2：中文字库的 ttf 单文件在 4–15 MB，woff2 可压到 1–6 MB，避免把截图内联上限耗尽。拉丁字体体积小，保留 ttf。

样式声明位于 `packages/ui/src/styles/poster-fonts.css`，字体选择器使用同目录下的 `catalog.ts`，不要在组件中重复维护字体名称。

## 授权

- 站酷系列、思源宋体、拉丁字体：SIL Open Font License 1.1（Google Fonts 分发）。
- 得意黑 Smiley Sans：SIL Open Font License 1.1，atelierAnchor。
- 霞鹜文楷、霞鹜漫黑：SIL Open Font License 1.1，LXGW。
- 阿里妈妈东方大楷：阿里巴巴字体免费商用授权（非 OFL）。法律声明禁止反编译、拆分、单独转售，允许随软件分发用于商业用途。

OFL 要求随软件分发时附带许可证与版权归属，见 `apps/web/public/licenses/poster-fonts-OFL.txt` 与 `poster-fonts-NOTICE.md`。字体文件不能单独售卖。

## 上游来源

- https://fonts.google.com/ 与 https://github.com/google/fonts
- https://github.com/atelier-anchor/smiley-sans（v2.0.1）
- https://github.com/lxgw/LxgwWenKai-Lite（v1.530）
- https://github.com/lxgw/LxgwMarkerGothic（v1.004）
- https://www.alibabafonts.com/（Alimama DongFangDaKai）

字体文件随包提供，不依赖运行时网络请求。
