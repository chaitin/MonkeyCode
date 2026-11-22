# 原生页面栈接入

页面转场已从 App 的双层 Animated.View 改为 React Navigation native-stack，底层使用 react-native-screens。页面头部、全局底栏和根容器的键盘/安全区让位保持原结构。

## 依赖与三端分流

依赖集中在根 package.json，不拆三份 node_modules：

- 公共导航：`@react-navigation/native@7.5.1`。
- Android/iOS：`@react-navigation/native-stack@7.3.22`、`react-native-screens@4.17.1`。
- 鸿蒙：`@react-native-ohos/native-stack@7.4.0-beta.13`、`@react-native-ohos/react-native-screens@4.9.1`。

Metro 已通过 createHarmonyMetroConfig 读取 harmony.alias，仅在 harmony 平台重定向后两个包。不要在业务组件里导入 @react-native-ohos 包，也不要用 npm alias 覆盖所有平台的原库。

鸿蒙适配包基线为 RNOH 0.82；本工程实际安装的 RNOH/CLI 为 **0.84.4**，未更换到本机源码仓库的 0.84.3。已经在 0.84.4 下通过 C++、ArkTS 编译和 unsigned HAP 构建，但这不代表官方承诺支持，也不代表已完成鸿蒙真机回归。

## 路由规则

`src/ui/RouteNavigator.tsx` 承接现有 Route，`src/ui/native-navigation.ts` 决定原生栈动作：

1. 启动或登录进入任务页时 reset，避免返回启动页/登录页；切账号用账号键重建栈，避免串页。扫码配对页根据来源增加一层，`returnTo` 保留首次引导或独立账号管理及原对话；取消直接回来源，成功登录 reset。系统相机冷启动链接暂存到恢复完成后处理，避免被首屏路由覆盖。`intro`（以及不带 `returnTo` 的 `accounts`）的路由带 `reset`，从弹层回到它们时原生会移除并重建整页；页面里为弹层准备的回调闭包随旧实例失效，所以「关闭弹层后继续」的动作必须改走路由参数交给重建后的页面（扫码指南用 `autoScan`，见 `ScanLoginButton` 的 `onRescan`），不能直接调用旧实例里的异步方法。
2. 空白新建与已有任务统一为一个主页面 key；抽屉选择任务只替换路由参数，不 push、不做页面转场。同一设备下标题栏与原生输入框持续挂载，只按会话键重建消息区；草稿、附件与临时审批状态按任务保存，异步回调只更新来源任务。设置、外观、模型、模型表单、角色、独立账号管理、工作区及项目/目录选择等二级页继续 push/pop。设置返回保留进入前的任务上下文与草稿。账号管理从用户切换菜单独立进入，路由 `returnTo` 记录原对话；按钮和边缘返回直接回到该对话，不经过设置；登录根页仍清空认证历史。
3. 平级或历史中不存在的返回目标 replace，不堆积 tab 历史；同页参数更新用 replaceParams，避免新任务继承旧任务未提供的 cwd、title 等字段。
4. 主对话关闭页面返回手势，物理返回不清空当前任务；二级页的原生手势 dismiss 通过 onStateChange 同步 App 路由，仍保留多选优先和双击退出规则。
5. 精简动效设 animation=none；多选关闭原生返回手势。设置及普通详情使用原生 card + slide_from_right，保留水平边缘返回手势；任务内容切换不做转场，其余平级页面使用 fade。不再使用旧的 300ms JS 曲线。

三端共用 `ConversationDrawer` 与 `TaskSidebar`：侧栏固定在底层，对话浮层水平移动并等比缩小到 90% 高度，动态四角圆角最大 36；内容持续挂载。仅 iPhone 使用原生模糊，其它平台在拉开 80% 后开始淡出至 30% 不透明度。动画均使用弹簧，安卓单独使用更快的参数。双向 Pan 处理开合，输入区和横向内容声明触摸归属，避免父级抢占。切换任务先在消息区域绘制 loading 层，再选择目标任务并收起侧栏；点击当前任务仅收起，二级页操作等待归位后导航。

鸿蒙的 ArkUI Navigation 保留，但抽屉不包主 Surface 中的空导航占位。`App` 提供共用 `renderMainPage` 包装，`HarmonyPageNavigator` 仅对 `tasks`（包含 chat/newTask）将抽屉与页面一起发布给独立 `MonkeyNativePage` Surface；设置、工作区和 sheet 保持独立原生页面。发布闭包更新会通知已挂载 Surface，让栈底主页面使用最新设备、账号与回调。旧 `TaskDrawer` Modal 分支及外部淡出进度链路不再使用。不新增逐帧 ArkUI 桥接或第二套抽屉动画。T2 的 JS 宿主/手势回归不代表鸿蒙真机已验收，需验证原生裁剪、合成、手势竞争和设备弹层往返。

