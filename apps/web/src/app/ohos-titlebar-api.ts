/**
 * [INPUT]: 依赖 preload 暴露的 window.ohosTitlebar（仅 OpenHarmony 存在）。
 * [OUTPUT]: 导出 ohosTitlebar 与 OHOS_TITLEBAR_HEIGHT，取得窗口控制桥接和标题栏高度。
 * [POS]: app 顶部的窗口标题条（OpenHarmony 专用）；其他平台渲染空条，靠系统标题栏。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */

/**
 * preload 在鸿蒙注册的窗口控制通道。类型放这里而不是 host-bridge：
 * 它只在 OpenHarmony 上有，不属于跨平台的宿主契约。
 */
interface OhosTitlebarApi {
  dragStart: () => void
  dragEnd: () => void
  minimize: () => void
  toggleMaximize: () => void
  close: () => void
  state: () => Promise<{ maximized: boolean }>
  watchMaximized: (listener: (maximized: boolean) => void) => () => void
}

export function ohosTitlebar(): OhosTitlebarApi | undefined {
  const api = (window as unknown as { ohosTitlebar?: OhosTitlebarApi }).ohosTitlebar
  // 只有主窗口能拿到 preload 注入的对象；内嵌浏览器/预览视图没有 preload，自然为 undefined。
  return api && typeof api.dragStart === 'function' ? api : undefined
}

/**
 * 鸿蒙的窗口标题条高度，vp。
 * 与客户端 AppWindowAdapter 里的 kTitleBarHeightVP.kDefault 保持一致，否则
 * 客户端的 XComponent 偏移和页面预留高度会对不上。
 */
export const OHOS_TITLEBAR_HEIGHT = 37
