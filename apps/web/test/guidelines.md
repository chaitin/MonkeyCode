# apps/web/test/

> L2 | 父级: [guidelines.md](../guidelines.md)

成员清单：

- `accent-color.test.ts`：验证主题色清单与 theme.css 色值、中英文名称一一对应，Tailwind 映射与兜底存在，填充、悬停与页面主色在两种模式下的对比度，默认墨色与 preset 一致，以及设置色块写入偏好并同步到根元素。
- `account-section.test.ts`：回归场景包括：退出登录过的账号当场标出来，点它走的是重新登录。
- `acp-connection.test.ts`：回归场景包括：the client reaches the runtime over WebSocket, negotiates message snapshots, and reports a remote close once。
- `acp-timeout.test.ts`：回归场景包括：request timeouts follow the method policy。
- `attachment-image.test.ts`：回归场景包括：thumbnails load once revealed and open the viewer; chips read on click and open it, or report why they cannot。
- `auth-servers.test.ts`：验证手动地址规范化、空值与历史账号地址回填，不默认选择固定服务器。
- `billing-panel.test.ts`：回归场景包括：the real billing panel expands precise records, shows stale balances, and offers reauthentication。
- `billing-preview.html`：账单界面浏览器预览的 HTML 入口。
- `billing-preview.ts`：装配账单界面预览数据与组件。
- `billing.test.ts`：回归场景包括：credit display preserves all six digits, signs, large values, and zero。
- `branding.test.ts`：验证品牌请求合并、服务器隔离、防抖、失败立即重试、网络恢复与标题同步。
- `browser-control-preview.html`：系统浏览器连接界面预览的 HTML 入口。
- `browser-control-preview.ts`：装配浏览器连接界面预览；经 MCP 提供会话状态和变化通知，ACP 提供资源开关。
- `browser-control-ui.test.ts`：回归场景包括：connecting opens installation, and checking queries the host without claiming an unconnected browser is ready。
- `browser-pane.test.ts`：回归场景包括：design preview refreshes stay on the preview tab while the user edits a new tab address。
- `browser-preview.test.ts`：验证预览资格由画布产物决定，排除隐藏、草稿和空图片。
- `browser-state.test.ts`：回归场景包括：delayed status from the previous runtime cannot restore its browser connection。
- `canvas-appearance.test.ts`：回归场景包括：canvas appearance persists per session and ignores invalid values。
- `canvas-navigation.test.ts`：验证小地图的运行中节点波纹与已完成节点标记。
- `capabilities.test.ts`：回归场景包括：tool calls go through the runtime proxy with the local token and return structured results。
- `composer.test.ts`：验证草稿、附件、提交、权限、补全与队列编辑，复用共享输入框夹具。
- `composer-layout.test.ts`：验证输入行数、附件样式隔离和展开布局；Escape 按菜单、展开态、编辑、停止顺序退出，长按不连续触发。
- `connector-context.test.ts`：回归场景包括：only one valid credential is automatic; explicit selections never fall back。
- `connector-enablement.test.ts`：验证设置与 composer 的凭证引导和目录同步；用真实仓库检查有效默认值、取消和重试，切换账号或页面时取消。
- `conversation-outline.test.ts`：回归场景包括：outline entries put the whole-session list first, append unknown local user messages and keep their identity。
- `create-project-dialog.test.ts`：回归场景包括：a project folder can be typed without a native picker and only the suggested name follows the path。
- `crop-geometry.test.ts`：回归场景包括：crop presets preserve their visual ratio on portrait images。
- `pen-geometry.test.ts`：回归场景包括：钢笔锚点、控制柄与贝塞尔闭合路径。
- `design-artifact-preview.test.ts`：回归场景包括：HTML preview defaults to page keyboard input and enables slide keys only explicitly。
- `design-canvas-layers.test.ts`：回归场景包括：asset sidebar uses design-aware labels and hides internal workspace files。
- `design-canvas-processing.test.ts`：回归场景包括：selection sync preserves multi-select ordering before a prompt is sent。
- `design-canvas-resync.test.ts`：回归场景包括：after the notification stream comes back the page reads the canvas the agent changed meanwhile and hands the selection back。
- `design-canvas-svg-download.test.ts`：回归场景包括：SVG source is downloadable without rasterizing or renaming another image。
- `design-canvas-video.test.ts`：验证视频工具、非破坏性裁剪历史与画布式生成参数提交。
- `design-chat-dock.test.ts`：回归场景包括：clicking the chat dock button reveals a grip that can move the panel。
- `design-help-menu.test.ts`：回归场景包括：canvas help button opens the guide menu。
- `design-next-step.test.ts`：回归场景包括：web prototype next steps expose the complete follow-up catalogue。
- `design-resource-picker.test.ts`：回归场景包括：creation picker opens a compact dropdown and closes on outside click or Escape。
- `design-state.test.ts`：验证未指定设计类型时保留画布，缺少画布时不创建设计状态。
- `design-surface-switch.test.ts`：回归场景包括：canvas and browser switch keeps a single embedded browser lease。
- `diagnostics-section.test.ts`：回归场景包括：diagnostics keeps data paths in the expandable environment section。
- `disconnected-banner.test.ts`：回归场景包括：the disconnected banner shows the reason, a countdown to the next attempt, and a manual retry。
- `drafts.test.ts`：回归场景包括：草稿按键留在缓存里，清空的不留条目。
- `edit-menu-preview.html`：编辑菜单浏览器预览的 HTML 入口。
- `edit-menu-preview.ts`：装配编辑菜单预览组件。
- `edit-menu.test.ts`：回归场景包括：an editable field gets the full edit menu with platform shortcuts。
- `error-boundary.test.ts`：经共享加载器验证异常隔离、重试、重置键恢复与助手消息纯文本回退。
- `errors.test.ts`：回归场景包括：ACP and Electron error envelopes retain their actual reason without stacks。
- `execution-trace.test.ts`：回归场景包括：tool paths stay workspace-relative and redact external host paths。
- `feedback-dialog.test.ts`：回归场景包括：opening captures the page first, closing keeps the draft, reopening with a shot does not capture again, and thumbnails open the viewer。
- `feedback.test.ts`：回归场景包括：screenshots are screened by type, size, count and total before they reach the runtime。
- `guard-web-preview.test.ts`：验证 HTML 预览宽度适配、纵向滚动与已有 viewport 保留。
- `hotkeys.test.ts`：回归场景包括：shortcuts are matched by physical key, so Caps Lock and non-latin layouts keep working。
- `html-artifact.test.ts`：回归场景包括：hydrates local poster images in HTML attributes and inline CSS。
- `html-element-editor.test.ts`：回归场景包括：HTML element editor follows the iframe click in the top layer and exposes layout properties。
- `image-preview.test.ts`：回归场景包括：image previews are read once per source, come from the runtime or the host by kind, and failures are not cached。
- `initial-design-preferences.test.ts`：回归场景包括：initial prototype and slide-deck messages carry selected design resources。
- `list-reorder.test.ts`：回归场景包括：shared reorder resolves list gaps and isolates independent lists even when IDs match。
- `linux-desktop-entry.test.ts`：回归场景包括：外观分区只在 AppImage 缺 .desktop 或入口指向旧 AppImage 时给出创建/更新入口，完成后自己消失。
- `login-page.test.ts`：验证本机账号继续登录、所选服务器品牌、历史账号等待与取消时的品牌切换。
- `markdown-preview.test.ts`：回归场景包括：frontmatter handles multiline YAML, BOM, CRLF and end-of-document delimiters。
- `markdown.test.ts`：回归场景包括：completed answers replace deferred blocks when visibility changes without new content or props。
- `media-preview.test.ts`：验证生成图片路径、失败及无效输出过滤与订阅取消。
- `mention-query.test.ts`：回归场景包括：an @ token is only recognized at the start or after whitespace, with the caret at its end and no selection。
- `mention-search.test.ts`：回归场景包括：mention search debounces keystrokes, serves repeats from cache, and drops stale responses。
- `mermaid-rendering.test.ts`：测试入口；与同名源码能力共同验证。
- `mermaid.test.ts`：回归场景包括：viewer SVG keeps the entire viewBox and gives markers, labels and styles independent IDs。
- `message-blocks.test.ts`：回归场景包括：adjacent thoughts and tools form one process block while prose keeps its chronological position。
- `native-viewport.test.ts`：验证遮挡来源、重叠区域、透明度过滤、动画目标筛选与原生视口裁切。
- `native-viewport-diagnostics.test.ts`：验证去重、内容排除、同步与异步失败重试，以及 A → B → A 状态下的迟到失败隔离。
- `navigation-geometry.test.ts`：回归场景包括：navigation bounds include negative coordinates and rotated images。
- `pending-messages.test.ts`：回归场景包括：compact queue supports keyboard movement, native dragging, sending and collapsing。
- `prefs-store.test.ts`：回归场景包括：saved themes agree with native appearance and invalid values default to following the system；下线或非法的主题色退回墨色。
- `project-sort.test.ts`：回归场景包括：a project sorts its own tasks by created or updated time in either direction, and remembers the choice。
- `projects-store.test.ts`：回归场景包括：a project created while the list loads is retained when the older response arrives。
- `removed-skills.test.ts`：回归场景包括：removed skills are named when every name is known and counted otherwise, never shown by ID。
- `resources.test.ts`：回归场景包括：ownership separates team, personal and incoming shares without treating recipients as owners。
- `session-controls.test.ts`：验证分组排序、共享所有者与倍率、默认模型图标、键盘选择和思考偏好恢复。
- `session-controls-preview.html`：模型控件与真实任务页面的浏览器预览入口。
- `session-controls-preview.ts`：装配控件、首页、普通会话与设计会话；支持 sidebar 开关与 accent 主题色，侧栏有当前与空闲会话，覆盖类型选择、队列和内容区内展开态。
- `session-groups.test.ts`：回归场景包括：pinned sessions lead regardless of project, archived ones trail by archive time, and the rest bucket by recency。
- `session-navigation.test.ts`：回归场景包括：sidebar navigation commits before the click returns while another session keeps streaming。
- `session-notifications.test.ts`：回归场景包括：header and sidebar use the same request, execution, completion and error priority。
- `session-page.test.ts`：回归场景包括：conversation subscriptions keep snapshots stable while configuration loads and resets。
- `session-reconnect.test.ts`：回归场景包括：reconnect delays double from 1.5s and cap at 30s。
- `session-results.test.ts`：验证预览与快照缓存；覆盖无 DOM 变化时的动画跟踪、取消与卸载清理，以及显隐诊断上报。
- `session-skill-commands.test.ts`：回归场景包括：skill commands come from the expert first, then enabled library skills with a real command name; case-insensitive name clashes are dropped。
- `session-store.test.ts`：回归场景包括：session file summaries survive paging and live changes update the summary while older messages remain visible。
- `session-tasks-ui.test.ts`：回归场景包括：the task list groups running and finished work, opens sub-agent transcripts, stops commands and shows their live output。
- `session-ui-state.test.ts`：验证会话独立保存聊天、画布与工作区视图状态。
- `session-views-lru.test.ts`：回归场景包括：opening many sessions keeps the current one plus the most recent few and reloads evicted ones on return。
- `settings-editors.test.ts`：回归场景包括：capability skills offer only additional skills and omit expert metadata and native supplied skills。
- `sidebar-context-menu.test.ts`：回归场景包括：right-clicking a session or project opens the shared row menu, other spots pass through, and a long press does not also click。
- `session-status.test.ts`：回归场景包括：a collapsed project rolls its tasks up to the most urgent dot and counts the rest。
- `sidebar-groups.test.ts`：回归场景包括：pinned sessions lead, archived ones collapse at the bottom, and projects reorder from the keyboard（含折叠项目的圆点合成）。
- `sidebar-selection.test.ts`：回归场景包括：modifier clicks select sessions without navigating, Shift selects a range, plain clicks open and clear, and deletion is one request。
- `sidebar-update.test.ts`：回归场景包括：the sidebar entry follows what the user already decided about this version。
- `skill-commands.test.ts`：回归场景包括：slash completion targets only a leading command and never treats paths or selected text as one。
- `skill-import.test.ts`：通过共享加载器验证真实仓库的技能预览、串行导入、失败保留与账号隔离。
- `skill-library.test.ts`：回归场景包括：large skill libraries use stable natural ordering within their categories。
- `style-card.test.ts`：回归场景包括：a style question from the engine always shows the card, even while the design state is still being fetched。
- `terminal-clipboard.test.ts`：回归场景包括：macOS copies and pastes with Cmd and leaves everything else to xterm。
- `terminal-pane.test.ts`：回归场景包括：shell title sequences update the toolbar during replay and streaming, with fallback and listener cleanup。
- `thinking-preferences.test.ts`：通过共享加载器验证偏好串行保存、配置版本保护与账号切换后的响应隔离。
- `tool-details.test.ts`：回归场景包括：real detail components render translated command, file, search, and edit views without raw parameters。
- `tool-output.test.ts`：回归场景包括：a truncated tool output shows its full length and loads the complete text on demand without touching the call。
- `tool-presentation.test.ts`：回归场景包括：tool summaries describe the action and target without changing protocol input or commands。
- `tool-summary-ui.test.ts`：回归场景包括：the progress bar shows the engine snapshot and yields to more urgent waiting states。
- `transcript-render.test.ts`：回归场景包括：prototype style question is not rendered as a second question card。
- `transcript.test.ts`：回归场景包括：user message shows selected canvas node once and keeps same-named manual attachments。
- `updates.test.ts`：回归场景包括：live download events win over stale status and check replies。
- `websocket-stream.test.ts`：回归场景包括：opening resolves once the runtime selects the ACP subprotocol。
- `workspace-chat-dock.test.ts`：验证工作区聊天卡片通过拖柄切换停靠侧。
- `workspace-files.test.ts`：回归场景包括：workspace paths produce clickable ancestors and retain workspace boundaries across platforms。
- `workspace-layout.test.ts`：验证面板切换保留草稿，侧栏未挂载时窗口标题仍跟随账号服务器。

[helpers/guidelines.md](helpers/guidelines.md) 提供源码加载、DOM 和 ACP/MCP 运行时替身。

源码路径通过共享加载器的 source 或 fileURLToPath 获取。
文件 URL 的 pathname 不作为本机文件路径使用。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