独立主页面通过 `drawer-gesture.tsx` 共享外层侧栏手势和 UI 线程触摸归属。表格、代码块与输入区在触摸起点声明归属；外层 Pan 在激活前检查并失败，不依赖跨 React 根或原生手势域的失败关系。普通消息保留侧栏手势，表格上纵向滚动继续由消息列表处理；独立 sheet 不接入该作用域。

独立原生页面的安全区由未变换的 App 根通过 `window-safe-area.tsx` 共享；主页面右滑时不按缩放后的可见区域重算安全区，保持状态栏留白、内容高度和滚动位置稳定。旋转或窗口尺寸改变仍更新真实窗口数据；独立弹层使用自己的安全区 Provider。

保留在栈里的页面仍是已挂载状态，新增页面若启动轮询或订阅，需要明确其离焦行为。此接入不启用全局 freeze。

## 原生配置

- Android：screens 自动链接；MainActivity 使用 super.onCreate(null)，防止旧 Fragment 恢复到另一棵 React 树。 原生页面的 `NativePageContainer` 逐帧消费 IME insets；按窗口坐标计算剩余遮挡，已被系统缩小的窗口不会重复避让。弹层和遮罩挂在窗口独立容器，退出时完整卸载，避免继承对话浮层的位移、缩放、透明度或模糊。
- iOS：screens 自动链接，需在 macOS 执行 pod install 并重新构建。仅刷新 JS 无法加载新原生组件。
- 鸿蒙：screens 不支持自动链接，因此在 harmony/oh-package.json5 添加 HAR，手工配置 CMake、C++ PackageProvider 和 ETS PackageProvider。沿用已有 RNOH overrides，指向工程安装的 0.84.4 HAR。不要编辑自动生成的 RNOHPackagesFactory。

鸿蒙 screens 的 RNOHPackage 自带组件 builder 注册，不需要在 RNApp 重复注册 RNSScreen。Navigator 传入鸿蒙扩展 isPreventKeyboardPopUp=true；独立页面 Surface 由 NativePage 自行让出键盘。

## 补丁

`pnpm-workspace.yaml` 注册 `patches/@react-native-ohos__react-native-screens@4.9.1.patch`。补丁只移除 Metro/ESM 入口对未使用的实验性 GestureDetectorProvider 的导出。否则该入口会强制解析 Gesture Handler 与 Reanimated，尽管 native-stack 不使用实验性 JS 手势转场。

因此必须使用 pnpm 安装并保留补丁配置；若未来需要 goBackGesture/实验性 JS 手势，再完整接入对应依赖，不要直接删除补丁后上线。

### Android 返回时内容提前消失

另有 `patches/react-native-screens@4.17.1.patch`，只修改 Android Fabric 的退场视图保留时序，不修改 JS 导航 API、iOS 或鸿蒙实现。

旧版 `NativeProxy.notifyScreenRemoved` 在 mounting coordinator 线程收到通知后，通过 `screen.post` 异步执行 `startRemovalTransition()`。但 UI 线程上的 Choreographer 挂载批次可能先运行，先把页面子视图全部删除。此时原生转场仍继续执行，显示的却只剩页面背景。USB 魅族 18 上的诊断日志确认过这个顺序：09:12:32.751 删除 children，09:12:32.769 才执行 posted 回调，届时 childCount 已为 0；正常次数则是先保留 children 再删除。

补丁在通知线程只把弱引用放入线程安全队列，在 Fabric `UIManagerListener.willMountItems`（UI 线程、挂载批次执行前）统一启动退场保留。既不依赖消息队列与帧回调的先后，也不从后台线程触碰 Android View。模块销毁时移除 listener 并清空队列，原有动画结束清理机制保持不变。使用了 RN 0.84 的内部实验性 UIManager 生命周期接口，升级 RN/screens 时需要重新检查接口与事件顺序。

原生回归测试：

```sh
# android 目录执行；验证队列消费先于卸载、线程间传递及失效清理
./gradlew :app:testReleaseUnitTest --tests '*RemovalTransitionQueueTest'
```

2026-10-31：Release 已在 USB 魅族 18 安装；录屏对照后，连续设置往返 12 次、对话往返 10 次未观察到原来的提前清空。保留原生动画，不使用固定等待时间，不升级三端依赖版本。临时诊断日志未打入最终补丁。


### 底部弹层也走原生栈（T27）

模型选择与设备切换不再是自绘 Modal：它们是原生栈里的 `sheet` 路由，
`presentation: 'formSheet'` + 列表 `sheetAllowedDetents: 'fitToContents'`（授权浏览器保留 `[0.92]`）+ `sheetGrabberVisible` +
`animation: 'slide_from_bottom'`。Android 上由 Material BottomSheetBehaviour 承载，
iOS 上是 UISheetPresentationController，拖拽与退场都由系统处理。

三点约定：

