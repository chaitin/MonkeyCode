# apps/web/src/features/design-canvas/

> L2 | 父级: [guidelines.md](../../../guidelines.md)

画布读取 entities/design-canvas 的节点状态。
页面注入会话发送、预览交付和工具面板操作。
工作台的导航、排序、关闭与外框由 workspace 提供。
本模块保留画布编辑、媒体预览与导出能力。

成员清单：

- `AudioNodeContent.tsx`：音频节点、波形与剪辑对话框；通过文件协调器读取素材字节，读取结束释放代理。
- `CanvasAssetSidebar.tsx`：画布图层与目录素材选择，节点写入交给回调。来源页签的选中底板滑动。
- `CanvasGroupCard.tsx`：分组卡片展示与进入组内视图。
- `CanvasHelpMenu.tsx`：画布帮助菜单，共用快捷键目录。
- `CanvasNavigation.tsx`：缩放、小地图与外观设置，不切换工作台工具。
- `CanvasRecentResults.tsx`：展示新增结果并定位对应节点。
- `CanvasSettings.tsx`：画布外观设置入口与面板。
- `CropSelection.tsx`：画布裁剪选区交互。
- `DesignCanvas.tsx`：画布组合入口，连接节点状态、编辑工具与页面操作。图片和 HTML 正文复用文件通道，连接恢复后重载失败资源；图片、GIF、视频下载与截帧使用鉴权素材。底部工具栏提供 PPT 校对、预览与下载，工具外框由 WorkbenchTools 承载。云端整图模式仅显示已交付的容器和图片操作。 拖入或选择文件时逐个核对导入工具，再读取元数据；可导入文件继续执行。
- `GridSizePicker.tsx`：网格切片行列数选择。
- `GridSliceSelection.tsx`：网格切片选区交互。
- `HtmlElementEditor.tsx`：HTML 元素属性编辑与字体安装。
- `ImageMarkupLayer.tsx`：图片标注图层和标注工具条。
- `ImageTools.tsx`：图片比例与生成输入框。
- `MediaProjectAdjustPanel.tsx`：媒体工程属性页入口与选项卡。
- `MediaProjectChromaKeyControls.tsx`：媒体工程色键参数控件。
- `MediaProjectCropEditor.tsx`：媒体工程裁剪区域编辑。
- `MediaProjectEffectsPanel.tsx`：媒体工程效果选择面板。
- `MediaProjectExportDialog.tsx`：媒体工程导出尺寸与预设选择。
- `MediaProjectExportStatus.tsx`：订阅并展示后台导出状态；远程窗口不提供被宿主禁止的本机文件位置入口。
- `MediaProjectFilmstrip.tsx`：时间轴片段胶片条，复用共享取帧缓存。
- `MediaProjectInspectorEffects.tsx`：检查器中的效果参数编辑。
- `MediaProjectMaskControls.tsx`：媒体工程蒙版参数编辑。
- `MediaProjectMediaDialog.tsx`：媒体工程素材导入对话框。 读取待导入素材前校验工程导入工具。
- `MediaProjectSourcePicker.tsx`：选择和导入媒体工程素材。网格和列表切换的选中底板滑动。
- `MediaProjectSpeedPanel.tsx`：播放速度与变速曲线编辑。
- `MediaProjectTools.tsx`：媒体工程节点与独立编辑器，草稿保存和导出分离。轨道高度切换的选中底板滑动。
- `MediaProjectTransitionBoundary.tsx`：时间轴转场边界交互。
- `MediaProjectTransitionPanel.tsx`：转场类型与参数选择。
- `MediaProjectVideoSubtitles.tsx`：媒体工程字幕展示。
- `MediaProjectVisuals.tsx`：工程图标、缩略图和试听；本机链接缓存一小时，远程素材通过文件协调器取得代理，由各消费者释放。
- `PenSelection.tsx`：钢笔路径选区与锚点编辑。
- `ProductionQuestionDetails.tsx`：制作问答的结构化详情。
- `ProductionSourceChanges.tsx`：制作来源变化提示与显式操作。
- `TextWhiteboard.tsx`：文稿卡片、预览和编辑，保存由调用方执行。
- `VideoAudioDialog.tsx`：视频配音轨道编辑与草稿校验。
- `VideoAudioOverlay.tsx`：视频播放与附加音轨同步。
- `VideoColorTools.tsx`：视频调色预览与参数对话框。
- `VideoSubtitleTimeline.tsx`：视频字幕时间轴编辑。
- `VideoSubtitleTools.tsx`：视频字幕叠加预览与属性面板。
- `VideoTools.tsx`：视频节点、生成参数、剪辑和水印交互；文本、图片、音频、视频参考与首尾帧复用共享的 180px × 28px 附件条，保留配置与移除。生成方式、序列分段和水印分段的选中底板滑动。
- `audio-extraction.ts`：从视频提取音频并生成文件名。
- `audio-extraction.worker.ts`：在 Worker 中执行音频提取。
- `browser-export-pptx.ts`：浏览器打包幻灯片；远程截图在执行端生成，正文经文件通道读取，结束或失败释放素材代理。
- `browser-preview.ts`：筛选可在浏览器预览的画布产物。
- `canvas-appearance.ts`：画布外观默认值、颜色与持久偏好。
- `canvas-context-menu.ts`：按节点能力生成右键操作。
- `canvas-groups.css`：分组卡片、标题和操作样式。
- `canvas-groups.ts`：分组归属、进入与移出、批量排布规则。
- `canvas-shortcuts.ts`：按表面列出快捷键说明，不注册事件。
- `canvas-wheel.ts`：判断滚轮事件是否由画布接收。
- `color-grading-export.ts`：导出调色后的视频。
- `color-grading-renderer.ts`：调色预览渲染器。
- `color-grading.ts`：调色参数、预设和 LUT 解析。
- `composer-geometry.ts`：画布输入框位置与视口避让尺寸。
- `container-placement.ts`：新节点落点和标签排布。
- `crop-geometry.ts`：裁剪比例、适配和拖动计算。
- `design-canvas.css`：画布及编辑界面样式；视频参考附件尺寸由共享 attachment-card.css 提供，不保留独立的 36px 文本标签或 84px × 58px 图片槽；工作区几何由 workspace/session-workspace.css 定义，工具外框与导航行由 workbench.css 定义；浏览器标签和地址栏由 workspace/browser-chrome.css 定义。容器右键、图片更多、新建容器、添加轨道、选素材、转场、裁剪比例、导出、片段菜单和画布小下拉左右留白加大，图文间距 12px，分隔线收到行内容两侧、不贴边贯穿。
- `download-image.ts`：画布图片与 SVG 下载。
- `export-pptx.ts`：幻灯片导出能力判断、下载和错误转换。
- `image-markups.ts`：图片标注尺寸、拖动、缩放和擦除计算。
- `image-sequence.ts`：图片序列排序、帧时长与容器尺寸。
- `media-container.ts`：识别视频文件容器。
- `media-project-abort.ts`：等待媒体任务并响应取消。
- `media-project-adjustments.ts`：媒体变换、画中画和文字外观计算。
- `media-project-arrange.ts`：时间轴片段移动、重叠交换和空隙收拢。
- `media-project-blending.ts`：媒体工程混合模式选择。
- `media-project-canvas-export.ts`：媒体原字节读取与分块上传，不经 Base64。 远程文件导入把最终工具名传给槽位申请入口。
- `media-project-chroma-key.ts`：色键默认值与颜色转换。
- `media-project-clock.ts`：媒体播放时钟，区分逐帧与离散位置通知。
- `media-project-crop.ts`：媒体裁剪比例和范围计算。
- `media-project-effects.ts`：媒体效果目录、应用与拖放规则。
- `media-project-export-jobs.ts`：持有导出任务，离开页面不取消任务。
- `media-project-export-status.css`：媒体导出状态标签样式。
- `media-project-export.ts`：合成并导出工程视频、音频与 FCPXML；远程素材使用鉴权代理，创建失败、取消与导出结束均释放代理。
- `media-project-ffmpeg.ts`：通过 FFmpeg 执行变速和倒放。
- `media-project-files.ts`：读取素材类型、时长与元数据。
- `media-project-filmstrip.ts`：计算胶片条格数和对应取帧时间。
- `media-project-fonts.ts`：媒体工程字体目录、导入与恢复。
- `media-project-local-media.ts`：选择原始或预处理的播放素材。
- `media-project-masks.ts`：蒙版类型、边缘扩展与栅格化。
- `media-project-sources.ts`：素材与节点转换、工程时长和拖放约束。
- `media-project-speed-audio.ts`：调度变速后的媒体音频。
- `media-project-speed-slice.ts`：裁切变速片段数据。
- `media-project-speed.ts`：变速曲线、时间映射和播放速率。
- `media-project-subtitles.ts`：准备和绘制工程视频字幕。
- `media-project-transitions.ts`：转场目录、时长和片段相邻约束。
- `media-project-trim.ts`：片段裁切范围与最小时长约束。
- `media-project-vendor.ts`：媒体处理依赖的加载配置。
- `media-project-volume.ts`：音量曲线计算、关键帧与音频调度。
- `navigation-geometry.ts`：画布范围、视口适配、小地图命中与编辑面板位置。
- `pen-geometry.ts`：贝塞尔锚点、手柄和路径几何。
- `pptx-layout-repair.ts`：生成并执行幻灯片布局修复请求。
- `production-frame-capture.ts`：截取制作流程所需视频帧。
- `production-workflow.ts`：制作流程提示与文稿、分镜操作转换。
- `subtitle-editor-geometry.ts`：字幕编辑面板和时间轴的视口位置。
- `text-whiteboard.css`：文稿卡片、预览与编辑样式。
- `text-workflow.ts`：文稿角色、来源变化和概览适配。
- `use-media-project-effect-previews.ts`：订阅媒体效果预览。
- `use-media-project-processed-source.ts`：取得预处理后的媒体播放源。
- `use-media-project-transition-previews.ts`：订阅转场预览。
- `video-audio-export.ts`：导出带附加音轨的视频。
- `video-audio.css`：视频配音界面样式。
- `video-color.css`：视频调色界面样式。
- `video-frame-source.ts`：共享视频解码与取帧会话。
- `video-script-materials.ts`：视频脚本提示、时长和引用素材绑定校验。
- `video-subtitles.css`：视频字幕编辑样式。
- `video-subtitles.ts`：字幕数据、布局、可见时段与绘制。
- `video-watermark.ts`：准备和绘制视频水印。

- `ImageProcessingNotice.tsx`：展示单处图片功能状态、技术原因和已保存原图；显式继续只恢复原任务。

- `use-image-processing.ts`：按账号、设备和会话订阅设计图片状态；禁用新图片操作，不限制旧任务入口。

DesignCanvas 和 ImageTools 按设计执行端状态禁用新图片生成及像素编辑；原图下载、非图片节点与恢复入口保留。

远程可编辑 PPTX 通过 design 命令在执行端生成并校验，图片版先由执行端截图再由控制端打包。下载走已有文件保存通道。HtmlElementEditor 从执行端查询字体；远程路径不交给本机文件夹打开。媒体工程提交结果未知时保留上传，不提前 cancel。

media-project-canvas-export.ts 从设计服务选择本机提供方上传或既有远程槽位；未知导入结果保留远程源。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
