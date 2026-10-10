# apps/design-provider/src/media/

> L2 | 父级: [guidelines.md](../../guidelines.md)

成员清单：

- `artifacts.ts`：媒体产物落在设计会话工作区的 .monkeyai/media：图片和视频在 generated/，生成记录在 records/。读参考图只读工作区内的普通文件。
- `backend.test.ts`：媒体 HTTP 契约验证；生图归属和下载边界测试。
- `backend.ts`：图片网关适配器；会话归属只附在任务创建请求；生图提交、轮询和结果读取。
- `chroma-key.ts`：实现 chroma-key 的模块边界；入口 ChromaKey、chromaKeyHex、rankChromaKeys、chromaBackgroundAlpha。
- `crop.test.ts`：验证 crop 的行为。
- `crop.ts`：实现 crop 的模块边界；入口 cropCanvasImage、validateGridLines、sliceCanvasImage。
- `cutout.test.ts`：验证 cutout 的行为。
- `cutout.ts`：实现 cutout 的模块边界；入口 normalizeImage、imageDimensions、prepareUpscaleSource、preserveSourceAlpha。
- `erase.test.ts`：验证 erase 的行为。
- `erase.ts`：实现 erase 的模块边界；入口 prepareEraseEdit、compositeEraseResult。
- `errors.ts`：实现 errors 的模块边界；入口 MediaProviderError。
- `layer-bounds.test.ts`：验证 layer-bounds 的行为。
- `layer-bounds.ts`：实现 layer-bounds 的模块边界；入口 layerBounds。
- `layer-mask.ts`：实现 layer-mask 的模块边界；入口 extractMaskedLayer、extractBoundedSubject、prepareBackgroundLayer。
- `layer-plan.test.ts`：验证 layer-plan 的行为。
- `layer-plan.ts`：实现 layer-plan 的模块边界；入口 EngineModelConfig、LayerSpec、parseLayers、identifyLayers。
- `media-service.ts`：实现 media-service 的模块边界；入口 LayerProgress、MediaService。
- `tools.test.ts`：验证 tools 的行为。
- `tools.ts`：引擎用的媒体工具（MCP 服务 monkeyai-media）：图片与视频生成、编辑、色键消除背景、分层、超分、矢量化。会话由请求头 X-MonkeyAI-Session-ID 给出。
- `types.ts`：媒体服务与后端适配器的共享契约；媒体模型、请求、产物和依赖类型。
- `video-backend.ts`：MonkeyAI 异步视频网关适配；上传参考图、提交任务、轮询终态并下载同源视频。
- `video-backend.test.ts`：验证视频参考图、任务轮询、输出保存和安全边界。
- `vectorize.ts`：实现 vectorize 的模块边界；入口 VectorizeMode、VectorizeDetail、vectorizeImage。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
