# apps/design-provider/src/

> L2 | 父级: [guidelines.md](../guidelines.md)

成员清单：

- `capability.ts`：设计进程组合根；凭据只在能力进程使用；设计能力及媒体依赖组装；画布 MCP 按请求中的会话身份选择独立工具定义，无会话枚举默认不暴露 PPT 参数；普通任务媒体 profile 仅开放图片生成、图片编辑与视频生成，不加载画布、设计专家或设计任务规则。
- `index.ts`：显式注入全局 WebSocket 的设计能力进程入口（docs/RUNTIME-ARCHITECTURE.md 第 6 节）。main 用 utilityProcess 拉起，经 parentPort 交来。
- `layers.ts`：临时会话归属到发起任务的设计会话；临时图层 Agent 的执行入口。
- `layers.test.ts`：验证图层草案先复核再生成，临时 Agent 在同一轮完成复核与工具调用。
- `sessions.ts`：设计会话的上下文：工作目录与创建时的负载由 runtime 保存（session/new 的 _meta.capabilities.design，creating 时补上画布）。
- `ui.ts`：给界面的工具（MCP 服务 monkeyai-design，经 runtime 的 /cap 转发）；抠图质量不足仍原位写回可见结果，并在容器标题标注「消除背景（尽力处理）」，不把质量警告当作操作报错；`canvas_import_project_source` 接受工作区 sourcePath 或本地上传 name/dataUrl（二选一），工作区文件沿用安全路径校验，本地上传校验类型、文件头和大小后准备工程资产，保护目标锁定/忙碌状态，不创建画布容器或提前保存时间轴草稿；本地上传的 SVG 走 `media/artifacts.ts` 的 `isSafeSvg`，只接受 `<svg>` 根元素且不含脚本、事件属性、外部引用与 DTD 的纯图形，因为资源会以 `image/svg+xml` 下发给浏览器执行；工程片段的效果与转场由 `canvas/store.ts` 的 `parseProjectTracks` 白名单校验：`effects` 最多 17 条、kind 需在固定集合内且不重复、强度为 (0,1]，`transition` 的 kind 需在固定集合内、时长为 (0,10000]；画布输入框通过 `canvas_generate_media` 直接绑定模型、模式、参考图和参数，不经 Agent；图片提交时异步请求会话标题，视频接单后异步复用同一 AI 标题能力并独立返回当前提示词摘要，失败不影响媒体生成；视频先从首个非空短句提取最多 32 个字素作为回退名，AI 返回后按任务身份和原始/成片源再次核对再更新，手动名称保留；容器跟随已选比例：选 1:1 就是 1:1，不沿用空白容器的 16:9。`canvas_get` 返回持久任务状态，`canvas_resume_media` 按原任务 ID 恢复查询，不重新提交生成；`canvas_generate_media` 的 retry 标志区分重试与主动新生成，已完成请求重试只返回原结果；聊天仍使用引擎媒体工具。

子模块：

- `canvas/export-uploads.ts`：工程自产 MP4/WebM/WAV 的分块落盘，单块 512 KiB、总量资源保护上限 16 GiB；凭证绑定会话/工作区/画布，校验顺序、完整大小及文件头，完成后一次性消费，不接受客户端路径；失败、取消或 15 分钟空闲回收临时文件。`ui.ts` 的 `canvas_export_upload` 管理传输，既有音视频导入入口接受 uploadId 或 dataUrl（二选一），外部上传仍保留原有限额。`canvas/export-uploads.test.ts` 覆盖顺序、身份隔离、伪造格式、失败清理与超时；`canvas/grid.test.ts` 验证超过 30 MiB 的三种媒体原字节导入并保留工程。

