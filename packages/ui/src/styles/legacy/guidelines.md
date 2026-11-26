# packages/ui/src/styles/legacy/

> L2 | 父级: [guidelines.md](../guidelines.md)

成员清单：

- `fallbacks.css`：继承色边框用独立透明层。补充状态背景、滚动条与文本框自增高样式，页面指定的文本框高度优先。完成后的生图表面强制去掉滤镜和变换，避免 Win7 把同一张图再画一遍。

此文件只由 Win7 CSS 后处理器加入，现代构建不加载。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
