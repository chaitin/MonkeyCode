# pure-o2p

独立的纯 Rust Office/OpenDocument 转换 crate，提供库 API 和 `pure-o2p` 命令行程序。

## CLI

输入和输出路径支持 `-`，分别代表 stdin 和 stdout。未指定 `--format` 时，从输入文件扩展名推断格式。

```text
pure-o2p -i report.docx -o report.pdf
cat workbook.xlsx | pure-o2p --format xlsx > workbook.html
pure-o2p --capabilities
```

支持的输入格式为 `docx`、`pptx`、`xlsx`、`odt`、`odp` 和 `ods`。文字、演示文稿输出 PDF；工作簿输出自包含 HTML。

可选参数包括 `--strict`、`--font-path DIR`、`--sheet NAME`、`--max-input-bytes N` 和 `--max-output-bytes N`。普通诊断写入 stderr；输出为 `-` 时，stdout 只包含转换结果，适合管道传输。

## 公共 API

`Format`、`Request`、`Options`、`Output` 和 `convert` 构成基础转换 API。`Format::capability_report()` 返回供 UI 使用的稳定 JSON 能力报告。`Options` 暴露严格模式、字体目录、工作表选择器以及输入输出大小限制字段。

当前 PDF 后端使用 crate 内部的 display-list renderer，负责页面、路径、文字、图片和链接的基本输出；工作簿使用自包含 HTML renderer。未实现或无法解析的内容通过结构化 `Warning` 返回，CLI 默认写入 stderr，严格模式将其视为失败。
