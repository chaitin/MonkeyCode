# apps/web/src/shared/ui/

> L2 | 父级: [guidelines.md](../guidelines.md)

共享展示与交互不读取业务实体。
调用方传入数据、图片来源和保存动作。

成员清单：

- `ColorField.tsx`：包装 beUI 调色盘，统一实时预览、提交与浮层挂载。
- `ExpandableIconButton.tsx`：在悬停或键盘聚焦时展开按钮名称，点击保留原动作。
- `GeneratedVideoControls.tsx`：为对话和文件视频组合播放条、倍速、画中画与下载菜单。
- `ListDropIndicator.tsx`：展示列表项之前或之后的排序落点，不移动数据。
- `PickerSearchInput.tsx`：包装选择菜单的搜索输入框；检索由调用方执行。
- `QuestionCard.tsx`：展示逐题选项与回答状态；回答框在组合输入期间不切题或提交，组合结束后 500ms 内只拦第一次回车，切题清除保护，不影响 Shift+Enter 与鼠标按钮；调用方负责保存和重试。
- `SecretInput.tsx`：为密文输入提供显示和隐藏按钮，不保存凭证。
- `SelectField.tsx`：统一受控下拉、选项分组、字体预览与浮层挂载。
- `SkillName.tsx`：区分浏览和输入场景，组合技能显示名与命令名。
- `TaskProgress.tsx`：展示可折叠计划、当前步骤与完成计数；步骤选择交给调用方。
- `VideoPlaybackControls.tsx`：提供播放条、裁剪边界、预览自动播放及闲置隐藏；不读取媒体来源。
- `WorkspaceVideoPlayer.tsx`：连接视频来源与播放生命周期，按比例展示、懒加载、恢复和下载。
- `ZoomViewer.tsx`：在弹窗内缩放和平移图片或图表，隔离查看器按键。
- `activity.css`：提供执行节点、九宫格活动标记与扫光文字，遵循减少动效偏好。
- `color-field.css`：定义调色盘按钮、输入和浮层，适配紧凑画布工具栏。
- `attachment-card.css`：输入区、用户消息、助手文件与成果入口共用 28px 无边框淡底附件条；输入区和消息中的引用、文件、图片和画布产物均为单列，每行一个附件；用户消息保留 240px 宽并靠右逐项排列，窄栏收缩，不在气泡左侧留下空列；18px 图标位、单行标题与右侧操作统一，成果卡片由局部样式放大为60px且逐张换行，正文大图和视频不受影响。
- `composer-layout.css`：定义输入卡片、附件、选区、展开浮层与响应式工具栏；创建任务与会话的工具按钮按宽度使用 34px、30px、28px，发送与停止按钮在所有宽度下固定为 32px，保持相同圆形和主题配色。
- `composer.css`：定义共享输入区及能力菜单；引用、上传文件、图片和画布产物共用同一个单列附件列表与 attachment-card.css 的紧凑外观，上传文件使用单色分类图标，图片点击图标仍可放大，最多两行并内部滚动，悬停或聚焦时显示细滚动条；长专家名单行省略，仅在不宽于 480px 的容器中收起名称，完整角色由组件提供悬停与读屏文本；发送与停止按钮采用统一 32px、无金属外圈的实心圆形，停止图标为 10px 实心圆角方块，禁用态使用较淡主色与主色前景图标；导入 composer-layout.css。
- `expandable-icon-button.css`：定义按钮名称展开过渡与减少动效适配。
- `list-reorder.css`：绘制拖动项与前后插入指示线。
- `message-video.css`：定义视频比例外框、状态遮罩、菜单与全屏布局。
- `picker-search-input.css`：定义选择菜单搜索框外壳与内层输入布局。
- `pointAnchor.ts`：将视口坐标转换为菜单使用的零尺寸虚拟锚点。
- `prompt-keys.ts`：统一多行提示框的回车提交与平台换行规则。
- `task-progress.css`：定义计划标题、完成计数、步骤标记与折叠样式。
- `useListReorder.ts`：统一原生拖放、键盘排序和落点；持久化交给 onMove。
- `video-playback.css`：定义画布、对话和文件共用的播放控制条。
- `zoom-viewer.css`：定义查看器尺寸、工具栏、拖动视口与内容裁切；图片保留鼠标命中，右键菜单可复制图片，拖动事件仍交给视口。

`composer.css` 在加号右上角显示灰色数量角标，零项省略；命名主题复用控件底色，避免角标与卡片同色。`composer-layout.css` 按角标宽度预留空间，保留图标左缘与控件高度，窄栏不隐藏角标。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
