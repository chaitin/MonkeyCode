# mobile/

> L2 | 父级: [guidelines.md](../guidelines.md)

手机远程控制端；开发和出包命令见 [README.md](README.md)。不运行本机 runtime、设备执行服务或 Electron。

推送 tag 的三端构建行为、产物检查与人工阿里云 OSS 发布步骤见 [RELEASE.md](docs/RELEASE.md)；协议和安全约束见 [OTA.md](docs/OTA.md)，两份文档分别维护操作流程与实现契约。

Android／iOS 本机崩溃日志由原生 `MonkeyCrashLogs` 管理，反馈页只列出和分享 ZIP，最多保留 10 份；不自动上传、不吞掉原错误处理。平台覆盖、隐私边界与验收见 [CRASH-LOGS.md](docs/CRASH-LOGS.md)。

运行日志由原生 `MonkeyAppLogs`（Android / iOS / 鸿蒙三端）实时写入应用数据目录的 `app-logs/`，一次启动一个文件、最多保留 20 份；JS 侧统一走 `src/log/`（`logEvent` / `createEventLogger`），字段先经 `redact` 脱敏再落盘。反馈页「APP 运行数据」按时间倒序列出文件，点击打包成 ZIP 通过系统分享，不自动上传。事件、字段与红线见 [APP-LOGGING.md](docs/APP-LOGGING.md)；新增事件先改文档再改代码。鸿蒙侧崩溃订阅走 HiAppEvent 的 `APP_CRASH`（覆盖 NativeCrash / JsError），`external_log` 复制到 `crash-logs/` 留档后删除原文件，避免占满系统 5 MB 配额。

`BootstrapApp` 与 `App` 的窗口根 `SafeAreaProvider` 使用 `initialWindowMetrics` 初始化，首次布局通知未送达也能渲染启动页和主界面；后续变化仍由 provider 更新。独立 sheet 保持宿主自己的安全区坐标。

## 模块边界

