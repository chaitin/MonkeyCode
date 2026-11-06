# TODOS

手机端（`mobile/`）的需求 / 待办清单。每条需求按状态分组记录，编号 `Tn` 只增不复用。
"旧仓 todo" 指迁移前的 `monkeyai-app/TODOS.md`，其中的条目不代表本仓仍需处理。

**配图约定**：条目有截图 / 录屏时，在条目末尾追加 `（截图：\`<相对本文件的路径>\`）`，
多张用 `、` 分隔。路径写相对路径，方便在 GitHub / 编辑器里直接点开；
文件不存在或已被清理时保留路径不删，让后来人知道当初看的是什么。
不要贴 base64 或外链，图片随仓库走。

## 待办

### 问题（Bug / 功能缺陷）

- **T2｜鸿蒙端抽屉效果与其他端不一致**：安卓 / iOS 走 `ConversationDrawer`，鸿蒙在 `App.tsx:1459` 被显式排除（`open` 与 `enabled` 都带 `!== 'harmony'`），改用 `TaskDrawer`（`App.tsx:1539`）这套 Modal 兜底，两者动效不是同一套：
  ① **对话页不跟手**：`ConversationDrawer` 让对话浮层右移 `progress × panelWidth`、等比缩到 0.9、并按指数曲线淡到 30%（`ConversationDrawer.tsx:361-366`），侧栏垫在浮层下面；鸿蒙只滑出侧栏 + 一层 `rgba(0,0,0,0.34)` 黑遮罩（`TaskDrawer.tsx:168/191/214`），对话页交给 `externalProgress` 单独淡出（`App.tsx:1455` → `ConversationDrawer.tsx:364`），没有位移与缩放。
  ② **曲线不同**：鸿蒙 `Animated.timing` + `Easing.out(cubic)`，开 260ms / 关 210ms（`TaskDrawer.tsx:86-87`）；其他端 `withSpring(damping 30, stiffness 280, mass 1, overshootClamping)`（`ConversationDrawer.tsx:170-176`）。
  ③ **侧栏更宽**：鸿蒙 `Math.min(380, width - 44)`，其他端 `Math.min(380, width - 64)`（`TaskDrawer.tsx:58` vs `ConversationDrawer.tsx:117`）。
  ④ **圆角不同**：鸿蒙固定右侧 24（`TaskDrawer.tsx:219`）；其他端随进度长到 36、四角全圆（`ConversationDrawer.tsx:374`）。
  ⑤ **不能手势打开**：鸿蒙只有 PanResponder 负责左滑关闭（`TaskDrawer.tsx:130-150`），打开只能点按钮；其他端 `Gesture.Pan` + `activeOffsetX` 双向（`ConversationDrawer.tsx:299`）。
  根因是鸿蒙的对话页跑在独立 Surface 里（见 `docs/NATIVE-NAVIGATION.md` 第 27 条），JS 只能通过共享进度调透明度，拿不到另一个 Surface 的 `transform`。要对齐得先定方向：是在 ArkUI 侧做出同样的位移 / 缩放，还是接受「鸿蒙只淡出」并把这套差异写成规范。

- **T26｜鸿蒙端 sheet 上方多出一大块浅色空白，遮罩没盖住**：鸿蒙上打开「切换设备」这类底部弹层时，屏幕上方露出一大块浅灰白色区域（顶部还带左右圆角），真正的面板被压在下半部分，看起来像 sheet 上面粘了一块空白卡片；深色遮罩只出现在最上面一小条，弹层本该有的「背景变暗 + 面板贴底」完全不对。（截图：`docs/shots/2026-11-06-harmony-sheet-blank-top.jpg`）
  〔代码核对〕根因在鸿蒙的 ArkUI 宿主人造了一层不透明底：`mobile/harmony/entry/src/main/ets/navigation/NativeNavigation.ets:62-66` 里 sheet 分支是「`Stack`（遮罩 `#55000000`）→ `Column` 高 `92%`、`backgroundColor: param.background`、上沿圆角 18」，而 `param.background` 由 `HarmonyPageNavigator.tsx:35` 传的是 `theme.color.bg`（浅色主题下就是页面底色）。这层 `Column` 铺满 92% 屏高且不透明，把父级遮罩整个盖住了——用户看到的那块浅色就是它，顶部圆角也是它加的。
  真正的面板在 JS 侧 `NativePage.tsx` 的 `SheetPanel`（`:168-212`）：`sheetRoot` 是 `flex:1 + justifyContent:'flex-end'`（`:276`），上方放一块透明 `Pressable` 当点击关闭区（`:186-193`），面板高度按内容算、上限 `min(screenHeight*0.6, available)`（`:162-167`）。也就是说「暗遮罩 + 贴底面板」这套本该全部由 JS 侧完成，ArkTS 那层 `Column` 的底色与圆角是多余的，还抢在面板前面先画了一块不透明区域。
  改法：ArkTS 的 sheet `Column` 去掉 `backgroundColor` 与 `borderRadius`/`clip`（只保留尺寸与对齐），让 JS 的 `SheetPanel` 自己带底色和圆角；或者反过来把遮罩也交给 ArkTS 的 `Stack` 并且让 `Column` 透明。注意改完要复核 `SheetPanel` 的自然高度是否仍受 92% 约束，否则长列表会顶出屏幕。另有一个同源的小问题：`NativePage.tsx:142` 的 `topPadding = insets.top + 16` 与 ArkTS 的 92% 叠加，面板上边界实际由两者共同决定，调整时别只改一边。
- **T28｜所有设备都离线时的新建对话页展示有点奇怪**：当前账号下所有执行设备都离线时，新建对话页看起来和正常状态几乎一样——中间仍是一大块空白，下面照样列着「试试这些?」的推荐卡片和「换一批」，仿佛随时可以开始做事。真正的离线信息被压到最底部：设备行（LAPTOP-QB1E240M）下面一行灰字「设备已离线，当前仅能查看历史对话」，紧贴着输入框，很容易被当成普通提示划过去。整页缺少「现在不能新建任务」的视觉表达：既没有把推荐卡片收起或置灰，也没有把离线说明提到显眼位置，空白区域和可点的推荐内容都会让人误以为还能操作。（截图：`docs/shots/2026-11-06-all-devices-offline.webp`）
- **T29｜任务进行中切后台再回来，UI 先变成「已中断」过一会才恢复**：任务还在跑的时候把 App 切到后台，回到前台后标题下的状态先显示成已中断（「已中断 · X 前」），等一会儿才自己变回「进行中」。用户会以为任务被打断了。

