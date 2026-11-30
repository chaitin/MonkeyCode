# apps/design-provider/src/

> L2 | 父级: [guidelines.md](../guidelines.md)

成员清单：

- `task/expert-context.ts` / `task/expert-context.test.ts`：按任务恢复原画布、验证归属并保存幂等标记；编码交接说明只引用原产物和确认选择，不携带设计流程门禁。

- `canvas/grid.test.ts`：画布布局、媒体格式保留与合成预览回归，覆盖有/无文字层的品牌多素材位置、尺寸及原文件保留；目录预览使用注入的请求夹具。
- `catalog/catalog.test.ts`：目录筛选、分页及 MCP 查询回归；通过注入请求验证预览来源限制。

- `atomic-file.ts`：任务、画布和媒体共用的原子文件替换；可重建资源使用无 fsync 的 atomicReplace，画布和媒体保留 atomicWrite 持久写入；失败清理临时文件。
- `atomic-file.test.ts`：替换失败保留原内容、清理临时文件及重试保存回归。
- `task/task.ts`：任务说明和设计选择上下文；图片保留真实类型，确认主体和交付后才在制作阶段按需查找、读取专项方法，不预加载海报和 HTML，整图不加 HTML 包装；已选风格与设计系统准备成功后才创建画布和任务文件，失败返回资源类型、ID 与原因，不清空用户选择；模板准备失败也拒绝创建。资源说明使用原工作区绝对位置，切换 worktree 后不改定位；清单保留相对路径并记录 workspacePath；模板说明同样使用绝对目录。已有上下文须成功读取，JSON 与说明通过共享原子写入保存。普通 Agent 生图从当前持久选择提取风格名称与描述，只追加请求尾部，不携带文件操作契约；不改基础提示词和固定引擎配置，无风格不追加。
- `canvas/store.ts` / `canvas/service.ts` / `canvas/composition.ts` / `canvas/video-audio.test.ts`：视频容器音轨持久化校验仅允许 `assets/audio/` 安全相对路径，限制数量、唯一 ID、有限时间、音源区间和 0–200% 音量；新素材替换前将旧音轨归档进历史版本，新视频不误继承旧音轨；视频目标可经素材导入入口导入音频但不创建额外容器，仍执行锁定/活动/路径校验。组合工程按实际源区间拆出独立音轨，保留静音/音量；超过工程 16 轨上限整体失败，不丢失部分音轨；源音轨快照随工程视频片段保存，实际混音只使用独立轨道。