- `canvas/`：画布节点、资源与合成结果存储；收纳组使用 group 节点与公共 groupId，校验成员必须指向现有分组且禁止嵌套；移动/删除分组包含全部成员（包括隐藏成员），修改成员归属同时保护来源与目标组的锁定/忙碌成员，原子批操作支持移入已有组及撤销，取消分组先清除成员归属；批操作上限 1024，支持百镜分组，单个分组再限制成员上限 1023，让「删除分组」的重建成员仍能在一次批操作内撤销，超限的入组与建点返回 canvas_group_full；整组复制重映射成员归属并为 HTML 复制独立 Artifact，组内创建、媒体替换与衍生节点保留归属，选择分组时同时提供成员内容与图片附件；`canvas/groups.test.ts` 覆盖层级校验、原子持久化、复制、移动、删除、容量上限和忙碌保护。HTML 创建/更新及直接写文件后提交共用协议中的 UTF-8 字节预算，为预览加工预留 16 KiB，超限不标记提交完成，工具定义与错误返回具体上限及外置图片/拆页建议；`canvas/store.test.ts`、`canvas/grid.test.ts` 覆盖字节边界、文件保留及真实 MCP 错误，并覆盖乐观保存比对真实文件、保留尚未 commit 的 Agent 写入；HTML 创建工具按设计类型深复制定义，非 PPT 会话隐藏 slide_index、style_source 及 PPT 创建说明，PPT 保持完整定义；非 PPT 创建时仍容错忽略误带的合法 slide_index，不写入页码或草稿字段，PPT 仍校验页码与唯一性；校验视频水印的可选九宫格位置、调色参数、有界 3D LUT 与最多 50 段轻量字幕，替换视频时字幕随旧版本归档而不套用到新片；导入照片、目录参考图和时间轴静态图片保留原编码，仅需纠正 EXIF 方向或提取 GIF 静态帧时重编码；合成预览按合成节点独立保存并关联，最长边 1024、文件不超过 2 MiB，高清资源与导出优先使用写时复制共享磁盘数据，不支持时普通复制，文件仍可独立编辑。媒体工程新建时只摆一条同类轨道（视频工程「视频轨道 1」、音频工程「音频轨道 1」），音频、字幕轨道等真正用到时再由 `appendMediaProject` 与文字面板按需新建，按需新建的轨道沿用「视频轨道 N / 音频轨道 N」命名；`canvas/grid.test.ts` 覆盖默认轨道与按需新建。
- `canvas/generation.ts`：图片/视频容器生成的持久任务协调器；视频接单及恢复查询时核对目标后先显示截取回退标题，并在媒体旁路独立总结完整提示词；标题请求身份、已请求标记和结果随任务落盘，相同提示词、重试及恢复不重复总结，新提示词生成新身份；回传时在同一同步读写区间核对最新标题请求、节点类型和原始/成片源，避免旧请求、目标替换及手动命名被覆盖；成片写回读取最新 AI 标题，成功前后都可更新并通知画布；接单后立即将任务 ID、模型标识与请求写入 `.monkeyai/design/<canvasId>/generation-tasks/<sessionId>/`，不存凭据；重启按原 ID 恢复，参考图不重复上传，恢复路径不重建失败任务；画布操作与写回目标快照先落盘再应用，恢复时合并用户后续名称、几何、收纳组归属等展示属性，媒体/时间轴冲突停止写回并释放旧任务，源文件变化也释放旧绑定，临时锁定不放弃原任务；重复恢复不重复创建节点或历史版本；接单结果不明且无 ID 时只报告中断，不自动重提。
- `preview/`：独立 HTML 与合成均使用内在 contentWidth/contentHeight 布局的 iframe，再缩放到截图尺寸，不能仅缩小渲染视口裁切页面；截图最长边 4096，极窄长图保留比例，输出短边最小 1px。`render.test.ts` 覆盖缩小容器、超大页面和极端比例；`canvas/grid.test.ts` 验证节点缩放后仍传递原始布局尺寸。
- [media/guidelines.md](media/guidelines.md)
- `task/`：生成设计任务上下文；所有设计研究不再提供 visible 参数或面板控制工具，用户关闭后持续后台执行；只有用户在客户端手动展开，Agent 不能因打开网站或制作流程展开/收起。

文本节点默认紧凑备忘白板（280×180、14px、空 Markdown 正文）。Canvas MCP 向 Agent 开放 `canvas_create_text`，新建分镜等下游文稿传 `source_node_id`，Host 从当前来源文本继承未指定的宽高与字号等文字样式并记录正文快照，避免缩放后出现固定小卡片；无效或非文本来源不创建节点。已有文稿用 `canvas_update_node` 原位更新；工具按节点类型公开补丁字段，`patch.type` 必填且至少含一个改动字段，禁止额外字段，文本样式平铺而非嵌套 `style`；无效补丁返回缺失类型、非法字段或空补丁的纠正提示，不改动画布，Agent 修正后再继续而非相同结构批量重试；`contentFormat` 区分旧纯文本/Markdown，`textRole` 记录创作阶段，`sourceNodeId`/`sourceContent` 记录下游来源。正文及来源快照各限 20000 字符，Host 自动保存最近 10 个正文版本，首次填充及仅变更格式不归档尚无实际文稿的空白占位（包括纯空白字符），实际文稿之后的主动清空状态仍可恢复；`canvas/store.test.ts` 覆盖该历史边界；客户端不能直接篡改版本列表；空值补丁允许撤销可选元数据。`canvas/text.test.ts` 覆盖真实 MCP 创建/更新/验证。内置设计专家 1.9.0 固定 zenstory-ai/drama-skills 的创作资料与模板，附 MIT 许可，不分发上游 Dashboard/生产脚本；文稿写回画布，逐阶段确认后推进，剧本与分镜之间先出视觉设定，用户确认并明确要求出图后才按它生成角色图和场景图；分镜每镜独立文本容器、标题含镜号，按来源 ID 与镜号复用单镜节点，不合并多镜或反复覆盖同一节点；媒体生产独立确认。

画布节点运行保护：`canvas/activity.ts` 使用独立的临时任务计数，不修改用户的 `node.locked`；按会话发布带单调 revision 的 `CanvasActivityNotification` 并在 `canvas_get` 返回快照，任务失败/结束/会话释放均清理，旧任务不能释放新生命周期的保护。`ui.ts` 的媒体生成/恢复、图片处理、HTML 写入与视频素材追加只保护实际目标；UI 修改忙碌节点返回 `canvas_node_busy`，重复生成仍返回 `canvas_generation_in_progress`，恢复可以加入已有生成。HTML 属性保存必须携带界面上次读取到的真实文件正文 `expectedContent`，缺少该字段直接判为非法参数；存储层写入前重新读取 Artifact 入口文件并逐字比较，不一致时返回 `canvas_html_content_conflict` 且不改动画布版本，避免 Agent 直接写文件但尚未 commit 时被旧编辑面板的保存覆盖。Agent 媒体工具的可选 `anchor_node_id` 显式绑定目标，仅参考原图不绑定；子 Agent 任务按 owner 会话归属并允许嵌套写回，结束时不能提前解锁外层任务。`canvas/activity.test.ts` 覆盖隔离、嵌套计数、失败清理及旧任务迟到完成。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
