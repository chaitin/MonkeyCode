# mobile/

> L2 | 父级: [guidelines.md](../guidelines.md)

手机远程控制端；开发和出包命令见 [README.md](README.md)。不运行本机 runtime、设备执行服务或 Electron。

## 模块边界

- `src/api/`、`src/lib/contract.ts`：REST 请求、边界解码与归一；不要用类型断言代替运行时校验。
- `src/acp/`、`src/session/`：连接、票据使用、会话通知和写操作；执行状态属于远端 runtime。
- `src/store/`、`src/types.ts`：客户端状态和 UI 视图；线协议类型优先 `import type` 复用 `@monkeyai/protocol`，不维护重复结构体。
- `src/screens/`、`src/components/`、`src/ui/`：RN 界面和平台差异；不要直接依赖 Web DOM 或桌面宿主。
- `android/`、`ios/`、`harmony/`：原生实现；鸿蒙自有 TurboModule、手动链接和 headerblur 副本不可被模板覆盖。
- `src/ui/settings/`、`src/ui/app-design.tsx`：共用 HeroUI Native 组件与页面主题作用域；覆盖对话、新建任务、抽屉、工作区和设置。原生依赖版本必须和 RNOH 0.84 移植包对齐，见 README。React Bits 风格效果使用原生 Reanimated，不引入 DOM。
- `src/ui/native-navigation.ts`：空白新建与任务对话共用一个主页面；切换任务仅更新参数，设置及其二级页、工作区保留原生 push/pop 和返回手势；独立账号管理通过 `returnTo` 区分登录根页，直接返回进入前的对话；设置不展示账号资料和切换账号入口。
- `src/components/ConversationDrawer.tsx`、`TaskSidebar.tsx`：侧栏打底、对话浮层使用原生水平手势与 Reanimated 跟手，等比缩至 90% 高度并联动指数模糊至 10%；`ConversationBlur.tsx` 仅采样对话本身；iOS 本地 `MonkeyConversationBlur` 用 UIKit 连续插值，零强度清除效果，禁止整数步进或默认材质起跳；输入区和二级页不接管；页面、草稿与侧栏列表保持挂载，开合不触发数据刷新；侧栏本体共享横向收回手势，搜索编辑区使用原生手势边界；设备 sheet 保持侧栏展开，其余导航等浮层回位完成后执行。鸿蒙独立 Surface 复用侧栏内容与 Modal 宿主。
- HeroUI 组合遵循 [组件规范](docs/UI-COMPOSITION.md)：操作文字放 `Button.Label`，列表内容用 `ListGroup` 子组件，表单状态通过 `TextField` 上下文传递；不要把普通点击区包装成列表项。原生页面和 sheet 的 Portal 宿主保持隔离。
- `src/ui/motion.ts`：动效读取应用偏好与实时系统 Reduce Motion 的合并结果；系统状态不得持久化成应用设置。HeroUI 使用 Provider 动画接口，自定义动画使用同一 hook；`theme.elevation` 是自定义输入卡片的唯一阴影来源，HeroUI 浮层不叠加自定义阴影。
- `src/ui/typography.ts`：所有界面文字按语义角色绑定字号、行高、字重和字距，分类见 [文字规范](docs/TYPOGRAPHY.md)；ESLint 禁止组件独立覆写文字刻度。图标字形和随头像尺寸变化的首字母为装饰例外。
- `src/ui/theme.ts`、`palettes.ts`：文字角色随显示比例派生；紧凑布局减少内容留白，侧栏淡主题色与纯白/纯黑搜索底色使用独立 token。
- `src/components/DrawerTasks.tsx`、`DrawerTaskSearch.tsx`：搜索当前设备未归档任务的名称，点选下拉结果仅展开项目并滚动定位；设备入口复用现有设备 sheet。设备入口和列表行共用 `DevicePlatformIcon`，按上报平台显示图标；`device-groups.ts` 排除无执行能力设备，计数和空状态基于过滤结果。
- `src/components/SheetContent.tsx`、`SheetControls.tsx`：设备与模型选择按自然内容高度展开，空间不足时列表滚动；iOS 原生 `fitToContents` 已包含底部安全区，不重复叠加；关闭按钮和选中标记共用同一实现。sheet 不能套主页面的 `flex: 1` 容器，路由只序列化种类，回调仍由 store 持有。
- `src/ui/message-motion.tsx`：工具组通过 Accordion 动画接口、正文分段和列表单元共用同一布局过渡，禁止只让工具组移动而正文跳位；保留 VirtualizedList 的布局与焦点回调，遵循系统减少动态效果。
- `src/components/HeaderBackdrop.tsx`：顶栏以页面底色渐隐并独立叠加主题色，禁止正文采样污染渐变；浮动输入区保留真实背景模糊，底部渐隐从输入卡片上方一行正文的高度开始；只反转渐隐蒙版，采样源只包含消息，不能把输入区本身采进来。
- `src/store/account-groups.ts`：用户切换菜单按团队名分组显示，仅同名的不同服务器附加 host；公开品牌信息使用共享短期缓存，读取失败不影响账号切换，不触发设备或任务刷新。
- `src/store/attention.ts`：按设备保存实际交互请求的待回答标记；不可用运行状态推测审批，切换账号时清空。

## 构建约束

独立 pnpm 10 锁文件与补丁；根 workspace 不收录 mobile。不得复制凭据、依赖、缓存或旧包。
Android Gradle 需要顶层 codegen 与 hermes-compiler，显式开发依赖不可作为“传递依赖重复”删除。
`scripts/build.mjs` 同步原生版本并调用 `scripts/rn.mjs`；上游
`scripts/build-ohos-mobile.mjs` 是正式手机 HAP 入口，固定 prod + release。
必须通过 RN 自身依赖定位 hermes-compiler；CLI 返回 0 不代表 bundle 成功。
构建检查 HBC 魔数，最终 HAP 再验证内嵌 HBC；hvigor 的重复 Metro bundler 明确禁用。
JS 版本、上报版本、清单版本来自上游桌面版本，versionCode 使用上游日期推导，不另立编码。
统一升版由根 scripts/version.mjs 同时更新手机 package.json、鸿蒙、Android 和 iOS 所有配置，
release:prepare 自动提交全部版本文件；不得要求先构建鸿蒙再打 Android/iOS 才能取得新版本。

鸿蒙模块 `entry` 只声明 phone；桌面 `electron` 声明 2in1/tablet，两者不交叠。
两端 minAPI 20 / targetAPI 26，统一 bundleName，英文 MonkeyAI、中文百智办公。
两端应用级 multiAppMode 也必须一致；保留桌面 multiInstance/maxCount=1 声明，仅在 2in1 生效。
官方 multiApp 先统一两端 pack.info，再签内层 HAP，原样替换回官方模板后签外层。
不得在 HAP 签名后再调用会重写 pack.info 的 multiApp，不得编辑已签 HAP 内容。

## 验证

手机独立运行 typecheck、Jest、ESLint；根打包测试验证版本、构建参数与合包约束。
真实 HAP 验收检查 module.json 的 buildMode/debug/API/version、内嵌 Hermes，
以及 `.app` 的两个 HAP 和 pack.info。没有签名与真机证据时，不宣称已完成安装或上架验收。

[PROTOCOL]: 变更时更新相关说明并检查父级 guidelines.md。