- `capability.ts`：设计进程组合根；身份变化同时清空资源身份与完整目录缓存；截图使用单次调用取消上下文绑定底层 HTTP，不关闭其他请求共享的 MCP 客户端；取消后不重试，连接等待也受总预算限制；记录客户端连接、连接关闭、请求、响应及失效重连；以请求标识贯通桌面，以客户端标识关联 runtime 转发，不记录内容或凭据；凭据只在能力进程使用；设计能力及媒体依赖组装；Agent 普通生图在媒体调用边界读取会话当前风格并追加到请求末尾，普通非设计会话原样发送，逐字 Logo 路径不追加；不随风格变化重建专家提示词或工具定义。Agent通用媒体生成不经过旧制作归属拦截，仅对显式输出目标核对类型、锁定与活动保护；画布 MCP 按请求中的会话身份选择独立工具定义，无会话枚举默认不暴露 PPT 参数；普通任务媒体 profile 仅开放图片生成、图片编辑、视频能力只读查询与视频生成，不加载画布、设计专家或设计任务规则。input 生命周期仅放行无画布、无节点引用的普通媒体输入；已有画布继续冻结本轮选区，包括切回通用助理的任务；缺失的设计画布和无效引用仍报错。整图模式按目标工具清单注册服务、专家预加载和远程命令。创建时逐项解析所选风格、系统和模板包，内置引用直接读取随包文件。空白画布与图片案例引用可离线创建。
- `errors.ts`：将错误文案、结构化原因码与 cause 原因链提取为可传输文本；不序列化堆栈、请求对象或请求头。
- `index.ts`：显式注入全局 WebSocket 的设计能力进程入口（docs/RUNTIME-ARCHITECTURE.md 第 6 节）。main 在 Linux 使用随包 Node，其他平台使用 utilityProcess；启动消息统一经 parentPort 交来。runtime 广播 `_monkeyai/auth/changed`，或宿主交来的 runtime 端点换了（切账号会停掉旧进程再起新的，旧进程来不及广播），都转给能力的 `credentialsChanged()`，不再沿用旧身份的 respub token 与目录缓存。init 接收公共 CA；runtime 消息携带服务端来源，切换或退出时销毁旧网络池。独立模式由 runtime 经 stdin 交付配置。
- `runtime-endpoint.ts`：判断宿主交来的 runtime 端点是否换成了另一个进程；同一端点的重复投递与首次连接不丢缓存。
- `server-fetch.ts`：独立宿主按 HTTP_PROXY、HTTPS_PROXY 与 NO_PROXY 出网。代理隧道和直连共用目标证书策略；仅宿主选定服务端的完整 HTTPS 源使用产品 CA 连接池，第三方资源与跨来源跳转沿用默认根；仅产品 CA 直接签发的叶证书可兼容名称，链、有效期与用途由 OpenSSL 验证。
- `layers.ts`：临时会话归属到发起任务的设计会话；临时图层 Agent 的执行入口。
- `layers.test.ts`：验证图层草案先复核再生成，临时 Agent 在同一轮完成复核与工具调用。
- `sessions.ts`：设计会话的工作目录与创建负载归 runtime；上下文按需缓存。输入选区每次查询 runtime 当前消息投影，不缓存，不吞掉查询错误；临时会话沿原归属映射读取主会话。
- `ui.ts`：直接 canvas_apply 可携带观察版本，在同步写入前拒绝过期版本。按请求命名裁剪、钢笔与处理副本，去背景质量不足时采用复核标题。给界面的工具（MCP 服务 monkeyai-design，经 runtime 的 /cap 转发）；`design_style_decision` 支持全部设计任务选择/清除风格，清除风格或系统直接写入任务文件，跳过风格会唤醒等待方；保存资源并通知所有界面；风格保存不受网页/PPT 首次生成门禁类型限制，决策和资源引用仍严格校验；抠图质量不足仍原位写回可见结果，并在容器标题标注「消除背景（尽力处理）」，不把质量警告当作操作报错；`canvas_import_project_source` 接受工作区 sourcePath、本地上传 name/dataUrl 或分块上传 name/uploadId（三选一），工作区文件沿用安全路径校验，本地上传校验类型、文件头和大小后准备工程资产，保护目标锁定/忙碌状态，不创建画布容器或提前保存时间轴草稿；本地上传的 SVG 走 `media/artifacts.ts` 的 `isSafeSvg`，只接受 `<svg>` 根元素且不含脚本、事件属性、外部引用与 DTD 的纯图形，因为资源会以 `image/svg+xml` 下发给浏览器执行；工程片段的效果与转场由 `canvas/store.ts` 的 `parseProjectTracks` 白名单校验：`effects` 最多 17 条、kind 需在固定集合内且不重复、强度为 (0,1]，`transition` 的 kind 需在固定集合内、时长为 (0,10000]；画布输入框通过 `canvas_generate_media` 直接绑定模型、模式、参考图和参数，不经 Agent；图片受理后异步请求会话标题，视频接单后异步复用同一 AI 标题能力并独立返回当前提示词摘要，失败不影响媒体生成；视频先从首个非空短句提取最多 32 个字素作为回退名，AI 返回后按任务身份和原始/成片源再次核对再更新，手动名称保留；1:1空容器仅作占位；图片填充读取实际元数据并保持展示长边，视频有实际像素时精确按其比例重排且保留面积/中心，无实际尺寸才使用已选比例；图片衍生结果也不拉伸回旧比例，移动而未缩放的恢复写回不撤销自动比例。画布可信 canvas_production 仅保存分镜剧本采用与片长确认，prepare_video_plan 只登记方案文稿；旧媒体参数/生成确认不可执行。`canvas_get` 返回持久任务状态，`canvas_resume_media` 按原任务 ID 恢复查询，不重新提交生成；`canvas_generate_media` 的 retry 标志区分重试与主动新生成，已完成请求重试只返回原结果；聊天仍使用引擎媒体工具。 远程生图遇到提交前的模型缺失，返回原因和 submitted=false。

子模块：

- [catalog/guidelines.md](catalog/guidelines.md)：设计目录、来源传输与资源物化。

