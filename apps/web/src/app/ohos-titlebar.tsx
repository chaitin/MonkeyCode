/**
 * [INPUT]: 依赖 ohos-titlebar-api 的窗口控制通道和当前界面语言的窗口操作词表。
 * [OUTPUT]: 导出 OhosTitlebar，OpenHarmony 上的自绘窗口标题条。
 * [POS]: app 顶部；替代被隐藏的系统标题栏，提供拖动区与三键。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { isDesktopLocale } from '@monkeyai/host-bridge'
import { windowCopy } from './window-copy'
import { ohosTitlebar } from './ohos-titlebar-api'

/**
 * OpenHarmony 自绘标题条。
 *
 * 为什么需要：鸿蒙上 titleBarStyle: 'hidden' 会连带关掉原生标题栏拖动，
 * -webkit-app-region: drag 也不生效（平台的 NonClientHitTest 没有实现），
 * 于是窗口既没有标题栏也拖不动。这里用 mousedown 通知主进程跟随光标移动窗口。
 *
 * 拖动结束后要全局收 mouseup：指针可能已经移出窗口，组件本身收不到。
 */
export function OhosTitlebar() {
  const { i18n } = useTranslation()
  const copy = windowCopy[isDesktopLocale(i18n.language) ? i18n.language : 'zh-CN']
  const api = ohosTitlebar()
  const [maximized, setMaximized] = useState(false)

  useEffect(() => {
    if (!api) return
    // --titlebar-height 的默认值是 env(titlebar-area-height, 0px)，鸿蒙不提供该环境变量
    // （titleBarOverlay 未实现），靠这个类改成固定高度。
    document.documentElement.classList.add('ohos-titlebar')
    void api.state().then(state => setMaximized(state.maximized)).catch(() => {})
    const unwatch = api.watchMaximized(setMaximized)
    return () => {
      unwatch()
      document.documentElement.classList.remove('ohos-titlebar')
    }
  }, [api])

  useEffect(() => {
    if (!api) return
    // 指针移出窗口、窗口失焦时也要停：否则主进程会一直跟着光标跑
    const stop = () => api.dragEnd()
    window.addEventListener('mouseup', stop)
    window.addEventListener('blur', stop)
    return () => {
      window.removeEventListener('mouseup', stop)
      window.removeEventListener('blur', stop)
    }
  }, [api])

  if (!api) {
    // 其他平台：空条占位，高度由 --titlebar-height 决定（系统标题栏绘制）
    return <div className="app-titlebar" aria-hidden />
  }

  const onMouseDown = (event: React.MouseEvent) => {
    if (event.button !== 0) return
    // 双击标题条切换最大化，和系统标题栏一致
    if (event.detail === 2) {
      api.toggleMaximize()
      return
    }
    api.dragStart()
  }

  return (
    <div className="app-titlebar" onMouseDown={onMouseDown}>
      <div className="app-titlebar-buttons">
        <button type="button" className="app-titlebar-button" aria-label={copy.minimize} title={copy.minimize} onClick={() => api.minimize()}>
          <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden>
            <path d="M0 5h10" stroke="currentColor" strokeWidth="1" />
          </svg>
        </button>
        <button
          type="button"
          className="app-titlebar-button"
          aria-label={maximized ? copy.restore : copy.maximize}
          title={maximized ? copy.restore : copy.maximize}
          onClick={() => api.toggleMaximize()}
        >
          {maximized ? (
            <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden>
              <rect x="0.5" y="2.5" width="7" height="7" fill="none" stroke="currentColor" strokeWidth="1" />
              <path d="M2.5 2.5v-2h7v7h-2" fill="none" stroke="currentColor" strokeWidth="1" />
            </svg>
          ) : (
            <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden>
              <rect x="0.5" y="0.5" width="9" height="9" fill="none" stroke="currentColor" strokeWidth="1" />
            </svg>
          )}
        </button>
        <button
          type="button"
          className="app-titlebar-button app-titlebar-button--close"
          aria-label={copy.close}
          title={copy.close}
          onClick={() => api.close()}
        >
          <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden>
            <path d="M0 0l10 10M10 0L0 10" stroke="currentColor" strokeWidth="1" />
          </svg>
        </button>
      </div>
    </div>
  )
}
