# 鸿蒙窗口标题栏：拖动与三键

MonkeyAI 在鸿蒙上没有标题栏、窗口拖不动。本文记录根因与方案。

## 一、为什么拖不动

三个原因叠加，任意一个都足以让"像 Windows 那样拖动"失效：

**1. `titleBarStyle: 'hidden'` 连带关掉了原生拖动**

渲染层的标题条依赖 `titleBarStyle: 'hidden'`。鸿蒙适配层收到后调用 `setUseNativeFrame(false)`，
而这个方法里把三件事一起设成 false：

```ts
// web_engine/src/main/ets/adapter/AppWindowAdapter.ets:481
setUseNativeFrame(id: number, useNativeFrame: boolean) {
  windowClass?.setWindowDecorVisible(useNativeFrame);
  windowClass?.setWindowTitleButtonVisible(useNativeFrame, useNativeFrame, useNativeFrame);
  windowClass?.setWindowTitleMoveEnabled(useNativeFrame);   // ← 拖动跟着被禁
}
```

所以隐藏原生装饰的同时，**原生标题栏拖动也被关了**。

**2. `-webkit-app-region: drag` 不生效**

这个 CSS 在 Electron 里走的是 `NativeWindow::NonClientHitTest` 返回 `HTCAPTION`。
但鸿蒙的 `native_window_views_ohos.cc` 只有 33 行，只实现了 `SetWindowButtonVisibility`，
没有覆盖 hit test，所以渲染层标记的拖动区域不会被平台识别。

**3. `titleBarOverlay` 不支持，标题栏高度是 0**

`packages/ui/src/styles/theme.css` 里：

```css
--titlebar-height: env(titlebar-area-height, 0px);
```

`titlebar-area-height` 这个 CSS 环境变量由 `titleBarOverlay` 注入，而官方 API 文档标注
`win.setTitleBarOverlay` **不支持**。于是变量取到 fallback `0px`，页面顶到窗口最上面，
**没有预留任何标题栏空间**。

## 二、方案

鸿蒙 SDK 给了官方出路（`@ohos.window.d.ts` 里 `setWindowTitleMoveEnabled` 的说明）：

> When this capability is disabled, you can use **`startMoving()`** to move the window by
> dragging in the application's **hot zone**

即：关掉原生标题栏拖动后，用 `startMoving()` 在应用自绘的热区里拖动。

但 `startMoving()` 有两个前置条件：

1. **需要 ArkTS 侧的 window id**。适配层用的是 `abilityManager.getProxy(id)`，id 是创建窗口时的
   `window_id`（xcomponentId）。Electron JS 侧拿不到这个值——`win.getMediaSourceId()` 走的是
   aura window id（`content::DesktopMediaID`），两者不是一套。
2. **文档要求必须在 `onTouch`（`TouchType.Down`）回调里调用**。我们从渲染层 mousedown 出发，
   经 IPC + `callArkTSFunction`（内部投递到 `base::ThreadPool`）到 ArkTS，已经不在触摸回调栈里。

所以 `startMoving()` 这条官方路径在当前产物层接不上（要用它得改 ArkTS 适配层 + C++ 绑定）。

**实际采用的方案：纯 Electron API，主进程跟随光标。**

```
渲染层 mousedown（标题条）
   ↓ ipcRenderer.send('ohos:titlebar:drag-start')
主进程记录「光标 - 窗口左上角」偏移
   ↓ 每 33ms
screen.getCursorScreenPoint() → win.setPosition(光标 - 偏移)
渲染层 mouseup / window blur → 'ohos:titlebar:drag-end' 停表
```

用**真实光标位置**反推窗口位置，而不是累加 mousemove 的位移——渲染进程卡顿不会让窗口落后于指针。

### 为什么是 33ms 而不是 16ms

`win.setPosition` 在鸿蒙上落到 `AppWindowAdapter.setBounds`：

```ts
windowClass.moveWindowToAsync(bounds.left, bounds.top)
  .then(() => windowClass.resizeAsync(bounds.width, bounds.height))
```

