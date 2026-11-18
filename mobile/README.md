# 百智办公 / MonkeyAI 手机端

React Native 0.84.1 + RNOH 0.84.4，覆盖 Android、iOS 和 HarmonyOS。
手机端只做远程控制：OAuth 登录、连接执行设备、创建任务、对话、审批与工作区查看；不内置 Go runtime 或 Electron。

未登录且没有本地账号时直接复用首次引导欢迎页，不再展示另一套扫码入口。有本地账号时展示“选择账号”，独立账号管理也沿用同一标题、说明、分组卡片与行样式，仅增加返回原对话的按钮，点击当前账号也可返回。首次引导、未登录页面和独立账号管理统一使用“扫码登录”：扫描电脑端配对二维码，核对配对码并在电脑端批准后完成登录。三个入口复用 `ScanLoginButton`，持续长按 10 秒才进入原有地址登录流程；界面与无障碍提示均不展示该备用手势。扫码权限取消不切换登录方式；系统相机深链与应用内扫码共用严格 payload 校验、PKCE join/轮询与凭据落盘。取消或离开配对页会中止请求和定时器，冷启动链接在登录恢复后进入配对页。配对失败时底部`重新扫码`回到来时的页面并直接拉起相机，配对链接里的 secret 一次性，原地重试拿不到新的。iOS 相机使用本地 `MonkeyQrScanner` pod，新增后须执行 `pod install`。添加服务器复用设备／模型／状态详情的原生 sheet 与 SheetContent，只保留地址输入、继续登录和共用关闭按钮。扫码后的配对页从目标服务器的 branding 接口读取团队名，加粗展示团队名与完整地址；电脑端输入说明位于配对码卡片上方，卡片内仅显示配对码与小字有效期倒计时。布局调整沿用原有字号体系：说明 14pt、标题 22pt、地址 12pt 加粗、配对码 30pt、有效期 12pt，并统一跟随应用显示比例。欢迎页字标跟随界面语言：中文（简/繁）显示「百智办公」，其余语言沿用 MonkeyAI，与 `lib/app-name.ts` 的约定一致。带底部按钮的页面统一用 `useSettingsFooterPadding`，在系统导航区之外再留 24pt，按钮不会贴到屏幕下沿。

## 安装与验证

