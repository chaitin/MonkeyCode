# apps/web/src/entities/image-preview/

> L2 | 父级: [guidelines.md](../../../guidelines.md)

成员清单：

- `AttachmentImage.tsx`：展示缩略图、正文图片与文件名入口；按可见性或点击读取，复用 ZoomViewer 放大查看。
- `attachment-image.css`：图片三种展示形态的基础样式；输入框按自身布局覆盖缩略图尺寸。
- `preview.ts`：按工作区、宿主与远程来源读取图片；复用进行中的请求并限制内存缓存容量。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
