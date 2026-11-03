/**
 * [INPUT]: 依赖宿主平台、共享标题栏高度和可用的 Window Controls Overlay 几何信息。
 * [OUTPUT]: 提供 applyWindowChrome、deviceTitlebarSide 与 subscribeWindowChrome；原生按钮几何优先，缺失时按平台回退。
 * [POS]: 应用页面与原生窗口的布局边界；WebContentsView 无覆盖区域时仍保留原生按钮占位。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { DESKTOP_TITLEBAR_HEIGHT, type HostApi, type HostPlatform } from '@monkeyai/host-bridge'

interface WindowControlsOverlay extends EventTarget {
  readonly visible: boolean
  getTitlebarAreaRect(): DOMRect
}

function windowControlsOverlay(): WindowControlsOverlay | undefined {
  return (navigator as Navigator & { windowControlsOverlay?: WindowControlsOverlay }).windowControlsOverlay
}

// -------------------- 设备入口与窗口按钮分置两端 --------------------
export function deviceTitlebarSide(platform: HostPlatform): 'left' | 'right' {
  const overlay = windowControlsOverlay()
  if (overlay?.visible) {
    const area = overlay.getTitlebarAreaRect()
    if (area.width > 0 && area.height > 0) {
      const left = area.x, right = window.innerWidth - area.right
      if (Math.abs(left - right) > 1) return left > right ? 'right' : 'left'
    }
  }
  return platform === 'darwin' ? 'right' : 'left'
}

export function subscribeWindowChrome(listener: () => void): () => void {
  const overlay = windowControlsOverlay()
  window.addEventListener('resize', listener)
  overlay?.addEventListener('geometrychange', listener)
  return () => {
    window.removeEventListener('resize', listener)
    overlay?.removeEventListener('geometrychange', listener)
  }
}

export function applyWindowChrome(host: Pick<HostApi, 'kind'>): void {
  if (host.kind === 'electron') document.documentElement.style.setProperty('--titlebar-height', `max(env(titlebar-area-height, 0px), calc(${DESKTOP_TITLEBAR_HEIGHT}px / var(--ui-scale, 1)))`)
  else document.documentElement.style.removeProperty('--titlebar-height')
}
