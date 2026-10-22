/**
 * [INPUT]: 依赖宿主类型及共享原生标题栏高度。
 * [OUTPUT]: 提供 applyWindowChrome，按界面缩放换算原生窗口按钮和拖动区域的占位。
 * [POS]: 应用页面与原生窗口的布局边界；WebContentsView 不依赖浏览器专属的标题栏环境变量。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { DESKTOP_TITLEBAR_HEIGHT, type HostApi } from '@monkeyai/host-bridge'

export function applyWindowChrome(host: Pick<HostApi, 'kind'>): void {
  if (host.kind === 'electron') document.documentElement.style.setProperty('--titlebar-height', `max(env(titlebar-area-height, 0px), calc(${DESKTOP_TITLEBAR_HEIGHT}px / var(--ui-scale, 1)))`)
  else document.documentElement.style.removeProperty('--titlebar-height')
}