- `canvas/pptx-export.ts` / `canvas/pptx-export.test.ts`：PPT workflow 的内部导出连接，清单与会话由 Host 取得，复用现有执行端导出；确认页数和实际工作区文件后才返回 exported 回执，质量检查状态独立，无参数工具拒绝自报会话与路径，不弹保存框。
- `canvas/tools.ts` / `style-choice.test.ts`：画布 MCP 工具入口；截图向下传递请求取消信号及显式通道选择；backend 默认 desktop，browser 使用设备上独立启动的 Chrome/Edge，不静默回退；媒体目标与来源放置引用支持省略/null，空字符串与无效显式目标仍拒绝；放置错误提示核对真实文稿并复用已生成文件。风格等待和空 HTML 选区等待直接返回所选风格完整回执，在首次读取前后及恢复后检查取消，避免错过 abort 后重新悬挂或返回迟到选择；回归覆盖读取前、读取中及已注册等待的取消，并验证下一次选择仍可正常完成。
- `canvas/service.ts`：风格决定从已保存的本地规范返回名称、描述、规范全文和绝对路径，不再依赖补充指令或远程模板查询；资源路径及真实目标不得越出任务目录。画布节点与资源操作服务；Agent 选区优先使用组合根注入的 runtime 实时引用，已消费插话自动换目标，能力重启后仍读原来源；明确空引用不回退，查询失败直接报错。旧 runtime 或无活动轮次才沿用本地快照与界面选区。目录预览通过注入 fetch 下载，来源白名单、禁止跳转和图片大小校验保持独立。
- `catalog/design-fetch.ts`：development 构建的设计资源请求日志；成功且不足 1 秒的请求静默，HTTP 失败、网络异常与至少 1 秒的请求只输出一条 end 日志；只含 id/method/origin/pathname/attempt/status/duration/size，缺少 Content-Length 时不写 size，attempt 单独摘掉不发给服务端，错误只给 timeout/network 分类。
- `config.ts`：内置云端 base 常量 `DEFAULT_RESPUB_BASE_URL`（来自 `@monkeyai/protocol`，CSP 共用）；非生产调试配置在宿主允许且 `NODE_ENV!=production` 时读取 `MONKEYAI_DESIGN_RESPUB_BASEURL`（兼容旧名 `_URL`）与 secret，校验 base 形态并在本地签发 HS256 respub token（aud=respub-design，10 分钟）；只打印 base，不打印 secret。
- `catalog/resource-client.ts`：三源（respub、monkeyai、ohmyinspire）设计资源客户端；固定顺序是先要 token 探测内置云端 base，hub 不可用（网络/超时/5xx/404/401/403/非 JSON）才惰性读取 config 走服务端目录。只有拿不到 hub 凭据才先试匿名公开目录：`transport.token()` 抛错（未登录 `design_unauthorized`、服务端缺签发配置 `design_unavailable` 都算）或 hub 回 401/403；网络、超时、5xx 维持原顺序直接回服务端快照。匿名源不带任何凭据、不发 snapshot/publisher 参数，快照身份取列表响应的 `asset_snapshot_id`，裸 64 位 hex 摘要归一成 `sha256:` 前缀，站点根相对地址按 origin 补全；它没有 taxonomy（返回空词表）也没有媒体端点，图片地址只校验 origin。风格静图允许对象存储无扩展名地址，但显式视频和网页不作为封面；设计系统详情从 metadata 归一化分类、色板与能力，所有来源的系统列表缺少展示字段时最多并发 6 个条目补齐；详情仍为空且有下载包时读取包内根目录或 design-system-<id>/metadata.json，受 ZIP 文件数与解压大小限制，按详情清单核对元数据大小与摘要；不用正文猜配色。按来源、发布者、快照和摘要只缓存展示字段，失败不缓存，reset 一起清空。respub 探测失败按 2s→4s→8s→16s→32s 封顶 60s 的退避重试，匿名源同样退避，冷却期复用上次结论。账号切换时 `reset()` 清空 config、快照、三源探测结论与退避状态，并让传输层丢掉旧身份的 token。除 config 与 token 外全部请求带固定 snapshot 与 publisher，严格校验 `asset_snapshot_id` 与 `sha256:` 摘要，HTML 响应不当空目录；媒体 URL 只带一个 token，下载地址必须在来源 base 之下。
- `catalog/transport.ts`：config/token 走 ACP，本地 JSON/ZIP 走 runtime 桥接并注入本机 Bearer，hub 直连；不读全局服务器配置。config 与 token 只在进程内存缓存；token 端点不可达时只有仍在有效期内的缓存 token 可用，hub 返回 401/403 才作废缓存。`reset()` 在账号切换时清空缓存并用代次丢弃在途的旧身份结果，旧 token 不再兜底。token 的请求、签发与失败保留诊断（只含 target、原因、耗时、expires_at），所有构建的缓存命中均静默，绝不记录 token。
- `catalog/catalog.ts`：风格和设计系统未指定页码时按来源顺序读完分页；公开源会将页长夹到 20，按空页或重复页终止，不按短页截断；模板与显式页码仍只取单页。完整目录按来源、类型及归一化筛选合并并发请求，成功结果缓存 60 秒、最多 32 项，返回独立副本；失败不缓存。capability 在账号变化时调用 reset，旧请求不能回填新缓存。
- `catalog/resource-client.test.ts`：快照绑定、发布者校验、401/403、非 JSON、参数透传、桥接与下载地址信任、媒体 token 的回归。
- `catalog/anonymous-resource.test.ts`：匿名公开目录降级的回归；token 签发失败与 hub 401 才转匿名，网络/5xx 不转；请求不带 Authorization；裸摘要归一、`asset_snapshot_id` 作为 ref.version、站点根相对地址补全、空 taxonomy、下载不带凭据、reset 后重新探测。
- `catalog/design-resources.ts`：风格与设计系统的远程物化；目录名按 publisher/kind/id/digest 派生，正文和 `resource.json` 清单原子替换。设计系统按详情 `files` 逐文件核对摘要，上游包统一包在 `design-system-<id>/` 下时剥掉该层，清单路径带不带前缀都认；`DESIGN.md` 正文以详情 `content` 为准。
- `canvas/media-upload.ts`：界面二进制块处理器，与 MCP 共用本机鉴权但不进入 MCP JSON；单块 512 KiB，按会话、凭证及偏移追加并返回确认，不泄露内部错误；`capability.ts` 仅在 /mcp/design 显式登记。
- `canvas/export-uploads.ts`：MP4/WebM/WAV/MP3/M4A 的分块落盘，二进制与既有 JSON 追加复用相同身份/顺序校验，单块 512 KiB、本地导入 purpose=import 保留 30 MiB 限额，工程导出总量资源保护上限 16 GiB；凭证绑定会话/工作区/画布，校验顺序、完整大小及文件头，完成后一次性消费，不接受客户端路径；失败、取消或 15 分钟空闲回收临时文件。`ui.ts` 的 `canvas_export_upload` 管理传输，既有音视频导入入口接受 uploadId 或 dataUrl（二选一），外部上传仍保留原有限额。`canvas/export-uploads.test.ts` 覆盖顺序、身份隔离、伪造格式、失败清理与超时；`canvas/grid.test.ts` 验证超过 30 MiB 的三种媒体原字节导入并保留工程。`canvas_import_extracted_media` 验证两个上传后用一次 node.batch 同时创建无声视频和独立音频，失败清理复制资源，界面按一个历史步骤撤销；`canvas/media-import.test.ts` 覆盖 88 秒 WAV 的真实 20 MiB HTTP 边界、原字节保留、原子失败回滚及五种媒体的工程资源/轨道导入。