main 推送、`v*` tag 与手动 `workflow_dispatch` 会由 `.github/workflows/build.yml` 构建 Android ARM64 APK 与鸿蒙双端未签名包，上传 WebDAV 的 `builds/main/<版本>/` 目录，tag 发行落到 `release/<tag>/`；PR 不再自动触发。Android 使用每次新建的临时调试签名，不保证能覆盖已有安装；鸿蒙需另行签名。runner 与 WebDAV 配置见 [构建文档](../docs/BUILDING.md#maintag-与手动测试包)。

正式发版按 [移动端发版操作手册](docs/RELEASE.md) 执行：说明推送 tag 后 Android/iOS/鸿蒙的构建与产物、WebDAV 候选检查，以及人工同步阿里云 OSS、按平台开放更新和撤回的完整步骤。协议与安全约束见 [OTA.md](docs/OTA.md)。

从仓库根目录运行。手机端独立管理依赖和锁文件，不加入根 pnpm workspace：

```sh
corepack pnpm@10.32.1 --dir mobile install --frozen-lockfile
corepack pnpm@10.32.1 --dir mobile typecheck
corepack pnpm@10.32.1 --dir mobile test --runInBand --forceExit
corepack pnpm@10.32.1 --dir mobile lint
```

不要给 install 加 `--ignore-workspace`：`mobile/pnpm-workspace.yaml` 包含必须应用的 screens 与 Reanimated 补丁。
不需要复制旧仓库的 node_modules、缓存、生成物、签名目录或个人配置。

已移除未接入的旧任务列表整页、旧账号菜单、底部 Tab、Modal 任务抽屉和旧执行模式列表弹层；项目页仍复用独立的 SessionRow，当前侧栏与权限开关继续保留。

## 主界面导航

新对话首页顶栏显示当前系统语言的应用名，内容区左对齐品牌 Logo、主标题与说明，三者整体垂直居中于顶栏和近期／推荐内容之间的剩余空白；输入区伸缩后按可用空间重新居中，短屏保留自然高度与滚动。欢迎语按手机本地时间分五个时段，每个时段 20 条主句，每条主句绑定 10 条副文案；同一时段成对选择并保持稳定，跨时段及回到前台时更新，主标题沿用 title 字号。执行设备入口位于输入卡片上方。
首页展示最多 5 个近期任务，只取三小时内有更新的未归档任务，按更新时间从新到旧排列，不区分是否已读。点击直接回到原对话，不创建新任务，新建草稿继续保留。没有近期任务时，从 9 个示例中展示一批 3 张配图推荐，可手动换一批；点击填入草稿后自动聚焦并展开输入区，不创建或发送任务。输入区展开时隐藏推荐；近期列表仅在剩余空间能容纳至少三行任务时显示，按可用高度最多展示五项。首页内容随输入区与屏幕尺寸变化做线性位移，遵循减少动态效果设置；进行中任务使用与思考状态相同的九宫格动画。

底部 dock 已移除，登录后进入轻对话式新建任务页。空白新建与已有任务共用主页面，
登录与应用启动后会后台预取各在线执行设备每个对话最近 30 条消息到本地。打开对话先显示缓存，再同步最新内容；上翻到缓存边界后点击「加载更多历史消息」继续读取，按钮沿用「收起执行过程」的胶囊外观。缓存按服务器、账号和设备隔离，预取不会覆盖已更新的前台内容。

抽屉选任务先在消息区绘制 loading，标题栏与输入区保持可见，现有任务之间切换保持其原生控件挂载，确认布局后选择目标并收起侧栏，不新增页面或返回历史；当前任务再次点击只收起侧栏；工作区等二级页正常返回当前任务。侧栏在底层，对话页为上层连续圆角浮层，拖开初段即显示完整圆角；浮层随拖动等比缩小，完全展开时高度为原来的 90%；仅 iPhone 使用从 0 连续增长至 10% 的原生模糊，其余平台按同一指数曲线将不透明度从 100% 降至 30%；左上角或从对话区域向右拖动可露出侧栏，点对话浮层或向左拖动可收回，侧栏区域内横向滑动也可收回；松手按距离和速度吸附，搜索输入不接管拖页手势。输入卡片保留原生触摸，二级页保留原生返回手势；切换时不重挂载当前对话。侧栏从上到下为无背景设备入口、
HeroUI SearchField 任务名搜索框、项目及项目任务、按时间分组的普通任务（今天／昨天／本周／上周／这个月／很久以前，空组不显示）；新建任务大按钮固定在列表下方、账号区上方。
设备入口和切换设备列表按设备上报的操作系统显示图标；不支持远程执行的设备不进入选择列表与计数。
搜索框使用区别于抽屉底色的填充面，搜索与清空行为复用 SearchField 组件，图形通过子组件插槽使用 Lucide；紧凑搜索文字采用 16pt 与系统自然行高，输入控件至少 44pt，保持输入文字与 placeholder 垂直居中；主机名使用列表标题的强调字重。
浮层侧栏点击设备入口直接打开现有设备选择 sheet，侧栏保持展开；列表在开合期间保持挂载，展开不触发刷新并保留滚动位置，下拉仍可手动刷新。搜索结果用下拉菜单展示，点选后展开所属项目、滚动定位并短暂高亮，不打开对话。任务行不重复设备名，行间保留 8px 间距。侧栏底色叠加 3% 主题色，搜索框在浅色/深色模式分别使用纯白/纯黑。
真实收到的待回答请求会强调对应任务，并点亮左上角角标；回答或结束后清除。
抽屉底部在用户名下显示当前账号邮箱，点击用户名弹出账号切换菜单，独立设置按钮推入设置新页面。设置、外观、模型、模型表单和角色逐级保留原生返回栈，iPhone 支持屏幕边缘返回手势；退出设置恢复原来的任务与草稿。账号管理由用户切换菜单单独进入，返回按钮和边缘手势直接回到进入前的对话；设置页不展示账号资料和切换账号入口。团队分组优先显示团队名称，只有不同服务器同名时附加 host。团队名复用登录品牌探针，并按服务器共享短期缓存，读取失败保留已有名称或 host。项目管理在正式界面也可访问。
普通页面切换保留新建草稿；主动新建、创建成功、切换设备或账号时清理。

目录选择器采用连续滚动，触底自动加载更多，不展示页码和翻页按钮；快捷入口行最左提供“返回上一层”，到顶层或读取中禁用。位置详情可在名称和工作目录小标题旁复制完整值。

对话标题单独与导航按钮居中，下方显示工作位置／Git 分支和任务状态。项目显示真实名称，直接选择的目录与自动创建的独立工作区分别标记；有分支时左右名称各最多 48%，没有分支时项目／目录可占满整行，超长省略、点击查看全文。独立工作区且非 Git 时整行隐藏，不留正文空白。清单和后台任务各有下拉箭头，分别打开自己的 sheet；上下文显示实际占用百分比，未知显示「—」，展开看 used/window。完整状态由只读历史、state/get 和推送同步，旧端仍可判断 Git，分支名称需执行端支持 workspace.branch。

iPhone 的设备、模型、授权等原生 sheet 使用系统自动圆角，随设备与系统外形适配，不写死小半径；内容顶部额外预留 16pt，避免标题挤到系统拖拽条。设备、模型与任务状态详情按内容高度展开，长列表在可用屏幕内滚动；共用 `SheetContent`，底部安全区只处理一次，最后分组不额外留白。sheet 的关闭按钮共用无底色的 20pt 叉号与点击热区，列表选中勾共用完整矢量图形。
所有主题的顶栏染色渐变常驻，新建与已有对话均显示，不依赖滚动；渐隐用 SVG 显式绘制当前主题色和 alpha，不依赖黑色 PNG 染色，顶部与输入区均铺满容器宽度。
对话页右上角提供工作区和更多菜单；工作区只含文件、变更、终端。
用户消息使用浅底气泡，助手 Markdown 保持开放排版，过程和工具调用可折叠查看。过程折叠复用 Accordion.Content，工具组、正文及相邻消息共用 240ms 布局缓动，减少动态效果时统一关闭过渡。Reanimated 4.5.3 通过本地补丁在动画收尾时提交最终布局，避免原生视图停在中间坐标导致消息重叠；补丁由手机端 pnpm workspace 和锁文件管理，修改后需重新构建原生应用。
新建和对话输入区未聚焦时收成单行，仅显示加号、占位／草稿文字和右侧模型图标；草稿用单行尾部省略预览，换行在预览里合并为空格，完整内容不变。原生输入框始终保持挂载，点击预览会聚焦并展开；点击输入区外会失焦收起，草稿、附件和排队内容继续保留，聚焦后恢复完整操作。
输入卡片采用连续圆角，发送按钮复用展开卡片的圆角值和曲线，加号按钮统一为 44×44 正圆，按下背景沿同一圆形裁剪，收起时为胶囊轮廓；iPhone 上相对原位置下移 12px，仍避开 Home Indicator。
新建与对话输入区共用 12dp 左右边距和 620dp 最大宽度。卡片自身高度和圆角使用统一的 240ms 缓动；键盘引起的底边位置变化直接跟随系统布局，不叠加位置动画；操作区先淡出再收起，展开时稍后淡入，模型控件保持原位切换，精简动效模式下直接切换。
新建和对话输入区的 hover／focus 反馈作用于整张卡片，用柔和阴影强调；内层文本框不单独描边。
对话消息铺满到屏幕底边，输入区覆盖其上，背后使用真实背景模糊，渐隐起点位于输入卡片上方一行正文的高度，并随卡片高度同步过渡；列表末尾用可测量的 footer 按输入区实际高度和阅读间距留出滚动空间，使自动滚到底也能完整显示最后一条消息。
输入框随内容增长，运行中支持排队补充消息和独立停止操作。布局用间距分组，不增加装饰性分隔线。

Android 原生页面各自通过系统 IME insets 处理键盘，页面恢复可见时重新同步；App 根仅在侧栏搜索等主 Surface 输入时让位，Legacy 页面沿用根布局处理。原生弹层位于窗口独立层，保持完整不透明度与尺寸，不随对话浮层缩放或淡出。设备、模型弹层打开前统一清除输入焦点，面板上限受实际 Surface 可用高度和状态栏安全区约束。

鸿蒙的独立原生页面 Surface 继续使用 Modal 抽屉宿主，侧栏内容与浮层方案共用 `TaskSidebar`，对话透明度同步抽屉进度，关闭或卸载后复原。

顶栏采用页面底色渐隐，主题色渐变独立叠加；顶部不采样对话正文，避免密集黑字模糊后污染渐变。

通用操作图标统一经 `src/ui/Icon.tsx` 使用 Lucide React Native，逐个导入图标，大小与颜色跟随主题。搜索、清空、列表箭头、sheet 关闭与选中标记也使用同一入口；设备和模型品牌 Logo 保留独立资源，三端不再携带或注册 Feather 图标字体。

所有文字遵循[统一文字规范](docs/TYPOGRAPHY.md)，按用途复用 `theme.typography` 的完整字号、行高、字重与字距；正文 17pt、列表标题 16pt、说明 14pt、状态与时间 12pt。消息、列表与设置卡片保持紧凑留白，文字继续响应显示比例与系统字体缩放。

## HeroUI Native 与原生动效

HeroUI Native 1.0.11 用于设置与二级页的按钮、输入、卡片和列表，以及任务名搜索结果、
账号 Popover、标题改名 Dialog、对话过程 Accordion、工作区 Tabs、新建任务和对话输入。
`src/ui/app-design.tsx` 复用 `src/ui/settings/controls.tsx` 的原生 Provider 和主题封装；
每个原生页面／Modal 有独立作用域，Uniwind ScopedTheme / ScopedVariables 继承应用偏好，
不修改系统外观。组合约定见 [HeroUI 组件规范](docs/UI-COMPOSITION.md)：按钮文字使用 `Button.Label`，
列表使用 `ListGroup` 的内容槽，模型和昵称表单使用 `TextField`、`Label`、`Description`、`FieldError`，
带单位输入使用 `InputGroup`，整行开关使用 `ControlField`。正文和操作保持系统字体缩放。
`src/ui/motion.ts` 合并应用偏好与系统 Reduce Motion，并监听系统变更；应用开关不能覆盖系统的减少动态效果要求，
系统状态不会写入用户偏好。HeroUI 使用 Provider 动画接口，自定义抽屉、输入区和状态动画读取同一结果。
输入卡片阴影由 `theme.elevation` 管理，HeroUI 浮层使用组件自身阴影；触觉反馈沿用现有设置。

React Bits 的 Web 组件依赖 DOM，未直接引入 RN。`ActivityText` 参考其克制的动态状态反馈，
用 Reanimated 实现等待／生成状态的小圆点呼吸动画，遵循精简动效偏好，不使用 WebView。

原生依赖按 RNOH 0.84 的对应表锁定：Reanimated 4.5.3 + Worklets 0.11.4，鸿蒙分别使用
`@react-native-ohos/react-native-reanimated@4.1.0-beta.1` 和
`@react-native-ohos/react-native-worklets@1.1.0-beta.1`；手势与 SVG 也使用相同 RN 基线的移植包。
鸿蒙包仍为 beta，JS 打包成功不代表原生动画和手势已通过真机验收。

`react-native-screens@4.17.1` 的本地补丁也修复 iOS sheet 重复清理：移除 `bounds` KVO 后清空滚动视图引用，
避免切换设备并关闭面板时重复移除监听导致 `NSRangeException` 闪退。修改补丁需同步 pnpm 锁文件并重编原生应用。

首次更新后需重新构建原生应用，不能只刷新 Metro。iOS 先运行 `pod install`；
鸿蒙执行 `node scripts/rn.mjs link-harmony` 后在 `harmony` 目录运行 `ohpm install --all`，
再通过既有构建入口出包。保留现有 SDK 与 Worklets 的 overrides，避免重复引入不同版本的原生运行时。

## 目录与共享类型

`src/api/` 处理控制面，`src/acp/` 处理传输，`src/session/` 处理会话，
`src/store/` 保存客户端状态，`src/screens/`、`src/components/`、`src/ui/` 是 RN 界面。
`android/`、`ios/`、`harmony/` 是三端原生工程。

通过 `link:../packages/protocol` 直接使用上游协议包。`src/types.ts` 已复用
`SessionStatus`、`DeviceFileRef`；UI 归一类型仍留本地。纯类型用 `import type`，
不要把桌面 IPC 类型或整个协议包运行时导出直接加载进手机 bundle。
文件引用的 path 按上游契约是工作区相对路径，不能当作手机本地文件路径。

## 鸿蒙构建

需要 API 26 SDK、hvigorw、ohpm、Java 和 `DEVECO_HOME`（command-line-tools 根目录）。
两端 minAPI 20 / targetAPI 26；手机 HAP 是 `entry`，仅支持 `phone`；桌面 HAP 是
`electron`，只支持 `2in1`。中文显示「百智办公」，英文显示「MonkeyAI」。

```sh
# 手机未签名 HAP：prod 界面 + release Hermes bundle + release 原生包
pnpm build:ohos:mobile
# harmony/entry/build/... 路径位于 mobile/ 下
# mobile/harmony/entry/build/default/outputs/default/entry-default-unsigned.hap

# 桌面构建需先准备 Web、引擎、runtime、Office 和 Electron OHOS 等资产
pnpm build:ohos:desktop

# 对已构建的两个 HAP 官方合包，再签内层与外层
pnpm sign:ohos --mode release

# 定向发布 Profile（文件名包含 targeted），共享 release 证书和密钥库
pnpm sign:ohos --mode targeted

# CI 完整双端构建 + 签名；正式发行默认有 tag / 工作区门禁
pnpm package:ohos
# 本地验证，不签名：仍输出双端 .app，但不可安装/上架
pnpm package:ohos --skip-gate --unsigned
```

签名密码只通过 `OHOS_KEY_PWD` / `OHOS_STORE_PWD` 注入，不写入仓库。
本地材料由上游 `sign-ohos.mjs` 从 `signature/` 约定位置解析；CI 沿用已有签名环境变量。
双端产物位于 `apps/desktop/dist/updates/ohos/arm64/`。
默认自动查找两端的未签名 HAP，找到的全部带上；只有一端时也输出对应的 .app。
`--bundle` 作为兼容别名保留，不必显式传。自动合包不接受 `--install`；装机时显式用 `--hap` 指定设备对应 HAP。

完整打包流程（工具链对应关系、镜像内构建、签名材料布局、CI 两条路径、排错）见
[OHOS-HAP-PACKAGING.md](../docs/OHOS-HAP-PACKAGING.md)。

版本唯一来源是 `apps/desktop/package.json`，沿用 `YY.MDD.N` 和上游 `versionCodeOf`。
统一执行 `pnpm version:date` 或 `pnpm release:prepare`：同时更新 mobile/package.json、鸿蒙 AppScope、
Android versionName/versionCode 与 iOS 全部配置的 MARKETING_VERSION/CURRENT_PROJECT_VERSION。
构建时同一次注入 JS 与三端清单；不要使用旧仓库的百万位版本编码。
`prod/dev` 是功能开关，与 Metro/原生的 `release/debug` 不同；发行入口固定 prod + release。
iOS 的 `.xcode.env` 在 Release（包括 Archive）中注入 `APP_BUILD_MODE=prod`，
并将 `MARKETING_VERSION` 作为 `APP_VERSION` 传给 JS；Debug 不强制生产模式。
本机 `.xcode.env.local` 中的显式设置仍可覆盖这些共享默认值。
诊断日志默认仅在开发构建中开启，Release 中关闭。

## Android / iOS 开发

```sh
corepack pnpm@10.32.1 --dir mobile start
corepack pnpm@10.32.1 --dir mobile android
# iOS 需要 macOS、Xcode、CocoaPods
cd mobile
bundle install
bundle exec pod install --project-directory=ios
corepack pnpm@10.32.1 ios
```

iOS 支持登录页填写的 HTTP 服务器，不需要预设域名或 IP 白名单。
`Info.plist` 使用 `NSAllowsArbitraryLoads`；不要同时添加 `NSAllowsLocalNetworking`
等细分 ATS 例外，否则 iOS 会忽略全局放行，导致 HTTP 请求报 `NSURLErrorDomain -1022`。
修改此配置后必须重新构建安装，Metro 刷新不会更新原生配置。

iOS 的 `Info.plist` 使用布尔值 `ITSAppUsesNonExemptEncryption = NO`，对应当前的系统 HTTPS、
Keychain、OAuth PKCE 与文件摘要用途。重新 Archive 并上传后，App Store Connect 可读取此声明，
避免每次询问出口合规；已上传的旧构建不会随源码修改。引入其他加密实现时需重新核对声明，
`ITSEncryptionExportComplianceCode` 仅在 Apple 审核文档后提供代码时填写。

启动入口先渲染 RN Splash，下一帧再加载业务模块；iOS 原生 loadingView
保留到 RN 首帧挂载，避免系统启动页与 RN 之间露白。启动不设固定停留时间，
登录态恢复使用本地凭据，令牌续期在后台完成；业务请求仍须等待有效令牌。
iOS 的原生启动页与 RN Splash 使用相同的深色品牌布局、默认尺寸和中文/英文应用名，
不受应用内外观偏好影响；静态进度条在 RN 接手后开始动画。
Splash 不再维护独立版本常量：Android/鸿蒙使用现有 Babel 构建注入的 `APP_VERSION`；
iOS 使用实际包内的 `CFBundleShortVersionString`，由原生启动参数传给 RN。
原生启动页模板的 `$(MARKETING_VERSION)` 在 Xcode 的 `Generate versioned launch screen`
阶段替换并编译到产物，不修改源码模板。统一升版仍使用仓库根目录的 `pnpm version:date`。

Android 开发签名文件不迁入，首次构建前自行生成标准 debug keystore 或配置自己的签名。
`@react-native/codegen`、`hermes-compiler` 显式锁定为开发依赖，避免 Gradle 在 pnpm 严格布局下找不到工具。
Android release 必须显式注入 `APP_BUILD_MODE=prod` 与上游 `APP_VERSION`；
统一升版入口已经同步三端清单，无需先构建鸿蒙包；版本同步不代表 Android/iOS 发行签名已验收。
迁移后已实测产出 ARM64 prod/release APK：`android/app/build/outputs/apk/release/app-release.apk`。
已用临时测试签名和原仓调试签名验证构建；工程当前 release 仍沿用 RN 模板的 debug 签名配置，正式发行需接入自己的签名，不能把这些测试包当作正式签名产物。

协议与原生适配补充见 [guidelines.md](guidelines.md)、[原生导航](docs/NATIVE-NAVIGATION.md)。
`docs/IMPLEMENTATION-NOTES.md` 与 `docs/REMOTE-DEVICE-CONNECT-RESEARCH.md` 保留迁移前联调依据，
其中旧仓路径、版本和构建命令以本文与[上游构建指南](../docs/BUILDING.md)为准。

对话 Markdown 参考 [MagicChat 移动端](https://github.com/chaitin/MagicChat/blob/main/client/mobile/src/features/conversation/messages/markdown-message.tsx) 的解析器与原生布局组合：`markdown-it` 解析为嵌套 AST，原生 `Text` / `View` / `ScrollView` / `Image` 渲染，使用现有语义文字规范。支持标题、嵌套列表、只读任务项、引用、粗斜体、删除线、链接、图片和表格。HTML 按文字显示，URL 仅开放明确协议；相对地址以当前账号服务器为基准。表格从首帧起使用共享列宽，通过独立且不参与交互的原生测量层调整各列宽度，容器或字体变化时重新测量，并允许横向滚动，代码块保留 Prism 着色、复制和横向滚动，两者优先处理自身手势。行内代码直接嵌入正文、无背景并使用主题色，代码字号统一为 0.9rem（16pt 基准下 14.4pt），在 iOS 使用 Menlo、其它平台使用系统 monospace；代码块背景随深浅模式使用纯白或纯黑。图片保持比例并支持全屏预览。纯文本软换行遵循 CommonMark；显式分隔符保留间距，不绘制分隔线。流式内容按文本变化重解析，已完成块和布局测量保持稳定。