- `src/api/`、`src/lib/contract.ts`：REST 请求、边界解码与归一；不要用类型断言代替运行时校验。
- `src/api/http.ts`：调用方提前取消时返回 AbortError，等待账号令牌期间取消的请求不会发出。
- `src/api/models.ts`、`tests/models-api.test.ts`：模型目录按原始行数翻页。首版草稿仅出现在作者清单，变更待审的已发布模型仍可选择。
- `src/api/resource-reviews.ts`：以当前登录账号读取本人草稿和分页审核记录。旧服务端缺少历史接口时提示版本不支持。 重提前核对审核单和正式版本，仅 PUT 改动的字段。
- `src/ui/settings/ResourceDrafts.tsx`：账号切换与回到前台时重读本人清单。保留设备目录尚未同步的正式条目，未发布条目可按审核单打开草稿编辑器。目录外条目分批展开。
- `src/ui/settings/ResourceDraftEditor.tsx`：回填作者详情中的草稿。允许修改该类资源的文本字段，保存后刷新审核状态。 直接显示详情中的审核意见。
- `src/ui/settings/ReviewFeedback.tsx`：目录、记录和编辑器共用状态、意见与可选中的审核单号。
- `src/screens/ResourceReviewsScreen.tsx`：六类资源共用的审核记录页，按申请展示结果、接收对象和撤回状态。 创建或修改记录可打开对应草稿。
- `tests/resource-reviews-screen.test.tsx`：验证六类申请的列表展示、逐对象撤回、旧服务端提示与账号切换后丢弃旧响应。 验证从驳回记录修改知识库简介。
- `src/api/settings.ts`：按当前账号令牌查询成员资源策略，旧接口回退提交回执。 读取目录校验必选项，提交单个设备默认开关。旧设备提示升级。
- `src/store/settings.ts`：模型和规则设置共用页面级策略查询，账号变更使旧响应失效。
- `src/api/environments.ts`：云电脑列表只读，按每页 100 项、上限 10 页拉取并以 `machine_id` 给设备打标；授权不含 `environment:read` 或返回 403/404 时本次登录跳过，读取失败保留上一次标记，任何失败都不影响设备目录与连接。
- `src/acp/`、`src/session/`：连接、票据使用、会话通知和写操作；执行状态属于远端 runtime。
- `src/store/`、`src/types.ts`：客户端状态和 UI 视图；线协议类型优先 `import type` 复用 `@monkeyai/protocol`，不维护重复结构体。
- `src/screens/`、`src/components/`、`src/ui/`：RN 界面和平台差异；不要直接依赖 Web DOM 或桌面宿主。
- `src/components/AppUpdateSheet.tsx`：新版本提醒弹层；由 App 协调关闭和跳转，不直接下载或安装。
- `src/components/TaskHomeContent.tsx`、`src/lib/task-home.ts`、`src/lib/task-home-copy.ts`、`src/lib/task-home-recommendations.ts`：新对话首页 Logo、主标题和说明保持左对齐，整体在顶栏与下方近期／推荐内容之间的剩余区域垂直居中，空间不足时保留自然高度并可滚动；顶栏使用系统语言对应的应用名，设备选择放在输入卡片上方。从会话返回时，「回到任务」胶囊居中放在输入区顶部、设备选择之前，最大宽度 70%，以左箭头和 `回到 "任务名"` 展示，仅任务名单行尾部省略，保留闭合引号；点击直接恢复原任务。主标题按手机本地时间分为早晨（5–11 点）、中午（11–14 点）、下午（14–18 点）、晚上（18–23 点）和深夜（23–次日 5 点），每个时段 20 条轻松口语文案，欢迎语复用 title 角色（标准 22/28），不固定添加时段问候前缀，每条主句绑定 10 条体现远程任务能力与日常关怀的小字候选（共 1000 条），主副文案成对选择；JS 运行时分别共享主句和小字的随机变体；同一时段主副文案在重渲染／重挂载后保持稳定，每分钟及回到前台时按当前时段更新；近期任务只取未归档且三小时内更新的任务，按更新时间从新到旧、最多五条，直接打开原会话并保留新建草稿；没有近期任务时展示本地配图推荐，推荐填入草稿后聚焦原生输入框并展开输入区，不自动创建或发送；推荐池内置 200 条（文档办公、出行生活、数据技术各六十余条，按封面分三类），每批从三类各抽一条并打乱顺序，启动批次在进程内固定；推荐文案必须自带全部参数（对象、预算、时长、偏好等），用户点开即可得到完整结果，不需要再补充信息；用平实的请求语气，不写「直接」「不用再问我」这类强调一次性的提示词。输入展开时空间足够则保留近期任务，仅隐藏推荐；按实际可用高度与品牌、标题、任务行的自然高度判断：剩余空间至少能容纳三行近期任务才显示，按可用行数最多取五项，否则整块隐藏并禁用触摸／无障碍访问；继续测量以在键盘、字号、宽度或任务数变化后恢复。品牌文案和近期／推荐内容使用 240ms 线性布局过渡，推荐进出同时淡入淡出；遵循减少动态效果。进行中近期任务复用 ActivityGlyph，隐藏时停止动画。离线提示与输入卡片共用 ComposerFrame 的左右留白，不再单独补齐。
- `src/i18n/`：界面文案的唯一入口，支持简体中文、繁体（台湾／香港）、英、日、韩、法、泰、俄九种语言。不引入 i18next 等库：Hermes 与 RNOH 的 Intl 只实现了一部分日期能力，复数规则与插值在 `src/i18n/index.ts` 手写，三端行为一致。文案存放在[移动端语言包](src/i18n/locales/guidelines.md)，命名空间按界面区域分（common／app／device／settings／settingsDetail／language／login／home／status／tools／time／resources／chat／link／errors）；新增键先写 `zh-CN.ts` 再补齐其余八份，`tests/i18n.test.ts` 会校验键完全对齐、插值占位一致、复数档位齐全，缺键时运行时回退简中并最终回退键名。`t()` 是稳定引用，语言变化靠 `useSyncExternalStore` 触发重渲染，所以 lib 层可以直接 `import { t }`（错误码表、工具行标题、相对时间都是这样用的）。语言本身是 `store/ui` 的普通偏好（键 `ui.locale`），首次启动跟随系统、之后跟随用户选择；设置页「语言」列出九种语言并即时生效。中文与日韩泰只有一档复数，英法俄用 `{ one, few, many, other }` 对象。首页问候语与推荐属于创意文案，不按句拆进 i18n，而是整池放在 `src/lib/home-copy/<kind>.<locale>.ts`，由 `src/lib/home-copy/index.ts` 按当前语言取池，池子不完整时整体回退简中，不混排两种语言。
- `src/store/chat-prefetch.ts`：登录恢复、重新登录与应用启动后对当前账号在线且可执行的每台设备只读预取全部会话最近 30 条，双设备限流、不阻塞首屏、不绑定前台会话、不执行 session/load 或 prompt。失败项在后续设备目录刷新时重试；成功项在本次生命周期内去重，换账号／退出丢弃在途结果并释放连接。
- `src/store/archive.ts`：缓存以服务器、账号、设备隔离，保留双向游标与完整手动分页；取消原 15 会话淘汰及截断 120 条导致的游标空洞。索引写入按作用域串行，后台预取使用 savedAt 乐观比较，不能覆盖开始请求后前台已更新的缓存；打开对话仍先读本地，再同步 runtime 增量。
- `src/store/task-reads.ts`：按服务器、账号和执行设备保存本地已读游标；首次使用建立基线，不把全部历史标成未读；未读要求至少一轮已结束（idle／interrupted／error），运行中与刚创建的会话即使 updatedAt 更新也不算新动态；比较基准取「本地游标」与「会话摘要里的 readAt」中更晚的那个，因此别的端看过最新一轮后本机也不再标未读，readAt 缺失或非法时退回纯本地口径；只有前台可见且已载入的对话推进游标并上报 runtime，后台与被二级页覆盖的对话不能消除未读。上报按 (scope, sessionId) 记修订号去重，换账号时清空。
- `android/`、`ios/`、`harmony/`：原生实现；鸿蒙自有 TurboModule、手动链接和 headerblur 副本不可被模板覆盖。
- `patches/react-native-screens@4.17.1.patch`：保留 Android 卸载过渡队列，并在 iOS `RNSScreenView.invalidate` 移除 sheet 滚动监听后清空引用，使重复清理安全；真机切换设备关闭面板时曾触发重复移除 `bounds` KVO 的 `NSRangeException`。升级依赖时核对原生清理语义，修改补丁后同步锁文件并重编原生包。
- `src/ui/settings/`、`src/ui/app-design.tsx`：共用 HeroUI Native 组件与页面主题作用域；覆盖对话、新建任务、抽屉、工作区和设置。原生依赖版本必须和 RNOH 0.84 移植包对齐，见 README。React Bits 风格效果使用原生 Reanimated，不引入 DOM。
- `src/ui/settings/SettingsPage.tsx`：贴底操作统一通过 `useSettingsFooterPadding` 计算系统导航安全区加一档 gap；欢迎页和账号页的扫码登录、配对页的取消按钮复用此计算，不在内层重复增加底部留白。
- `src/screens/IntroScreen.tsx`、`LoginScreen.tsx`：无本地账号直接复用首启欢迎页，包括品牌、三张引导卡、扫码入口和登录状态；本地账号读取完成前不提前展示扫码或账号列表。首次启动、无账号、有账号及已退出账号列表的扫码入口均长按 10 秒打开同一个服务器 sheet，关闭后留在原页面；不保留整页或内嵌服务器地址表单，也不再提供旧的 initialServerUrl 页面跳转参数。未登录选择账号与已登录账号管理共用“选择账号”标题、说明、分组与账号行样式，均无返回按钮；已登录时点当前账号返回原对话。
- `src/store/resource-cache.ts`、`resource-catalogs.ts`、`resource-details.ts`、`resource-recovery.ts`、`models.ts`：AI 资源目录及已读取的正文持久缓存，按服务器／账号隔离，设备配置与正文再按执行设备隔离；只缓存展示与默认配置，不写上游密钥或连接器凭据。启动、回到前台及执行设备重新在线时静默检查，一小时内成功更新过则跳过；有缓存时自动检查不闪 loading，也不弹失败提示。资源页右上角手动刷新，成功后 30 秒内再次手动刷新 toast「最近已更新过，请稍后再尝试手动更新」；失败不更新成功时间，保留旧数据并允许重试。初次加载与手动刷新使用 HeroUI Spinner，技能列表描述单行尾部省略；写操作后失效并刷新，迟到回包不能覆盖新快照。
- `src/components/DrawerControls.tsx`：侧栏底部用户昵称与邮箱采用紧凑间距，账号菜单中的行距独立保留。
- `src/screens/PairingScreen.tsx`：扫码成功后先展示目标团队与完整服务器地址，再展示电脑端输入配对码的说明；团队名从扫码目标服务器 `/api/auth/v1/branding` 的 `workspace_name` 获取，与配对加入并行，失败时只显示真实地址。布局采用确认后的原型，字号沿用改版前的语义角色：说明用 description、团队名用原卡片 title、地址用 caption 并加粗、配对码保留 pairingCode，均随应用显示比例缩放。独立卡片只放 4-4 配对码和 caption 小字有效期倒计时；取消、过期、离开或更换目标后忽略迟到的团队信息，保留 PKCE、轮询与登录完成流程。
- `src/components/ServerSheet.tsx`：添加服务器通过 `store/sheets` 的 server 请求进入与设备、模型及任务状态相同的原生 sheet，复用 SheetContent、关闭按钮、内容量高和安全区处理。仅保留服务器地址与继续登录，不展示补协议提示或底部取消；关闭请求后再发起现有品牌探针与授权流程。
- `src/components/SessionRow.tsx`：项目任务列表行及状态／时间呈现的共享实现；旧 SessionsScreen、账号 HeaderMenu、底部 Tab、Modal TaskDrawer 和未挂载的多选操作条已移除，侧栏类型直接归 TaskSidebar。权限入口只保留当前两档开关，不保留旧执行模式列表弹层。
- `src/screens/DirectoryScreen.tsx`：目录采用连续滚动列表，触底按服务端游标和 revision 续读并追加，不展示页码与翻页按钮；续读失败保留已载入条目并提供重试，目录发生变化时重新读取。目录快捷 pill 行最前为返回上一层，使用服务端 parent 路径并从第一页读取；根目录、未取得父目录及加载中均禁用，不能凭字符串猜测跨平台父路径。
- `src/ui/native-navigation.ts`：空白新建与任务对话共用一个主页面；切换任务仅更新参数，设置及其二级页、工作区保留原生 push/pop 和返回手势；独立账号管理通过 `returnTo` 区分登录根页，直接返回进入前的对话；设置展示当前用户资料，账号切换入口仍在侧栏。
- `src/screens/SettingsScreen.tsx`、`ResourceSettingsScreen.tsx`、`src/lib/settings-resources.ts`：设置首页用户信息和积分为独立 HeroUI 卡片，头像采用分组卡片圆角的一半，不标注「当前账号」；今日消耗及剩余／总额度以精确整数计算后四舍五入为两位小数。对话形象入口订阅用户与助手昵称，并在行尾显示「我的角色名 / AI 角色名」；隐藏任务通知入口。五类 AI 资源数量在行尾按「个人 N / 分享 N / 系统 N」展示，数量与列表共用归属分类和去重规则；专家、技能、规则、连接器按个人、分享、系统各聚合一张卡片，分享者信息保留在副标题。技能与可选规则的默认开关是行内尾随控件（`SettingsRow.trailing`），位于展开箭头左侧，不再单独占一行；行级点击区与开关各自承担无障碍语义，必选规则不显示开关；页头说明写明开关只作用于当前连接的执行设备。资源列表用 `useDeferredMount` 在首帧之后挂载，先进页面并显示 HeroUI Spinner，长列表不阻塞原生转场。创建或编辑资源后同步刷新已挂载的目录与计数。 修改已发布规则前重读作者详情，核对正式版本、审核单和草稿正文。
- `src/components/ConversationDrawer.tsx`、`TaskSidebar.tsx`：侧栏打底、对话浮层使用原生水平手势与 Reanimated 跟手，等比缩至 90% 高度；`drawer-motion.ts` 统一指数曲线与设备策略，仅 iPhone 通过 `ConversationBlur.tsx` 和本地 `MonkeyConversationBlur` 连续模糊至 10%，其他平台不透明度从 100% 降至 30%；Android 仅在抽屉活动期间缓存正文子层的硬件纹理，动画的圆角／阴影祖先不进入缓存，关闭后释放；抽屉活动期间暂停正文背景模糊，回位后恢复；输入区和二级页不接管；页面、草稿与侧栏列表保持挂载，开合不触发数据刷新；侧栏本体共享横向收回手势，搜索编辑区使用原生手势边界；`drawer-gesture.tsx` 将手势作用域共享到独立主页面，表格、代码块和输入区在 UI 线程声明触摸归属，父级在激活前拒绝这些手势，不能只依赖跨原生手势域的等待关系；设备 sheet 保持侧栏展开；切换任务先在消息区绘制 loading，布局确认后选择目标并收起，数据可以后台加载，但消息区必须等收起动画完成后才挂载渲染；现有任务之间切换保留标题栏和原生输入框，仅重建消息区，草稿、附件与异步回调按任务隔离；设置等二级导航等浮层回位完成后执行。鸿蒙独立 Surface 复用侧栏内容与 Modal 宿主，通过共享进度同步对话透明度，关闭或卸载时复原。
- HeroUI 组合遵循 [组件规范](docs/UI-COMPOSITION.md)：操作文字放 `Button.Label`，列表内容用 `ListGroup` 子组件，表单状态通过 `TextField` 上下文传递；不要把普通点击区包装成列表项。原生页面和 sheet 的 Portal 宿主保持隔离。
- `src/ui/motion.ts`：动效读取应用偏好与实时系统 Reduce Motion 的合并结果；系统状态不得持久化成应用设置。HeroUI 使用 Provider 动画接口，自定义动画使用同一 hook；`theme.elevation` 是自定义输入卡片的唯一阴影来源，HeroUI 浮层不叠加自定义阴影。
- `src/ui/app-design.tsx` 的 `AppInput` 在收起态显示单行尾部省略的草稿预览；原生编辑器保持挂载且完整值不变，预览点击聚焦同一编辑器，展开后恢复多行输入。不能直接截短草稿，也不能通过切换原生 multiline 来实现省略。
- `src/components/Composer.tsx` 的发送、排队发送和停止按钮共用 40×40pt 正圆几何，显式覆盖共用按钮 44pt 的最小高度；停止按钮使用语义红色背景、无边框，图标按背景选用对比前景色，展开与收起共用同一按钮，保留发送、排队和停止行为及热区。
- `src/ui/Icon.tsx`：通用操作图标统一使用 Lucide React Native，逐个导入公开 `icons/*` 模块，避免 Metro 打入整库；颜色读取当前主题、尺寸跟随应用显示比例，保持原有热区和无障碍标签。HeroUI 搜索、清空和列表箭头通过子组件插槽复用同一入口；设备与模型品牌图标独立保留，不再注册图标字体。
- `src/lib/model-brand.ts`：模型图标只匹配上游型号；Kimi 除 kimi／moonshot 外识别独立的 K2.x／K3.x（大小写不敏感），保留其他品牌规则顺序与首字母兜底。`scripts/generate-model-icons.mjs` 对 Kimi 的白色源字标单独生成浅色主题黑色 K 并保留蓝点，深色版保持白色剪影；`--brand kimi` 可单独重生成，不能将白色字标直接用于浅色背景。
- `src/ui/typography.ts`：所有界面文字按语义角色绑定字号、行高、字重和字距，分类见 [文字规范](docs/TYPOGRAPHY.md)；ESLint 禁止组件独立覆写文字刻度。随头像尺寸变化的首字母和模型图标占位首字为装饰例外。
- `src/components/CodeView.tsx` 和 `DiffView.tsx` 共用工作区预览排版。文件预览可调字号，差异视图沿用预览默认字号；正文和行号同步缩放。Markdown 文件默认渲染文档，工具条左侧的「预览／源码」胶囊切换同一份正文的两种形态，不重新取数、不额外请求；字号与换行只作用于源码，其他文本没有切换器。预览沿用对话正文的 Markdown 渲染与排版角色，不跟代码字号缩放。
- `src/lib/latex.ts`、`src/components/markdown/MathView.tsx`：公式用 mathjax-full 的 TeX 输入 + SVG 输出 + `liteAdaptor` 排版（Hermes 没有 DOM，浏览器适配器会直接崩），再用 `react-native-svg` 的 `SvgXml` 画出来，三端同一套实现。语法由 `parse.ts` 自己挂规则：`$$…$$`／`\[…\]` 是块级，`$…$`／`\(…\)` 是行内；开标记后、闭标记前不能是空白，`$5 和 $10` 这种货币写法不当公式，行内公式不跨行。MathJax 约 2.4 MB 源码，必须等第一次出现公式才 `require`，且放在 effect 里加载，不压首屏。输出要剥掉 `<mjx-container>` 外层（`SvgXml` 不认识的标签会把整棵子树丢掉），尺寸按 `viewBox`（单位 1/1000 em）乘字号自己算，因为 MathJax 给的 ex 单位 react-native-svg 解析不了。排版失败时 MathJax 不抛异常而是画一个带 `data-mjx-error` 的错误块，这里识别后返回 null，回退成 TeX 源码。行内公式作为有明确尺寸的原生文本附件参与断行；表头、单元格和列宽测量均使用同一排版。
- 对话的 `message*` 角色使用原字号的 95% 与原行高的 104%，正文 400、正文粗体与一级标题 700、其余标题 600，段落额外留白，列表项采用紧凑的 4pt 间距（随应用显示比例缩放）；侧栏 `sidebarTask*` 保持 90%。不修改输入、导航或应用整体显示比例；Markdown 表格的可见内容与隐藏测量层使用同一 `messageTable` 角色。
- `src/ui/theme.ts`、`palettes.ts`：文字角色随显示比例派生；紧凑布局减少内容留白，侧栏淡主题色与纯白/纯黑搜索底色使用独立 token。选中块相对卡片保留明确色差，深色通用次级／三级按钮使用更亮的卡片按下色作底，避免与卡片混在一起。
- `src/components/ScreenHeader.tsx`：任务列表入口的角标统一在图标右上角，两种状态互斥——有待确认时是闪烁的红色圆点（减少动态效果时保持常亮，周期 1.4s），只有未读时是静止的绿色圆点（`success`）；两者同时成立时红点优先。
- `src/components/DrawerTasks.tsx`、`DrawerTaskSearch.tsx`：「等你确认」由两个来源取并集：本地的实时集合（打开过这条会话）与 runtime 在摘要里给的 `pendingInteraction`（冷启动、从没打开过也能标）；当前打开的那一条不标。它与完成态共用同一块高亮底，区别只在行右一颗实心主色圆里的问号（问号用与行底色相同的颜色，看起来是挖空的）；有问号时不再追加 `· 未读`。项目区之下是普通任务，按本机时区分成今天／昨天／本周／上周／这个月／很久以前，空组不渲染、没有普通任务时整块不画；分组标题（含「项目」）加粗，与任务行拉开层级。搜索当前设备未归档任务的名称，点选下拉结果仅展开项目并滚动定位；设备入口复用现有设备 sheet，宽度随主机名收缩，箭头紧邻名称，长名称单行截断。设备入口和列表行共用 `DevicePlatformIcon`，按上报平台显示图标，鸿蒙使用华为花瓣标志；`device-groups.ts` 排除无执行能力设备，计数和空状态基于过滤结果；云电脑按 `src/api/environments.ts` 的 `machine_id` 打标，图标换成云、系统名写「云电脑」，在线时在「在线」组之前单独成组，离线仍按普通离线设备归组。
- `src/components/SheetContent.tsx`、`SheetControls.tsx`：设备与模型选择按自然内容高度展开，空间不足时列表滚动；iOS 原生 `fitToContents` 已包含底部安全区，不重复叠加安全区，但列表底部仍留一档 16pt，滚到底时最后一行不贴住圆角；计算可用高度时扣掉路由为拖拽条预留的 16pt。iOS 设备与模型列表的滚动视口延伸进底部安全区，安全区留白随内容滚动，不加整宽固定色带，也不增加弹层测量高度。标题不能加 `zIndex`：Fabric 会按 zIndex 调整原生子视图顺序，让 react-native-screens 沿第一个子视图找到 ScrollView 并把 frame 撑到整块 sheet，列表底部就永远滚不到；保持 header 在前，外加裁切宿主兜底。关闭按钮和选中标记共用同一实现。UIKit 的内容自适应 sheet 不能套主页面的 `flex: 1` 容器；Android／鸿蒙已定高的 `SheetPanel` 内层作用域则需撑满面板，以便测量并上报自然内容高度。路由只序列化种类，回调仍由 store 持有。Android 自绘面板在标题上方和内容底部各额外留一档 8pt（随显示比例缩放），避免贴边；iOS 原生 detent 保持系统留白。
- `src/components/ChatStatusBar.tsx`、`ChatStatusSheet.tsx`：对话标题独占导航行；工作位置与任务状态使用 26pt / 32pt 的紧凑行高（随显示比例），不画底部分隔线；共享几何同时用于顶栏背景和列表让位。下方工作位置左对齐、分支右对齐，有分支时各最多占 48%，无分支时项目／目录可占满整行，长名省略后可查看全文。位置详情的名称与工作目录小标题旁提供复制按钮，只复制真实完整值，未知值不提供复制。有明确 projectId 才显示项目及真实名称，手选目录和独立工作区分别标记；独立工作区且明确非 Git 时隐藏整行，并同步缩短背景、列表与跳转留白。清单、后台任务、上下文分别打开独立原生 sheet，不设共用 Tab，不在正文顶部固定长清单；HeroUI/Portal 手势作用域根据 `SheetHeightContext` 区分有界面板与 UIKit 自适应宿主，避免有界面板中 `flex: 0` 塌缩导致 sheet 空白。上下文读取实际 used/window，未知用量不伪造 0%；旧 runtime 通过 changes 只读判断 Git，新分支名称需执行端支持 workspace.branch。状态恢复与推送按会话隔离，迟到查询不覆盖新推送；后台返回同步完成前显示同步中。
- `src/components/TaskTitleMenu.tsx`：长按标题使用 iOS `UIEditMenuInteraction` 与 Android `ActionMode.TYPE_FLOATING` 文字编辑工具条，其他平台使用系统操作对话框；改名弹窗使用紧凑居中布局，标题自然换行和文字操作按钮；表单组合 HeroUI `Dialog`、`SettingsInput` 和 `SettingsButton.Label`，复用 runtime rename RPC，支持恢复自动标题，迟到结果按设备和任务校验；顶栏新建对话位于工作区左侧，侧栏不重复显示新建按钮。
- 流式 Markdown 表格仅在 EOL（含 CRLF/CR）提交完整行，EOF／停止／报错时提交剩余行；普通正文继续流式显示。历史表格保留 AST 引用，不因后续正文更新重新测量；流式前缀不写入定稿 Markdown 全局缓存。Markdown 表格保留横向滚动，关闭 iOS 回弹与 Android overscroll，不改变抽屉手势边界。列表标记使用主题色；表格面是半透明的 `markdownTableBg`，表头与条带是叠在其上的淡主色（行分界只靠 alpha 差，不画边框），铺自定义对话背景时能透出底图；引用有半透明底色和主题色标记。设置自定义对话背景后，用户消息气泡的底色改为同色 70% 透明（只降底色，文字与附件保持实心），没设背景时保持实心。工具行优先显示 runtime 的 `summary` / `description`，相邻同状态且同摘要的调用合并显示次数；没有摘要时，同显示文案且双方都没有可展开调用信息也合并为一行并标注次数，否则仅合并相同工具与参数；正文、不同状态和缺失详情阻断合并。展开仅展示由工具名、原始参数和状态确定的调用信息（命令预览、文件操作、编辑行数等），不读取模型 summary、description 或 title，不展示完整参数、代码或输出；有可读摘要时不重复显示工具名前缀，MCP 没有摘要时显示「调用了 browser_evaluate 工具」等去掉服务前缀的文案；已知内置工具使用按状态区分的中文 fallback（任务、计划、子任务、工具／技能发现与加载等），模型可读摘要优先，中文标签本身不提供展开信息。ExecuteCode 一律不展开，仅显示摘要或「执行了一些代码」等对应状态说明；其他工具没有格式化规则、有效参数或比行标题更多的信息时也不支持展开。比较时忽略重复工具名前缀与排版空白差异，合并行只展开有新增信息的调用；工具行只保留类别图标，不再显示独立的勾、叉或空心点；失败时类别图标、摘要及状态文字使用语义红色，无障碍标签仍说明调用状态。只有当前运行的工具显示按单次调用开始时间计算的已用时间；实时 `tool_summary` 只更新当前会话指定的已有工具调用。
- `src/components/ActivityGlyph.tsx` 原生复刻桌面九宫格运行指示：14pt 点阵、外圈顺时针错开 108ms、一圈 864ms，中心低透明度；减少动态效果或等待用户时静止，卸载取消动画。`ThinkingActivity.tsx` 仅在状态行每秒更新耗时，普通思考与正文生成统一「正在思考...」。ChatScreen 只在消息列表末尾为当前运行的 turn 渲染一处活动状态，随正文滚动；AssistantMessage 与输入区浮层不重复渲染，停止等待也在列表中显示。新轮次等待回显时不沿用旧响应的计时，结束立即移除，不依赖 streaming 残留标记。无新内容超过 20 秒显示等待模型及安静时长；工具运行、精简和待用户确认期间不判作卡住，结束这些阶段后重新起算。远端只计算消息 at − startedAt，之后累加本机观察时间，避免混用两端时钟；正文和历史列表不因计时而每秒重绘。
- `src/ui/message-motion.tsx`：聊天正文、工具收展和列表单元直接提交原生布局，Accordion 禁用高度／布局动画，避免原生锚定读取最终坐标时画面仍在插值；保留 VirtualizedList 的布局与焦点回调。`patches/react-native-reanimated@4.5.3.patch` 保留原生布局动画结束时最后一次待提交的进度，提交后再清理动画记录，避免停在中间坐标而导致消息重叠；升级依赖时须重新核对这条最终帧路径。
- `src/components/AssistantMessage.tsx`：全部非空正文按源位置留在消息主层；「执行过程」只折叠工具，不再按末段 text 推断最终回答。首个可展示 part 起固定 Accordion / Item 宿主，首个工具到来不换父容器；正文 key 使用源 part 下标，追加工具、正文、错误、正常或异常结束都不搬移已有正文。过程文字和箭头并入模型角色行右侧，同一响应仅保留一个入口；助手名行只显示头像与名称，不显示时间，时间只在操作行右侧出现一次；展开不限制高度、不使用整体嵌套滚动；连续 tool call 共用内层卡片，限六行工具高度。卡片为半透明圆角面（`processCardBg`，深色压黑、浅色提白，让自定义对话背景透出来），标题以层叠操作图标起始，左对齐「执行了 N 次操作」，内部原生滚动跟随最新调用；步骤间画淡虚线（2pt 短线、4pt 间隔、最后一步不画，不用 Android 会退化的 `borderStyle: dashed`），代码模式的内层调用按 `parentToolCallId` 归并、不重复出现在顶层：只有一个时直接提成一行（标题与详情取自该调用，不出现「批量执行」），两个以上才铺父行并把子项缩进一档，父行没有可读摘要时标题写「批量执行」，父调用不属于本块时子行照常显示并缩进一档；用户手动浏览后不因新调用恢复跟随，重新打开才恢复。正文始终按原顺序放在工具卡片之间，开合工具不隐藏正文。`src/ui/process-disclosure.tsx` 按任务保存两层状态，运行时默认展开外层与最新工具卡片；每次进入进行中或异常终止（interrupted／error）的对话时，若最新组已收起，恢复该卡片及外层过程一次；正在查看时发生取消／中断／报错也触发一次恢复，等待缓存／历史和会话状态就绪后生效。正常完成的任务不自动打开。自动恢复后再次手动收起保持有效，普通更新和历史分页不重置。新卡片出现三秒后只收起前一张卡片，不影响主层正文；手动操作优先，重复通知和历史分页不重置状态。历史过程手动打开后默认展示最后一张工具卡片，关闭外层时关闭内层。本轮还没执行完的最新过程与最新工具卡片展开后不给收起入口：触发器禁用、箭头隐藏、无障碍标为进行中，批量收起与可收起计数都跳过它们（收起态仍可点开看进度，轮次结束后自动恢复）。输入区上方的「收起执行过程」一次关闭所有可收起的过程和卡片，并回到正在查看的模型响应头部；多条展开时优先取视口内的响应，未测量时使用最后打开的响应。批量收起先暂停可见行锚定，等原生布局提交后按真实滚动范围发出一次原生滚动，再恢复锚定；不保留旧内容最小高度、不执行 JS 逐帧纠偏。手动滚动取消待执行的定位，减少动态效果时直接定位。轮次正常结束或后续输入接替时收起工具过程，异常终止保留／恢复最新过程及工具卡片；展开资格与实际运行分开，停止后的工具不继续计时，复制栏按已结束处理。取消 RPC 确认时立即记录结束时刻，不等 prompt RPC 返回。thought 始终隐藏，只过滤展示，不改原始消息；结束依据会话状态，不依赖 sending 或 streaming。错误记录和附件单独显示，不改变已有正文类型；历史压缩记录隐藏，仅明确进行中的压缩显示「正在精简对话...」，完成、恢复输出或轮次结束即移除。这里只做客户端展示投影，不改 runtime 协议和历史内容。
- 启用虚拟化时倒置列表从最新消息向上挂载，偏移 0 对应视觉底部。阅读历史时使用原生 `maintainVisibleContentPosition` 保持当前可见消息；贴底跟随和显式批量定位时关闭原生锚定，只有一处调整滚动位置。历史分页，不以消息数量增加判断需要贴底；新回复仅在用户仍贴底或主动发送时跟随，上翻或 iOS 状态栏回顶先取消待执行的贴底帧。滚到本地缓存边界只展示列表头部的「加载更多历史消息」按钮，点击才请求更早一页；与收起过程共用 TranscriptPill 的图标、圆角与阴影，加载时原位显示指示器并禁用重复点击，失败可重试；重叠历史页保留已加载消息及新通知的对象。只有真正会话首条用户消息不留轮次间隙，存在更早历史时首条已加载用户消息也预留间隙，前插后不再改变原有行高。分页及正文、工具收展均直接提交布局，零高度插入不依赖动画恢复事件。
- `src/lib/chat-transcript.ts`：仅在展示层合并同一轮边界两侧均为工具调用的相邻助手记录，隐藏的思考／压缩／空白记录不切断；每个任务独立维护展示投影；已经显示的分组边界在向前分页时保持不变，新补入的工具不能并入已有行或改变其 part 下标。末尾追加仍合并，末条提供运行／结束状态；未变化的合并行与整份展示列表复用引用。消息列表、工具折叠和滚动定位使用同一投影。助手没有非空正文时不显示复制按钮。
- `src/components/ReplyBanner.tsx`：完成通知显示「已完成 · 任务名」，移除独立查看按钮，点击主体进入任务；关闭图标为原尺寸的 1.5 倍。支持向上／左右跟手划动，达距离或速度阈值后沿该方向移出，短划回弹；拖动暂停自动关闭。新通知置前、最多显示三层，其余排队，前层可交互；每条独立计时六秒，新通知不重置旧计时，关闭后不修改未读游标。遵循减少动态效果，切设备或退后台释放通知与计时器。
- `src/components/UserMessage.tsx`：发送中／插队等待状态以静态 caption 文字放在消息时间左侧，共用右对齐的元信息行；不显示 spinner，也不单独增加等待状态行。
- 用户消息之间按轮次分隔：后续用户消息前增加 24pt（随应用显示比例缩放）留白，不在首条消息前增加空隙。turn 执行结束后才在其所有模型响应底部提供「复制原文」，运行中整轮隐藏操作栏；复制所有 Markdown text 原文，排除 thought 与工具输出。操作行右侧靠右显示「结束于 X · 用时 Y」：结束时刻取 runtime 的 `endedAt`，今天只给时分、昨天写「昨天」、再往前写「N 天前」，用时为 `endedAt − startedAt`；旧记录或未收到 `messageTimings` 时右侧留空，不拿消息 `at` 冒充结束时刻，也不用本机时钟补算。问题和审批卡片标题使用紧凑语义文字角色；回答或跳过后的回执三秒自动消失，计时不得清除新的待回答请求。工作区页签使用完整 HeroUI Tabs secondary 组合及其滑动下划线，不叠加选中背景块。
- `src/components/ConversationBackground.tsx`：对话与新对话共用自定义背景图及透明度；外观页自定义背景提供 HeroUI「背景浓度」滑块，10%–50%、1% 步长，默认沿用 16%；拖动实时更新预览、页面和滚动顶栏，数值保存在本机偏好，重启恢复；新对话输入区复用 HeaderBackdrop 与 ComposerBackdropFrame 的底部模糊、染色和渐隐，背景采样节点不包含输入区本身；几何只取物理屏幕（`Dimensions.screen`），不取页面布局、也不取 `Dimensions.window`：布局高度会被输入法压矮，且对话页与新对话页的父容器不同，按布局取几何会让同一张背景在开合键盘时缩放、在两页之间大小不一致；`window` 同样随输入法变化。只有旋转／折叠／分屏（`Dimensions` 的 change 事件）才重取，图层用显式宽高绘制、父层只裁切。滚动后的顶栏只重绘同位置背景图和底色，再渐隐到正文，不能采样或透出正文，也不能用纯底色盖掉背景图；任务切换 loading 层仅叠加指示器和文字，不绘制遮挡背景的底色。
- `src/ui/settings/SettingsPage.tsx`：设置内容及底部操作在原 gutter 外左右各增加 8pt（随显示比例缩放），分组标题、卡片和说明统一向内收；页头位置不变，扫码配对页保留原边距。
- `src/components/HeaderBackdrop.tsx`：渐隐使用 SVG 的主题色和 alpha stops，不依赖黑色 PNG 染色；顶栏以页面底色渐隐并独立叠加主题色，禁止正文采样污染渐变；对话渐隐紧接状态行底部，不额外增加实心留白；浮动输入区保留真实背景模糊，底部渐隐从输入卡片上方一行正文的高度开始；只反转渐隐蒙版，采样源只包含消息，不能把输入区本身采进来。
- `src/store/account-groups.ts`：用户切换菜单按团队名分组显示，仅同名的不同服务器附加 host；选择账号页面始终显示「团队名 (host[:port])」，未取得名称时回退 host。名称取公开 branding 的 workspace_name，复用共享短期缓存及更新订阅，读取失败不影响账号切换，不触发设备或任务刷新。
- `src/lib/account-notice.ts`：显式登录及账号切换完成后 toast「已登录 用户名 @团队名」／「已切换到 用户名 @团队名」；团队名复用 branding 缓存，不阻塞导航。账号变化或有更新的通知请求后，旧结果不得再提示；自动 token 续期不重复提示。
- `src/ui/input-focus.ts`：HeroUI 普通、多行、带图标输入与侧栏搜索统一取消聚焦 outline／边框颜色；各原生文本输入也关闭 Android 系统下划线。保留焦点、光标、编辑和错误说明。
- `src/store/attention.ts`：按设备保存实际交互请求的待回答标记；不可用运行状态推测审批，切换账号时清空。
- Android `NativePageContainer` 负责独立 Surface 的 IME 避让和动画同步；App 根只为侧栏搜索及 Legacy 页面保留键盘空间。`NativePageHost` 将弹层挂到窗口独立层；`SheetPanel` 以实际视口和顶部安全区限制自然内容高度。`openSheet` 统一清除输入焦点；输入卡片仅在 surface 层执行底边固定的尺寸动画，祖先不叠加布局动画；背景模糊使用 `ComposerBackdropFrame` 沿相同底边收缩，通过 Reanimated 在 UI 线程逐帧重排内部采样、染色和蒙版，避免父框缓动但子层已缩短而在底部漏出正文；键盘底边变化直接跟随。输入卡片的左右与底部留白同正文一致（`theme.space.lg`），收起与展开都对齐思考状态条左缘；系统导航区只补超出这一档的部分。
- 工作区附件下载与聊天上传的原生数据面复用账号请求的 TLS 信任结论，不新增第二份 CA 逻辑：iOS 由 `MonkeyTlsHandleServerTrustChallenge`（`ios/MonkeyTls/MonkeyTls.h`）供 `MonkeyFileTransfer` 的下载／上传 `URLSessionDelegate` 调用，未命中受信来源或产品 CA 不认时回退 `.performDefaultHandling`；Android `TlsTrust.applyTo(HttpsURLConnection, Context)` 只在初始 host 已登记时替换 `SSLSocketFactory` 并放宽该 host 的主机名校验，其他 host 保持系统默认；鸿蒙在 `MonkeyFileTransferTurboModule` 的下载与 PUT 请求上按 `pinnedTls.matches(url)` 设置 `remoteValidation = 'skip'`，与 `PinnedHttpClient` 同一约定。受信来源仍只由 `setTrustedServerOrigin` 登记，禁止全局关闭 ATS 或证书校验；失败保留原始报错。

