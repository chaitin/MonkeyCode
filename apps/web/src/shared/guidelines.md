# apps/web/src/shared/

> L2 | 父级: [guidelines.md](../../guidelines.md)

成员清单：

- `select-scope.ts`：记住最后一次点进的对话、输入框、预览、画布、侧栏、工程面板或弹窗，让全选只覆盖该区域里可选择的正文；点进预览后再全选会收起区域外输入框的选区。点在区域外不改范围，正在编辑的输入框不被抢走。
- `delivery-preview.ts`：画布与工作区导航共用的交付预览操作类型。
- `ui/ExpandableIconButton.tsx` 与 `ui/expandable-icon-button.css`：画布左上角和右上角图标按钮共用；鼠标或键盘停在哪个按钮，哪个按钮向右展开自己的文字。点击仍执行原动作。只有传入的原因和按钮名不同时，才在上方保留悬浮提示。
- `ui/ColorField.tsx` 与 `ui/color-field.css`：设置、画布及媒体属性统一使用完整 beUI 调色盘，包含色域、色相、可选透明度、屏幕取色、HEX/RGB/HSL 与常用色；实时预览和单次提交分开，撤销事务由调用方提供，原生顶层面板可指定挂载容器。
- `ui/SelectField.tsx`：受控下拉与分组/字体预览；portalContainer 可指定原生顶层面板内的菜单挂载位置，默认 body，事件不外泄到画布。
- `ui/ZoomViewer.tsx`：图片附件、背景图片和 Mermaid 共用的弹窗缩放查看器；适应窗口、缩放与拖动平移，非 Tab/Escape 按键只在查看器内处理，不触发后方画布操作。
- `ui/QuestionCard.tsx`：会话提问与视频设置共用的完整问答控件、输入投影与加载/重试状态；保留选项、自定义回答、异步保存和确认失效保护，不依赖业务 feature。可选 renderOptions 整组替换选项展示，返回 null 时仍用默认单选/多选，提交值不变。
- `ErrorBoundary.tsx`：React 渲染错误边界；通过 fallback 与 resetKeys 恢复局部界面。
- `bytes.ts`：按 1024 进制格式化字节数；存储设置与上传进度共用。
- `errors.ts`：先解包 RPC、IPC 原因码再匹配本地化提示，覆盖配置冲突、大小限制、设备隔离及本机提交记录错误。
- `file-preview.ts`：识别可尝试浏览器播放的视频容器；浏览器降级 HTML 的 CSP、项目预览入口判断及普通文件的双向滚动兜底；只解锁根页面和真实溢出的顶层裁切容器，保留原始尺寸、内部裁切与现有滚动，检查后加载及动态新增内容，不修改源文件。
- `workspace-video.ts`：本机限时地址或远程鉴权媒体代理；保留精确文件引用，错误映射与两项下载并发。原生保存只传来源与取消标识，浏览器交下载管理器，不创建整文件 Blob。
- `ui/WorkspaceVideoPlayer.tsx`：对话和文件共用懒加载、单视频播放、离屏/后台暂停与释放、画中画/全屏保护、缓冲超时、有限续签、进度/速度/音量恢复、文件变化确认、解码和掉帧提示以及下载取消。
- `links.ts`：产品官网、GitHub 仓库与咨询购买地址；websiteUrl 与 consultUrl 共用 UTM 规则：source 为 monkeyai-desktop，medium 为 app，content 由入口传入。桌面 Help 菜单另存官网地址。
- `model-brand.ts`：按模型信息匹配品牌标识和图标。
- `model-brand-icons.ts`：由脚本生成的品牌 SVG 数据，不手工改写。
- `notifications.css`：界面通知的展示样式。对话框打开时，顶部通知改到窗口底部，避开标题。
- `notify-error.ts`：错误提示入口，复用错误文案解析与通知展示。
- `ui/composer.css` 与 `ui/composer-layout.css`：会话与画布共用的输入框外观、金属发送按钮、附件布局与窄栏适配；调用方提供内容区圆角与换算到 fixed 包含块的展开边界，遮罩压暗背景，不依赖业务 feature。
- `ui/VideoPlaybackControls.tsx` 与 `ui/video-playback.css`：画布、对话与文件预览共用的播放、节流进度拖动、静音、全屏和控件自动隐藏；松手、键盘与失焦提交最终位置，播放拒绝通知外层。
- `ui/GeneratedVideoControls.tsx` 与 `ui/message-video.css`：对话与文件视频共用的播放菜单和展示样式，保留下载、音量、倍速与画中画；来源读取和下载由调用方负责。
- `ui/prompt-keys.ts`：画布里图片、视频生成输入框和图片处理提示框共用的回车规则：Enter 提交所在表单，Shift+Enter 换行，Windows（含浏览器）上 Ctrl+Enter 也换行，和对话输入框一致；输入法候选中的回车不算。
- `ui/activity.css`：运行指示样式——进行中节点 running-node、活动行的四点阵 activity-glyph（2×2 方块顺时针依次亮起）与文字扫光 activity-shine（色调可用变量换）；关闭动效时都退回静态。由 app/providers 全局引入。
- `session-ui-state.ts`：按会话保存本机布局，含设计对话栏四边停靠、宽度和高度；媒体模型等执行配置由 runtime 的会话投影提供，不再从布局缓存回显。
- `workspace-image-drag.ts`：工作区图片拖动到消息输入区的元数据约定。
- `workspace-path.ts`：跨平台工作区路径和 file URI 的显示与解析。
- `workspace-reference.ts`：聊天与工作区共用的打开回调，携带来源会话、设备引用、文件类型和代码位置。
- `markdown/Markdown.tsx`：共享 Markdown 渲染，受控文件链接与网页链接分流；文件访问由上层注入。
- `markdown/MarkdownFile.tsx`：文件引用验证状态和点击再验证；未确认的行内路径保持普通代码，显式链接或同一来源已验证的路径遇临时故障可重试，每次点击仍重查，不按旧结果打开；明确失效或路径/连接/会话改变后不沿用已验证状态；裸文件名先查工作区根目录，仅在不存在时回退到会话记录中的唯一路径；链接等节点闭合，行内代码等正文结束，迟到响应不能打开旧会话文件。
- `markdown/MarkdownFileBlock.tsx`：纯路径文本块全部验证成功后呈现为紧凑入口；首次未确认或失败时保留原代码块，同一来源刷新期间保持已验证布局但暂停点击；根目录显示“当前工作区”，其他目标保留相对目录区分同名文件；复制使用实际目标，点击重新验证后同步更新。
- `markdown/CodeBlock.tsx`：已闭合的纯路径文本块交给文件验证；程序代码、命令和混合文本保持代码块展示。
- `markdown/file-reference.ts`：链接、行内代码与纯路径文本块的候选解析，分离行列号；裸文件名不依赖本轮产物记录，自动推断排除命令、扩展名说明、明确的 PATH 列表、星号/问号模式及变量前缀；方括号、美元符号和时间戳冒号等歧义文件名交由运行时按字面验证，不展开 shell 模式；保留 Windows 盘符/UNC/扩展路径前缀和 file URI 百分号编码。
- `markdown/file-reference.css`：文件引用的原位状态、紧凑目录入口、悬浮复制和键盘焦点样式。

子模块：

- [support/guidelines.md](support/guidelines.md)：关于与反馈共用的微信群二维码、放大弹窗与咨询购买入口。

- [hotkeys/guidelines.md](hotkeys/guidelines.md)：全局快捷键目录、按键监听与组合键展示。

- [theme/guidelines.md](theme/guidelines.md)：系统明暗与界面主题。

- [prefs/guidelines.md](prefs/guidelines.md)：宿主偏好持久化与工作台间的界面同步。

- [i18n/guidelines.md](i18n/guidelines.md)：语言切换与界面文案。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
