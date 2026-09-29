# 旧版图片 Worker Prompt（非当前流程）

> 仅供历史迁移参考。当前子 Agent 应制作单页 HTML Artifact，不能使用本文件的 `media_generate_image` 整页生成任务。

使用此模板在样张获批、整套 PPTX 获授权后派发单页任务。

```text
为这个 MonkeyAI PPTX deck 生成第 <N> 页。

Deck dir: <absolute deck dir>
Slide job file: <absolute deck dir>/prompts/slide_<NN>.json
父 Agent 负责的最终目标: <absolute deck dir>/origin_image/slide_<NN>.png
唯一允许的图片后端: media_generate_image
样张生成方法:
- backend_used: media_generate_image
- tool_name: media_generate_image
- mode: generate 或 edit
- parameters: <已批准样张的实际参数>
- prompt_source: <样张 prompt 来源>
- approved_sample_path: <absolute path to approved origin_image/slide_XX.png>

父 Agent 已准备的输入图片:
- <absolute path> - 样张风格参考，只匹配风格，不复制版式
- <absolute path> - 严格输入素材，必须保留其中的标签/数据/箭头/内容

读取 JSON job 文件，严格执行其中的 prompt 和 media_parameters。
先确认当前会话可以调用 media_generate_image：
- 调用时传完整 prompt 和 parameters
- 不传 model
- 使用 MonkeyAI 当前图片模型
- 保存工具返回的工作区相对 source_path
- 不要自行复制到 origin_image；由父 Agent 负责复制和记录

如果不能调用 media_generate_image，立即返回 blocker=<reason>，不要切换到 API、CLI、其他模型或本地绘图。

整页图片禁止使用：
- Pillow 或其他本地绘图/渲染脚本
- SVG、HTML/CSS、Canvas 截图
- python-pptx、PptxGenJS 或原生 PPT 布局截图
- 手工叠加文字、卡片、图表或图片

不要编辑 slide job、origin_image、speech.md 或最终 PPTX。

返回前检查：
- 中文文字清晰且无乱码
- 风格与批准样张一致
- 严格输入素材确实出现，没有被相似重绘替代
- 没有重要内容重叠、裁切或溢出

只返回：
backend_used=media_generate_image
source_path=<workspace-relative path returned by Media MCP>
qa_note=<一句话 QA 说明>
```