### 优化（体验 / 功能增强）

- **T3｜状态条要能展示上下文占用、后台任务与任务清单**：现在标题下那一行（`ChatHeader` 的 `subtitle`）只有两种内容——会话状态文案（「进行中，本轮已耗时 X」「已完成于 X」，见 `ChatScreen.tsx:255` 的 `statusSubtitle`）或连接故障条（`ChatScreen.tsx:348-370`，两者互斥）。要做成一条真正的状态条，三类信息各自缺一段数据或一个容器：
  ① **上下文占用**：`usage_update` 只带了 `inputTokens / outputTokens / totalTokens / contextWindow`（`store/chat.ts:381-391`、`types.ts:174`），**没有「已占用」这个绝对值**。上游传的是 `context_used` / `context_window`（见 `packages/contract/src/fake-engine.ts:344`），桌面端从两处拿：`_monkeyai/session/model/set` 响应里的 `r.context.used`（`apps/web/src/features/sessions/store.ts:726-750`）与 `_monkeyai/session/state` 通知。手机端需要在 `session/normalize.ts` 补 `contextUsed`，再走 `service.activity()` 那条只读路径补一次初值（同 `App.tsx` 里 refreshSessionActivity 的做法），否则冷启动只能等到第一条 usage 才显示。
  ② **后台任务列表**：协议这边齐全——`SessionTask`（`packages/protocol/src/sessions.ts:258`，含 type/status/subject/command/background/startedAt 等）、`_monkeyai/session/task` 的 get / cancel（`methods.ts:348`）、`SESSION_STATE_DETAIL_FIELDS` 里也列了 `tasks`（`sessions.ts:470`）。**手机端一个都没接**：`grep session/task mobile/src` 零命中，`_monkeyai/session/state` 通知在 `store/chat.ts:1563` 只取了模型与版本，`tasks` 字段被丢掉。桌面端的对应 UI 是 `apps/web/src/features/sessions/BackgroundActivity.tsx`（「还有 N 个后台任务在跑」+ 点击展开页头列表）。
  ③ **任务清单（todo）**：`PlanCard` 组件、`store/chat.ts` 的 `plan` 状态与 ACP `plan` 解析都在，但 `ChatScreen.tsx:171` 的 `SHOW_PLAN_CARD = false` 把它关了——提交 `b1244e8b` 的理由是「plan 动辄十几条，卡片钉在列表上方会把对话挤到第二屏」，并写明「展示方式另做设计（候选：收进过程折叠区、或只在运行中出现）」。状态条正是那个候选容器，做 T3 时一并决定 `PlanCard` 的去留，别再留一个永远关着的开关。
  设计上还有两个前置问题要定：三块信息同时出现时状态条只占一行还是可横向滑动 / 折叠；上下文占用用什么形式（`12 / 200K` 还是一根细进度条）——`formatContextWindow`（`lib/model-text.ts`）已有 `1M` 这类写法可复用。`hasTopPanels`（`ChatScreen.tsx:1232`）决定列表顶部让位，状态条若从页头移进内容流，要一起改，否则顶部会空一块。

- **T4｜对话页标题在视觉上偏上**：固定标题模式（`ScreenNav` 传 `title` + `subtitle`）下，标题与副标题整块在导航行里居中，但这一块有两行，居中后**标题本身**被推到了行中线以上。实测截图（3x，1080×628）：标题墨迹 118–153px、副标题 178–205px、左侧列表图标 145–176px、右侧图标 141–179px。整块中心 161.5px 与图标中心 160px 基本对齐，**但标题自己的中心在 135.5px，比图标中心高约 26px（≈9dp）**——这就是「标题看着偏上」的来源。
  根因在 `ScreenHeader.tsx`：`navInner` 是 `height: theme.navHeight`（52）+ `alignItems: 'center'`，而 `navHeading` 里是标题行 `navigation`（17/24）+ `navSubtitle`（`marginTop: 2`）+ `caption`（12/18），整块 44，居中后在 52 的行里只留 4 上下余量 —— 标题行框中心落在「行顶 + 16」，比行中线（+26）高 10dp。
  改的时候要连带决定：把标题行框对齐到行中线，整块会往下压 10dp，`navSubtitle` 底部就超出 52dp 导航行约 3–6dp，需要同步放开 `navInner` 高度 / `HeaderBackdrop` 的 `navHeight`，否则副标题落到渐隐区里、且导航底色盖不到它；另一种做法是保留整块居中、只把副标题的 `marginTop` 收掉，但那样两行更挤，得同时看 `caption` 的行高。只有 `ChatScreen` 传了 `subtitle`（其余 `ScreenNav` 调用方都是单行标题，不受影响），所以改这里对其它页无回归风险。（截图：`docs/shots/2026-11-06-chat-header-title-high.png`）

