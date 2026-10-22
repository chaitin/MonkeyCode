/**
 * [INPUT]: 设备级缩放偏好与展示工作台或预览的 WebContents。
 * [OUTPUT]: 创建、导航和偏好更新时应用统一缩放，销毁页面时释放监听。
 * [POS]: 现代桌面与 Electron 22 共用的显示边界；离屏导出窗口不注册。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { WebContents } from 'electron'
import { uiScaleFactor } from '@monkeyai/host-bridge'
import { onPrefsChanged, readPrefs } from './prefs'

const tracked = new WeakSet<WebContents>()

export function followUiScale(contents: WebContents): void {
  if (tracked.has(contents)) return
  tracked.add(contents)
  const apply = (value: unknown) => {
    if (contents.isDestroyed()) return
    const factor = uiScaleFactor(value)
    if (contents.getZoomFactor() !== factor) contents.setZoomFactor(factor)
  }
  const navigate = () => apply(readPrefs().uiScale)
  const unsubscribe = onPrefsChanged((next, patch) => {
    if (Object.hasOwn(patch, 'uiScale')) apply(next.uiScale)
  })
  // Chromium 按 origin 恢复网页缩放；每次主 frame 导航后重新应用本机显示偏好。
  contents.on('did-navigate', navigate)
  contents.once('destroyed', () => {
    unsubscribe()
    contents.removeListener('did-navigate', navigate)
    tracked.delete(contents)
  })
  navigate()
}
