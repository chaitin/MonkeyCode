/**
 * [INPUT]: 依赖宿主类型及共享原生标题栏高度。
 * [OUTPUT]: 提供 applyWindowChrome，在首帧前为桌面窗口按钮和拖动区域保留空间。
 * [POS]: 应用页面与原生窗口的布局边界；WebContentsView 不依赖浏览器专属的标题栏环境变量。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { DESKTOP_TITLEBAR_HEIGHT, type HostApi } from '@monkeyai/host-bridge'

export function applyWindowChrome(host: Pick<HostApi, 'kind'>): void {
  if (host.kind === 'electron') document.documentElement.style.setProperty('--titlebar-height', `max(env(titlebar-area-height, 0px), ${DESKTOP_TITLEBAR_HEIGHT}px)`)
  else document.documentElement.style.removeProperty('--titlebar-height')
}