- **T5｜待发送队列的交互不好**：现在的 `QueuedBar`（`src/components/QueuedBar.tsx`）只是一行「排队中 · N 条」加若干只读行，每行一个序号 + 单行截断正文 + 一个小叉，能做的是**只有撤销**。协议侧远不止这些：`_monkeyai/session/queue` 支持 `get / add / update / move / remove / resume / sendNow / beginEdit / endEdit`（`packages/protocol/src/methods.ts:265`），桌面端 `apps/web/src/features/sessions/PendingMessages.tsx` 已经用上了几乎所有动作。手机端只实现了 add（`writer.ts:134`）与 remove（`writer.ts:165`）。具体差在：
  ① **没有「立即发送」**：本轮进行中用户排了一条又想马上插进去，手机只能等这轮结束，或者撤销后重发。桌面端是 `sendNow`，运行中语义是插入本轮（steer），空闲时才是开新一轮。
  ② **不能调整顺序**：`move` + `beforeId` 没接，队列只能按插入顺序发；用户排错顺序时唯一的办法是全部撤销重排。
  ③ **不能编辑**：`beginEdit / update / endEdit` 没接。错别字只能撤销重打，而撤销会把附件一起丢掉（`removeQueued` 只按 id 删占位）。
  ④ **队列不是服务端镜像**：手机从不调 `get`，`queued` 只是 `scratchOf(sessionId)` 的内存数组（`store/chat.ts:96-100`、`:1892`）。杀掉进程 / 切设备重进后列表空着，但服务端队列照样会在轮次结束后发出——用户看到的是「我明明没排队，怎么自己发了一条」。切到别的会话再回来同理。
  ⑤ **撤销失败时界面先斩后奏**：`removeQueued`（`store/chat.ts:1960-1980`）先从本地列表删掉再打请求，服务端回 `invalid_queue_item`（已经开跑）时只在 `state.error` 挂一条错误，那条消息之后出现在正文里。方向是对的（本地不能装作还在排队），但用户在下一条消息出现前看不到任何「这条已经发出去了」的提示，只看到一条毫不相关的报错。
  ⑥ **视觉与入口**：`QueuedBar` 每行高度固定、正文 `numberOfLines={1}`，长消息只能看到开头；没有折叠，排三五条就把输入卡顶得很高；交叉 18×18 的撤销热区偏小（`QueuedBar.tsx:96-101`）。另外运行中按钮是「发送键原地变成排队键」（`Composer.tsx:196-220`），同一个位置两种语义，按错一次就是「本以为要立即发，结果排到了队尾」。
  要改的话，桌面端那份 `PendingMessages` 可以直接当参照（折叠、拖拽/键盘排序、编辑、删除、立即发送、paused/resume、`submittingId`/`dispatchingId`/`unconfirmed` 三种在途态），但要先把 ④ 补上——不做 `get` 同步，其余交互都建立在会过期的本地数组上。可拆成「先补同步与立即发送 / 撤销反馈」「再补排序与编辑」两步做。
- **T6｜输出内容与输入区伸缩时对话列表会跳**：现象是流式输出时列表上下抖，输入区展开 / 收起时整段消息跟着弹一下。根因是**四条独立的定位逻辑同时在改同一个 ScrollView**，谁都不知道别人刚改过：
  〔代码核对〕上面四条都已按代码确认存在（行号取自当前 HEAD）；其中 ② 与 ④ 的**相对贡献**未实测，需要真机逐帧录屏或打点日志区分。另有一个容易被忽略的点：`scrollToOffset` 的落点是按 `contentHeight - viewportHeight` 算的（`ChatScreen.tsx:809-814`），而 `contentHeight` 来自 `onContentSizeChange`、`viewportHeight` 来自 `onLayout`，两者都不是同帧更新的——footer 动画期间这两个值会各自滞后不同的帧数。
  ① **三个触发器各自要求贴底**：`messages` 变化（`ChatScreen.tsx:848-868`）、最后一条正文长度变化（:876-888）、`onContentSizeChange` 里内容变高（:1446-1452）。三者都调 `scrollToBottom`，而它自己也只在 rAF 里合并一次（:803-819），所以同一帧内多个来源只会合并成一次、但跨帧的连续变化会各滚一次。
  ② **原生锚定与 JS 贴底两套机制并存**：`maintainVisibleContentPosition={{ minIndexForVisible: 0 }}`（:1377）常开，作用是钉住首个可见 cell（用户上翻时需要）；而贴底完全交给那三个 `scrollToOffset`。两者都在改同一个 offset，谁先谁后取决于原生测量与 rAF 的时序，这是抖动最可能的来源之一——**待真机逐帧录屏确认**，不要按「一定是这条」去改。
  ③ **布局动画让几何滞后一帧**：每个消息 cell 都套了 `MessageFlow`，非减少动效时挂 `LinearTransition.duration(240)`（`src/ui/message-motion.tsx:9-11`）。流式追加文字时 cell 的目标高度在变、实际高度按 240ms 缓动追，`onContentSizeChange` 报的是动画中的高度，于是刚滚到底、下一帧高度又变大、再滚一次——这正是「一直在跳」而不是「跳一下」的原因。
  ④ **输入区高度走的是 240ms 的 JS 动画**：`composerHeight` 由 overlay 的 `onLayout` 量出来（:1493-1497），`useComposerClearance` 再用 `Animated.timing(240ms, useNativeDriver: false)` 追这个目标（`src/ui/app-design.tsx:92-114`），而 `ListFooterComponent` 的高度就是 `Animated.add(clearance, gap)`（:1437-1444）。于是输入区展开 / 收起时，footer 在 240ms 里逐帧变高变矮 → `onContentSizeChange` 逐帧触发 → 逐帧 `scrollToBottom`，同时 `maintainVisibleContentPosition` 也在按内容变化调偏移。这是「输入区伸缩时跳」的直接来源。
  另外列表 `onLayout` 只在视口**变矮**时才补一次贴底（:1430-1434），变高（键盘收起）完全交给原生 clamp —— 与 footer 同时在变高时，clamp 与 rAF 的顺序不确定，也是抖动来源之一。
  改的方向（需要先定策略，别只调参数）：贴底只保留**一个**权威来源（例如统一走 `contentSizeChange`，其余两处删掉）；流式期间给 cell 关掉 `layout` 动画或改用无动画的直接布局，只在工具卡展开这类离散变化上保留；`maintainVisibleContentPosition` 在「正在贴底」时置 `undefined`、用户上翻后再启用；footer 高度改为同步跟随（`useNativeDriver` 不适用于改变布局，至少让 ScrollView 在动画期间用一个固定占位高度，动画结束后再对齐）。
