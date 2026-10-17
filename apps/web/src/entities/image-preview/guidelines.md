# apps/web/src/entities/image-preview/

> L2 | 父级: [guidelines.md](../../../guidelines.md)

成员清单：

- `AttachmentImage.tsx`：按可见性或点击读取图片，复用 ZoomViewer；文件身份改变时重新读取，远程文件不提供本机定位。
- `attachment-image.css`：图片三种展示形态的基础样式；输入框按自身布局覆盖缩略图尺寸。
- `preview.ts`：按工作区、宿主与远程来源读取图片；缓存包含完整文件引用，远程正文使用数据通道。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