## 构建约束

iOS 模拟器也保留正常本地签名；不要设置 `CODE_SIGNING_ALLOWED=NO`，否则缺少模拟器的应用标识 entitlement，系统密钥库返回 -34018，已有凭据无法读取且登录无法保存。模拟器使用 `CODE_SIGN_IDENTITY=-` 即可本地签名，不需要发行证书。

iOS `Info.plist` 以布尔值 `ITSAppUsesNonExemptEncryption = NO` 声明当前豁免加密用途；引入其他加密实现时重新核对。Release／Archive 最终产物必须保留此字段，不能只改源码或已上传构建的说明。

独立 pnpm 10 锁文件与补丁；根 workspace 不收录 mobile。不得复制凭据、依赖、缓存或旧包。
Android Gradle 需要顶层 codegen 与 hermes-compiler，显式开发依赖不可作为“传递依赖重复”删除。
`mobile/android/gradle.properties` 关闭 `org.gradle.java.installations.auto-download`：RN 0.84 的
`@react-native/gradle-plugin` 在 settings 里 apply 了 foojay-resolver-convention 0.5.0，它引用的
`JvmVendorSpec.IBM_SEMERU` 在 Gradle 9 已删除，真的去下载 toolchain 就抛 NoSuchFieldError
（升到 1.0.0 也没修，别指望换版本）。CI 用 JDK 17 满足 `jvmToolchain(17)`，不下载就不会走到那段代码；
本地装 17 同理。上游换掉这个固定版本后可以删掉这条限制。
`scripts/build.mjs` 同步原生版本并调用 `scripts/rn.mjs`；上游
`scripts/build-ohos-mobile.mjs` 是正式手机 HAP 入口，固定 prod + release。
必须通过 RN 自身依赖定位 hermes-compiler；CLI 返回 0 不代表 bundle 成功。
构建检查 HBC 魔数，最终 HAP 再验证内嵌 HBC；hvigor 的重复 Metro bundler 明确禁用。
JS 版本、上报版本、清单版本来自上游桌面版本，versionCode 使用上游日期推导，不另立编码。
统一升版由根 scripts/version.mjs 同时更新手机 package.json、鸿蒙、Android 和 iOS 所有配置，
release:prepare 自动提交全部版本文件；不得要求先构建鸿蒙再打 Android/iOS 才能取得新版本。