1. **弹什么放在 store，不放路由参数**：`src/store/sheets.ts` 存请求与选中回调——
   页面里的闭包不能序列化进 `navigation` 的 params；params 仅保留弹层种类，保证退场时不会改变尺寸模式。App 看到请求就 push `sheet`，
   选中后先回退路由。
2. **请求要等退场动画结束后再清**：`route.name` 一旦离开 `sheet` 才 `closeSheet()`，
   `pageFor` 读的是 `sheet ?? lastSheet`，否则 pop 动画里会看到一块空白。
3. **鸿蒙使用 ArkUI 弹窗目的页**：`NavDestinationMode.DIALOG` 保留下层主页面，
   原生 `Stack` 绘制全屏暗遮罩，内部透明 Surface 铺满 100% 视口，不再添加
   92% 高度、不透明底色或第二套圆角（T26）。`SheetPanel` 独自管理底色、圆角、
   安全区和面板高度：设备/模型列表按自然内容高度、最多 60% 屏高，授权页最多 92%，
   二者同时受键盘/窗口缩小后的真实可用高度约束。
   遮罩点击由 JS 透明区域处理，经 `setSheetDismissHandler` 返回导航宿主；
   授权页不接遮罩关闭。弹层作为独立目的页，不继承 T2 对话抽屉的位移和缩放。

2026-10-31：USB 魅族 18（Android 13）实测设备弹层与模型弹层打开、选中回传、关闭均正常。


## 鸿蒙侧的原生模块登记（白屏排查第一步）

`harmony/entry/src/main/ets/PackageProvider.ets` 是鸿蒙原生模块的唯一注册点。
一个 RN 原生库要在鸿蒙上可用，必须同时具备三样，缺一样不会编译失败，只会**运行时白屏**：

1. npm 侧的鸿蒙移植包（提供 `harmony/*.har`），例如 `@react-native-ohos/react-native-safe-area-context`；
2. `harmony/oh-package.json5` 里指向那个 `.har` 的 `file:` 依赖；
3. `PackageProvider.ets` 里 `new` 出它的 Package 类。

当前已登记：`screens`、`safe-area-context`、`async-storage`。

版本要跟 RNOH 对齐：`@react-native-ohos/*` 的 4.x / 5.6.4 / 2.2.x 那几版
按旧版 RNOH 的 Package 基类写，装到 RNOH 0.84.4 上会报
`Property 'createWrappedCustomRNComponentBuilderByComponentNameMap' is missing`。
可用组合是 `safe-area-context@5.6.5` + `async-storage@3.0.0`，
两者从这一版起都是 **default export**，按 default 引入。

**`SafeAreaProvider` 是 App 的根组件**，缺 safe-area 包时整个界面渲染不出来——
真机表现就是「打开应用白屏」，而 HAP 里其实有 JS bundle。判定方法：

```sh
hdc shell hilog -x | grep -E "Couldn't provide turbo module|ComponentJSIBinder"
```

出现 `Turbo Module 'RNCSafeAreaContext' not found` /
`Couldn't find ComponentJSIBinder for: RNCSafeAreaProvider` 就是这一类。
对照上表补齐三样后重新 `pnpm build:harmony`，不需要改 JS。

## 鸿蒙端 screens 的 spec 重定向（白屏 / Render Error 的第二个坑）

修好原生模块登记之后，还可能撞上 `react-native-screens` 的版本错位：

```
Tried to register two views with the same name RNSScreenContentWrapper
Cannot read property 'ScreenStack' of undefined
```

原因：`@react-native-ohos/react-native-screens@4.9.1` 只移植了组件，复用的上游组件
（`react-native-screens/src/components/*`）会 import 上游自己的
`src/fabric/*NativeComponent`，而鸿蒙包里还有一份 `src/specs/*NativeComponent`。
同一个原生组件名被 `codegenNativeComponent` 注册两次，模块 exports 停在半成品，
native-stack 读 `ScreenStack` 就是 undefined。

修法在 `metro.config.js`：harmony 平台下把上游那份 spec 指到鸿蒙包的 spec
（两边逐字相同，只有文件名不同）。只包一层 RNOH 的 `resolveRequest`，
不覆盖它——那是别名切鸿蒙移植包的地方。

新增这类错误时先跑：

```sh
node scripts/rn.mjs bundle-harmony --dev false --bundle-output /tmp/x.js
grep -c "RNSScreenContentWrapper" /tmp/x.js   # 每次注册出现 2 次（类名 + get），4 次即重复
```

## 鸿蒙凭据存储：Asset Store Kit

鸿蒙没有 `react-native-keychain` 的移植包，凭据存储自己实现：

| 层 | 位置 |
|---|---|
| ArkTS TurboModule（ASSET） | `harmony/entry/src/main/ets/keychain/MonkeyKeychainTurboModule.ets` |
CPP 侧胶水 | `harmony/entry/src/main/cpp/MonkeyNativePackage.h` |
| Package 注册 | `harmony/entry/src/main/ets/keychain/KeychainPackage.ets` |
| JS 平台边界 | `src/native/keychain.ts` → `platformKeychain()` |
| 消费方 | `src/lib/secure-store.ts`（三端共用同一份逻辑） |

