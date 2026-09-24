# 海报字体资源

本目录内置 20 款用于海报排版的字体，分组存放，避免把中文字体和英文字体混在一起：

- `cjk-display/`：站酷快乐体、站酷庆科黄油体、站酷小薇体
- `cjk-handwriting/`：马善政毛笔楷书、刘建毛草、志莽行书、龙藏体
- `cjk-serif/`：Noto Serif SC
- `latin-display/`：Bebas Neue、Anton、Oswald、Archivo Black、Righteous、Bangers、Abril Fatface、Playfair Display、DM Serif Display
- `latin-handwriting/`：Pacifico、Lobster、Caveat

字体均从 Google Fonts 的公开分发源下载，采用 SIL Open Font License 1.1。字体文件随软件分发时必须同时保留许可证与版权归属信息，不能单独销售字体文件。

样式声明位于 `packages/ui/src/styles/poster-fonts.css`，字体选择器使用同目录下的 `catalog.ts`，不要在组件中重复维护字体名称。

## 上游来源

- https://fonts.google.com/
- https://github.com/google/fonts
- Google Fonts API 下载地址以构建时使用的字体文件为准；本目录中的字体文件不依赖运行时网络请求。