鸿蒙模块 `entry` 只声明 phone；桌面 `electron` 只声明 2in1，两者不交叠。桌面壳带 executableBinaryPaths，该能力只在 PC/2in1 生效，声明 tablet 会让平板安装报 9568449。
两端 minAPI 20 / targetAPI 26，统一 bundleName，英文 MonkeyAI、中文百智办公。
两端应用级 multiAppMode 也必须一致；保留桌面 multiInstance/maxCount=1 声明，仅在 2in1 生效。
官方 multiApp 先统一两端 pack.info，再签内层 HAP，原样替换回官方模板后签外层。
不得在 HAP 签名后再调用会重写 pack.info 的 multiApp，不得编辑已签 HAP 内容。

## 验证

手机独立运行 typecheck、Jest、ESLint；根打包测试验证版本、构建参数与合包约束。
真实 HAP 验收检查 module.json 的 buildMode/debug/API/version、内嵌 Hermes，
以及 `.app` 的两个 HAP 和 pack.info。没有签名与真机证据时，不宣称已完成安装或上架验收。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md

连接状态使用固定顶栏的状态条位置，不放在正文采样层或渐隐下面；保留故障归属与重试入口。改名输入自然换行、取消自动全选，弹窗居中。

模型表单协议使用 HeroUI Select 下拉（挂在当前页面 PortalHost），菜单使用独立底色、圆角边线与阴影，后方轻遮罩隔开底层卡片；接入配置仅保留全宽测试连接与测试结果。表单、预览、测试及保存共用接入地址解析。切换接入或执行设备后丢弃旧测试回包。不提供获取型号入口或固定注释。新建对话模型默认开启思考，预选共享的四档，默认强度为 medium。编辑期间切换思考开关保留已选档位；关闭时省略档位。容量预填上下文 200,000 Token，最大输出 32,000 Token。提交时若输出大于或等于上下文，在输出字段提示原因。模型能力使用 HeroUI Slider：上下文可选上述默认值和原有的 32/64/128/192/384K、1M。表单、列表及模型选择器共用展示格式。不足 1M 且非整二进制 K 时显示确切 Token 数。最大输出 4/8/16/32/64/128/256/384K，按 log2(Token) 分布并吸附预设；已有及远端回填的非预设值在用户调整前精确保留，不经 K 字符串取整。支持图片输入与滑块沿卡片内容边界对齐，不叠加控件水平内边距。 账号模型目录和聊天选择器展示服务端默认档。个人模型表单可直接读取和保存档位，依据写入回执提示待审核或档位未确认。 编辑其他字段时重读服务端推理开关，保留当前档位。