用的是 **Asset Store Kit（ASSET）**：系统级关键资产存储，AES256-GCM、
密钥在 HUKS、按 appId 隔离，语义与 keychain 对等。接口形状做成
`setGenericPassword / getGenericPassword / resetGenericPassword / hasGenericPassword`，
`service` 直接当 ASSET 的 ALIAS。

三点实现约定：

1. **`isUnsupportedPlatform()` 不再把鸿蒙判成不支持。** 之前那一刀切让登录直接抛
   `secure_store_unavailable`。真正不可用的判据是 `platformKeychain()` 返回 null
   （原生模块没注册上），由 `secure-store` 判空后报错。
2. **注入 `keychain: null` 与「不传」是两回事**，构造函数用 `'keychain' in options`
   区分：不传要自动解析平台实现，显式 null 表示这个平台没有实现。
3. **访问控制用 `DEVICE_FIRST_UNLOCKED`**：冷启动恢复登录不需要用户当场解锁。
   若改成「解锁状态才可访问」，自动登录会经常失败。

不需要额外权限：`IS_PERSISTENT` 保持默认 false（卸载应用即清除凭据），
所以不用申请 `ohos.permission.STORE_PERSISTENT_DATA`。

## 鸿蒙 TurboModule 必须两侧注册

这是最容易踩的一个坑：**只在 ArkTS 侧注册不够**。

```
Couldn't find Turbo Module on the ArkTs side, name: 'MonkeyKeychain
Suggestions:
Have you linked a package that provides this turbo module on the CPP side?
```

后半句就是答案。RNOH 的创建链路是：

1. 先在 ArkTS 侧问 `hasModule(name)` —— 这一步只写了 ArkTS 就会返回 true；
2. 再让 CPP 侧的 `TurboModuleFactoryDelegate` 创建它 —— 这里没有就抛上面那条。

所以一个纯 ArkTS 模块（不含业务逻辑的 C++）也要补一层 CPP 包装：

| 位置 | 内容 |
|---|---|
| `harmony/entry/src/main/cpp/MonkeyNativePackage.h` | `ArkTSTurboModule` 子类 + 方法表 + `TurboModuleFactoryDelegate` + `Package` |
| `harmony/entry/src/main/cpp/PackageProvider.cpp` | 把这个 Package push 进 `getPackages()` |

方法表要逐个登记，返回 Promise 的用 `ARK_ASYNC_METHOD_METADATA(name, argc)`，
`argc` 是 JS 调用时的实参个数，写错会在调用时报参数不匹配。

验证编进去了没有：

```sh
nm -D harmony/entry/build/default/intermediates/cmake/default/obj/arm64-v8a/librnoh_app.so \
  | c++filt | grep MonkeyKeychain
```

另一个容易踩的点：ArkTS 侧注册 TurboModule 用 `createAnyThreadTurboModuleFactory()`
（与 `@react-native-ohos/async-storage` 一致），不要用
`getAnyThreadTurboModuleFactoryByNameMap()` —— 后者在 RNOH 0.84.4 上实测不生效。

## 鸿蒙的 polyfill 包要用 @react-native-ohos 版

登录用到 `crypto.getRandomValues`（PKCE 的 code_verifier），Hermes 不提供，
靠 `react-native-get-random-values` 这个 polyfill。上游包在鸿蒙没有原生实现，
`TurboModuleRegistry.getEnforcing('RNGetRandomValues')` 会直接抛：

```
Invariant Violation: TurboModuleRegistry.getEnforcing(...): 'RNGetRandomValues' could not be found
```

做法与 screens 相同——**两个包并存，靠 Metro alias 分流**：

| 平台 | 实际加载 |
|---|---|
| Android / iOS | `react-native-get-random-values`（有 podspec 与 android/build.gradle） |
| 鸿蒙 | `@react-native-ohos/react-native-get-random-values`（有的 `harmony.alias` 指向同一个包名） |

`index.js` 里仍然 `import 'react-native-get-random-values'`，不要直接写
`@react-native-ohos/...`：那一份没有 podspec，iOS 自动链接会跳过。

CDP 侧由 `@react-native-ohos` 包的 `.har` 提供，hvigor 构建时自动写进
`autolinking.cmake` 与 `RNOHPackagesFactory.h`；ArkTS 侧仍要在
`ets/PackageProvider.ets` 里 `new RNGetRandomValuesPackage(ctx)`。

## 鸿蒙 WebSocket 不上报子协议

ACP 连接走 WebSocket，握手时客户端提出 `monkeyai.v1` 子协议并要求服务端回选同一个。
RNOH 的 `WebSocketTurboModule` 在 open 事件里把协议写死成空串：

