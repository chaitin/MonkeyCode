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

Word 缺字体时优先使用原字体，再按宋体、仿宋、楷体、黑体等类别选择本机替代字体；例如 macOS 缺少仿宋时可退到 Songti SC，缺少黑体时可退到 Heiti SC。替代字体不会被当作原字体已安装，预览页会保留缺字体提示；不会自动下载字体或修改原文档。字符单位缩进按字号的 em 宽度换算，不使用字体行高，因此替换字体不会扩大“两字”缩进；原有固定行距与段落留白保持不变。

工作簿底部 Sheet 页签采用 Office 绿色，浅灰底栏、白底选中页签，长名称保持单行并支持横向滚动。表格默认采用灰白色行列标题和中性灰网格线；按 WPS 风格，选中标题为淡绿色，内容选区仅叠加半透明灰色，活动单元格不染色，绿色边线仅绘制在整个选区外缘，不覆盖原文件的单元格底色。点击行号或列字母严格选取指定行列，合并格不扩大高亮或复制范围；普通单元格框选仍扩展为完整的合并格矩形。公式栏使用 40px 工具栏、28px 等高字段和统一字体，行列标题使用 12px 中等字重及 26px 列标题高度；行号只固定左侧，不随纵向滚动堆叠到表头，原单元格字体、底色及合并结构不覆盖；已有边框仅在预览中统一为 1px 黑色实线，未设置边框的网格为 1px 灰线，选区外框统一为 1px 绿线且标题不加粗。深色主题仅反色公式栏和表格内容，页签使用独立的深色配色，避免绿色被反色。回归测试：`cargo test --manifest-path vendor/docserver/crates/pure-o2p/Cargo.toml --test workbook_html`。真实浏览器交互和像素回归：`node --test vendor/docserver/office-preview-server/tests/workbook-selection.test.mjs`（安装本地 Chrome 时可加 `PLAYWRIGHT_CHANNEL=chrome`）；使用仅含合成坐标数据的 XLSX 夹具，覆盖明暗主题、三种视口、横纵合并、隐藏行列、复制、滚动及 1px 选框与原边框重合。