设置首页「诊断和反馈」包含当前账号全部设备对话缓存的总大小（与缓存详情同口径，写入／清理后自动更新）、「连接状态」右值 Runtime 状态、反馈问题；复制诊断保留、导出入口删除。反馈直接返回设置首页；支持中间页移除，产品官网放在关于与更新的「检查更新」行之后；加入交流群位于诊断和反馈组的反馈问题之后。首页和详情复用 useRuntimeConnectionStatus，详情字段名为「Runtime 连接状态」。反馈表单：类型（bug／feature／experience／other）下拉 + 问题描述 5000 字（带字数计数），不提供满意度评分；`platform` 固定传 `mobile`，**不能传系统名**（`harmony`／`ios` 会被服务端拒绝为「反馈分类或平台无效」），协议见 `src/api/feedback.ts`。
连接状态客户端行使用 DevicePlatformIcon 的系统 logo、系统名称／版本及原生设备名；iOS MonkeyDeviceInfo 本地 pod 通过 UIDevice 与 uname 只读获取，模拟器优先真实模拟器名，iOS 隐藏用户命名时回退实际硬件型号，不申请受限 entitlement。Client ID 只显示标识，点击复制，无箭头及首次启动说明。

设置产品官网行右侧显示 work.baizhi.cloud。「加入交流群」从公开 https://work.baizhi.cloud/wecom-community-qr.png 异步获取图片，经现有原生二维码模块的 decodeImage 静态解析（无相机界面或权限请求），只在点击入口时 Linking.openURL 打开解析出的 HTTP(S) 或企业微信／钉钉等应用链接。成功 URL 与时间按公共来源缓存本机 48 小时；有效期内不下载或解码，过期后仅在设置页打开时重新读取；获取、解析或链接校验失败则隐藏入口，不使用过期缓存。页面退出取消请求并忽略迟到结果。