- `canvas/`：画布节点、资源与合成结果存储；收纳组使用 group 节点与公共 groupId，校验成员必须指向现有分组且禁止嵌套；移动/删除分组包含全部成员（包括隐藏成员），修改成员归属同时保护来源与目标组的锁定/忙碌成员，原子批操作支持移入已有组及撤销，取消分组先清除成员归属；批操作上限 1024，支持百镜分组，单个分组再限制成员上限 1023，让「删除分组」的重建成员仍能在一次批操作内撤销，超限的入组与建点返回 canvas_group_full；整组复制重映射成员归属并为 HTML 复制独立 Artifact，组内创建、媒体替换与衍生节点保留归属，选择分组时同时提供成员内容与图片附件；`canvas/groups.test.ts` 覆盖层级校验、原子持久化、复制、移动、删除、容量上限和忙碌保护。HTML 创建/更新及直接写文件后提交共用协议中的 UTF-8 字节预算，为预览加工预留 16 KiB，超限不标记提交完成，工具定义与错误返回具体上限及外置图片/拆页建议；图片容器的 `markups` 保存画笔、矩形、椭圆、直线、箭头和短文字，坐标相对容器可见区域，不改原图像素；选中后发给模型的附件和 `marked_source` 是叠上标注的副本，原文件仍不含标注；原位填充或替换保留标记，旁置结果不复制标记，拆成图层时按中心点换算到对应图层。`canvas/store.test.ts`、`canvas/image-markups.test.ts` 覆盖校验、重开和填充保留。`canvas/store.test.ts`、`canvas/grid.test.ts` 覆盖字节边界、文件保留及真实 MCP 错误，并覆盖乐观保存比对真实文件、保留尚未 commit 的 Agent 写入；HTML 创建工具按设计类型深复制定义，非 PPT 会话隐藏 slide_index、style_source 及 PPT 创建说明，PPT 保持完整定义；非 PPT 创建时仍容错忽略误带的合法 slide_index，不写入页码，PPT 仍校验页码与唯一性；Agent 先创建但未提供 HTML 内容的产物统一持久保存 draft，覆盖 Logo 概念板生成素材到首次提交的间隔，成功 commit 才清除，失败及重开保留；用户预建空容器和直接带内容创建的普通 HTML 不冒充生成任务；校验视频水印的可选九宫格位置、调色参数、有界 3D LUT 与最多 50 段轻量字幕，替换视频时字幕随旧版本归档而不套用到新片；导入照片、目录参考图和时间轴静态图片保留原编码，仅需纠正 EXIF 方向或提取 GIF 静态帧时重编码；合成预览按合成节点独立保存并关联，最长边 1024、文件不超过 2 MiB，高清资源与导出优先使用写时复制共享磁盘数据，不支持时普通复制，文件仍可独立编辑；导出的落盘同步用可写句柄，Windows 的 FlushFileBuffers 拒绝只读描述符（EPERM）。媒体工程新建时只摆一条同类轨道（视频工程「视频轨道 1」、音频工程「音频轨道 1」），音频、字幕轨道等真正用到时再由 `appendMediaProject` 与文字面板按需新建，按需新建的轨道沿用「视频轨道 N / 音频轨道 N」命名；`canvas/grid.test.ts` 覆盖默认轨道与按需新建。
- 图片、海报、Banner、封面与参考图创作共用 image route；未明确交付方式时问一次可编辑图还是整图，沿用已确认答案，主体不明先消歧。整图直接生成并评审，不搜索或适配外部技能；可编辑制作按实际需要保留图层。参考、技能、版式和提交合并到制作阶段，不各设必经关卡；制作步骤自动加载内置图片、海报、HTML 与参考方法，按任务采用，不提前或重复调用 Skill，也不与 complete_step 并行；查找结果仅作线索，不调用当前步骤之外的技能，其他外部方法按需查找、可部分借鉴，读取或适配失败不阻塞，不要求完整适配正文或技能文件。局部修改复用已确认信息。品牌素材按目标可选，允许准确复用与保留识别特征的改编，不固定增加问卷；多素材预览用 current 保留各自尺寸，分层保留源节点和合成图，原型/PPTX 仍拒绝合成。真实预览、五视角与最多三轮评审、权限及取消边界保持不变；不需要编辑层不等于跳过评审。
- `canvas/source-placement.ts` / `source-placement.test.ts`：新结果以真实触发文稿 placement_node_id 为放置锚点，来源关联 source_node_id 与位置解耦；有来源文本可省略 x/y，图片/视频默认展示长边随当前文稿且尊重已有手动偏好，显式位置仍优先，替换锚点不混用。按当前层级的旋转包围盒就近避让，不使用全画布最右端；新收纳卡忽略即将收起的成员，文稿在组内则靠近主画布父组。工程可放在制作计划旁且不改变分辨率。测试覆盖远处旧节点、拥挤/旋转、来源不变、跨层级、非法引用和真实 MCP。
- `canvas/story-groups.ts` / `story-groups.test.ts`：Agent 的 `canvas_group_story_assets` 按来源文本 ID 与类别稳定复用平级收纳组，自动归类本批真实分镜、角色图、场景图、分镜图、视频片段（clips，按 segment_id 收纳同段帧图、视频和该视频成员对应的同来源分镜原文本）；clips 可把分镜文本从同来源系统分镜组收回片段组，手动分组和其他片段组成员仍保留并返回 preserved_node_ids；不依赖组名、不合并正文、不复制文件；新视频片段收纳卡从对应分镜所在主画布父组右侧开始三列逐行避让排列，不再环绕分镜四周，忽略即将收起的成员且保留已有组位置；新分镜、首尾帧和视频按标题数字顺序三列规整，已有成员不重排，其他类别保留坐标，已有其他分组保留并返回 preserved_node_ids。原子追加、无变化重试不写入/不通知；仅clips可在起始方式确认前预建空片段组，其他类别无真实成员不建空组；clips 接受图片/视频空占位且不改变 empty 状态，其余图片类别仍拒绝空图片；拒绝缺失、跨来源分镜、锁定/忙碌及超容量，测试覆盖真实 MCP、文件不变、重开、并发、会话隔离和整批失败。
- `canvas/production.ts` / `production.test.ts`：仅保留分镜创建、剧本真实采用、目标片长、视觉设定、逐镜规划/正文/独立估时复核及按组保存视频制作方案。文稿和状态原子落盘，保留正文并发与来源守卫。旧 video 记录只读，read.recovery.submitted_tasks 列出当前及 revisions.baseJobs 的原请求；resume_task(node_id) 只委托 CanvasGenerationService 按完整 submitted 查询并验证原结果，不新提交、不换参数、不重计费；unknown 每次用户继续只查一次，保留原 ID 与诊断。并发回调只能更新匹配原节点和原请求的记录，不影响其他版本。run、approve、select_segment、resume_version、prepare_revision、repair_video_strategy 及媒体生成确认已移除，不迁移或删除历史数据。
- 独立操作重入：同一次创建重试复用operation_id；新来源/新版本明确另建操作并使用返回root_id，不复制旧媒体授权、submitted、确认或修订历史。来源快照、手工文稿、已接单请求、旧素材和工程保留。read仅报告实际缺失和源版本差异，不能把缺失当重新收费许可。
- 分镜复核：正文、durationMs和timing绑定review_timing；修改源分镜需要expected_content并重新复核，不能在视频操作改写只读导入输入。不再通过阶段回退或repair_timing重置整个制作。
- 原生素材收纳：当前段首尾帧、视频占位及历史版本按持久segmentGroupId原子入组；每个新视频操作独立命名空间，保留用户组名和位置。原分镜仍留来源方案，既有members与输入版本记录保留，片段卡片不提供制作按钮；视觉归属不改变冻结输入或请求。通用分组能力与手动组保护保留，工程独立。
- `canvas/production-plan.ts`：仅校验分镜结构、镜序及依赖，不编排媒体生成或模型档位。
- 时长冲突统一签发duration题，包含延长及保留短目标讨论取舍；有效待答duration即使已有目标也必须由read.next_action原样展示。禁止另拟普通延长问题再补问目标；production.test.ts覆盖68→60→68、重启复用同一题、保存后不重问与取舍不删稿/不授权。
- `canvas/production-duration.test.ts`：内容估时依据完整剧本时间线，真实并行不重复累加，目标不足显式讨论取舍；已有可行用户目标不重复追问。targetDurationMs仅属于分镜操作，不改来源标题，不成为独立视频子集或原请求恢复的全局门槛。
- `canvas/production-video-review.test.ts` 与协议静态工具保留历史实际输入、剪辑区间、尾帧和采用记录的读取校验，不开放新验收或生成入口。
- `canvas/production.ts` 不提供片段验收或下一段导航动作，不返回卡片/下一段待办；旧验收与真实尾帧记录只作历史读取，视频结果落盘后不自动续作。通用工程能力不因制作记录退役而移除，不覆盖人工剪辑。
- `canvas/production-questions.ts`：只签发 duration 与 script_review；版本、来源和完整问题绑定可信 UI 回答，取消不是采用，旧媒体问题不能执行。
- `canvas/production-continuity.test.ts`：保留历史请求连续性元数据的静态校验，不能作为新生成的强制逐段流程。
- `canvas/composition.ts` / `composition.test.ts`：Agent 的 `canvas_compose_media_project` 按真实节点 ID、明确图片时长和音视频入出点原子创建新的可编辑工程，分别排列画面与声音轨道，核对整片预算；只引用已有画布文件，不复制、修改或覆盖原素材，不跳过缺镜、不循环补齐、不添加转场。视频字幕复制为片段独立快照，保留样式、位置与原片时间，由 `canvas/store.ts` 复用容器字幕校验并持久化，其他媒体片段不接受字幕；拒绝缺失/空白/忙碌素材、越界、同轨重叠、尚不支持的未烘焙容器效果及文件缺失/符号链接越界；写入成功仍返回 `quality_verdict=not_assessed`，不冒充已导出 MP4。测试覆盖真实 MCP、重开持久化、原素材不变和整批失败不落盘。
- `canvas/generation.ts`：图片/视频容器生成的持久任务协调器；失败修订仍为空占位时复用原nodeId，写回原容器而不新增空壳；新请求覆盖终态记录前将原完整请求/供应商ID归档到generation-tasks/<session>/history/<nodeId>/，未知/可恢复任务不能借归档重提，真实旧素材仍保留另建版本。production.test覆盖模型拒绝/终态失败后的空容器复用、历史保留、用户填图不覆盖及已知退役空壳清理。视频接单及恢复查询时核对目标后先显示截取回退标题，并在媒体旁路独立总结完整提示词；标题请求身份、已请求标记和结果随任务落盘，相同提示词、重试及恢复不重复总结，新提示词生成新身份；回传时在同一同步读写区间核对最新标题请求、节点类型和原始/成片源，避免旧请求、目标替换及手动命名被覆盖；成片写回读取最新 AI 标题，成功前后都可更新并通知画布；接单后立即将任务 ID、模型标识与请求写入 `.monkeyai/design/<canvasId>/generation-tasks/<sessionId>/`，不存凭据；CanvasGenerationTask 仅公开 providerTask.id/modelId 便于核对。unknown 不是终态失败，允许按原ID查询、禁止因此新POST；明确failed/expired才不可恢复，重复查询仍未知不会改成新任务。重启按原 ID 恢复，参考图不重复上传，恢复路径不重建失败任务；画布操作与写回目标快照先落盘再应用，恢复时合并用户后续名称、几何、收纳组归属等展示属性，媒体/时间轴冲突停止写回并释放旧任务，源文件变化也释放旧绑定，临时锁定不放弃原任务；重复恢复不重复创建节点或历史版本；接单结果不明且无 ID 时只报告中断，不自动重提。
- `preview/`：截图包含目标解析、HTML 加工、渲染和保存的 60 秒总预算，超时/取消后不再发起后续保存或创建失败节点；按请求标识记录目标解析、会话读取、HTML 合成、渲染请求、结果保存和失败节点保存的阶段耗时；文件解析仅将 ENOENT/ENOTDIR 归为 missing，路径过长、权限与其他系统错误原样抛出；MCP 预览失败保留原始文案与原因链，不替换为通用错误码；合成失败持久保存真实错误与源路径，compositeError 上限 20000 字符，避免长路径诊断被旧 255 字符校验拒绝。`errors.test.ts` 验证真实 ENAMETOOLONG/EACCES、原因链、长错误节点创建/更新与超时持久化。合成预览允许纯图片或图片与多个独立 HTML 层，主节点不限定为 HTML；`composite.test.ts` 与 `render.test.ts` 覆盖纯图片合成、混合层隔离、原素材保留及结果落盘。独立 HTML 与合成中的 HTML 层均使用内在 contentWidth/contentHeight 布局的 iframe，再缩放到截图尺寸，不能仅缩小渲染视口裁切页面；截图最长边 4096，极窄长图保留比例，输出短边最小 1px。`render.test.ts` 覆盖缩小容器、超大页面和极端比例；`canvas/grid.test.ts` 验证节点缩放后仍传递原始布局尺寸。
- [media/guidelines.md](media/guidelines.md)
- `task/`：生成设计任务上下文，明确空画布/本地参考图不需要预建输出容器，目标和文稿放置 ID 省略/null，无效参数修正后重试，导入复用已生成文件且不绕过用户目标/锁定；所有设计研究不再提供 visible 参数或面板控制工具，用户关闭后持续后台执行；只有用户在客户端手动展开，Agent 不能因打开网站或制作流程展开/收起。

