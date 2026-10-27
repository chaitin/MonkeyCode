/**
 * [INPUT]: 仅依赖独立截图通道的类型契约。
 * [OUTPUT]: 明确拒绝不支持现代浏览器驱动的 Node 16 宿主。
 * [POS]: Win7 构建边界；保留原有截图通道，不将现代浏览器驱动和图像原生库带入兼容包。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
export const renderBrowserPreview: typeof import('../../../desktop/src/main/browser-preview').renderBrowserPreview = async () => {
  throw new Error('canvas_preview_browser_runtime_unsupported')
}