```ts
ws.on('open', (data) => {
  this.ctx.rnInstance.emitDeviceEvent('websocketOpen', { id: socketID, protocol: '' });
});
```

而鸿蒙的 `@ohos.net.webSocket` 其实是给了协商结果的（`on('open')` 回调的
`value.protocol`，API 12+），只是 RNOH 没读。这一点无法打补丁修：
`react_native_openharmony.har` 是预编译产物，改 `src/` 里的 .ts 不会重新编译。

`src/acp/transport.ts` 因此按两种情形分开判定：

| `ws.protocol` | 判定 |
|---|---|
| 非空且不等于 `monkeyai.v1` | `protocol_mismatch`，关连接（真错） |
| 空串 | 放行并记 warn（运行时不上报，不是没协商） |

放行的依据：按 RFC 6455，服务端不接受客户端提的子协议时会直接拒绝握手，
连接 open 了就说明协商成功。

## 打包必须传 `--dev false`

`bundle-harmony` 的 `--dev` **默认是 true**。只写
`bundle-harmony --js-engine hermes` 会产出 dev bundle，而外层
`hvigorw assembleHap -p buildMode=release` 仍然是 release 打包 ——
结果是「release 的 HAP 里装着 dev 的 JS」。

后果不止是包大：

| 项 | dev bundle | 生产 bundle |
|---|---|---|
| `__DEV__` | true | false |
| LogBox | **装上**，`console.warn` 弹黄色 toast | 不装 |
| React / Scheduler | `*.development.js` | `*.production.js` |
| minify | 关 | 开 |
| hbc 体积 | 4.75 MB | 3.22 MB |

黄色 toast 就是这么来的：`__DEV__` 为 true 时 `LogBox.js` 里那个
`if (__DEV__)` 分支才成立，LogBox 才会接管 `console.warn`。
它不是我们的日志封装的问题，改 `log.warn` 只能绕开症状。

判定当前包是不是 dev：

```sh
strings harmony/entry/src/main/resources/rawfile/hermes_bundle.hbc \\
  | grep -c "_LogBoxNotificationContainer"
# 0 = 生产，>0 = dev
```

`pnpm dev`（Metro 调试）仍走 dev 模式，那条路径是对的；只有出包必须加 `--dev false`。

## 应用图标用分层图标

鸿蒙的图标有两种：

| | 单层（`$media:app_icon`） | 分层（`layered-image`） |
|---|---|---|
| 结构 | 一张 png | 前景 png + 背景 png + json |
| 显示 | 原图什么样就什么样 | **叠加后只取中间 2/3**（288 画布只露 192），再套系统遮罩 |
| 审核 | 应用市场标准 2.1.4.3.1 要求分层 | ✔ |

**必须用分层图标。** 应用市场审核标准 2.1.4.3.1 明确要求应用图标为分层图标：
前景与背景各 1024×1024，**禁止在资源里预先切圆角、禁止加内边距**，
背景层不允许有透明像素。系统运行时自己叠加两层、取中间 2/3、再套设备遮罩。

三份资源都在 `AppScope/resources/base/media/`：

```
foreground.png      1024×1024 RGBA，设计交付，主体满画布
background.png      1024×1024 RGB ，无 alpha
layered_image.json  {"layered-image":{"background":"$media:background","foreground":"$media:foreground"}}
```

**`app.json5` 和 `module.json5` 两处都要写 `"$media:layered_image"`。**
`module.json5` 里入口 UIAbility 的 icon 优先级高于 `app.json5`，只改后者不生效。

生成脚本 `scripts/generate-harmony-icons.py`（同样写手机工程与仓库根的
2in1 工程），源图是 `assets/app-icon-foreground.png` 与
`assets/app-icon-background.png`。改图标换源图后重跑，不要手改 png 和 json。

以前的版本用单层图标来绕开 2/3 裁切，前提是「品牌图自带圆角、满画布」；
审核标准下来后这条路走不通了，改为按规范交付两层资源。

验证：

```sh
# 1. 配置指向分层图标
unzip -p <hap> module.json | grep -o '"icon":"[^"]*"'
# 期望 $media:layered_image

# 2. 分层资源确实进了包
unzip -l <hap> | grep -E 'foreground|background|layered_image'

# 3. 两层尺寸与通道合规
python3 -c "
from PIL import Image
fg=Image.open('mobile/harmony/AppScope/resources/base/media/foreground.png')
bg=Image.open('mobile/harmony/AppScope/resources/base/media/background.png')
print(fg.size, fg.mode)   # (1024, 1024) RGBA
print(bg.size, bg.mode)   # (1024, 1024) RGB
"
```

## 返回键要拦在 @Entry 页面，不是 Ability

ArkUI 的返回键处理顺序是：

```
@Entry 组件的 onBackPress() → UIAbility.onBackPressed() → 系统默认（退出）
```

