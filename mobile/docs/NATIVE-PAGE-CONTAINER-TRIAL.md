# 原生页面容器试点

## 范围

先验证 Android 任务与对话、设置与子页面的 Fragment 容器；iOS 与鸿蒙不在本轮伪造支持。页面仍为 RN，所有页面共享 Application.ReactHost，每个 Fragment 持有独立 ReactSurface。

## 不可省略的接缝

1. 主 Surface 只启动一次认证、全局目录与路由服务；页面 Surface 不得再次运行 AppShell。
2. 页面上下文必须显式提供主题、安全区、键盘、可见状态。Fragment 隐藏不等于 RN 卸载，隐藏页面必须停止副作用或采样。
3. 原生栈负责前进、返回和页面释放，JS 只能提交导航意图及接收确认。系统返回与页面按钮须走同一入口，不能继续依赖两套栈。
4. Tab 常驻且按键稳定；账号切换清理所有旧页面，进程重建不恢复过期 ReactSurface。
5. 模型、设备和 WebAuth 弹层继续保留原生 sheet 语义；WebView 内部返回优先，不能因试点改成整页。

## 验收

- 双机覆盖进入、返回、连续切换、系统返回、键盘、模型与设备选择、OAuth、账号退出和后台恢复。
- 无录屏 gfxinfo 与 atrace 和当前基线对照；保留动画，不以缩短或关闭动画掩盖问题。
- 只有通过上述接缝验证后才默认启用并交付 prod APK；不能把自定义 Fragment 动画等同于系统导航所有权迁移完成。

## 2026-11-03 试点结果

已实现 `NativePagePackage.kt` 的 Fragment + 独立 Fabric Surface，共用 ReactHost；JS 页面注册在 `MonkeyNativePage`，不重复启动 AppShell。通过 `NATIVE_PAGE_TRIAL=1` 显式构建启用，普通构建继续走原有 native-stack。

初次真机验证发现 `View.generateViewId()` 与 Fabric rootTag 冲突，已用隔离的高位容器 ID 修正；原生子树独立测量，页面可以显示并进入、返回。

无录屏、每类四次往返的探索性样本，P95（ms）：

| 场景 | 魅族基线 | 魅族试点 | 小米基线 | 小米试点 |
| --- | ---: | ---: | ---: | ---: |
| 任务与设置 | 61 | 36 | 42 | 40 |
| 设置与外观 | 42 | 93 | 16 | 25 |
| 任务与对话 | 40 | 121 | 29 | 77 |

结论：不能默认推广。独立 Surface 冷挂载、销毁增加了子页和对话长帧。此样本不是严格 A/B 基准，页面日期与缓存变化，Tab 转场可见性及实际路径还需逐帧验收，不能把 Tab 数字降低宣称为性能改善。

当前实现仅验证容器技术路径，**不是完整方案2迁移**：业务路由意图仍来自 AppShell；Tab 常驻、页面焦点与生命周期通知、原生 sheet、快速连点与进程恢复尚未完成。不得将此试点当作功能完整的导航替代品。

下一阶段先明确原生栈意图/回执协议，并验证按需预创建 Surface、保留 Tab 的内存预算及首帧就绪后再转场；不继续盲目替换全局导航。

## 鸿蒙 ArkUI Navigation 试点

鸿蒙改用 ArkUI `Navigation` + `NavPathStack` 承载页面，RN 页面在 `NavDestination` 中各自一个 `RNSurface`，共用 `RNApp` 创建的 RNInstance；JS 通过 `MonkeyNativeNavigation`（ArkTS + CPP 双端注册）提交导航意图，页面就绪由 `NavDestination.onShown` 回执，对话内容等回执后再挂载。

已修正“进入有动画、返回硬切”的原因：根 tab 在 navBar 中，不在栈里，旧实现把返回根当成切换 tab 并 `clear(false)`。现在栈非空时按返回调用 `clear(animated)`，栈内目标用 `popToIndex(index, animated)`。

构建通过，未签名 HAP 可交付；尚无鸿蒙真机验证，手势返回、键盘、快速连点与内存占用仍需实测，不得宣称已通过。

## 底部系统导航栏透明

问题不在系统栏本身：导航栏一直是透明的，是 App 根容器按 `insets.bottom` 统一留了底部空间，那一段只涂页面底色，列表滚到边界被硬切，看起来像多了一条不透明导航栏，且内容无法铺到屏幕底。

改法：根容器只让键盘（`keyboardPad`），系统导航区交给贴底元素自己处理，新增 `useBottomBarInset()`（键盘弹起时归零，避免与根容器重复让位）。应用到对话输入卡片、新建任务操作区、账号页底部按钮、安装引导底部说明、工作区终端输入栏。任务/项目/设置的列表本来就用 `dockInset` 留白，无需改动。

Android 另在 `MainActivity.onCreate` 显式把 `navigationBarColor` 写成透明并关闭 `isNavigationBarContrastEnforced`（系统对比蒙层会给浅色内容垫一层灰），不依赖 RN 的默认开关。

真机（魅族、小米）截图确认：任务列表与对话内容现在一直铺到屏幕底，手势条直接压在内容上，没有断开的色带。

## 鸿蒙键盘双层让位

鸿蒙真机截图：键盘弹起后输入卡片被抬到离键盘很远的位置，中间空出一大块。

原因：`RNApp` 的根节点声明了 `expandSafeArea([KEYBOARD])`，铺到键盘下方；而 `NativeNavigation` 是它的兄弟节点，没有这个声明，键盘弹起时被 ArkUI 压扁。JS 的 `NativePage` 又按键盘高度补了一次 padding —— 原生缩一次、JS 再让一次，两层叠加。

改法：`NativeNavigation` 根节点同样声明 `.expandSafeArea([SafeAreaType.KEYBOARD])`，原生层始终铺满，由 JS 的 padding 统一让位，两边只让一次。

### 后续真机反馈：上述 expandSafeArea 修复无效

给 Navigation 以及 Index 根 Stack 添加 expandSafeArea 后，用户均确认现象未改善。此前把窗口/页面缩小认定为唯一原因不充分：本次 hdc 的 WindowManagerService 仍显示应用窗口完整为 1080×2440。

SDK `UIContext.setKeyboardAvoidMode` 契约说明默认是 OFFSET（根据输入框位置移动页面）；RESIZE 下 expandSafeArea(KEYBOARD) 不生效。因此扩展布局不能代替关闭自动键盘避让。

本轮改为 Index.onPageShow 显式 `setKeyboardAvoidMode(KeyboardAvoidMode.NONE)`，保留 NativePage 的 JS 键盘让位，删除前两轮增加的 expandSafeArea。增加 `MonkeyKeyboard` 原生模式前后日志及 `native-page-keyboard` 的页面高度/键盘高度/padding 日志。待用户签名覆盖后，用设备日志与布局树验证；构建通过不等于真机已修复。
