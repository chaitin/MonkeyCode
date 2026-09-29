# Legacy CLI/API 文档

本文件仅保留上游图片生成 skill 的历史文件兼容性，不属于 MonkeyAI PPTX 流程。

MonkeyAI 的 PPTX 生图必须使用 `media_generate_image`，图片模型、网关、凭证和参数能力由 MonkeyAI Runtime 管理。不要运行本文件中的 `image_gen.py`、`codex_ppt_runtime.py`，不要读取 `OPENAI_API_KEY`、`OPENAI_BASE_URL`、`CODEX_PPT_IMAGE_MODEL` 或 `.env`。

请改读：

- `docs/media-mcp-generation.md`：Media MCP 调用、参数、source_path、输入素材和失败处理。
- `docs/backend-selection.md`：样张前的后端检查与确认文本。
- `docs/project-assembly-and-reporting.md`：最终图片复制、状态记录和 PPTX 组装。

如果 Media MCP 不可用，必须记录 blocker，不得自行切换外部 API、CLI 或本地渲染。
