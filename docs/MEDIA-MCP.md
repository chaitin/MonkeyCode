# Media MCP 本地调试

当前内置 `monkeyai-media` 随 MonkeyAI Runtime 在本地启动，并只注入设计会话。Runtime 按显式模型、会话选择或目录默认读取图片/视频模型，并统一通过 MonkeyAI 媒体网关调用；上游具体模型、网关地址和短期调用凭证不会暴露给 OMA。VTracer 等本地处理工具不读取媒体模型配置。

## 配置与启动

图片与视频模型目录、网关地址和调用凭证由 ConfigSync 从服务端同步。客户端在设置中配置个人媒体模型，但上游密钥由账号服务器保存、只写不回填，媒体生成始终走网关。会话与画布分别提供媒体模型选择；个人模型支持共享给用户、分组或全部成员，接收者不会获得上游密钥。

## 端到端验证

新建设计任务后输入：

```text
请使用当前图片模型以 1K、16:9 生成一张产品发布会主视觉，并把生成结果作为图片节点放到画布上。
```

期望调用顺序：

```text
media_generate_image
→ .monkeyai/media/generated/<id>.png
→ canvas_create_image
→ .monkeyai/design/<canvasId>/assets/images/<id>.png
→ 画布图片节点
```

生成记录保存在 `.monkeyai/media/records/<id>.json`，不包含凭证。Runtime 将通用的 `size`、`ratio` 参数转换为后端接口的 `quality`、`aspect_ratio`，实际支持范围由服务端图片模型校验。

## 视频生成工具

`media_generate_video` 统一封装 MonkeyAI 的异步视频 API：按需上传工作区参考图，提交任务，轮询至成功，再将同源网关输出下载到 `.monkeyai/media/generated/<id>.mp4` 或 `.webm`。返回值包含 `source_path`、宽高、时长、任务 ID、模型与生成模式；随后把这些字段传给 `canvas_create_video`，视频会复制进当前画布的 `assets/videos/` 并生成可播放的视频节点。

支持模式：

- `text_to_video`：不传参考图。
- `image_to_video`：传一个 `first_frame`。
- `last_frame_to_video`：传一个 `last_frame`。
- `first_last_to_video`：各传一个 `first_frame` 和 `last_frame`。
- `reference_image_to_video`：按当前模型能力传 `reference_image`，平台最多 30 张，具体上限可更小。

可选参数是 `resolution`、`aspect_ratio`、`duration_seconds` 和仅部分型号支持的 `generate_audio`。时长平台上限为 30 秒；分辨率保留目录公布的大小写。省略参数时使用目录中的模式默认值，客户端按类型、模式限制与条件规则校验，最终仍由网关校验。空提示词仅在该型号/模式不要求 prompt 时接受。上传给网关的参考图仅支持 PNG/JPEG、单张最大 10 MB，因此其它格式（webp/gif/svg）会先统一转成 PNG 再上传，转换后仍超过 10 MB 才会失败。输出限制为 MP4/WebM、最大 256 MB。任务默认最多等待 20 分钟。

## 图片处理工具

- `media_generate_image`：使用 Agent 提交的 `prompt` 文生图。
- `media_generate_user_prompt`：仅用于当前用户消息本身就是完整目标 Logo 提示词的情况；媒体服务直接从会话存储读取该轮唯一的用户文本并原样生成，不接收 Agent 改写的 `prompt`。消息带请求前缀、旧品牌参考或解释时不使用。
- `media_edit_image`：以工作区图片为参考执行非破坏式图生图。
- `media_remove_background`：混合消除背景。已有 Alpha 或规则纯色背景在本地用边缘连通泛洪快速处理；复杂背景和指定主体时，让后端模型把背景涂成主体里没有的纯色，再由本地色键转成带 Alpha 的 PNG。模型不负责输出透明通道。
- `media_extract_layers`：按 1–10 个语义层逐层生成；背景补全遮挡区域，对象、文字和特效输出透明 PNG。每层独立计费，单层失败不会丢弃其他成功层。
- `media_upscale_image`：以 2K 或 4K 重新生成忠实高清版本。
- `media_vectorize_image`：使用本地 VTracer 将 PNG、JPEG 或 WebP 描摹成由真实 `<path>` 组成的 SVG。该工具不调用媒体模型，也不会把原位图嵌入 SVG。

所有输入都使用工作区相对路径；Runtime 拒绝绝对路径、符号链接、越界路径、非图片内容和超过 30 MB 的来源。分层限制到 1K/2K，避免 RGBA 后处理产生过高内存压力。产物仍保存到 `.monkeyai/media/generated/`，并返回可直接交给 Canvas MCP 的 `source_path`。

画布端可通过 `canvas_create_layer_group` 将成功的分层结果一次写入文档；各层共享 `layerGroupId` 和画布坐标。模型补出的遮挡区域属于生成式推断，不等同于恢复原始设计文件。

## 将 Logo 中间稿转换为 SVG

Logo 在用户指定风格或要求参照样例图时直接按用户方向生成并审看一张位图：完整目标提示词单独构成当前消息时用 `media_generate_user_prompt` 原文生图，旧品牌风格参考用 `media_generate_image` 加独立目标要求，不搜索模版；否则每批从 Logo 二级分类免费池随机取四个此前未用的 OhMyInspire 模版迁移提示词，生成四张位图；目录实际失败、提示词不足四份或未用模版不足四个时，改为六个品牌化无模版方向、六张位图供选择或换批。只有直接路径中质量成立的位图、或探索路径中用户选中且质量成立的位图才交给 `media_vectorize_image`；矢量化工具返回 `.monkeyai/media/generated/<id>.svg`，该路径可以直接传给 `canvas_create_image`。

`media_vectorize_image` 接受以下选项：

- `mode: color | binary`：`color` 保留有限色彩层，`binary` 生成黑白轮廓。默认值是 `color`。
- `detail: simple | balanced | detailed`：控制路径复杂度。Logo 默认使用 `balanced`；路径过碎时使用 `simple`，轮廓细节不足时使用 `detailed`。

Runtime 将长边限制到 2048 像素，拒绝超过 10,000 条路径、超过 10 MB 的 SVG，以及包含 `<image>`、`<script>` 或 `<foreignObject>` 的结果。矢量化只负责描摹像素轮廓；品牌名、字距和几何细节仍需在最终 Logo Artifact 中校正。

## 当前边界

- Media MCP 只调用 MonkeyAI 媒体网关，不直连 Agnes、Grok、MiniMax 等上游 Provider。
- 未指定媒体模型时使用会话选择或目录默认；显式选择失效会报错，不偷偷换模型。
- 视频任务是异步协议；MCP 工具轮询期间会发送状态进度，等待终态后才返回本地产物路径，当前不提供取消。
- 尺寸、比例、时长及上游模型能力由后端接口校验。