- **T11｜未跟踪文件（untracked）无法查看变更内容**：工作区的变更列表里，git 未跟踪的新文件点开后看不到内容 / 差异，无法预览这个文件改了什么。
  〔代码核对〕这是运行时的实现结果，不是手机端渲染 bug：`_monkeyai/workspace/diff` 对未跟踪文件返回空 diff（`apps/runtime/internal/workspace/workspace.go:552` 走 `git diff HEAD -- <path>`，未入索引的新文件没有输出），并置 `untracked = diff 为空 && operation === 'created'`（`:585`）。手机端 `DiffView.tsx:21/51` 拿到 `untracked` 只显示「新文件，尚未纳入 Git 跟踪」。要显示内容得改运行时：未跟踪文件走 `git diff --no-index /dev/null <path>`（或直接读文件拼成全新增的 diff），手机端不用改。
- **T12｜支持语音输入**：输入框需要支持用语音说话转成文字，代替键盘输入。
  〔代码核对〕三端都还没有任何语音能力：`grep voice|speech|microphone` 在 `mobile/src` 零命中；Android manifest 只有 `CAMERA` / `INTERNET`，没有 `RECORD_AUDIO`；iOS `Info.plist` 只有 `NSCameraUsageDescription`，没有 `NSMicrophoneUsageDescription` / `NSSpeechRecognitionUsageDescription`；鸿蒙 `module.json5` 的 `requestPermissions` 只有 `INTERNET` / `VIBRATE` / `CAMERA`。所以这条不是接个库的事，需要「三端权限声明 + 三端原生识别（或接服务端 ASR）+ 输入框上的录音入口与态」。另一条零改动路径是依赖系统输入法自带的语音键，但那不在应用内，不算本条的入口。
- **T14｜重构项目管理，重新组织设置项与登录相关页面**：三件事一起重做——
  ① **项目管理**：现有项目管理功能需要重新设计并重构。
  ② **设置项**：设置页里的条目需要重新组织。
  ③ **登录相关页面**：用户登录、首启引导、账号管理等与登录有关的页面需要重新设计。
  具体目标形态尚未确定，等设计稿或进一步说明后再补细。
  〔代码核对〕现状盘点，供定方案时参照：
    · 项目相关有三个屏——`ProjectsScreen`（列表 Tab）、`ProjectsManageScreen`（管理）、`ProjectScreen`（项目详情 / 任务），加上 `DirectoryScreen`（选目录）与 `NewTaskScreen` 的 `from: 'projects'` 分支；路由映射在 `App.tsx:167-210` 的 `backRoute`。
    · 设置页只有两组：「偏好」= 外观与主题 / 模型配置 / 角色配置；「关于」= 版本与更新 / 语言；外加一个「退出登录」按钮（`SettingsScreen.tsx:215-268`）。账号管理、切换账号、项目管理都不在设置里，分别走侧栏菜单和项目 Tab。
    · 登录相关屏：`IntroScreen`（首启 + 手动填地址）、`LoginScreen`（扫码 / 账号列表 / 添加服务器弹窗 / 浏览器等待）、`WebAuthSheet`（内嵌授权）、`PairingScreen`（配对码确认），再加 `NoDeviceScreen`（登录后无设备的引导）。地址校验走 `api/branding.ts` 的探针，请求 `/api/auth/v1/branding` 拿 `workspace_name`。

- **T16｜支持消息通知**：需要在任务有进展时收到系统通知（如任务完成、等待确认等），不必一直盯着 App。
  〔代码核对〕三端都没有任何通知能力：Android manifest 只有 `CAMERA` / `INTERNET`（没有 `POST_NOTIFICATIONS`），鸿蒙 `module.json5` 只有 `INTERNET` / `VIBRATE` / `CAMERA`，`package.json` 里也没有 `notifee` / `expo-notifications` 之类的库。App 内现有的「提醒」只有 `store/attention.ts` 的待回答标记（侧栏角标）与 `useTaskAttention`。另外手机端只在 App 前台时才连着 ACP，**应用被杀掉后没有任何东西能在本地发通知**，所以至少要先定：是做「前台/后台存活期间」的本地通知，还是接真正的系统级推送（那需要服务端配合发送 + 三端推送通道注册）。
- **T21｜支持专家与技能相关的交互**：手机端目前没有专家（Expert）与技能（Skill）的选择 / 使用交互，需要在对话里能选用专家与技能。具体范围（哪些入口、选完之后怎么体现在新建任务与发送、是否要能查看技能内容）待补充。
- **T23｜工作区是 git 仓库时，状态条显示 cwd 的分支名**：如果当前工作目录是 git 仓库，希望状态条里显示它当前所在的分支名称；不是 git 仓库时不显示。与 T3 的状态条是同一处容器，落地时一并考虑。

## 已完成

### 问题类

- **T9｜图片附件无法加载**：对话里发出的图片附件不显示图片，消息气泡里只留一个文件名缩略（截断成「screenshot_202611...」）加一个「无法加载」的提示，看不到图。（截图：`docs/shots/2026-11-06-attachment-failed-to-load.jpg`）
  〔代码核对〕`AttachmentView.tsx:190` 只在「文件名像图片 + 有 url + 没判失败」时才渲染 `<Image>`；`onError` 时若还有 `fileRef` 且调用方给了 `resolveLink`，会换一次有时效的链接重试（`:181-188`），第二次仍失败才置 `failed`，落到文件名行 + 「无法加载」（`:228-233`）。也就是说截图里那句提示代表「本地 uri 读不到 **且** 换链接也没成功」——可能是没拿到 `fileRef`、`resolveLink` 抛错/返回 null，或链接过期。链接 5 分钟有效且不缓存，每次展示现签（`store/chat.ts` 的 `resolveFileLink`）。定位时先看日志里是哪一类，再决定是补重试还是补降级。
  〔已完成〕`AttachmentView` 的重试策略改成两级：本地 uri 读不到先按 fileRef 换链接；换来的链接再失败（5 分钟过期最典型）最多自动重签 `MAX_LINK_RETRIES = 2` 次；仍失败才降级成文件行，并把提示做成可点的「无法加载 · 重试」重置计数。原先只重试一次就判死，长会话里必现。

