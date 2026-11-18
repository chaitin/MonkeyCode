# apps/web/src/shared/

> L2 | 父级: [guidelines.md](../../guidelines.md)

输入框用 `data-history-browsing` 标记历史浏览状态。
`ui/composer-layout.css` 在此状态保留画布与窄栏提示，并允许长文案换行。

成员清单：

- `file-type.ts`：按文件名和扩展名集中判定图标类别与语法语言，未知文件保留普通类型。
- `FileTypeIcon.tsx`：目录树与会话改动保留原有类型图标；成果和附件使用 attachment 外观，按PDF、Word、表格、HTML、代码、图片、音频、视频和其他文件显示同名单色Hugeicons描边图标，不增加依赖。
- `scroll-activity.ts`：为滚动元素登记被动监听，停止滚动 600ms 后清除活动标记，卸载清理计时器。

- `ui/PickerSearchInput.tsx`：模型、能力菜单与设计资源选择器共用的搜索框；透传输入属性，containerClassName 指定外壳位置，检索与键盘导航由调用方控制。
- `ui/picker-search-input.css`：搜索外壳固定 28px 高、8px 圆角；内层 Input 不重复绘制边框和底色，主题层统一覆盖外壳。

- `DeviceStatus.tsx`：设备列表与工作台设备菜单共用状态标签；仅离线、访问关闭、登录和版本问题提供一句提示，按部署方式指向目标设备的设置或终端，正常状态不添加说明。
- `DevicePlatformIcon.tsx`：设备设置与工作台设备菜单共用系统图标；兼容目录与宿主平台名，提供系统名称提示，未知平台退回电脑图标，不按设备名或部署方式推断系统。
- `select-scope.ts`：记住最后一次点击或聚焦的对话、输入框、预览、画布、侧栏、工程面板或弹窗，让全选只覆盖该区域里可选择的正文；文件正文独立于同面板搜索框，对话历史使用 chat-scroll 独立于聊天输入；Cmd/Ctrl+A 与桌面菜单的 monkeyai:select-all 事件共用正文选择，不先执行整页全选；未处理的输入、终端和独立网页交还原生。选区变化只排一次逐帧检查，卸载取消待执行检查。点在区域外不改范围，正在编辑的输入框不被抢走。
- `ui/ExpandableIconButton.tsx` 与 `ui/expandable-icon-button.css`：画布左上角和右上角图标按钮共用；鼠标或键盘停在哪个按钮，哪个按钮向右展开自己的文字。点击仍执行原动作。只有传入的原因和按钮名不同时，才在上方保留悬浮提示。
- `ui/ColorField.tsx` 与 `ui/color-field.css`：设置、画布及媒体属性统一使用完整 beUI 调色盘，包含色域、色相、可选透明度、屏幕取色、HEX/RGB/HSL 与常用色；实时预览和单次提交分开，撤销事务由调用方提供，原生顶层面板可指定挂载容器；画布工具栏中的紧凑色块覆盖自身顶对齐，保持触发器和色块垂直居中。
- `ui/SelectField.tsx`：受控下拉与分组/字体预览；portalContainer 可指定原生顶层面板内的菜单挂载位置，默认 body，事件不外泄到画布。
- `ui/ZoomViewer.tsx`：图片附件、背景图片和 Mermaid 共用的弹窗缩放查看器；适应窗口、缩放与拖动平移，非 Tab/Escape 按键只在查看器内处理，不触发后方画布操作。
- `ui/QuestionCard.tsx`：会话提问与视频设置共用的完整问答控件、输入投影与加载/重试状态；以实心圆角卡片逐题展示，浅色近白底通过极细浅边和轻阴影分层，深色保留柔和面色差，无边框选项行只以选中标记强调，不铺整行高亮，题号与底部进度导航，返回上一题保留单选、多选和自由输入；切题焦点落在新题干，输入法组合期间不推进，选字结束后 500ms 内只拦第一次普通回车，切题清除保护，不影响 Shift+Enter 或鼠标按钮，最后一题才完整提交；保留异步保存锁与确认失效保护，不依赖业务 feature。可选 renderOptions 整组替换选项展示，返回 null 时仍用默认单选/多选，提交值不变。确认按钮没选时也保持实心可读，不靠整颗变淡表示不可点。
- `ErrorBoundary.tsx`：React 渲染错误边界；通过 fallback 与 resetKeys 恢复局部界面。
- `bytes.ts`：按 1024 进制格式化字节数；存储设置与上传进度共用。
- `errors.ts`：映射知识库图标格式、大小、表单和存储错误；模型错误详情沿 JSON 的 error/message 解包，不翻译服务端原文，完整响应由调用方保留；所选模型不可用时说明更换模型或刷新目录；解包 RPC、IPC 原因并本地化，覆盖配置冲突、大小限制、设备隔离、本机提交记录、运行时安装与证书错误，以及专家头像格式、服务端支持和存储错误。技能错误区分入口、YAML、编码、路径、完整性和本机限额；专家预检保留依赖名称并复用技能文案，未知原因原样保留；服务端拒绝保留具体摘要，无摘要时明确说明原因未知。 目标内部停止错误只匹配已知行首原因码，不把正文中的码当作错误。
- `file-preview.ts`：识别可尝试浏览器播放的视频容器；浏览器降级 HTML 的 CSP、项目预览入口判断及普通文件的双向滚动兜底；只解锁根页面和真实溢出的顶层裁切容器，保留原始尺寸、内部裁切与现有滚动，检查后加载及动态新增内容，不修改源文件。
- `workspace-video.ts`：本机限时地址或远程鉴权媒体代理；保留精确文件引用，错误映射与两项下载并发。原生保存只传来源与取消标识，浏览器交下载管理器，不创建整文件 Blob。
- `ui/WorkspaceVideoPlayer.tsx`：对话和文件共用懒加载、用户播放器之间单视频播放（自动静音壁纸/示例及悬停预览不抢占）、离屏/后台暂停与释放、画中画/全屏保护、缓冲超时、有限续签、进度/速度/音量恢复、文件变化确认、解码和掉帧提示以及下载取消。
- `links.ts`：产品官网、手机 APP 下载入口（官网 #clients）、GitHub 仓库与咨询购买地址；websiteUrl 与 consultUrl 共用 UTM 规则：source 为 monkeyai-desktop，medium 为 app，content 由入口传入。桌面 Help 菜单另存官网地址。
- `model-brand.ts`：按模型信息匹配品牌标识和图标。
- `model-brand-icons.ts`：由脚本生成的品牌 SVG 数据，不手工改写。
- `notifications.css`：界面通知卡片样式；位置与堆叠方向统一由 Toaster 的 position 控制，不以 CSS 单独改容器锚点。
- `notify-error.ts`：错误提示入口。已登录工作台可接管已识别的账号错误，其他错误沿用本地化通知。
- `ui/composer.css` 与 `ui/composer-layout.css`：模型分类样式归 widgets/session-controls，不保留旧媒体入口样式。会话与画布共用的输入框外观、实心圆形发送按钮、附件布局与窄栏适配；专家选择项固定为名称与单行简介，空简介保留行高；专家入口使用 20px 设计头像与 24px 其他专家头像，专家列表设计小图在 24px 槽位内各留 2px 空隙，默认头像与图片尺寸一致，配色由 settings 的共用组件按专家 ID 决定，图片完整适配并使用 4px 圆角以免裁掉帽子和耳朵，可切换按钮内头像保持居中；加号仅在菜单打开时转成叉，悬停提示不触发旋转，不铺灰圆；加号菜单左右留白加大，图文间距 12px，分隔线收到行内容两侧、不贴边贯穿；所有输入框都由加号菜单添加附件，没有顶部回形针；创建任务底边的权限下拉逐档带说明；已有对话在输入框宽于 600px 时展示权限模式名，窄栏只留图标；已有对话和创建任务同一张卡片（默认主题 24px 圆角、淡边线与宽投影，浅色 1px 描边为 4% 黑色、聚焦加深到 6%；宽栏正文左缘 24px 与加号成一列、展开按钮悬停才出现；外观与工具栏由 composer-layout.css 统一定义），设计风格和设计系统在创建任务与已有对话里都是未选只留图标、选好显示缩略图或色板；工具栏左侧图标整颗保留，模型名宽栏完整显示，宽栏工具 36px/文字 14px/圆形发送 40px，600px 以下收为 32px/12px/36px，420px 以下收为 28px 控件和 32px 发送，420px 以下缩紧色板，已启动目标的底栏标记只显示图标并保留读屏名称；设置目标时正文开头的蓝色标识和退出按钮在窄栏仍保留，最窄去掉模型箭头，模型名最后才截断；编辑提示和待发送队列与正文同一左缘；类型标签和附件缩略图在顶部内容行，缩略图保持 36px 并另起一行，与正文左对齐。选中的画布容器条比文件芯片更扁，单行外框高 28px。调用方提供内容区圆角与换算到 fixed 包含块的展开边界，遮罩压暗背景，不依赖业务 feature。 目标背板不绘制外侧描边，保留底色与顶部圆角；耗时与 Token 用量在所有状态的摘要行内并列，使用与右侧按钮相同的 24px 高度及行高，避免数字视觉偏上；所有目标均可点击摘要或箭头展开收起，目标卡片保持单行，不展开全文、验收要求或停止说明，没有验收结果时不渲染空报告，有结果时详情只有一层折叠；停止或等待原因、下一步与验收详情共用一层折叠，默认收起，摘要行保留可用的文字恢复按钮，窄栏允许控件换行；
- `styles/design-task.css`：首页和设计会话共用的任务入口、分类和示例卡片样式；文字使用主题字重。设计案例不作为滚动锚点，插入时不把上面的内容顶上去。
- `ui/VideoPlaybackControls.tsx` 与 `ui/video-playback.css`：画布、对话与文件预览共用的播放、节流进度拖动、静音、全屏和控件自动隐藏；松手、键盘与失焦提交最终位置，播放拒绝通知外层。
- `ui/GeneratedVideoControls.tsx` 与 `ui/message-video.css`：对话与文件视频共用的播放菜单和展示样式，外框按同一视频比例同时约束 520px 宽和 420px 高，避免竖屏/方形画面缩小后留下宽外框；元数据加载后用真实比例同步纠正。保留下载、音量、倍速与画中画；来源读取和下载由调用方负责。
- `ui/prompt-keys.ts`：画布里图片、视频生成输入框和图片处理提示框共用的回车规则：Enter 提交所在表单，Shift+Enter 换行，Windows（含浏览器）上 Ctrl+Enter 也换行，和对话输入框一致；输入法候选中的回车不算。
- `ui/activity.css`：运行指示样式——进行中节点 running-node、活动行的九宫格 activity-glyph（4px 圆点、1px 间隔、整组 14px，3×3 外圈绕亮，正中心不参与）与文字扫光 activity-shine（色调可用变量换）。减少动效时只关闭文字扫光，九宫格仍逐点绕亮；Windows 关闭系统动画时仍保留运行反馈，不将整组圆点固定为灰色。等用户时由 message-metadata 完全停止。由 app/providers 全局引入。
- `session-ui-state.ts`：旧变更面板迁入文件并去重，丢弃不再匹配的网格尺寸；缓存文件范围、树显隐和宽度，输出统一的目录宽度约束。共用 workspaceChatSide/Width/Height 保存四边停靠和尺寸；SessionWorkspace 使用账号与会话组合键，旧 designChat 字段保留迁移读取；按会话保存本机布局，含设计对话栏四边停靠、宽度和高度；媒体模型等执行配置由 runtime 的会话投影提供，不再从布局缓存回显。
- `workspace-image-drag.ts`：工作区图片拖动到消息输入区的元数据约定。
- `workspace-path.ts`：跨平台工作区路径、file URI 和临时文件引用的显示与解析；复制完整路径时解码 URI、保留 UNC 主机，没有来源目录时不虚构根路径。
- `workspace-reference.ts`：聊天与工作区共用的打开回调，携带来源会话、设备引用、文件类型和代码位置；目录入口可携带显式完整产物列表以打开应用内工作区总览。

子模块：

- [ui/guidelines.md](ui/guidelines.md)：共享展示与交互组件；不读取业务实体。品牌展示归 entities/branding。

- [edit-menu/guidelines.md](edit-menu/guidelines.md)：桌面右键目标解析与原生编辑命令接线。

- [layout/guidelines.md](layout/guidelines.md)：共享页面标题行与容器样式边界。

- [markdown/guidelines.md](markdown/guidelines.md)：受控 Markdown、文件与图片访问、图表和节点适配器。

- [support/guidelines.md](support/guidelines.md)：设置更新页与反馈共用的微信群二维码、放大弹窗与咨询购买入口。

- [hotkeys/guidelines.md](hotkeys/guidelines.md)：全局快捷键目录、按键监听与组合键展示。

- [theme/guidelines.md](theme/guidelines.md)：系统明暗与界面主题。

- [prefs/guidelines.md](prefs/guidelines.md)：宿主偏好持久化与工作台间的界面同步。

- [i18n/guidelines.md](i18n/guidelines.md)：语言切换与界面文案。

errors 按图片能力原因码选择本地化提示，保留现有其他错误解包规则。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
