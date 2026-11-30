# apps/web/src/features/design-canvas/

> L2 | 父级: [guidelines.md](../../../guidelines.md)

画布读取 entities/design-canvas 的节点状态。
页面注入会话发送、预览交付和工具面板操作。
工作台的导航、排序、关闭与外框由 workspace 提供。
本模块保留画布编辑、媒体预览与导出能力。

成员清单：

- `AudioNodeContent.tsx`：音频节点从文件协调器读取素材，读取结束释放代理。波形、时码与剪辑共用选区毫秒。切换语言保留播放位置与键盘焦点。
- `CanvasPointerTools.tsx`：按窗口语言显示选择、平移与快捷键。画布传入临时平移状态并执行工具切换。
- `CanvasAssetSidebar.tsx`：根据设计类型展示图层、场景或页面。按本地用语搜索，放置和拖动沿用原始文件路径；语言切换保留目录与选中项。
- `CanvasGifDialogs.tsx`：按设备语言确认追加动画帧或选择新时间轴区间。读取执行端时长上限，保留毫秒选区。
- `CanvasGroupDialogs.tsx`：按设备语言说明拆组与删除的后果，移入分组时展示并复核可选目标。
- `CanvasGroupCard.tsx`：分组卡片展示与进入组内视图。 计数和操作提示随语言更新，用户正在输入的名称保留原值。
- `CanvasHelpMenu.tsx`：悬停提示与读屏名称共用词条。画布帮助菜单按当前语言呈现画布操作、反馈入口和平台快捷键。
- `CanvasNavigation.tsx`：按界面语言展示缩放、小地图和读屏提示；视口与指针坐标使用画布坐标系。
- `CanvasRecentResults.tsx`：按界面语言提示视野外的新增位置，保留用户标题与定位队列；展示新增结果并定位对应节点。
- `CanvasSettings.tsx`：按当前语言展示背景图案与色板，把稳定 ID 和颜色值交给画布。
- `CropSelection.tsx`：按原图坐标拖动裁剪框，为八个物理方向的手柄提供当前语言的名称。
- `DesignCanvas.tsx`：空格在聚焦按钮上执行按钮动作，在画布空白处临时平移。撤销与重做快捷键在原会话按失败时的窗口语言显示原因。分离产物在点击时确定命名语言，失败通知使用返回时的窗口语言。视频下载时发生的导出错误按失败时的窗口语言显示。合成入口按窗口语言提示缺少的图层和所选模式，保留选区与操作参数。按窗口语言生成图层操作、素材导入反馈和音轨保存结果。图片工具热切换保留选区、锚点、笔迹与提示词。确认时提供结果标题。画布组合入口，连接节点状态、编辑工具与页面操作。按窗口语言区分生成、续查和重试。图片和 HTML 正文复用文件通道，连接恢复后重载失败资源；图片、GIF、视频下载与截帧使用鉴权素材。底部工具栏按当前语言区分 PPT 校对、整稿预览、另存文件与图片版导出，工具外框由 WorkbenchTools 承载。云端整图模式仅显示已交付的容器和图片操作。 拖入或选择文件时逐个核对导入工具，再读取元数据；可导入文件继续执行。
- `GridSizePicker.tsx`：选择二至四行列的切片网格。语言切换保留预览，指针和键盘沿图像坐标选取。
- `GridSliceSelection.tsx`：按原图坐标拖动分割线，按当前语言显示切片尺寸和分割线名称。
- `HtmlElementEditor.tsx`：从执行设备读取字体，给当前元素预览 HTML 和样式。切换语言沿用草稿与物理边距，保存时校验原始正文并写回作品。
- `ImageMarkupLayer.tsx`：按原素材坐标编辑图文标注，控件随窗口语言更新。文字输入支持输入法组字，形状菜单支持双向键盘导航。
- `ImageTools.tsx`：区分空容器生成与已有图片编辑。按模型能力提交比例和清晰度，切换语言保留输入和模型选择。
- `MediaProjectAdjustPanel.tsx`：媒体工程属性与选项卡。按窗口语言展示适配、混合模式、文字样式及字体分类，沿用原始参数值和字体家族名。
- `MediaProjectChromaKeyControls.tsx`：按当前语言选择要抠除的颜色，向片段提交 RGB 与独立的抠像参数。
- `MediaProjectPlayback.tsx`：工程播放器的定位、时码、画幅菜单与悬浮全屏控件。按窗口语言格式化读数，时间从左至右、尺寸按宽高显示。
- `MediaProjectCropEditor.tsx`：按当前窗口语言展示裁剪控件和读屏名称；在原始素材的物理坐标中拖动，应用时提交裁剪区和像素尺寸。
- `MediaProjectEffectRange.tsx`：画中画、蒙版和色键共用的滑杆。按窗口语言读数，提交原始数值，坐标向右递增。
- `MediaProjectEffectsPanel.tsx`：按当前语言检索效果名称和描述。双击和拖放提交原始效果标识。
- `MediaProjectExportDialog.tsx`：媒体工程导出尺寸与预设选择。 按当前语言读取预设，按 MiB 计算预估大小。
- `MediaProjectExportStatus.tsx`：订阅并展示后台导出状态；远程窗口不提供被宿主禁止的本机文件位置入口。
- `MediaProjectFilmstrip.tsx`：时间轴片段胶片条，复用共享取帧缓存。
- `MediaProjectInspectorEffects.tsx`：按效果标识展示已应用效果与画中画预设，切换语言保留预设、焦点和分区展开状态。
- `MediaProjectMaskControls.tsx`：以原素材坐标编辑蒙版顶点、羽化与扩展，按稳定蒙版 ID 保留展开状态。
- `MediaProjectMediaDialog.tsx`：工程素材导入窗口。预检格式、轨道与目标工具；失败按文件展示，重试只提交仍勾选的素材。
- `MediaProjectSourcePicker.tsx`：展示工程素材库、试听和时间线入口。素材先入库；点击加号才写入轨道。
- `MediaProjectSpeedPanel.tsx`：按当前语言显示速度、曲线、关键帧和定格。曲线和滑块使用固定的数值方向。
- `MediaProjectTools.tsx`：媒体工程节点与独立编辑器，草稿保存和导出分离。建轨按创建时的语言命名；SRT 使用固定时码，时间轴向右递增。
- `MediaProjectTransitionBoundary.tsx`：在时间线接缝编辑转场类型和毫秒时长；切换语言时保留打开的面板与读数。
- `MediaProjectTransitionPanel.tsx`：按当地名称或说明搜索七种转场，预览相邻片段。卡片拖放向时间线传递类型标识。
- `MediaProjectVideoSubtitles.tsx`：绘制视频片段附带的字幕，复用导出布局及工程字体失败原因。
- `MediaProjectVisuals.tsx`：工程图标、缩略图和试听；本机链接缓存一小时，远程素材通过文件协调器取得代理，由各消费者释放。
- `PenSelection.tsx`：钢笔路径与锚点编辑。覆盖层按窗口语言命名，锚点始终使用图片坐标。
- `ProductionQuestionDetails.tsx`：按窗口语言展示估时与审核状态，保留剧本、事件和依据原文。
- `production-question-view.ts`：匹配唯一的制作确认记录，按完整协议模板投影已知问题及选项。
- `ProductionSourceChanges.tsx`：用当前语言说明制作快照与当前来源的差别。两份正文按原文并列显示，另建方案由用户触发。
- `TextWhiteboard.tsx`：按当前语言展示文稿卡片、只读预览和编辑器。恢复历史只替换草稿，保存交给画布。语言切换沿用原编辑器与选区。
- `VideoAudioDialog.tsx`：编辑音轨私有草稿。视频位置相对于剪辑开头显示，保存为原片毫秒。音频入出点始终使用素材时间。
- `VideoAudioField.tsx`：按窗口语言读写时间与音量，支持小数逗号、阿拉伯数字和方向键微调。无效原文留在输入框并阻止保存。
- `VideoAudioOverlay.tsx`：按视频原片时间同步附加音轨。语言切换更新错误提示，复用已有音频元素与 Web Audio 连接。
- `VideoColorTools.tsx`：当前窗口语言的调色预览与参数对话框；选择预设、导入 .cube 和对照原片都保留草稿，应用时提交。
- `VideoSubtitleTimeline.tsx`：字幕时间轴、片段排序、局部预览和保存冲突；时间轴按物理时间递增。
- `VideoSubtitleTools.tsx`：字幕叠加预览、属性面板与清空草稿，用户原文独立于界面语言。
- `VideoWatermarkTools.tsx`：保存前预览水印草稿；单个水印沿画面九宫格定位，平铺以实测文字包围盒排列。
- `VideoTimeDialogs.tsx`：剪辑与截帧共用原片时间轴。手柄、播放头与选区保留毫秒值，显示与读屏读数按桌面语言格式化。
- `VideoTools.tsx`：组合视频节点、序列播放与预览，重导出剪辑、截帧、水印及生成输入框。序列显示采用当前语言的读数，保存工程时沿用原始毫秒与帧顺序。
- `VideoPromptComposer.tsx`：根据所选模型展示生成参数、脚本和参考素材。选择器按当前模式可用的图片、音频和视频生成提示。校验原因随语言切换，提交保留模型值、用户原文、首尾帧角色和素材顺序。
- `audio-extraction.ts`：按创建语言命名文件。优先保留类型后缀和扩展名，最长 255 个 UTF-16 码元。传递剪辑区间，接收并命名 WAV 与无声视频两份文件。
- `audio-extraction.worker.ts`：按阶段区分源容器、音轨、视频轨、裁剪和输出失败。按同一区间写出 WAV 和源容器的无声视频，返回两份字节、时长或失败原因。
- `browser-export-pptx.ts`：浏览器打包幻灯片；远程截图在执行端生成，正文经文件通道读取，结束或失败释放素材代理。
- `browser-preview.ts`：筛选可在浏览器预览的画布产物。
- `canvas-appearance.ts`：画布外观默认值、颜色标识与会话持久偏好。
- `canvas-preview-error.ts`：从异常链识别缺失文件，按窗口语言展示作品与引用图片的路径和原因。识别执行端保存的合成失败模板，保留自定义诊断。
- `canvas-context-menu.ts`：按选区确定操作，读取节点文件并选择平台文件管理器词条。
- `CanvasNodeIdentity.tsx`：统一节点类型、无标题回退及工具栏标题，供测宽与画布渲染共用。
- `CanvasActionMenu.tsx`：按指针和实际菜单尺寸定位，窗口缩放或译文换行时修正边界。
- `canvas-groups.css`：分组卡片、标题和操作样式。
- `canvas-groups.ts`：分组归属、进入与移出、批量排布规则。
- `canvas-shortcuts.ts`：按当前工具和平台筛选快捷键，翻译动作与滚轮名称，保留键帽及组合顺序。
- `canvas-wheel.ts`：判断滚轮事件是否由画布接收。
- `color-grading-export.ts`：以原视频和草稿的调色参数编码输出，保留主音轨；无法完整编码时返回错误原因。
- `color-grading-renderer.ts`：WebGL 2 调色渲染器。预览可降采样；导出超出 GPU 上限或丢帧时返回明确错误。
- `color-grading.ts`：提供调色参数、可翻译的预设键与 .cube 解析。核对采样范围和完整 RGB 表后识别旧工程的内置预设。
- `composer-geometry.ts`：画布输入框位置与视口避让尺寸。
- `container-placement.ts`：新节点落点和标签排布。
- `crop-geometry.ts`：裁剪比例、适配和拖动计算。
- `design-canvas.css`：合成菜单和选区提示适应长文案与双向布局。图片操作栏按画布宽度换行，保证窄窗上可见图片的操作入口可用，裁剪尺寸固定宽乘高顺序。画布及编辑界面样式；视频参考附件尺寸由共享 attachment-card.css 提供，不保留独立的 36px 文本标签或 84px × 58px 图片槽；工作区几何由 workspace/session-workspace.css 定义，工具外框与导航行由 workbench.css 定义；浏览器标签和地址栏由 workspace/browser-chrome.css 定义。容器右键、图片更多、新建容器、添加轨道、选素材、转场、裁剪比例、导出、片段菜单和画布小下拉左右留白加大，图文间距 12px，分隔线收到行内容两侧、不贴边贯穿。
- `download-image.ts`：按所选格式导出含标注的位图或原始 SVG。导出失败读取窗口词表，文件保留用户标题。
- `export-pptx.ts`：区分可编辑预览、已有文件另存及逐页图片导出。本机和远程导出携带窗口语言，用于生成离线排版报告。按窗口语言说明失败页与恢复动作。
- `image-markups.ts`：计算图片标注尺寸、拖动、缩放与擦除。按字素在屏幕上的位置擦除混排文字，导出时依据文字自身的方向绘制。
- `image-sequence.ts`：返回拖入不可编辑目标的原因码。负责图片序列排序、帧时长量化、输出尺寸与播放位置。保存时区分节点不可编辑和编辑期间序列变化。
- `media-container.ts`：识别视频文件容器。
- `media-project-abort.ts`：等待媒体任务并响应取消。
- `media-project-adjustments.ts`：媒体变换、画中画和文字外观计算。
- `media-project-arrange.ts`：时间轴片段移动、重叠交换和空隙收拢。
- `media-project-blending.ts`：媒体工程混合模式选择。
- `media-project-canvas-export.ts`：媒体原字节读取与分块上传，不经 Base64。 远程文件导入把最终工具名传给槽位申请入口。
- `media-project-chroma-key.ts`：色键默认值与颜色转换。
- `media-project-clock.ts`：媒体播放时钟，区分逐帧与离散位置通知。
- `media-project-crop.ts`：提供稳定的画幅比例标识，按真实像素宽高和物理手柄计算归一化裁剪区。
- `media-project-effects.ts`：媒体效果目录、应用与拖放规则。
- `media-project-export-jobs.ts`：持有导出任务，离开页面不取消任务。记录完成结果、字体和媒体失败的词条与原值，各窗口按自己的语言显示。
- `media-project-export-status.css`：媒体导出状态标签样式。
- `media-project-export.ts`：合成并导出工程视频、音频与 FCPXML；远程素材使用鉴权代理，创建失败、取消与导出结束均释放代理。
- `media-project-ffmpeg.ts`：通过本机 FFmpeg 完成保留音高的变速、高速处理及倒放，失败时保留操作和素材名。
- `media-project-files.ts`：按字节上限校验素材、读取时长与像素尺寸，以稳定原因向调用方报告失败。
- `media-project-filmstrip.ts`：计算胶片条格数和对应取帧时间。
- `media-project-fonts.ts`：按稳定分组键提供字体家族；导入、恢复和预加载字体。以原因标识区分不支持、文件无效、字体目录或字体加载失败。
- `media-project-local-media.ts`：选择原始或预处理的播放素材，预览与导出共用失败原因和读取地址。
- `media-project-masks.ts`：蒙版类型、边缘扩展与栅格化。
- `media-project-sources.ts`：将画布节点投影成工程素材。新轨道按调用窗口的语言命名，保留来源标题和原片区间。
- `media-project-speed-audio.ts`：调度变速后的媒体音频。
- `media-project-speed-slice.ts`：裁切变速片段数据。
- `media-project-speed.ts`：提供稳定预设 ID、变速曲线、时间映射和播放速率；预览与导出共享计算。
- `media-project-subtitles.ts`：准备和绘制工程视频字幕。
- `media-project-transitions.ts`：提供七种转场的稳定标识、译名投影、接缝判定与逐帧渲染参数。
- `media-project-trim.ts`：片段裁切范围与最小时长约束。
- `media-project-vendor.ts`：媒体处理依赖的加载配置。
- `media-project-volume.ts`：音量曲线计算、关键帧与音频调度。
- `navigation-geometry.ts`：画布范围、视口适配、小地图命中与编辑面板位置。
- `pen-geometry.ts`：贝塞尔锚点、手柄和路径几何。
- `pptx-layout-repair.ts`：按整稿报告请求批量修复，最多三轮。校对请求使用窗口语言并保留原始报告。按阶段与页码展示复检结果，在取消、输出未变化或通过后停止。
- `production-frame-capture.ts`：截取制作流程所需视频帧。
- `production-workflow.ts`：提供制作任务状态及原始错误，默认提示由界面翻译。根据文稿角色返回可发起的分镜动作词条，按制作记录构造执行提示，恢复已有片段时携带原请求标识。
- `subtitle-editor-geometry.ts`：字幕编辑面板和时间轴的视口位置。
- `text-whiteboard.css`：文稿控件按界面方向排布。窄窗按钮可换行，预览关闭按钮位于阅读方向末端。
- `text-workflow.ts`：计算文稿总览缩放，并判断保存的来源正文是否变化。
- `use-media-project-effect-previews.ts`：订阅媒体效果预览。
- `use-media-project-processed-source.ts`：取得预处理后的媒体播放源，换语时重译已有失败提示。
- `use-media-project-transition-previews.ts`：订阅转场预览。
- `video-audio-export.ts`：按原视频分辨率与容器导出带附加音轨的视频。原格式、尺寸或音频编码不可用时保留原因并停止导出。
- `video-audio.css`：约束窄窗口音轨表单宽度，宽窗口并排展示预览与字段。
- `video-color.css`：视频调色界面样式。
- `video-hover-preview.ts`：按元素保存静音和播放请求，鼠标离开或手动播放时交回控制。
- `video-frame-source.ts`：共享视频解码与取帧会话，为单帧截图和剪辑缩略图复用媒体源。
- `video-script-materials.ts`：提取旧脚本的提示词和时长，按工程路径匹配参考素材。向输入框返回原因码、标题与路径，由输入框选择显示语言。
- `video-subtitles.css`：视频字幕编辑样式。
- `video-subtitles.ts`：字幕初始文本、保存冲突类型、可见时段和预览与导出共用的绘制。
- `video-watermark.ts`：准备和绘制视频水印。

- `ImageProcessingNotice.tsx`：展示单处图片功能状态、技术原因和已保存原图；显式继续只恢复原任务。

- `use-image-processing.ts`：按账号、设备和会话订阅设计图片状态；禁用新图片操作，不限制旧任务入口。

DesignCanvas 和 ImageTools 按设计执行端状态禁用新图片生成及像素编辑；原图下载、非图片节点与恢复入口保留。

远程可编辑 PPTX 通过 design 命令在执行端生成并校验，图片版先由执行端截图再由控制端打包。下载走已有文件保存通道。HtmlElementEditor 从执行端查询字体；远程路径不交给本机文件夹打开。媒体工程提交结果未知时保留上传，不提前 cancel。

media-project-canvas-export.ts 从设计服务选择本机提供方上传或既有远程槽位；未知导入结果保留远程源。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
