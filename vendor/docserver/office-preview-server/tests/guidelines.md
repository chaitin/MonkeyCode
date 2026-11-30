# vendor/docserver/office-preview-server/tests/

> L2 | 父级: [guidelines.md](../guidelines.md)

成员清单：

- cleanup.rs 验证显式删除回收会话。
- doc.rs 验证文档响应的 MIME、Range 与错误状态。
- e2e.rs 将真实 DOCX 上传后读取转换出的 PDF。
- events.rs 验证转换就绪、进度通知与超时事件。
- healthz.rs 验证健康检查的凭据。
- ingest.rs 验证上传状态、大文件流写入与会话标识校验。
- orphan.rs 验证上传中删除会话会回收临时文件。
- page.rs 验证隔离页面、静态脚本与旧 Chromium 兼容入口。
- pdf_passthrough.rs 核对 PDF 文件原样返回。
- preview-navigation.test.mjs 核对翻页、字体提示和热切十语时的页码、焦点、进度及恢复操作。
- ttl.rs 验证访问页面或产物可刷新会话存活时间。
- workbook-selection.test.mjs 核对明暗主题下合并单元格的行列选择、显示和复制。
- fixtures/ 包含最小 DOCX 和带有合并区域的 XLSX。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