文本节点默认紧凑备忘白板（280×180、14px、空 Markdown 正文）。Canvas MCP 向 Agent 开放 `canvas_create_text`，新建分镜等下游文稿传 `source_node_id`，Host 从当前来源文本继承未指定的宽高与字号等文字样式并记录正文快照，避免缩放后出现固定小卡片；无效或非文本来源不创建节点。`canvas_create_text(text_role)` 可将分镜正文、storyboard 角色与来源快照同一次原子保存；默认仍为 note，非法角色不能留下占位。分镜按镜即时保存，不先写整集临时工作稿，参数截断后先读真实画布按来源/镜号只补缺失，成功项不重放、不因失败删镜或改时长。已有文稿用 `canvas_update_node` 原位更新；工具按节点类型公开补丁字段，`patch.type` 必填且至少含一个改动字段，禁止额外字段，文本样式平铺而非嵌套 `style`；无效补丁返回缺失类型、非法字段或空补丁的纠正提示，不改动画布，Agent 修正后再继续而非相同结构批量重试；`contentFormat` 区分旧纯文本/Markdown，`textRole` 记录创作阶段，`sourceNodeId`/`sourceContent` 记录下游来源。正文及来源快照各限 20000 字符，Host 自动保存最近 10 个正文版本，首次填充及仅变更格式不归档尚无实际文稿的空白占位（包括纯空白字符），实际文稿之后的主动清空状态仍可恢复；`canvas/store.test.ts` 覆盖该历史边界；客户端不能直接篡改版本列表；空值补丁允许撤销可选元数据。`canvas/text.test.ts` 覆盖真实 MCP 创建/更新/验证。内置设计专家 1.12.4 固定 zenstory-ai/drama-skills 的创作资料与模板，附 MIT 许可，不分发上游 Dashboard/生产脚本；创作内部保留剧本、视觉设定、导演计划与逐镜分镜，原文和成果分别保留；文稿角色有专用工具，视频与工程独立发起，不使用全局阶段锁。媒体按用户本次明确范围使用通用工具，不附加旧逐段授权阶段；分镜每镜独立文本容器、标题含镜号，按来源 ID 与镜号复用单镜节点，不合并多镜或反复覆盖同一节点；方案或分镜保存不是媒体生成委托。