- **T10｜输入框的附件卡片圆角与输入框不一致**：输入框内的附件卡片圆角与输入框本身对不上，两者视觉上不是同一套圆角。
  〔代码核对〕输入卡片的圆角是动态的：展开 32、收起 24（`ui/app-design.tsx:49-50`，随 `progress` 插值）；附件卡片固定用 `theme.radius.md`（`components/AttachmentBar.tsx:120`），`ui/theme.ts:49-58` 里 `md = 10`。两者差 22 / 14，视觉上确实不是一套。要统一得先定「跟随卡片当前圆角」还是「给附件另设一档」，前者需要把 radius 通过 context 传下去。
  〔已完成〕`ui/app-design.tsx` 新增 `ComposerRadiusContext` + `useComposerRadius()`，把输入卡那个 24↔32 的动画 SharedValue 传下去；`AttachmentBar` 的卡片改用它（不在输入卡里时退回 `theme.radius.md`）。以后调输入卡圆角不会再落下附件。

- **T15｜鸿蒙端长按标题弹出的是对话框而不是 toolbar**：对话页长按标题时，鸿蒙端弹出的是一个对话框，而 iOS / 安卓端弹的是原生文字编辑 toolbar；三端表现不一致。
  〔代码核对〕根因明确：`NativeTitleContextMenu.tsx:22` 的 `NativeMenu` 只在 `Platform.OS === 'ios' || 'android'` 且 `hasViewManagerConfig('MonkeyTitleContextMenu')` 时才注册，其余平台落到 `:79` 的 `Alert.alert('对话标题', …)`——鸿蒙走的就是后者。所以这条要么给鸿蒙补一个原生模块 `MonkeyTitleContextMenu`（ArkTS 侧做 `bindMenu` / `TextPickerDialog` 之类），要么在 JS 侧用鸿蒙可用的浮层组件做一套仿 toolbar 的菜单；`Alert.alert` 那条兜底可以保留给未来的其它平台。
  〔已完成〕`NativeTitleContextMenu` 的兜底从 `Alert.alert` 换成 JS 浮动 toolbar：深色小圆角条 + 「复制 / 修改标题」两个动作，遮罩与 toolbar 同级（避免遮罩吞掉按钮触摸）。鸿蒙与「原生模块不可用」的平台都走这条；iOS / 安卓有原生模块时行为不变。选 ArkTS `bindMenu` 的方案需要新增一个原生模块，JS 侧浮层已能对齐观感，先按这条落地。

### 优化类

- **T1｜侧栏项目的展开 / 折叠状态要记住**：截图里 `monkeyai-mobile-integration` 展开、`monkeyai-app` 等收起，再打开侧栏就全回到展开——折叠状态只活在一次挂载里。现状是 `DrawerTasks.tsx:76` 的 `useState<Record<string, boolean>>({})`：`open = !collapsed[project.id]`（:301）默认全开，抽屉每重新挂载一次就复位。任务列表页的分组折叠已经是持久化的（`store/ui.ts` 的 `sessionGroupsCollapsed` + `UI_KEYS.sessionGroups`，`SessionsScreen.tsx:541`），侧栏照同一套做即可；差别是键要按项目而不是分组种类，且项目属于设备（`machineId`）、设备又属于账号，光用 `project.id` 会在换账号 / 换设备后串值，参考 `ui.activeMachineAccount` 那条注释里记的同类坑。
  另外「项目」「普通任务」这两个分节标题目前只是静态文字（`DrawerTasks.tsx:343`），要不要也能整体收起待定——截图里它们没有箭头，暂时按「只有项目文件夹可折叠」记录。（截图：`docs/shots/2026-11-06-drawer-projects.jpg`）
  〔已完成〕`DrawerTasks` 改用 `store/ui` 的 `drawerProjectsCollapsed`：外层键是 `archiveScopeFor(machineId)`（服务器 + 账号 + 设备），内层是项目 id，落盘到 `ui.drawerProjects`；`loadUI` 的 `getMany` 同步补了这个键（漏了它会「写了读不回」，已由 `tests/t1-t7-t17-t8.test.ts` 抓到）。分节标题仍按原案保持静态。

- **T7｜安卓端 sidebar 展开 / 收起动画要快一点**：目前安卓端侧栏展开与收起偏慢，希望整体节奏更快一些。
  〔代码核对〕三端共用同一套：`ConversationDrawer` 的 `progress` 用 `withSpring(damping 30, stiffness 280, mass 1, overshootClamping)`（`ConversationDrawer.tsx:170-176`），`drawer-motion.ts` 里没有按平台分支，安卓并没有单独更慢的参数。要更快就调这三项（提高 `stiffness`、降低 `mass`）或给安卓单列一组参数。
  〔已完成〕`ui/drawer-motion.ts` 新增 `drawerSpringConfig(os)`：安卓 `damping 34 / stiffness 460 / mass 0.85`，其它平台沿用原参数；`ConversationDrawer` 改用它。仍是弹簧 + `overshootClamping`，拖到一半松手的收尾手感不变。

- **T8｜对话消息的时间要带上日期**：现在消息旁边只显示时分，跨天之后看不出是哪天的消息；希望时间后面（或前面）把日期也显示出来。
  〔代码核对〕时间只有助手消息有：`AssistantMessage.tsx:475` 的 `formatClock`（`:491-497`）只拼 `HH:mm`；用户消息 `UserMessage.tsx` 整个没有时间行，`message.at` 在用户侧完全没渲染。`lib/time.ts` 的 `relativeTime` / `relativeFromMs` 只服务任务列表、账号列表和标题副标题，与消息行无关。所以这条要动两处：`formatClock` 加日期，以及用户消息补一个时间行。
  〔已完成〕`lib/time.ts` 新增 `messageClock(at, now)`：今天只给 `HH:mm`，昨天写「昨天 HH:mm」，更早写「M月D日 HH:mm」，跨年补年份；按自然日而不是 24 小时差算。助手名行改用它，`UserMessage` 补了时间行（`user-message-time`）。

