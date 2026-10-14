# apps/design-provider/src/media/

> L2 | 父级: [guidelines.md](../../guidelines.md)

成员清单：

- `artifacts.ts`：媒体产物落在设计会话工作区的 .monkeyai/media：图片和视频在 generated/，生成记录在 records/。读参考图只读工作区内的普通文件；安全目录与原子写入也供画布生成任务持久化复用。
- `backend.test.ts`：媒体 HTTP 契约验证；生图归属和下载边界测试。
- `backend.ts`：图片网关适配器；会话归属只附在任务创建请求；生图提交、接单持久化回调、按原 ID 恢复轮询和结果读取。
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
- `media-service.ts`：共享图片和视频媒体服务；画布直接生图/编辑启用 preserveQuality，不允许自动降级用户选择的画质；Agent 路径保留原有参数策略；恢复任务使用最新凭据和原模型标识，拒绝网关地址变化，跳过参考图读取和新任务参数校验。
- `tools.test.ts`：验证 tools 的行为。
- `tools.ts`：引擎用的媒体工具（MCP 服务 monkeyai-media）：图片与视频生成、编辑、色键消除背景、分层、超分、矢量化。会话由请求头 X-MonkeyAI-Session-ID 给出。
- `types.ts`：媒体服务与后端适配器的共享契约；媒体模型、请求、产物、MediaTaskReference/MediaTaskOptions 和依赖类型。
- `video-backend.ts`：本地客户端的 MonkeyAI 异步视频网关适配；上传参考图、提交任务、轮询终态并下载同源视频。上传/查询/下载遇到网络异常、429/5xx 最多重试两次，退避 1s/2s；明确失败任务可重新生成两次，参数、审核、权限和余额错误不重试；创建请求仅明确限流时重发，断网或 5xx 等接单结果不明时不盲目提交。接单后先等待持久化回调；恢复路径只查询原任务，不上传参考图或重新生成失败任务。所有尝试共用 20 分钟默认期限，错误码/消息与重试进度向调用方透传。
- `video-backend.test.ts`：验证视频参考图、任务轮询、输出保存和安全边界，以及临时错误恢复、任务重建、重试上限、失败原因、期限、永久错误不重试和模糊提交不重复扣费。
- `vectorize.ts`：实现 vectorize 的模块边界；入口 VectorizeMode、VectorizeDetail、vectorizeImage。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