**只覆写 `UIAbility.onBackPressed` 是不够的**：单页面应用里没有上一页可回退，
ArkUI 在页面这一层就走完了默认路由逻辑，Ability 的回调根本轮不到。
表现就是「不管在哪按返回都直接退回桌面」。

正确做法是在 `pages/Index.ets` 的 `@Entry struct Index` 里实现：

```ets
onBackPress(): boolean {
  this.rnohCoreContext?.dispatchBackPress();
  return true;   // true = 页面自己处理；false = 走默认路由（这里就是退出）
}
```

`rnohCoreContext` 用 `@StorageLink('RNOHCoreContext')` 拿，与 RNApp 用的是同一个对象，
不需要 `AppStorage.get`（还能少一处拿到 undefined 的可能）。

`dispatchBackPress()` 会遍历所有 RNInstance 调 `onBackPress()` →
`emitDeviceEvent('hardwareBackPress')` → `callRNFunction('RCTDeviceEventEmitter', 'emit')`，
JS 侧 `BackHandler` 的全局监听器收到后按订阅顺序询问，全都不处理才 `exitApp()`。
`App.tsx` 里的 `createBackExitGuard` 就是最后那一层「再按一次退出」。

Ability 层的 `onBackPressed` 保留作兜底（例如页面尚未挂载时），两处都返回 true。

## 鸿蒙的附件选择与上传

鸿蒙没有 React Native 的通用文件选择器，自己实现了一个 TurboModule，
形状与 Android 侧完全一致（`pick` / `digest` / `upload` + 进度事件）：

| 层 | 位置 |
|---|---|
| ArkTS 实现 | `harmony/entry/src/main/ets/filetransfer/MonkeyFileTransferTurboModule.ets` |
| Package 注册 | `harmony/entry/src/main/ets/filetransfer/FileTransferPackage.ets` |
| CPP 胶水 | `harmony/entry/src/main/cpp/MonkeyNativePackage.h` |
| JS 平台边界 | `src/native/file-transfer.ts` 的 `fileTransferSupported()` |

用的系统 API：

| 能力 | API | 说明 |
|---|---|---|
| 选文件 | `picker.DocumentViewPicker(context)` | **必须传 context**，无参构造有概率拉起失败 |
| 读文件 | `fileIo.openSync(uri)` → `readSync(fd, buf, {offset, length})` | URI 由系统授权，不要自己拆路径 |
| 文件大小 | `fileIo.statSync(fd).size` | |
| SHA-256 | `cryptoFramework.createMd('SHA256')` 逐块 `update` | 附件上限 64 MiB，整块读会 OOM |
| 上传 | `http.createHttp()` + `RequestMethod.PUT` + `extraData: ArrayBuffer` | |
| 进度 | `ctx.rnInstance.emitDeviceEvent('MonkeyFileUploadProgress', …)` | |

三点约定：

1. **临时读权限在退到后台后失效**，所以上传时才 `openSync`，不依赖持久化授权。
2. **摘要必须流式**：256 KiB 一块喂给 `Md.update`。
3. 上传按服务端回读的 `Upload-Offset` 推进，本地计数只作兜底。

与云端/桌面端无关的一点：`fileTransferSupported()` 的判断是「平台 + 模块存在」，
之前只认 `android`，鸿蒙被当成没有选择器，附件入口直接被藏起来了。

## 三端的图片来源：文档选择器 ≠ 相册选择器

附件与头像用的是两个不同的选择器，不能混：

| 用途 | 选什么 | 为什么 |
|---|---|---|
| 附件（T16） | 文档选择器 | 要上传**原文件**，不复制、不限类型 |
| 头像（T11） | 相册选择器 | 照片在相册里，文档选择器翻不到 |

「翻不到」这句别一概而论——**各端文档选择器能否索引相册照片，我们没实测过**。

Android 的 `ACTION_OPEN_DOCUMENT` 带 `*/*`，确实会列出 DCIM / Pictures；
鸿蒙的 FilePicker 与 iOS 的 Files app 是否也包含相册，官方文档没有明确说明。
这一点待真机核对，不要凭一句「负责文件类型资源」就推断「翻不到相册」。

即便能翻到，独立「选照片」入口仍有价值：在文件浏览器里找照片要层层进目录，
比相册九宫格差得远。这是体验问题，不是能力有无。

三端各实现了一对方法：`pick()` / `pickImage()`。

| | 文档 pick() | 相册 pickImage() |
|---|---|---|
| Android | `ACTION_OPEN_DOCUMENT` + `takePersistableUriPermission` | 13+ `ACTION_PICK_IMAGES`，12 及以下 `ACTION_GET_CONTENT` + `image/*` |
| 鸿蒙 | `picker.DocumentViewPicker` | `photoAccessHelper.PhotoViewPicker` |
| iOS | `UIDocumentPicker(asCopy: true)` | `PHPickerViewController` |

**相册选完必须复制到应用私有目录**（`pickImage` 内部完成），三个理由：