两个都是异步调用且会排队。每帧一次会在窗口跟不上指针时积压。
所以按 30fps 采样，并对相同坐标去重（光标没动就不发）。

## 三、改动清单

改动都在 `monkeyai-desktop`（新增功能，不是平台适配补丁）。

| 文件 | 改动 |
|---|---|
| `apps/desktop/src/main/titlebar-ohos.ts` | **新增**。拖动会话 + 三键 IPC，仅 `platform === 'ohos'` 注册 |
| `apps/desktop/src/main/ipc.ts` | `trustedWindow` 接受 `IpcMainEvent \| IpcMainInvokeEvent`（send 与 invoke 共用） |
| `apps/desktop/src/main/index.ts` | `onReady` 里调 `setupOhosTitlebar()` |
| `apps/desktop/src/preload/index.ts` | 鸿蒙下额外暴露 `window.ohosTitlebar`（不塞进 HostApi 契约） |
| `apps/web/src/app/ohos-titlebar-api.ts` | **新增**。通道类型 + 标题栏高度常量 |
| `apps/web/src/app/ohos-titlebar.tsx` | **新增**。自绘标题条：拖动区 + 最小化/最大化/关闭 |
| `apps/web/src/app/main.tsx` | 用 `<OhosTitlebar />` 替换原空 div |
| `apps/web/src/app/styles.css` | `html.ohos-titlebar` 下固定高度 37px；三键样式 |

### 关键设计

**高度 37px** 取自客户端 `kTitleBarHeightVP.kDefault = 37`，与 ArkTS 侧的 XComponent 偏移一致。

**平台识别不依赖 `process.platform` 的类型**：Electron 的 `Platform` 类型不含 `'ohos'`
（运行时确实返回 `'ohos'`），所以用 `(process.platform as string) === 'ohos'`。

**其他平台零影响**：`setupOhosTitlebar` 在非鸿蒙直接 return，不注册任何通道；
渲染层拿不到 `window.ohosTitlebar` 就渲染原来的空条，高度仍由 `env(titlebar-area-height)` 决定。

**三键复用标准 API**：`win.minimize()` / `win.maximize()` / `win.unmaximize()` / `win.close()`，
其中 `close()` 走项目原有的「收进托盘」逻辑，与应用行为一致。

## 四、验证方式

```bash
# 重新构建产物（改了源码必须做，只改二进制不用）
./scripts/build-app.sh

./scripts/build-hap.sh monkeyai
./scripts/sign-hap.sh
hdc install -r ohos_hap/electron/build/default/outputs/default/electron-default-signed.hap
```

验证点：

1. 窗口顶部出现 37px 高的标题条，页面内容下移，不再顶到窗口边缘
2. 按住标题条空白处拖动 → 窗口跟随指针移动
3. 双击标题条 → 最大化 / 还原
4. 三个按钮依次为：最小化、最大化（还原）、关闭；关闭与窗口 hover 效果正确
5. 最大化状态下按钮图标应切换为「还原」
6. 拖动到一半松开、或拖动时切走窗口 → 窗口立即停止跟随，不会"粘"在指针上

## 五、已知风险

**1. 跟手性未经真机验证**

`moveWindowToAsync` + `resizeAsync` 的双异步链路可能带来延迟。首帧到窗口实际移动之间
有一段不可观测的异步延迟，快速拖动时可能感觉"慢半拍"。

若实测不佳，可选改进：
- 降频到 20fps 并做一阶滤波
- 改走 `startMoving()`（需要改 ArkTS 适配层暴露不带 id 的绑定 + 解决 onTouch 上下文限制）

**2. 最大化状态的双击判定**

用 `event.detail === 2` 判断双击。若用户在双击的第二次 mousedown 前已经开始拖动，
可能出现「拖了一下又最大化」。真机验证后如需可改为延时判定。

**3. 多显示器 / DPI**

`screen.getCursorScreenPoint()` 与 `win.getPosition()` 都用 DIP 坐标，正常情况下自洽。
但在混合 DPI 的多屏环境里，跨屏拖动可能有偏移，需要实测。
