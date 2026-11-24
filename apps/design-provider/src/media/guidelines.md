# apps/design-provider/src/media/

> L2 | 父级: [guidelines.md](../../guidelines.md)

成员清单：

- `artifacts.ts`：媒体产物落在设计会话工作区的 .monkeyai/media：图片和视频在 generated/，生成记录在 records/。参考素材只读工作区内普通文件；音视频读取须显式声明 referenceMedia 并按文件头识别类型，不放宽默认图片读取和路径/符号链接边界；安全目录也供画布生成任务复用；原子写入委托 src/atomic-file.ts，并保留原导出接口。
- `backend.test.ts`：媒体 HTTP 契约验证；生图归属、下载边界、轮询异常保留任务/模型/网关错误原因、缺少产物与恢复不重提测试。
- `backend.ts`：图片网关适配器；会话归属只附在任务创建请求；生图提交、接单持久化回调、按原 ID 恢复轮询和结果读取。非成功状态保留 task_id、model_id、error_code 与 error_message；unknown 明确结果不明并提示先核对原任务和扣费，不自动重提；成功但无输出单独报告 media_output_missing，不误报 generation_succeeded。
- `chroma-key.ts`：色键选择与透明蒙版；`chromaBackgroundAlpha` 返回实际观测底色，`inferTransparentChromaKey` 以最多16K透明RGB采样识别稳定饱和色键，供前置去色及统一边缘精修复用。
- `crop.test.ts`：验证 crop 的行为。
- `crop.ts`：实现 crop 的模块边界；入口 cropCanvasImage、validateGridLines、sliceCanvasImage。
- `cutout-refinement.ts`：抠图及透明图修复保存前的统一尽力精修；使用原始Alpha快照及截断距离带，仅检查透明边界内1–2像素，沿切向修孤立透明度突跳/部分缺口，并用固定邻域干净内部颜色清理低饱和黄绿过冲与中性亮边；不整体侵蚀、不新增/删除可见像素、不填透明孔洞；内部/细线/饱和彩色描边保护，过广蒙版改动或普通精修错误返回精修前结果；图片能力错误原样返回，不新增模型调用。
- `cutout-refinement.test.ts`：验证Alpha孤立异常、黄绿/白边、正常轮廓、细绒毛/彩色描边/透明孔洞及内部细节保护、扫描方向一致与安全回退。
- `cutout.test.ts`：验证纯色快路径、原生 Alpha 保留、不同底色与覆盖率的边缘去色、贴边主体及横纵条纹评估；覆盖质量不足与空图区分，以及低于严格面积/轮廓门槛的尽力处理；原生 Alpha 去色覆盖多种色键、软/不透明污染边缘、真实同色主体及内部半透明细节保护、未知透明 RGB 不猜色。
- `cutout.ts`：图片归一化、色键/纯色去底与透明度保留；抠图入口通过 `refineEdges` 启用固定 5×5 邻域混色反解，同时修正边缘 RGB 与 Alpha，仅处理可由邻近不透明主体解释的混色，不全图模糊、不修改可信原生 Alpha；已有 Alpha 的快路径及新色键结果仍检查透明 RGB 的稳定高饱和主色证据（最多约 16K 采样），在贴近透明背景且具有底色污染的边缘使用最多 7×7 邻域的干净主体颜色延展，仅改 RGB、不收缩蒙版，保护真实同色主体及内部细节；黑色/混杂透明 RGB 不推断底色；已知白底支持主体占据角落，自动底色识别仍保留置信门槛；`assessTransparentCutout` 将质量与是否含可见内容分开评估，严格 `validateTransparentCutout` 保持原契约；仅最终兜底启用 `bestEffort`，允许面积/轮廓置信不足但不返回程序删空的结果。
- `erase.test.ts`：验证 erase 的行为。
- `erase.ts`：实现 erase 的模块边界；入口 prepareEraseEdit、compositeEraseResult。
- `errors.ts`：定义上游 HTTP 错误及图片模型缺失错误，后者携带已知的提交状态。
- `layer-bounds.test.ts`：验证 layer-bounds 的行为。
- `layer-bounds.ts`：实现 layer-bounds 的模块边界；入口 layerBounds。
- `layer-mask.ts`：实现 layer-mask 的模块边界；入口 extractMaskedLayer、extractBoundedSubject、prepareBackgroundLayer。
- `layer-plan.test.ts`：验证 layer-plan 的行为。
- `layer-plan.ts`：实现 layer-plan 的模块边界；入口 EngineModelConfig、LayerSpec、parseLayers、identifyLayers。
- `media-service.ts`：共享图片和视频媒体服务；逐调用绑定取消信号，网络和后续保存不共享取消状态；`getImageModel` 按会话选择或内部显式 ID 只读返回 model/image_config，供制作计划绑定默认配置和 Agent 在比例提问前查询当前所选模型；`getVideoModel` 按会话默认值或显式资源 ID 只读返回 model/provider_model/video_config，不暴露凭据、不上传、不生成；显式资源解析失败独立报告 media_video_model_resolution_failed，不误报默认模型未配置，不回落替换显式选择；目录缺失返回 null 而非猜测能力；抠图接纳经过透明度与边缘校验的模型原生 Alpha；色键失败时先尝试本次结果的严格白底转换，避免丢弃合格结果并多发付费请求，再沿用至多一次白底生成改善；质量不足不直接报错，优先保留可见透明候选，再用宽松本地处理兜底，最后保留原图并返回 `cutout_quality: best_effort` 与说明；模型请求、解码和存储等真实操作错误仍透传，保存不在质量回退捕获范围内；本地/模型原生Alpha/色键/白底/尽力结果保存前均调用 `refineRemovedBackground`，质量校验与生图次数上限不变；透明图修复在去色键时校验原生Alpha并开启边缘去色，保存前同样调用统一精修，模型调用次数不增加；不透明图修复、分层及放大保持原处理；画布直接生图/编辑启用 preserveQuality，不允许自动降级用户选择的画质；Agent 路径保留原有参数策略；恢复任务使用最新凭据和原模型标识，拒绝网关地址变化，跳过参考图读取和新任务参数校验。画布参考图按画布素材读取（显式允许 SVG，因为图片容器可能是图形面板放进去的矢量图），非 PNG/JPEG 的参考图（webp/gif/svg）在提交前统一归一化成 PNG，参考图格式不决定能不能生成；归一化后的 PNG 仍受后端 10MB 上传上限约束。参考音视频按独立角色读取，不进入图片归一化；逐类数量、MIME、字节上限和模式 required/optional roles 在上传前验证，未声明音视频能力拒绝提交，图片脚本绑定与额外音视频参考分别核对。仅 reference_video 接受可选 start_seconds（有限非负数）和 require_audio（布尔），在读取/上传前校验，0和false原样透传，未设置不注入默认值，随画布请求持久化。 新生图和按既有任务恢复分别传递未提交和已提交状态。
- `image-model-capabilities.test.ts`：验证 Agent 图片模型能力查询跟随会话选择及模型切换，拒绝额外参数，不生成、不上传、不保存、不锁画布且不泄露凭据。
- `tools.test.ts`：验证 tools 的行为；覆盖普通生图实际供应商请求尾部追加风格且基础参数不变，逐字 Logo 与图片编辑不追加；视频能力查询覆盖会话隔离、显式模型选择、无效显式 ID 不回落且不误报默认未配置、空值拒绝、不泄露凭据及零生成副作用；抠图测试覆盖原生透明图、模型改返白底及异常原生 Alpha 重建时仅一次生成，未完全隔离/条纹结果的可见回退、空生成结果不覆盖已有主体、原图保留警告、正常/降级保存错误透传与原白底改善，并覆盖贴边主体的色键/白底/原生 Alpha 单次生成复用及保存前边缘去色；已有透明图本地去蓝边不生图，模型原生透明图一次生成后去蓝边且正常Alpha保持不变；覆盖本地/原生Alpha/色键/白底统一精修修正孤立亮点与黄绿过冲，模型调用次数不增加；透明修复覆盖色键/合格与异常原生Alpha的去色和孤立亮点精修、真实彩色细节保护、修复针孔、不透明修复逐像素保持及模型/保存错误透传。
- `tools.ts`：逐次绑定 MCP 取消信号，保留进度与结果格式。普通生图通过 imagePrompt 回调追加当前已选风格，不回写入参或动态改工具 schema，逐字 Logo、编辑及其他派生操作不注入风格。引擎用的媒体工具（MCP 服务 monkeyai-media）：图片与视频能力只读查询、图片与视频生成、编辑、色键消除背景、分层、超分、矢量化。会话由请求头 X-MonkeyAI-Session-ID 给出。图片比例提问及切换模型后先用 `media_get_image_model` 查询当前会话所选模型的 image_config，并按画质与 allowed_aspect_ratios 构造选项；该查询不接受显式 model、anchor 或其他参数。视频首次生成或换型号先查 `media_get_video_model`，通用 schema 是参数合集，不代表型号均支持；未声明的 generate_audio 即使为 false 也不能传，不把缺少开关等同于无声。输出目标可省略或传 null，新结果不预建容器，参考文件必须使用真实工作区相对路径；不存在/类型错误/空字符串目标在提交前返回结构化原因与纠正指引，锁定不允许移除目标绕过，开始执行后不能声称 submitted=false。仅本地模式/参数拒绝附加 submitted=false 与当前能力，不自动删参数或重提付费生成；查询工具不接受 anchor、不锁画布。
- `production-guard.ts` / `production-guard.test.ts`：通用媒体生成不依赖旧制作归属，分镜、当前/归档素材及其参考均可用于用户的新请求；只校验显式输出目标存在、媒体类型正确且目标/所属组未锁定，忙碌保护由 canvas.activity 保留。不要求先创建旧视频操作或补逐段授权；MediaTargetError 保留原错误码并区分目标缺失、类型错误和锁定。测试覆盖可空 schema、本地参考图无目标/空目标生成、历史不变、锁定/类型/虚构/空白目标提交前拒绝与可纠正反馈，以及后端失败不误报未提交和只读查询无副作用。
- `types.ts`：媒体服务与后端适配器的共享契约；媒体模型、请求、产物、MediaTaskReference/MediaTaskOptions 和依赖类型。
- `video-backend.ts`：本地客户端的 MonkeyAI 异步视频网关适配；按目录校验并上传图片/音频/视频参考、透传已声明的 seed、提交任务、轮询终态并下载同源视频。上传/查询/下载遇到网络异常、429/5xx 最多重试两次，退避 1s/2s；明确失败任务可重新生成两次，参数、审核、权限和余额错误不重试；创建请求仅明确限流时重发，断网或 5xx 等接单结果不明时不盲目提交。接单后先等待持久化回调；恢复路径只查询原任务，不上传参考图或重新生成失败任务。所有尝试共用 20 分钟默认期限，错误码/消息与重试进度向调用方透传。
- `video-metadata.ts`：在网关缺少尺寸时受限扫描真实 MP4 的 tkhd，拒绝损坏盒、过多盒和非法尺寸，不猜分辨率。
- `video-model-capabilities.test.ts`：Seedance 30 秒/音频默认与 false、Agnes 大小写、标准/Flash 的音频参数 true/false 本地拒绝及能力反馈、显式修正后仅一次提交、条件规则/步长、30 张参考图/模式空提示词和缺少尺寸输出回归。
- `video-backend.test.ts`：验证视频参考图（含把画布 webp/gif/svg 参考图转成 PNG 后上传、SVG 参考图显式允许读取）、任务轮询、输出保存和安全边界，以及临时错误恢复、任务重建、重试上限、失败原因、期限、永久错误不重试和模糊提交不重复扣费。
- `cancellation.test.ts`：真实 MCP HTTP 验证并发调用取消隔离、迟到产物拒绝和视频受理后停止轮询。
- `vectorize.ts`：实现 vectorize 的模块边界；入口 VectorizeMode、VectorizeDetail、vectorizeImage。

- `image-processing.ts`：设计进程唯一 sharp 加载入口；等待宿主预检，合并首次检测、缓存状态并发布通知。

- `image-processing.test.ts`：验证并发检测、零提交降级、原图检查点、受理上下文及严格信封。

- `image-artifact.ts`：校验原图检查点的路径、MIME、字节数和摘要；缺失允许取回旧任务，变更文件拒绝覆盖。

所有像素操作通过 image-processing 按需加载；vectorize 仅在矢量化操作中加载 @neplex/vectorizer。通用生成先保存原图和检查点，再读取像素；普通 Agent 仅在当前请求保留受理上下文。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
