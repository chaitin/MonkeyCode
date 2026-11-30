# vendor/docserver/

> L2 | 父级: [guidelines.md](../guidelines.md)

成员清单：

- [office-preview-server/](office-preview-server/guidelines.md) 用本机 HTTP 服务承载文档预览会话。
- crates/pure-o2p/ 解析 Office 文件，生成分页 PDF 或可选择单元格的只读工作簿。
- crates/font-substitution/ 解析字体替代规则并查找字体。
- font_subtitution.yaml 保存随包字体替代配置。
- .gitignore 排除各 crate 的 Rust 构建产物。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