- **T13｜安卓 / 鸿蒙端在对话中按返回键跳到新对话，并显示「回到 xxx 任务」的 pill**：在对话里按返回键，先回到新建对话页（而不是退出或停在原任务），页面上给一个胶囊按钮写着「回到 <任务名> 任务」，点它可以回到刚才那个对话。
  〔代码核对〕现在 `backRoute('chat')` 明确返回 `null`（`App.tsx:169-172`），注释写的是「当前任务就是主页面，系统返回不能把它清成空白新建」——与这条需求正好相反，改的时候要同时改这个映射和它的注释。`null` 之后落进 `exitGuard`（`App.tsx:732`，`lib/back-exit.ts` 的「再按一次退出」），所以安卓现在按返回是提示退出、鸿蒙是 `Index.ets` 转给 `dispatchBackPress` 后同样落到底。pill 是全新 UI，`NewTaskScreen` 目前没有任何「上一个任务」的状态，需要新增一份「最近一次进入的任务」记录（可以只放内存，冷启动不保留）以及点击后 `setRoute({name:'chat', sessionId, cwd, title})`。
  〔已完成〕`backRoute('chat')` 改为返回 `{ name: 'newTask', resume: { sessionId, cwd, title } }`（`Route` 增加 `ResumeTask`）；`NewTaskScreen` 接 `resumeTask`，在输入区顶部、设备选择之前居中显示返回胶囊（`new-task-resume`），文案为左箭头加 `回到 "任务名"`，最大宽度 70%，仅任务名单行尾部省略并保留闭合引号；点击走 `onOpenSession`。案里提到的「只在内存里记最近一次任务」由路由参数直接承担，冷启动自然不保留。

- **T17｜安卓端拉开 sidebar 时不要太早变透明**：安卓端拉出侧栏的过程中，对话页很早就开始变透明；希望至少拉到 80% 之后才开始透明。
  〔代码核对〕透明度用的是 `1 - drawerEffectProgress(progress) * 0.7`（`ConversationDrawer.tsx:364-366`），而 `drawerEffectProgress` 是 `(e^{3p}-1)/(e^3-1)`（`ui/drawer-motion.ts:9-13`）——**开得很快**：p=0.2 时效果值 0.043（不透明度 0.97），p=0.5 时 0.182（不透明度 0.87），p=0.8 时 0.525（不透明度 0.63），p=1 时 0.3。也就是说侧栏只拉到一半，对话页已经淡掉一成多；拉到 80% 时已淡掉近四成。要让「80% 才开始透明」，最直接的是在进度与效果之间插一个阈值映射（p<0.8 时取 0，之后线性或沿用原曲线），而不是继续调指数系数。注意 iOS 用的是模糊而非透明度（`drawerUsesBlur()`），改动只应影响非 iOS 分支。
  〔已完成〕`ui/drawer-motion.ts` 新增 `DRAWER_FADE_START = 0.8` 与 `drawerFadeProgress(p)`：p ≤ 0.8 恒为 0，之后把剩余进度重新映射到原指数曲线。`ConversationDrawer` 的透明度改用它（iOS 模糊分支不受影响），因此**任何平台**都是拉到八成后才开始变淡。

- **T18｜账号列表的团队名应在 App 启动时就取好**：现在团队名是打开账号列表时才 fetch 并更新，列表会先闪一下旧信息；应该在 App 启动时就把团队名取好，打开列表直接显示。
  〔代码核对〕确认是按需取：`useAccountGroups(accounts, enabled)`（`store/account-groups.ts:32-54`）在 `enabled` 为 false 时直接 return，而侧栏用户菜单传的是 `useAccountGroups(accounts, open)`（`DrawerControls.tsx:93`，`open` 是弹出菜单的状态）。缓存只活在内存 `Map` 里、5 分钟过期（`:9-21`），冷启动第一次打开必然现拉，这就是「先闪一下」的来源。登录时其实已经探过 branding——`rememberTeamName()` 会在登录流程里写入（`api/branding.ts` 的 `detectBranding` 路径），但那份缓存不持久化。要「启动时取好」需要两步：App 启动后对有 session 的账号各拉一次 branding（可以并行、失败静默），以及把结果落盘，否则冷启动还是空的。
  〔已完成〕`store/account-groups.ts` 落盘到 `account-groups.v1`（按 host 存，24 小时保鲜），新增 `loadTeamNames()` / `prefetchTeamNames()`；`App` 在 `wireSources` 里有 session 时并发预取，失败静默。`useAccountGroups` 挂载即读盘，打开账号列表不再先闪一下。

- **T19｜新建对话时直接展示账号的默认模型**：希望能在新建对话时直接显示账号的默认模型（而不是空白或等用户手动选）。前提是账号侧是否提供「默认模型」可获取，需要先确认能不能拿到；能拿到就一进新建对话页就展示。
  〔代码核对〕「默认模型」在协议侧是存在且已被解析的，只是没接到新建页：`_monkeyai/config/get` 的响应里有 `models.default_model_id`，`session/models.ts:161` 已解析成 `ModelDirectoryView.defaultModelId`（`:76`）。但手机端新建任务页用的是另一份目录——`store/models.ts` 的 HTTP 目录（`api/models.ts`，`ModelCatalog` 只有 `models` + `gateway`，**没有默认模型字段**），`NewTaskScreen.tsx:202` 的 `modelId` 初值是 `null`，没选中时 `session/new` 的 `_meta.model` 传 `undefined`（`:370`），交给设备用它的默认。所以有两种做法：① 忽略 HTTP 目录，新建页先去设备读一次 `ModelService.directory()` 拿 `defaultModelId` 预填（要多一次 ACP 往返，且设备离线时拿不到）；② 让服务端 HTTP 目录也回一个默认模型字段。哪条都可行，取决于设备离线时要不要也能显示。
  〔已完成〕`NewTaskScreen` 挂载后读一次设备目录（`runtime.models.directory()`）的 `defaultModelId` 预填 `modelId`；只在用户没手选过时填，设备离线 / 读取失败保持空白。这样新建页一进来就显示账号默认模型，`session/new` 也自然带上它。

