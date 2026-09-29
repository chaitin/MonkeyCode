import { useEffect, useRef, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import type { BrowserBounds } from '@monkeyai/host-bridge'
import { nativeViewportObscured } from './native-viewport'
import './native-viewport.css'

interface Props<T> {
  identity: string
  /** 页面导航/刷新时丢弃旧画面；null 表示空白页或加载错误，无需截图。 */
  snapshotKey?: string | null
  active?: boolean
  className: string
  show(bounds: BrowserBounds): Promise<T>
  onShown?(value: T): void
  hide(): Promise<void>
  capture(): Promise<string>
  onError(): void
  children?: ReactNode
}
/** 原生视图下始终保留最近一次成功画面，仅在 DOM 浮层实际遮挡时切换。 */
export function NativeViewport<T>({ identity, snapshotKey = identity, active = true, className, show, onShown, hide, capture, onError, children }: Props<T>) {
  const { t } = useTranslation()
  const viewport = useRef<HTMLDivElement>(null)
  const snapshot = useRef<HTMLDivElement>(null)
  const callbacks = useRef({ show, onShown, hide, capture, onError })
  callbacks.current = { show, onShown, hide, capture, onError }
  useEffect(() => {
    const element = viewport.current, layer = snapshot.current
    if (!active || !element || !layer) return
    const api = callbacks.current
    let current = true, live = false, scheduled = 0, painting = 0, generation = 0, last = ''
    let captureTimer: ReturnType<typeof setTimeout> | undefined, hideTimer: ReturnType<typeof setTimeout> | undefined
    let capturing: Promise<void> | null = null
    const valid = (value: number) => current && value === generation
    const hideView = () => {
      live = false
      clearTimeout(captureTimer)
      void api.hide().catch(() => { if (current) api.onError() })
    }
    const refreshSnapshot = (): Promise<void> => {
      if (capturing) return capturing
      if (!current || !live || snapshotKey === null) return Promise.resolve()
      clearTimeout(captureTimer)
      capturing = Promise.resolve().then(() => api.capture()).then(async source => {
        if (!current || !source) return
        const image = new Image()
        image.src = source
        await image.decode()
        if (!current) return
        // 先解码再原子替换背景；失败时不移除上一帧，也不暴露损坏的 img。
        layer.style.backgroundImage = `url("${source}")`
        layer.dataset.ready = ''
      }).catch(() => {
        // 截图失败不等于页面加载失败；保留旧画面，下一次可见时重试。
      }).finally(() => {
        capturing = null
        if (current && live && last !== 'obscured') {
          clearTimeout(captureTimer)
          captureTimer = setTimeout(() => { void refreshSnapshot() }, 1000)
        }
      })
      return capturing
    }
    const update = () => {
      scheduled = 0
      if (!current) return
      const rect = element.getBoundingClientRect()
      const visible = document.visibilityState !== 'hidden' && rect.width > 0 && rect.height > 0
      const obscured = visible && nativeViewportObscured(element, rect)
      const bounds = { x: rect.x, y: rect.y, width: rect.width, height: rect.height }
      const key = !visible ? 'hidden' : obscured ? 'obscured' : JSON.stringify(bounds)
      if (key === last) return
      last = key
      const operation = ++generation
      clearTimeout(captureTimer)
      clearTimeout(hideTimer)
      cancelAnimationFrame(painting)
      if (!visible) {
        delete layer.dataset.obscured
        hideView()
      } else if (!obscured) {
        delete layer.dataset.obscured
        void api.show(bounds).then(value => {
          if (valid(operation)) {
            live = true
            api.onShown?.(value)
            // 给首次展示/缩放后的原生页面留出绘制时间，之后最多每秒采集一次。
            if (snapshotKey !== null) {
              clearTimeout(captureTimer)
              captureTimer = setTimeout(() => { void refreshSnapshot() }, 100)
            }
          }
        }).catch(() => { if (valid(operation)) api.onError() })
      } else {
        let hiding = false
        const replaceView = () => {
          if (!valid(operation) || hiding) return
          hiding = true
          clearTimeout(hideTimer)
          if (snapshotKey !== null) layer.dataset.obscured = ''
          painting = requestAnimationFrame(() => {
            painting = requestAnimationFrame(() => {
              // 菜单可能在 IPC 或绘制期间关闭，不能让过期回调再次隐藏页面。
              if (valid(operation) && nativeViewportObscured(element)) hideView()
            })
          })
        }
        // 采集当前帧；慢请求最多等待 250ms，随后使用缓存或明确的临时提示。
        hideTimer = setTimeout(replaceView, 250)
        void refreshSnapshot().then(replaceView)
      }
    }
    const schedule = () => { if (!scheduled) scheduled = requestAnimationFrame(update) }
    // 侧栏悬停展开有 200ms 宽度动画，属性一变就要跟着量，不能等动画结束才发现它盖住了预览。
    let following = 0
    const followSidebar = () => {
      const until = performance.now() + 320
      const step = () => {
        schedule()
        following = performance.now() < until ? requestAnimationFrame(step) : 0
      }
      cancelAnimationFrame(following)
      following = requestAnimationFrame(step)
    }
    const onMutations = (records: MutationRecord[]) => {
      schedule()
      if (records.some(record => record.attributeName === 'data-collapsible' || record.attributeName === 'data-state' || record.attributeName === 'data-layout-collapsible')) followSidebar()
    }
    const resize = new ResizeObserver(schedule), mutations = new MutationObserver(onMutations)
    resize.observe(element)
    mutations.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['class', 'style', 'hidden', 'inert', 'role', 'data-slot', 'data-open', 'data-closed', 'data-collapsible', 'data-state', 'data-layout-collapsible'] })
    window.addEventListener('resize', schedule)
    document.addEventListener('visibilitychange', schedule)
    document.addEventListener('scroll', schedule, true)
    document.addEventListener('transitionend', schedule, true)
    document.addEventListener('animationend', schedule, true)
    schedule()
    return () => {
      current = false
      generation++
      cancelAnimationFrame(scheduled)
      cancelAnimationFrame(painting)
      cancelAnimationFrame(following)
      clearTimeout(captureTimer)
      clearTimeout(hideTimer)
      resize.disconnect()
      mutations.disconnect()
      window.removeEventListener('resize', schedule)
      document.removeEventListener('visibilitychange', schedule)
      document.removeEventListener('scroll', schedule, true)
      document.removeEventListener('transitionend', schedule, true)
      document.removeEventListener('animationend', schedule, true)
      layer.style.backgroundImage = ''
      delete layer.dataset.ready
      delete layer.dataset.obscured
      void api.hide().catch(() => {})
    }
  }, [identity, active, snapshotKey])
  return (
    <div className={'native-viewport ' + className} ref={viewport}>
      <div className="native-viewport-snapshot" ref={snapshot}>
        <span className="native-viewport-paused" role="status">{t('workspace.previewObscured')}</span>
      </div>
      {children && <div className="native-viewport-content">{children}</div>}
    </div>
  )
}
