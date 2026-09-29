# 旧版整页生图契约（非当前流程）

> 仅供历史迁移参考。当前 PPTX 的标题、正文和基础形状来自真实 HTML，Media MCP 仅制作不带正文的独立图片素材；不得执行下列整页生图/图片组装步骤。

本文件是 MonkeyAI PPTX 流程唯一的图片生成后端说明。Media MCP 使用服务端同步的当前图片模型，客户端不直接接触上游 Provider 地址、密钥或模型名。

## 工具

- `media_generate_image`：根据 Agent 提交的 `prompt` 生成整页幻灯片。
- `media_edit_image`：以工作区图片为参考进行非破坏式修改；仅在工具支持当前修复需求时使用。

PPTX 流程不调用 `media_generate_user_prompt`，因为幻灯片 prompt 由 deck 结构和已确认视觉方向共同生成，不能把整条用户消息直接当作单页 prompt。

## 调用约定

每页使用完整的结构化 prompt，并把比例、尺寸等放进 `parameters`：

```json
{
  "prompt": "完整的单页 16:9 幻灯片生成提示词……",
  "parameters": {
    "size": "2K",
    "ratio": "16:9"
  }
}
```

- 不传 `model`；模型由 MonkeyAI 当前图片模型配置决定。
- 默认 `ratio` 为 `16:9`，默认 `size` 为 `2K`；若工具返回不支持，应采用工具实际支持的值并记录。
- prompt 必须说明完整画面、标题和关键文字、布局、视觉方向、禁止水印/额外 Logo/页码，以及中文文字准确性要求。
- 如果页面依赖用户图片，必须在工具契约允许的输入字段中传入真实工作区相对路径；不能只描述图片内容来替代严格输入。

## 产物处理

成功响应必须包含可访问的工作区相对 `source_path`。标准链路：

```text
media_generate_image
→ 检查 source_path 是工作区相对路径且文件存在
→ 检查文件是有效图片、尺寸/比例符合要求
→ 复制为 <deck_dir>/origin_image/slide_XX.png
→ record_slide_result.py 记录 backend_used=media_generate_image
```

Media 生成记录位于 `.monkeyai/media/records/<id>.json`，不要复制或改写其中的凭证字段；若响应提供记录 ID，把它写入 slide job 或 result provenance。

所有输入和输出都必须留在当前工作区。禁止把绝对路径、符号链接、工作区外文件或手写的 `.monkeyai` 路径交给 Media MCP。不要把 `source_path` 直接当作最终 `origin_image`，因为组装脚本按项目目录读取最终文件。

样张确认前，必须把已检查的工作区相对图片路径传给 `canvas_create_image`，并核对返回的 `node.id`。该工具不接受 `prompt`，也不能用空白 `canvas_create_html` 节点代替图片。画布上还没有真实样张时，不得发起样张确认。

## 失败处理

- 工具不存在、未配置、返回错误或没有 `source_path`：记录 slide blocker，停止该页，不切换 API/CLI。
- 比例或尺寸不支持：按工具错误返回的支持范围调整 `parameters`，并在结果中记录实际参数。
- 生成内容严重错误：优先用同一工具重生；局部修改且工具支持时用 `media_edit_image`。每次新结果都要重新检查路径、复制和记录。
- 不得使用 Pillow、HTML/CSS、SVG、Canvas 截图、python-pptx、PptxGenJS 或人工叠加修复整页幻灯片。

## 子 Agent 能力边界

子 Agent 只有在当前会话确实暴露 `media_generate_image` 时才能生成图片。否则返回 blocker，由父 Agent 在主会话生成或向用户报告限制。父 Agent 统一负责最终文件复制、状态记录、QA 和 PPTX 组装。