1. 相册授权是临时的，进程结束后就读不到；头像要长期显示。
2. 用户删掉相册原图后头像会变空——头像本该是本机保存的配置。
3. 各端授权模型不同（Android content:// 持久授权、鸿蒙媒体库 URI、
   iOS security-scoped URL），复制后统一是 `file://` 私有路径，
   JS 侧完全不用关心平台差异。

两个实现坑：

- **鸿蒙的相册 URI 不能直接 `fileIo` 读**。它是 `file://media/Photo/...`，
  必须 `getAssets(按 URI 查)` → `MediaAssetManager.requestImageData`
  拿 ArrayBuffer 再落盘。用 `FAST_MODE`：头像不需要等高质量图生成。
- **iOS 的 PHPicker 不给文件 URL**，只给 `NSItemProvider`，
  要用 `loadDataRepresentation` 自己读 Data。好处是它跑在独立进程，
  **不需要 `NSPhotoLibraryUsageDescription`**。

## iOS 的附件选择与上传

与 Android / 鸿蒙同形：`pick` / `digest` / `upload` + `MonkeyFileUploadProgress` 事件。

| 层 | 位置 |
|---|---|
| Swift 实现 | `ios/MonkeyFileTransfer/MonkeyFileTransfer.swift` |
| ObjC 桥接 | `ios/MonkeyFileTransfer/MonkeyFileTransfer.m` |
| Pod 描述 | `ios/MonkeyFileTransfer/MonkeyFileTransfer.podspec` |
| 接入方式 | `Podfile` 里 `pod 'MonkeyFileTransfer', :path => './MonkeyFileTransfer'` |

**用本地 pod 而不是手改 project.pbxproj**：文件注册交给 CocoaPods，
以后增删源文件不用动工程文件。

三个与另外两端不同的地方：

1. **`asCopy` 必须为 true**。为 false 时拿到的是沙盒外的 security-scoped URL，
   要成对调用 `startAccessingSecurityScopedResource` / `stopAccessing…`；
   而我们的流程是「选完 → 用户打字 → 几分钟后才发送」，作用域没法可靠跨这么久。
   为 true 时系统把文件复制进本应用沙盒，全程可直接读（代价是多占一份磁盘，
   系统清理 temp 时回收）。
2. **走 legacy 模块而不是 codegen**。RN 0.84 在 bridgeless 下默认开启
   TurboModule interop（`RCTRootViewFactory.mm` 里 `RCTEnableTurboModuleInterop(YES)`），
   `RCT_EXTERN_MODULE` 注册的模块仍能被 `NativeModules.MonkeyFileTransfer` 取到，
   不必写 spec + 跑 codegen。等 RN 移除 interop 时再改写。
3. **`RCT_EXTERN_MODULE` 前面必须有 `@interface `**（宏自己会展开成
   `Foo : Super @end`）。写成 `@interface RCT_EXTERN_MODULE (Foo, Bar)`
   —— 多一个空格和括号 —— 编译不过。

`RCTEventEmitter` 的 observation 默认关闭（`_observationDisabled = YES`），
所以 JS 侧用 `DeviceEventEmitter` 监听也能收到进度事件，不需要 `startObserving`。

**这一步没有在本机验证过**：iOS 需要 macOS + Xcode + `pod install`。
改动只能做静态审查，实机测试待补。
## 远端附件：fileRef 与本地 uri 是两种东西

消息里的 file part 有两个来源，形状不同：

| 来源 | 字段 | 能不能直接渲染 |
|---|---|---|
| App 自己发的 | `uri`（本地 `file://` 或 `content://`） | 能 |
| 电脑端发的 | `fileRef`（设备上的路径），`uri` 为空 | **不能**——手机上根本没有那个文件 |

`fileRef` 形状（与设备端 `device.FileRef` 逐字对应）：

```ts
{ serverId, userId, machineId, sessionId, path }
```

要渲染得先换成一个有时效的下载 URL：

```
_monkeyai/files/link { fileRef, purpose: 'download', _meta: { operationId } }
  → { url, expires_at, expires_in }
```

**链接默认 5 分钟过期，所以不要缓存**：每次要展示就现签一次。缓存下来
反而会在几分钟后变成死链，表现是「刚打开时能看，过一会儿全变空白」。

### 两个曾经吞掉附件的地方

1. `normalizePart` 只读 `uri`，`fileRef` 直接丢掉 → 远端附件变成 `{ uri: '' }`。
2. `UserMessage` 的 `text` 只 `filter(part => part.type === 'text')`，
   file part 整个不参与渲染 → **用户自己发的图片也看不到**（T26）。

现在统一由 `src/components/AttachmentView.tsx` 渲染：图片内联、其它类型一行文件名、
换链接失败降级成文件名并标「无法加载」，不弹错也不留白块。

## 鸿蒙打包与签名

打包与签名分成两步：hvigor 只产出**未签名** HAP，签名由独立入口完成，
密码永远不进仓库、不进命令行历史文件。