画布节点运行保护：`canvas/activity.ts` 使用独立的临时任务计数，不修改用户的 `node.locked`；按会话发布带单调 revision 的 `CanvasActivityNotification` 并在 `canvas_get` 返回快照，任务失败/结束/会话释放均清理，旧任务不能释放新生命周期的保护。`ui.ts` 的媒体生成/恢复、图片处理、HTML 写入与视频素材追加只保护实际目标；UI 修改忙碌节点返回 `canvas_node_busy`，重复生成仍返回 `canvas_generation_in_progress`，恢复可以加入已有生成。HTML 属性保存必须携带界面上次读取到的真实文件正文 `expectedContent`，缺少该字段直接判为非法参数；存储层写入前重新读取 Artifact 入口文件并逐字比较，不一致时返回 `canvas_html_content_conflict` 且不改动画布版本，避免 Agent 直接写文件但尚未 commit 时被旧编辑面板的保存覆盖。Agent 媒体工具的可选 `anchor_node_id` 显式绑定目标，仅参考原图不绑定；子 Agent 任务按 owner 会话归属并允许嵌套写回，结束时不能提前解锁外层任务。`canvas/activity.test.ts` 覆盖隔离、嵌套计数、失败清理及旧任务迟到完成。

- `canvas/image-assets.ts`：图片导入、裁剪、切片、保留创建标题的空白图与裁剪结果和图层写回；需要像素时先检查图片能力。

