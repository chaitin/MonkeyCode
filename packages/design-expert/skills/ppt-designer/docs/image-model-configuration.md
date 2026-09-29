# Legacy Image Model Configuration

MonkeyAI PPTX 不使用本文件的配置方式。

图片模型、网关和凭证由 MonkeyAI ConfigSync 与 Media Runtime 管理，skill 不读取、创建或修改：

- `OPENAI_API_KEY`
- `OPENAI_BASE_URL`
- `CODEX_PPT_IMAGE_MODEL`
- `~/.codex-ppt-skill/.env`

PPTX 生图统一调用 `media_generate_image`，不传 `model`。如果工具未配置、不可用或返回模型错误，应记录 Media MCP blocker，并将问题交给 MonkeyAI Runtime/服务端配置处理。

请改读 `docs/media-mcp-generation.md`。