- **T20｜tool call 按工具类型加图标**：对话的「执行过程」里，每一项工具调用目前只有一行文字（对勾 + 摘要，如「检索了 …」「执行了一些代码」），看不出是哪类工具。希望按工具类型在行首加对应图标，图标可直接复用桌面版的那一套。（截图：`docs/shots/2026-11-06-tool-call-icons.jpg`）
  〔已完成〕`lib/tool-presentation.ts` 新增 `toolKind(name)`，按桌面端 `toolActionIcons` 的分类归到 command / read / edit / search / web / code / image / skill / other；`ToolCallCard` 在行首加类别图标（`ui/Icon` 新注册 `code`、`image`、`square-terminal`、`wrench`）；不再重复显示勾、叉或圆点状态标记，失败时类别图标和摘要统一用语义红色。

- **T22｜对话有新回复时在任务列表着重显示、左上角按钮加小红点，并弹一条带「查看」按钮的气泡**：会话收到新回复时——
  ① 任务列表里对应条目要突出显示；
  ② 左上角打开任务列表的按钮上加一个小红点；
  ③ 弹一条气泡通知，气泡里带「查看」（goto）按钮，点了直接进那个会话（这是本次新增的一条，与前两条一起做）。
  〔代码核对〕
    · **拿不到别的会话的推送**：通知订阅在 `subscribe()` 里，只订阅 `useChat` 当前绑定的那个会话，所有回调先过 `bindingMatches(runtime.machineId, sessionId)`（`store/chat.ts:909-911`、`:1745-1765`）。用户在 A 会话里时，B 会话的回复手机端根本收不到事件——所以 ③ 不能靠聊天页的会话通知做。
    · **可用的数据源是列表轮询**：`store/sessions.ts` 每 `SESSION_LIST_REFRESH_MS = 15_000` 静默拉一次 `session/list`（`:45`、`:638-640`），`SessionSummary.updatedAt`（`types.ts:85`）随回复更新；`store/task-reads.ts` 的 `unreadTaskIds` 用 `Date.parse(task.updatedAt) > (reads.read[id] ?? reads.baseline)` 判未读（`:82-96`），`useUnreadTasks` 已经现成（`:113-129`）。
    · **现在谁在用未读**：只有 `TaskHomeContent.tsx:66`（新建页的「近期任务」未读点 + 排序）。侧栏 `DrawerTasks` 只用了 `useTaskAttention`（`DrawerTasks.tsx:74`），① 的高亮要在这里补一条 `useUnreadTasks`；注意它与「等你确认」是两套状态（`attention` 走 `store/attention.ts`、未读走 task-reads），同一行要能同时表达。
    · **小红点会被占用**：`ScreenHeader` 的 `leadingBadge` 目前只表示待确认数，无障碍文案写死「N 个任务待确认」（`ScreenHeader.tsx:45`、`:132-152`），调用方 `ChatScreen.tsx:334` 与 `NewTaskScreen.tsx:443` 传的都是 `attention.size`。② 要么把未读并进这个数字并改文案，要么另加一个纯圆点；前者会改变现有「等你确认」语义，得先定。
    · **不能直接复用 toast**：`InAppToast` 的 PROTOCOL 明确「只做一句话、无交互、自动消失」，且是 `pointerEvents="none"`（`components/InAppToast.tsx:5`、`:89`），塞按钮点不到。③ 要新组件（可参照 `ui/toast.ts` 的 host 注册模式另开一条通道，或在 `App.tsx` 里直接挂一个 banner）。
    · **挂载点有副作用**：`App.tsx` 目前没有调 `useSessions`，只有 `useSessionCreating`（`App.tsx:91-95`、`:882`）。在根部调用会让该设备的 ACP 连接变成常驻（`sessions.ts:650-663` 的引用计数 + `RUNTIME_LINGER_MS = 5_000`），原来没有列表页时会断开。要先定：是接受连接常驻，还是让 ③ 只在「本进程内加载过会话列表」之后才生效。
    · **基线问题**：冷启动时 `task-reads` 里已有的未读不能全弹一遍，要拿第一次拿到列表的时刻当基线，只对之后新增的未读弹；当前正在看的会话（`route.name === 'chat'` 的 `sessionId`）要跳过；用户进会话后 `useMarkTaskRead` 会写入游标（`ChatScreen.tsx:752`、`task-reads.ts:130-152`），未读自然回落，气泡也随之消失。
    · **跳转**：`setRoute({ name: 'chat', sessionId, cwd, title })`，`cwd`/`title` 从 `SessionSummary` 取；同类写法见 `openCreatedSession`（`App.tsx:873-880`）。
    · 另外 `SessionsScreen.tsx:490` 的注释里还写着「这也正是 T22 里『黄条一直说连接已断开』的修法」——那是旧仓的 T22，与本条无关，改的时候顺手把引用改掉或删掉。
  〔已完成〕新增 `store/reply-alerts.ts`（按设备隔离的未读集合）与 `components/ReplyBanner.tsx`：气泡读列表轮询 + `useUnreadTasks`，第一次拿到列表当基线（冷启动不补弹）、跳过当前会话、同一条只提示一次；「查看」走 `setRoute({name:'chat',…})`。它把结论广播出去，侧栏 `DrawerTasks` 据此高亮（与「等你确认」互不覆盖），`ScreenNav` 新增 `hasUnread` 在同一个按钮的右下角点一颗主色圆点（黄色待确认角标仍在右上，两者可同时出现）。气泡只在 App 前台挂载内层，避免 ACP 连接被常驻。

- **T24｜思考气泡与内容没对齐，新建对话页的「主机离线」提示同样偏**：对话页的「正在思考… 已用 6 秒」这一行比上方的助手消息（MonkeyAI + 头像）整体偏左，缩进对不上；新建对话界面里所选主机离线的提示也有同样的错位。两处应统一到同一条左边界。（截图：`docs/shots/2026-11-06-thinking-row-misaligned.jpg`）
  〔已完成〕思考状态统一放到当前 turn 的消息列表末尾，随正文滚动，只渲染一处，结束即隐藏，不沿用上一轮计时；与模型消息共用列表的 `theme.space.lg` 左边界。新建页离线提示扣除 ComposerFrame 已有边距后补齐到同一内容边界。