```sh
# 1) 打未签名 HAP（含 JS 字节码）
pnpm build:harmony

# 2) 预检：材料齐不齐、Profile 包名与设备授权对不对（不需要密码）
pnpm sign:ohos --mode debug --check

# 3) 签名并装到设备（密码走环境变量）
OHOS_KEY_PWD=... OHOS_STORE_PWD=... pnpm sign:ohos --mode debug --install
```

产物：`dist/harmony/monkeyai-<版本>-ohos-arm64-<mode>.hap`，并附
`-certchain.cer` 与 `-profile.p7b` 两份校验输出。

`--mode debug` 是装设备用的档；`--mode release`（默认）签出来的是上架包，
装不进设备（只信任应用市场来源）。`--unsigned` 只改名不签名。
`--force` 可以跳过预检里的非致命项。

工具链不写死目录：`hap-sign-tool.jar` 依次从 `OHOS_SIGN_TOOL`、
`DEVECO_HOME`、PATH 里的 `hdc` / `hvigorw` 反推；`hdc` 也用 PATH 里的同一份。

材料位置：`signature` 是指向 `../monkeyai-desktop/signature` 的软链，
`.gitignore` 已忽略它。默认取 release 档的 `.cer` / `.p7b` / `monkeyai.p12`，
别名默认 `monkeyai`；都可用 `OHOS_CERT_PATH` / `OHOS_PROFILE_PATH` /
`OHOS_KEYSTORE_PATH` / `OHOS_KEY_ALIAS` 覆盖，`--debug` 切到 debug 档。

`-compatibleVersion` 取自 HAP 内 `module.json` 的 `minAPIVersion`（与
`compatibleSdkVersion` 同源），改 SDK 版本时不必改脚本。

包名（bundleName）三端与桌面端统一为 `com.chaitin.monkeyai`，签名材料直接共用。
`sign-ohos.mjs` 在签名前会核对 Profile 的 `bundle-name` 与 HAP 的 bundleName、
以及 debug 档下当前设备的 UDID 是否在 Profile 授权列表里——不一致就停下来说明原因，
不会等 hap-sign-tool 回一个错误码。

## 已验证与待验证

2026-11-06（T2/T26）：主页面复用抽屉与独立 sheet 的宿主/手势/尺寸/关闭回调回归通过；TypeScript 通过；149 个套件 / 1867 个测试通过（完整测试仍需 `--forceExit`，旧测试存在 teardown / 异步句柄清理报警）；lint 0 errors、3 条既有 warnings。生产 Hermes、ArkTS/C++ 及 unsigned HAP 构建成功，并核对 HAP 中包含本次生成的 Hermes 字节码。未签名、未安装、未做鸿蒙真机观感与触摸验收。

已验证：TypeScript；导航策略及真实导航容器的 push/pop、状态复用、原生 dismiss 同步与精简动效；Android debug APK；三端 JS 打包；鸿蒙 Hermes 字节码及 unsigned HAP（C++、ArkTS 均成功）。完整 Jest 套件需 --forceExit，仓库已有异步句柄未退出的问题未在本次扩展处理。

Android USB 设备初步走通任务/设置切换和设置→外观→返回。随后设备出现另一版本界面，停止操作，避免与其他调试会话冲突；不将后续操作计入本次验证。

仍需：macOS pod install/Xcode 编译与 iOS 手势真机；鸿蒙签名安装及实际切屏、键盘、草稿保留、快速连续返回；Android 草稿与连续切屏的独占设备回归。

常用命令：

```sh
pnpm install --frozen-lockfile
pnpm typecheck
pnpm exec jest --runInBand --silent --forceExit
pnpm run bundle:harmony
# 再在 harmony 目录 ohpm install / hvigor assembleHap
```


设备和模型列表共用 `SheetContent`：用头部与列表实测高度驱动自然尺寸，屏幕可用空间只约束长列表；数据增加、减少都更新同一个面板。iOS 原生内容 detent 自带底部安全区，JS 只补足最小边距，禁止再次叠加安全区。`screenFor` 对 sheet 直接渲染内容，避免主页面的 `flex: 1` 包装把短列表撑高。

扫码授权的原生时序由 `ios/MonkeyQrScanner/QrAuthorizationFlow.swift` 统一处理：权限回调先到时等待窗口重新激活，窗口先激活时继续等待授权，两者均完成才展示扫码页。相机初始化放在扫码页展示后的串行队列，失败时可安全关闭页面。桥接错误按 `code` 识别权限拒绝，不依赖本地化错误文案。

无需相机或 UI 自动化即可运行这个原生状态回归：

```sh
xcrun swiftc ios/MonkeyQrScanner/QrAuthorizationFlow.swift tests/native/qr-authorization.swift -o /tmp/monkeyai-qr-authorization-tests
/tmp/monkeyai-qr-authorization-tests
```
