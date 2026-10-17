# apps/web/src/features/workspace/

> L2 | 父级: [guidelines.md](../../../guidelines.md)

工作区按账号和会话保存页签、文件选择与导航。
文件内容经 ACP 读取；原生视图通过宿主接口展示。
浏览器、HTML 和 Office 预览共用遮挡判断与截图缓存。
完全透明的弹层及其子节点不构成遮挡。
退场动画仍可见时，原生视图继续让出绘制位置。
浮层及视口祖先的有限 CSS 动画按帧复测。
动画结束、取消或视口卸载后停止跟踪。
显示决策、遮挡来源和快照就绪变化经宿主记入 main.log。
上报失败后允许下次测量重试；旧请求失败不影响新状态。
诊断只保存结构与几何，不保存网页正文、地址或截图。

成员清单：

- `BrowserPane.tsx`：会话浏览器标签、地址导航和 DOM 内容模式；按宿主能力读取 Chrome 导入提示；原生页面交给 NativeViewport。
- `ChangesPane.tsx`：读取 Git 改动并展示会话产物，文件选择交给 store。
- `DesignBrowserChrome.tsx`：浏览器工具栏、标签和登录导入提示；动作通过回调注入。
- `FilesPane.tsx`：分页读取目录，缓存条目与滚动位置，提供图片拖动元数据。
- `FileViewer.tsx`：按来源读取文件和差异，组合源码、差异及各类预览。
- `HtmlPreview.tsx`：创建与撤销桌面 HTML 预览地址；浏览器端使用受限 iframe。
- `HtmlPreviewViewport.tsx`：将 HTML 宿主接口与翻页选项接入 NativeViewport。
- `MarkdownPreview.tsx`：展示普通 Markdown，按 frontmatter 选择隔离的 Marp 预览。
- `NativeViewport.tsx`：同步原生视图、截图和显示决策；入场与退场的有限 CSS 动画和侧栏共用逐帧跟踪。
- `OfficePreview.tsx`：创建与撤销 Office 文档预览地址，提供失败重试。
- `OfficePreviewViewport.tsx`：将 Office 宿主接口接入 NativeViewport。
- `TerminalPane.tsx`：附着宿主终端，回放输出并同步输入、尺寸、主题与剪贴板。
- `WorkspacePanel.tsx`：组合浏览器、终端、文件和改动页签；接收会话目录与产物。
- `WorkspaceToolbar.tsx`：文件路径导航、刷新、宿主文件定位和展示模式切换。
- `embedded-browser-lease.ts`：协调工作区与设计画布对原生浏览器的占用。
- `file-panel.css`：文件查看、源码、图片和文档预览的布局样式。
- `markdown-frontmatter.ts`：解析文首 YAML 映射，保留元数据原文并识别 Marp。
- `marp-preview.ts`：延迟加载的 Marp 渲染器，生成隔离展示的 HTML 文档。
- `native-viewport.css`：快照层和无缓存时的遮挡提示样式。
- `native-viewport.ts`：返回首个遮挡元素、规则与重叠区域，筛选影响遮挡的动画目标并计算原生视图边界。
- `native-viewport-diagnostics.ts`：提取结构与样式并去重上报；当前发送失败后允许重试，用代次隔离迟到失败。
- `office-preview.css`：Office 原生视口的尺寸与背景。
- `store.ts`：保存工作区开关、页签、文件选择、目录和浏览器导航。
- `terminal-clipboard.ts`：跨平台终端剪贴板快捷键与菜单标签。
- `useContextPanel.ts`：将路由会话、账号和 store 组合为工作区状态及操作回调。
- `workspace-path.ts`：转导 shared/workspace-path，共用跨平台路径规则。
- `workspace.css`：工作区页签、工具栏、列表和浏览器布局。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
