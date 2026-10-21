# apps/web/src/features/workspace/

> L2 | 父级: [guidelines.md](../../../guidelines.md)

工作区按账号和会话保存页签、文件选择与导航。
本机文件内容经 ACP 读取；远程正文使用签名链接和宿主数据通道。
原生视图通过宿主接口展示。
浏览器、HTML 和 Office 预览共用遮挡判断与截图缓存。
弹窗、菜单及 Sonner Toast 实际覆盖视口时，以缓存画面替代原生视图让浮层显示在前；浮层关闭后恢复，位于视口外的提示不暂停预览。
完全透明的弹层及其子节点不构成遮挡。
退场动画仍可见时，原生视图继续让出绘制位置。
浮层及视口祖先的有限 CSS 动画按帧复测。
动画结束、取消或视口卸载后停止跟踪。
显示决策、遮挡来源和快照就绪变化经宿主记入 main.log。
上报失败后允许下次测量重试；旧请求失败不影响新状态。
诊断只保存结构与几何，不保存网页正文、地址或截图。

成员清单：

- `BrowserPane.tsx`：会话浏览器标签、地址导航和 DOM 内容模式；激活/重挂载先只读恢复原生页面、标签和最后选中页，依据宿主导航消费记录跳过旧 URL 重放，恢复失败只提供读取重试，迟到结果不覆盖新会话；空白页也连接宿主状态，按宿主能力读取 Chrome 导入提示，并按语言展示国内或国际灵感站点，每类同时显示 5 个、换一批按目录顺序轮换；灵感导航采用紧凑四列目录，省略重复说明，地区数量与换一批为辅助层级；原生页面交给 NativeViewport。
- `browser-inspiration.ts`：内置 79 个参考站点、本地真实图标及固定衬底，按国内/国际和四个创作分类查询，展示窗口固定 5 条并循环，不请求远程目录。透明黑标使用白底、Savee 白标、Design360 亮绿标及 Stash 灰标使用深底，不随主题反色；FilmGrab/Dieline 使用有效站点图标，Shot.Cafe 无有效 favicon，保留官网完整字标，来源见 public/browser-sites/inspiration/README.md。
- `ChangesPane.tsx`：读取 Git 改动并展示会话产物，文件选择交给 store。
- `DesignBrowserChrome.tsx`：浏览器工具栏、标签和登录导入提示；页签行注入统一主区导航，PPT 只显示导航而不混入新标签页等入口。
- `DesignSurfaceNavigation.tsx`：画布、浏览器与设计工作区共用的左上角按钮组；普通设计默认画布/浏览器，悬浮或键盘焦点展开变更/文件/终端，鼠标点击不锁住展开态；画布固定第一位，当前页面常驻第二位且选中，其余入口悬浮或键盘聚焦展开；处于画布时 PPT 第二位默认预览，普通设计默认浏览器；切换终端/文件/变更/浏览器后，该入口提升到第二位、预览或默认浏览器进入展开组，不重复渲染。画布与交付预览页共用此组件，预览进度/禁用状态由画布传入；只有正在查看 PPTX 预览时选中预览，文件列表和其他文档仍选中文件；终端按目标能力禁用，不在展示时创建进程。
- `FilesPane.tsx`：按引用来源会话分页读取目录，缓存条目与滚动位置，导航和图片拖动继续保留来源。
- `FileSource.tsx`：源码按引用行号高亮并在文件面板内定位，保留原文，不为大文件生成逐行 DOM。
- `FileViewer.tsx`：按来源读取文件和差异；远程预览与保存传递完整文件引用，组合源码和原生视图；已有画布导航的PPTX交付预览可隐藏重复文件工具栏，避免返回提示被原生视图遮挡。
- `HtmlPreview.tsx`：创建与撤销桌面 HTML 预览地址；浏览器端使用受限 iframe。
- `HtmlPreviewViewport.tsx`：将 HTML 宿主接口与翻页选项接入 NativeViewport。
- `MarkdownPreview.tsx`：展示普通 Markdown，按 frontmatter 选择隔离的 Marp 预览。
- `NativeViewport.tsx`：同步原生视图、截图和显示决策；入场与退场的有限 CSS 动画和侧栏共用逐帧跟踪。
- `OfficePreview.tsx`：本机及远程 Office 预览入口；远程签名失效单次续签，迟到视图撤销，转换失败可重试。
- `OfficePreviewViewport.tsx`：将 Office 宿主接口接入 NativeViewport。
- `TerminalPane.tsx`：显示目标 runtime 的终端，提供接管、创建、结束、恢复、剪贴板与清屏（macOS 上 ⌘K）；打开外部链接失败只提示，不改终端连接。
- `terminal-display.ts`：复用 xterm 显示和标题；与运行端共用滚动历史上限，保持 UTF-8 边界并隔离自动应答，按服务端尺寸渲染。
- `TerminalListDialog.tsx`：活动终端占用、会话跳转与明确结束；配额满时仍可定位进程。
- `WorkspacePanel.tsx`：组合工作区页签；可放在右栏或设计主展示区，后者由组合层注入统一左上角导航，移除独立返回按钮与重复通用页签；PPT主区预览PPTX时隐藏文件路径/返回/刷新行，保留统一画布/预览导航及真实预览，普通工作区与其他文件不受影响；终端只按目标能力开放，主动点击产生一次创建意图。
- `WorkspaceToolbar.tsx`：文件路径导航、刷新、宿主文件定位和展示模式切换。
- `embedded-browser-lease.ts`：协调工作区与设计画布对原生浏览器的占用。
- `file-panel.css`：文件查看、源码、图片和文档预览的布局样式。
- `markdown-frontmatter.ts`：解析文首 YAML 映射，保留元数据原文并识别 Marp。
- `marp-preview.ts`：延迟加载的 Marp 渲染器，生成隔离展示的 HTML 文档。
- `native-viewport.css`：快照层和无缓存时的遮挡提示样式。
- `native-viewport.ts`：返回首个遮挡元素、规则与重叠区域，筛选影响遮挡的动画目标并计算原生视图边界。
- `native-viewport-diagnostics.ts`：提取结构与样式并去重上报；当前发送失败后允许重试，用代次隔离迟到失败。
- `office-preview.css`：Office 原生视口的尺寸与背景。
- `store.ts`：保存工作区开关、页签、带设备与来源会话引用的文件选择、行号、目录和浏览器导航。
- `terminal-clipboard.ts`：跨平台终端剪贴板快捷键与菜单标签；macOS 上终端自己接住 ⌘K 清屏，不让它落到全局快捷键打开搜索，其他平台的 Ctrl+K 照常交给 shell。
- `useContextPanel.ts`：组合路由、账号和工作区状态；引用按类型打开文件或目录，保留设备、来源会话和行号。
- `workspace-path.ts`：转导 shared/workspace-path，共用跨平台路径规则。
- `workspace.css`：工作区页签、工具栏、列表和浏览器布局；统一导航按钮高32px、页头48px，次要入口悬浮/键盘展开，触屏保持可达、减少动效偏好关闭过渡；灵感目录使用主题字号与 MiSans 字重变量、16px 图标及 32px 行高，Logo 保留原色并使用固定对比衬底，无卡片和阴影，窄屏沿用两列/单列布局。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
