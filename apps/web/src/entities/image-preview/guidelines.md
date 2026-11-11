# apps/web/src/entities/image-preview/

> L2 | 父级: [guidelines.md](../../../guidelines.md)

成员清单：

- `AttachmentImage.tsx`：按可见性或点击读取图片，复用 ZoomViewer；缩略图重挂时同步复用已完成缓存，不闪回文件名占位；文件身份改变时重新读取，远程文件不提供本机定位。
- `attachment-image.css`：图片三种展示形态的基础样式；缩略图加载、成功和失败共用 98px × 74px 外框，原图等比完整显示，多图不因加载结果重新换行；输入框按自身布局覆盖缩略图尺寸。
- `preview.ts`：按工作区、宿主与远程来源读取图片；缓存包含完整文件引用，已完成结果可同步读取且与在途请求共用容量、设备隔离和清理边界；迟到失败不删除重置后的新请求，远程正文使用数据通道。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
