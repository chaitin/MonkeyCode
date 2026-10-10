# 基于上传材料从零创建 PPT

## 快速命令（可多选）
| 任务类型 | 命令 |
|---|---|
| 提取上传材料的内容 | `python -m markitdown "<待提取文档的路径>"` |
| 从材料中提取图片（仅支持docx、pptx、xlsx格式） | `python scripts/doc_image_extractor.py "<待提取的文件路径，支持多个文件>" -o "<输出的目录>"` |
| 提取上传 PPTX 的风格证据 | `python scripts/pptx2image.py "<pptx文件的路径>" --outdir style_preview --grid 9 --dpi 300`（缺少渲染依赖时自动生成 `STYLE_STRUCTURE.json`） |

**注意：如果是PDF文件，可以尝试使用工具`pdftotext`、`markitdown`等一些库读取文件的内容，不需要尝试获取图片。**

## 严格遵循约束
- 禁止反复读取或提取材料的内容（使用`内置工具读取`或`markitdown读取`）；
- 优先通过 PPTX 渲染图学习颜色系统、字体层级、母版与版式和视觉元素；LibreOffice、pdftoppm、Pillow 缺失或渲染失败时，`pptx2image.py` 会自动改用 OOXML 结构提取。禁止通过 `AskUserQuestion` 让用户选择后端、安装软件、QuickLook 或 XML 解析方式，也不得主动建议安装依赖；
- **必须使用 `read_image` 工具审核从材料中获取的图片质量**。若材料中图片清晰、完整且满足要求，则在PPT中引用材料中的图片（更符合用户需求），禁止滥用生图工具；若图片模糊、不完整或不适用，则考虑其他方式（如重新截图或生图）；
- 在高置信度场景（如财务数据分析、学术科研汇报、法律政策解读等）中，不仅PPT的**文本内容**要严格来源于用户上传的材料，**更要优先提取并直接使用材料中原有的图片、图表和数据**。必须保持信息的绝对准确性和一致性，严禁使用AI生图来替代材料中的真实配图；

## 创建流程
- 如果用户仅要求学习、分析或提取 PPTX 模板风格，不要进入建稿流程：读取 `STYLE_PREVIEW.md`；`rendered` 模式读取全部联系表并按需查看代表性单页，`structural-fallback` 模式读取完整 `STYLE_STRUCTURE.json` 并在不确定项明确未检查渲染结果。将色板、字体层级、版式规律、图表与表格风格、图片处理、留白密度、重复装饰、明确避免项和不确定项写入工作区 `DESIGN.md`，运行 `node {skill_root}/scripts/check_design.mjs {workspace}/DESIGN.md --template` 并取得 `design_ok` 后交付。此分支不创建 `STORY.md`、Canvas 页面或新 PPTX。
- 如果用户要求基于材料创建或修改 PPT，材料`内容`和`图片`获取完成之后，请读取并遵循 [create-from-scratch.md](create-from-scratch.md) 中的标准流程。