- **T25｜空间不够时不要显示近期任务**：新建对话页唤起键盘后，上方剩余空间不足，「近期任务」的一条任务被截断显示（只露出标题和半行元信息，看起来像坏掉了）。空间不够时应整块隐藏近期任务，而不是压着显示一条被裁切的。（截图：`docs/shots/2026-11-06-newtask-recent-task-clipped.jpg`）
  〔已完成〕新建页把扣除导航安全区后的实际可用高度传给 TaskHomeContent；以 Logo／文案自然高度、标题和任务行的实测高度判断，剩余空间不足三行时整块隐藏并屏蔽触摸和无障碍访问；空间足够时按可用行数展示、最多五项。Logo 文案与近期／推荐内容在输入区或视口变化时做 240ms 线性位移，推荐进出使用淡入淡出，并遵循减少动态效果。隐藏期间仍测量自然高度，键盘收起、旋转、字号或任务数量变化后可恢复；不以隐藏的近期任务替换推荐，不影响草稿和继续原任务。进行中的近期任务复用「正在思考」九宫格 ActivityGlyph，隐藏时停止动画。

- **T27｜Kimi 模型要显示 Kimi 图标**：上游型号匹配 `[Kk][23].\d\b` 的模型（即 K2.x / K3.x，大小写都算，如 K2.5、k3.1）在模型列表里用 Kimi 图标，而不是回落成首字母块。
  〔已完成〕modelBrand 的 Kimi 规则新增大小写不敏感的独立 `K2.x`／`K3.x` 型号匹配，保留已有 kimi、moonshot 与其他品牌优先级；类似 K2x5、K4.1 或嵌在其他单词中的型号不会误命中。补齐浅色主题的 Kimi 图标配色：黑色 K 保留蓝点，生成脚本同步修正以免重新生成后回退为白字。

## 非编号修复

按发生顺序记录，便于追溯改动来源。

- 2026-11-06：登录／启动后后台从在线 runtime 预取每个对话最近 30 条并保存本地；按账号与设备隔离，限流并去重，预取不能覆盖前台更新。打开对话先呈现缓存；滚到缓存边界后点击「加载更多历史消息」继续读取，复用收起执行过程的胶囊外观，不再靠滚动自动发请求。手动加载的完整分页与游标一起保留，避免截断造成消息空洞。

- 2026-11-06：打开进行中或已取消／中断／报错的对话时自动恢复最新工具组及外层执行过程；正在查看时异常终止也恢复一次，后续手动收起和历史分页保持原选择，正常完成仍默认收起。取消确认时即结束活动状态和工具计时，不等 prompt RPC 返回。工具行去掉独立勾叉／圆点标记，失败时摘要与类别图标显示语义红色。

## 已知遗留

## 变更记录

- 2026-11-06：完成 T24 / T25 / T27，合并思考状态归属修复，并统一近期运行任务的九宫格动画。
- 2026-11-06：处理 T1 / T7 / T8 / T9 / T10 / T13 / T15 / T17 / T18 / T19 / T20 / T22，移入「已完成」
- 2026-11-06：创建 mobile/TODOS.md
- 2026-11-06：补充配图约定——截图以相对路径附在条目末尾
- 2026-11-06：新增 T1｜侧栏项目的展开 / 折叠状态要记住（附截图）
- 2026-11-06：新增 T2｜鸿蒙端抽屉效果与其他端不一致
- 2026-11-06：新增 T3｜状态条要能展示上下文占用、后台任务与任务清单
- 2026-11-06：新增 T4｜对话页标题在视觉上偏上（附截图）
- 2026-11-06：新增 T5｜待发送队列的交互不好
- 2026-11-06：新增 T6｜输出内容与输入区伸缩时对话列表会跳
- 2026-11-06：新增 T7｜安卓端 sidebar 展开 / 收起动画要快一点
- 2026-11-06：新增 T8｜对话消息的时间要带上日期
- 2026-11-06：新增 T9｜图片附件无法加载（附截图）
- 2026-11-06：新增 T10｜输入框的附件卡片圆角与输入框不一致
- 2026-11-06：新增 T11｜未跟踪文件无法查看变更内容
- 2026-11-06：新增 T12｜支持语音输入
- 2026-11-06：新增 T13｜安卓 / 鸿蒙端返回键跳新对话并显示返回任务 pill
- 2026-11-06：新增 T14｜重构项目管理、重排设置项、重新设计登录相关页面
- 2026-11-06：新增 T15｜鸿蒙端长按标题弹出对话框而非 toolbar
- 2026-11-06：新增 T16｜支持消息通知
- 2026-11-06：新增 T17｜安卓端拉开 sidebar 时不要过早就变透明
- 2026-11-06：新增 T18｜账号列表的团队名改为 App 启动时 fetch
- 2026-11-06：新增 T19｜新建对话时直接展示账号默认模型
- 2026-11-06：对 T6–T19 逐条做代码核对，补入 `〔代码核对〕` 段落
- 2026-11-06：新增 T20｜tool call 按工具类型加图标（附截图）
- 2026-11-06：新增 T21｜支持专家与技能相关的交互
- 2026-11-06：新增 T22｜新回复时任务列表高亮 + 左上角小红点
- 2026-11-06：新增 T23｜状态条显示 git 分支名
- 2026-11-06：T22 补充「带『查看』按钮的气泡通知」，并做代码核对
- 2026-11-06：新增 T24｜思考气泡与主机离线提示未与内容对齐（附截图）
- 2026-11-06：新增 T25｜空间不够时隐藏近期任务（附截图）
- 2026-11-06：新增 T26｜鸿蒙 sheet 上方空白、遮罩被盖住（附截图 + 代码定位）
- 2026-11-06：新增 T27｜Kimi 模型显示 Kimi 图标
- 2026-11-06：新增 T28｜所有设备离线时新建对话页展示奇怪（附截图）
- 2026-11-06：新增 T29｜后台回来先显示「已中断」后自动恢复