设置首页只有一个「检查更新」行，不再有更新二级页：有候选时行尾显示「小红点 + 新版本 X」并直接弹更新提示，没有候选时先手动检查一次；侧栏设置图标右上角显示同一颗小红点。首页版本号不再以点击执行复制。

Android 元数据请求失败时由 `UpdateDiagnostics` 生成阶段、HTTP 状态与异常类型诊断码，并通过 `MonkeyAppUpdate` 日志输出有限代码位置；不记录异常消息、地址、ETag、头部或正文，不改变系统根证书 TLS 策略。定位 `bridge`/HTTP=200 错误时不能直接归因网络；诊断功能需重编原生包。

APP_RELEASE_URL 表示 HTTPS 公开目录，不带任何更新文件名；Babel 补末尾斜杠并拒绝 release.json/release-<platform>.json 文件地址。客户端只从此 base 读取自己平台的 release-android.json 或 release-ios.json，一份快照包含全部日志与安装元数据。APK 继续追加白名单路径，不使用不兼容的 RN 相对 URL 解析。测试覆盖 Node 和 RN 的真实实现。

自动更新提示同一版本每 12 小时最多一次，本机记录跨重启保留；通过 store/sheets 的 app-update 请求与 AppUpdateSheet 复用统一原生 sheet，不使用 Alert，也没有「稍后」。提示不接受点空白或下滑关闭（Android 自建宿主不接遮罩关闭，iOS `gestureEnabled: false`），只保留右上角关闭。变更区域独立限高、超出后内部滚动，不截断条目；Android 下载中「取消下载」在进度按钮左侧同一行（不占两行），主按钮先「下载新版本安装包」并实时显示进度，下载完成后变「安装新版本」再次点击才拉起安装器；iOS 按渠道显示「前往 App Store 更新」或「前往 TestFlight 更新」，鸿蒙显示「前往应用市场更新」，跳 JSON 提供的链接，成功后关闭。已有其他弹层或正在显示提示时不抢占、不消耗提示额度。

