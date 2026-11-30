# vendor/docserver/office-preview-server/static/

> L2 | 父级: [guidelines.md](../guidelines.md)

成员清单：

- preview.html 放置状态区、分页工具栏、PDF 视口与工作簿沙箱。
- preview.js 读取转换事件与设备语言；只更新界面文案，PDF 页面和工作表继续使用原文。
- preview-locale.js 保存预览服务使用的十语词条，包含操作、进度和恢复提示。
- workbook-locale.html 嵌入工作簿产物，仅接受预览父页传来的地址框与内容栏名称。
- vendor/pdf.js 解析 PDF，画页面、缩略图和可选择的文字层。
- vendor/pdf.worker.js 在 worker 解析 PDF 数据。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