- `canvas/media-assets.ts`：GIF 分帧及音视频/工程素材导入；按具体分支加载图片模块，工程图片导入保留能力错误，坏图仍返回输入错误；安全 SVG 与音视频分支不加载图片模块。

- `canvas/previews.ts`：标注缓存、预览和评审保存；有效缓存直接复用，能力错误不静默回退原图。

- `canvas/image-format.ts`：保留透明度、GIF 与 JPEG 兼容策略；图片编码统一经延迟加载入口。

- `canvas/media-layout.ts`：素材尺寸、视频比例、放置范围和标题的纯计算，不加载图片模块。

- `canvas/service-context.ts`：为素材与预览协作者提供共享存储和授权上下文；不创建第二套服务状态。

画布 service 保留组合根和上层接口；素材、预览协作者共用 service-context。设计进程注册不加载 sharp，UI 发布 features 快照与通知；图片标题在模型受理后请求。`ui.ts` 自动分层在创建 Agent 前调用 MediaService 的图片能力检查，不兼容时返回 submitted=false，不查询或调用模型。

- `ui-commands.ts`：复用 UI 工具实现的内部命令适配；接收可信操作元数据、解析图片上传引用、比较版本、返回小回执并发布关联进度。
- `canvas/command-context.ts`：用 AsyncLocalStorage 携带操作、观察者和预期修订；写边界核对并推进修订，记录已提交状态以区分确定冲突与部分写入。
- `canvas/remote-command.test.ts`：真实文件验证旧画布 revision=0、持久增量、异步准备后的冲突不覆盖、部分写入不冒充确定失败及上传观察者隔离。

