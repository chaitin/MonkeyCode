# Media MCP 本地调试

当前内置 `monkeyai-media` 随 MonkeyAI Runtime 在本地启动，并只注入设计会话。媒体模型通过独立 `MediaModelDirectory` 管理；需要模型的 Tool Call 传媒体模型配置 ID，Runtime 每次调用动态解析 Provider、上游模型、地址、凭证和默认参数，不暴露给 OMA。本地处理工具不读取媒体模型配置。当前 Provider Adapter 支持 Agnes 与 Grok Imagine。

## 配置与启动

在客户端“设置 → 模型 → 媒体模型”中选择 Agnes 或 Grok Imagine，填写名称、上游模型 ID、API 根地址和密钥，并设为默认；凭证保存在本机加密配置中，Renderer 只读取遮蔽视图。Grok 可使用 `grok-imagine-image-2.0` 和 `https://api.x.ai/v1`。新建设计任务时可选择媒体模型。

环境变量仅保留为开发降级路径（根地址应是调用 `/images/generations` 前的部分）：

```bash
MONKEYAI_MEDIA_BASE_URL='<agnes-api-base>' \
MONKEYAI_MEDIA_API_KEY='<agnes-api-key>' \
pnpm dev
```

两个变量必须同时存在。Runtime 会删除传给 OMA 子进程的这两个变量。

## 端到端验证

新建设计任务后输入：

```text
请使用 agnes-image-2.5-flash、1K、16:9 生成一张产品发布会主视觉，并把生成结果作为图片节点放到画布上。
```

期望调用顺序：

```text
media_generate_image
→ .monkeyai/media/generated/<id>.png
→ canvas_create_image
→ .monkeyai/design/<canvasId>/assets/images/<id>.png
→ 画布图片节点
```

生成记录保存在 `.monkeyai/media/records/<id>.json`，不包含凭证。Agnes 2.0 只接受 `1024x768`、`1024x1024`、`768x1024` 且不接受 ratio；2.1/2.5 支持 `1K`–`4K` 与比例参数。

Grok Imagine 支持生成与最多 5 张参考图编辑。参数可使用通用别名 `ratio`、`size`，Adapter 会分别转换为 xAI 的 `aspect_ratio`、`resolution`；也可直接传原生参数。分辨率支持 `1K`、`1.5K`、`2K`，质量支持 `low`、`medium`、`auto`。

## 图片处理工具

- `media_generate_image`：使用 Agent 提交的 `prompt` 文生图。
- `media_generate_user_prompt`：仅用于当前用户消息本身就是完整目标 Logo 提示词的情况；媒体服务直接从会话存储读取该轮唯一的用户文本并原样生成，不接收 Agent 改写的 `prompt`。消息带请求前缀、旧品牌参考或解释时不使用。
- `media_edit_image`：以工作区图片为参考执行非破坏式图生图。
- `media_remove_background`：让 Agnes 生成纯绿背景，再由 Runtime 进行边缘采样、色键转 Alpha、去绿和原图 RGB 回填。
- `media_extract_layers`：按 1–10 个语义层逐层生成；背景补全遮挡区域，对象、文字和特效输出透明 PNG。每层独立计费，单层失败不会丢弃其他成功层。
- `media_upscale_image`：以 2K 或 4K 重新生成忠实高清版本。
- `media_vectorize_image`：使用本地 VTracer 将 PNG、JPEG 或 WebP 描摹成由真实 `<path>` 组成的 SVG。该工具不调用媒体模型，也不会把原位图嵌入 SVG。

所有输入都使用工作区相对路径；Runtime 拒绝绝对路径、符号链接、越界路径、非图片内容和超过 30 MB 的来源。抠图与分层限制到 1K/2K，避免 RGBA 后处理产生过高内存压力。产物仍保存到 `.monkeyai/media/generated/`，并返回可直接交给 Canvas MCP 的 `source_path`。

画布端可通过 `canvas_create_layer_group` 将成功的分层结果一次写入文档；各层共享 `layerGroupId` 和画布坐标。模型补出的遮挡区域属于生成式推断，不等同于恢复原始设计文件。

## 将 Logo 中间稿转换为 SVG

Logo 在用户指定风格或要求参照样例图时直接按用户方向生成并审看一张位图：完整目标提示词单独构成当前消息时用 `media_generate_user_prompt` 原文生图，旧品牌风格参考用 `media_generate_image` 加独立目标要求，不搜索模版；否则每批从 Logo 二级分类免费池随机取四个此前未用的 OhMyInspire 模版迁移提示词，生成四张位图；目录实际失败、提示词不足四份或未用模版不足四个时，改为六个品牌化无模版方向、六张位图供选择或换批。只有直接路径中质量成立的位图、或探索路径中用户选中且质量成立的位图才交给 `media_vectorize_image`；矢量化工具返回 `.monkeyai/media/generated/<id>.svg`，该路径可以直接传给 `canvas_create_image`。

`media_vectorize_image` 接受以下选项：

- `mode: color | binary`：`color` 保留有限色彩层，`binary` 生成黑白轮廓。默认值是 `color`。
- `detail: simple | balanced | detailed`：控制路径复杂度。Logo 默认使用 `balanced`；路径过碎时使用 `simple`，轮廓细节不足时使用 `detailed`。

Runtime 将长边限制到 2048 像素，拒绝超过 10,000 条路径、超过 10 MB 的 SVG，以及包含 `<image>`、`<script>` 或 `<foreignObject>` 的结果。矢量化只负责描摹像素轮廓；品牌名、字距和几何细节仍需在最终 Logo Artifact 中校正。

## 当前边界

- 当前 Provider Adapter 支持 Agnes 与 Grok Imagine。
- Media MCP 不保存固定 Provider 配置；Runtime 从独立媒体模型目录按 Tool Call 的模型 ID 动态解析。
- 尺寸与比例由对应 Provider Adapter 校验。
- 环境变量仅是开发降级配置；未来 Agent Runtime 可替换目录和凭证解析来源而不改变 Tool Schema。
