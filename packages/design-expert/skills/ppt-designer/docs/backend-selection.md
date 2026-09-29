# 旧版整页生图后端说明（非当前流程）

> 仅供历史迁移参考。当前 `ppt-designer` 从画布 HTML 导出可编辑 PPTX；Media MCP 只制作独立素材。请读 `SKILL.md` 和 `docs/html-slide-and-export.md`。以下旧流程不得执行。

MonkeyAI 的 PPTX 流程只有一个默认生图后端：`media_generate_image`。

## 决策规则

- 在生成样张前，实际检查当前会话是否能调用 `media_generate_image`。
- 工具可用时，直接使用 MonkeyAI 当前图片模型；不询问用户 API、CLI、模型名或密钥配置。
- 不根据 Agent 名称、订阅类型或环境变量推断图片工具可用性。
- 不传 `model`。尺寸和比例只通过工具支持的 `parameters` 传递，默认 `size: "2K"`、`ratio: "16:9"`。
- 工具不可用、未配置或返回能力错误时，记录 blocker 并停止 PPTX 生图；不要自动切到 `scripts/image_gen.py` 或任何第三方 API。
- 只有产品层明确新增并批准外部后端适配时，才可以另行设计 fallback；本 skill 当前不包含该分支。

## 样张前确认文本

```text
我已确认当前 MonkeyAI 会话可以调用内置 Media MCP，将使用当前配置的图片模型，以 2K、16:9 生成 1 页 PPTX 样张。可以开始生成样张吗？
```

## 样张生成方法

样张获批后，在 `deck_spec.json` 写入可复现的后端记录：

```json
{
  "sample_generation_method": {
    "backend_used": "media_generate_image",
    "tool_name": "media_generate_image",
    "mode": "generate",
    "parameters": {
      "size": "2K",
      "ratio": "16:9"
    },
    "prompt_source": "prompts/slide_01.json",
    "source_path": ".monkeyai/media/generated/<id>.png",
    "approved_sample_path": "origin_image/slide_01.png"
  }
}
```

如果实际工具返回了不同的尺寸或参数，记录实际值，不要虚构模型名或质量等级。