公开快照仅含 platform/updatedAt/latest/versions，无 recentVersions 或详情 platforms。发布器按 WebDAV 完整状态中的 platforms 筛选本平台发布，再数值降序取五版；不单列其他平台、未发布或撤回版本。latest 为最高版 {version,versionCode}，无记录则 latest=null、versions={}。客户端只读本平台快照，不请求 WebDAV 或独立版本 JSON，不以 publishedAt 推断状态。版本历史与平台状态由 WebDAV tag 目录、CI 候选和各 tag 的 .mobile-release-info/published.json 发布标记重建（标记只含 platforms 与 iOS 渠道链接，不含 changelog），文案始终取自 CI 候选且不支持人工编辑；OSS 仅 APK、三快照与私有锁，旧 versions/*.json 不再读写。此次后台迁移无需重打 APK，旧六版快照解析兼容保留。

各平台跳版 changelog 均由发布器合并：当前平台上次发布版之后至本次发布版的原始日志，按版本升序串接到本次详情；首次发布汇总此前归档。先按完整历史划定区间再截取五版，原归档不改，重复生成不叠加。未在本平台发布的版本只贡献条目，不单独出现在 versions；没有后续发布的日志暂不公开。客户端直接消费合并后的 items，无需重打 APK。

更新实现见 [OTA.md](docs/OTA.md)：构建时通过 Babel 内联 APP_RELEASE_URL，Babel/Metro/Android bundle 缓存包含 URL；Android/iOS/鸿蒙手机构建仅 tag 注入 APP_RELEASE_URL 和 APP_OTA_REQUIRED，PR/main 为空。鸿蒙内嵌并校验配置，只跳应用市场，不做应用内下载安装。`src/update/` 独立于账号管理检查和发布状态校验；更新只出现在提示 sheet 中，不再有更新页或历史日志列表。无手机变更允许空日志文件及 changelog.items=[]，仅影响文案，不影响按平台 latest/已安装版本判断更新。Android `MonkeyAppUpdate` 使用仅系统根 TLS、私有窄路径 FileProvider、APK 大小/SHA256/身份/ABI 校验和系统确认安装，不复用业务证书豁免或聊天上传模块。签名兼容校验当前由 `VERIFY_SIGNATURE_COMPATIBILITY=false` 临时关闭（部分 ROM 读不到归档包 signers），恢复前不承诺拦截不同证书覆盖安装。latest.android/ios 均提供 YYMMDDNN 整数 versionCode，鸿蒙详情需带 `harmonyos.downloadUrl`；iOS 通过 MonkeyDeviceInfo 读取实际 CFBundleVersion，缺失或无效时停止推荐，不从营销版本推测，此原生变更需重编安装包。iOS 只有 `latest` 指向的版本内嵌了 ios 下载信息时才提示：channel=testflight 跳 `testFlightUrl`，否则跳 `appStoreUrl`，旧快照缺 channel 按 app-store 处理。临时调试签名包不能作为正式 OTA 候选。

iOS 静态二维码使用 Core Image 软件解码，不依赖 Vision 的设备推理计划（模拟器会失败）；相机扫码仍沿用 Vision。原生无识别结果时桥接可能给 null 或 undefined，JS 均按无结果处理。问题反馈页直接放 HeroUI 文字输入，不再套分组卡片。

侧栏 SearchField 需要同时显式设置 paddingStart/paddingEnd 与 paddingLeft/paddingRight，并给搜索图标固定位置；Android 上 HeroUI 的逻辑 padding 会优先于物理左右 padding，只设置 left/right 会使 placeholder、光标和图标重叠。

聊天协议状态同步累积；`useChat` 只将正文／思考分片和工具增量的 UI 快照合并到下一帧，结束、错误、交互和整条替换立即发布并取消过时待发布帧，离开任务取消回调。助手单元仅比较本条消息引用的工具详情；全局用量或其他消息的工具变化不重绘历史正文。输入区列表留白一次提交实际高度，背景动画不再驱动列表逐帧重排。