远程 canvas_get 跳过旧 HTML 业务迁移及任务恢复写入；返回的生成任务不触发控制端自动恢复。正常执行写入仍通过 CanvasStore 的原子提交推进 revision，旧文档默认 0。task/task.ts 的风格与设计系统共用独立状态修订。export-uploads.ts 的槽位绑定观察者，提供确认偏移并支持图片上传引用，失活导出文件按十五分钟回收。capability.ts 注册第四个私有命令服务；PPTX、字体与页面截图委托执行端 render。界面主动校对的调用传递窗口语言，自动工作流沿用执行设备语言。

截图保存通过统一画布回执交付新修订。连续导出可据回执推进版本，不依赖通知先到达。

canvas/export-uploads.ts 通过可信命令上下文消费 runtime 已核验的完成槽位，保留类型与用途预算；远程槽位的删除归 runtime。canvas/export-uploads.test.ts 覆盖该消费与来源隔离。

- `image-profile.ts`：从共享画布、媒体和 UI 工具名中选取整图子集，类型检查拦截失效名称；同一子集约束注册和调用。

- `standalone-host.ts`：从私有管道接收启动参数，用独立进程探测图片库，管道关闭时退出。

[任务文件与模板](task/guidelines.md)记录整图任务和桌面设计任务的工作区契约。

[画布模块](canvas/guidelines.md)列出存储、节点与制作协作者。桌面创建工具接收可选物件标题、首条轨道名、空白 HTML 语言及 GIF 序列的创建语言，服务与画布存储沿用创建时的值。旧调用沿用已有默认名称。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
