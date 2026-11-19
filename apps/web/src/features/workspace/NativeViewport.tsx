/**
 * [INPUT]: 依赖 React、CSS 动画、遮挡判断与诊断适配器，以及调用方注入的展示、隐藏和截图动作。
 * [OUTPUT]: 导出 NativeViewport，同步原生视图、缓存画面与宿主诊断记录，跟踪缩放、弹窗及 Toast 状态变化，通知调用方原生视图实际可用。
 * [POS]: workspace 浏览器、HTML 与 Office 预览共用的原生视图生命周期。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useRef, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import type { BrowserBounds, NativeViewportSurface } from '@monkeyai/host-bridge'
import { host } from '@/services/host'
import { nativeViewportBounds, nativeViewportMotionTarget, nativeViewportObscured, nativeViewportObstruction } from './native-viewport'
import { createNativeViewportReporter } from './native-viewport-diagnostics'
import './native-viewport.css'

const SIDEBAR_FOLLOW_MS = 320

interface Props<T> {
  surface: NativeViewportSurface
  identity: string
  /** 页面导航/刷新时丢弃旧画面；null 表示空白页或加载错误，无需截图。 */
  snapshotKey?: string | null
  active?: boolean
  className: string
  show(bounds: BrowserBounds): Promise<T>
  onShown?(value: T): void
  onVisibilityChange?(visible: boolean): void
  hide(): Promise<void>
  capture(): Promise<string>
  onError(): void
  children?: ReactNode
}
/** 原生视图下始终保留最近一次成功画面，仅在 DOM 浮层实际遮挡时切换。 */
export function NativeViewport<T>({ surface, identity, snapshotKey = identity, active = true, className, show, onShown, onVisibilityChange, hide, capture, onError, children }: Props<T>) {
  const { t } = useTranslation()
  const viewport = useRef<HTMLDivElement>(null)
  const snapshot = useRef<HTMLDivElement>(null)
  const callbacks = useRef({ show, onShown, onVisibilityChange, hide, capture, onError })
  callbacks.current = { show, onShown, onVisibilityChange, hide, capture, onError }
  useEffect(() => {
    const element = viewport.current, layer = snapshot.current
    if (!active || !element || !layer) return
    const api = callbacks.current
    const report = createNativeViewportReporter(surface, host.reportNativeViewport)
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
      const obstruction = visible ? nativeViewportObstruction(element, rect) : null
      const obscured = obstruction !== null
      if (!visible || obscured) callbacks.current.onVisibilityChange?.(false)
      const bounds = nativeViewportBounds(element)
      report(!visible ? 'hidden' : obscured ? 'obscured' : 'visible', rect, obstruction, 'ready' in layer.dataset)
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
            callbacks.current.onVisibilityChange?.(true)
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
    // 透明度和位移的逐帧变化不会产生 DOM mutation；与侧栏跟踪共用一条绘制循环。
    let following = 0, followUntil = 0
    const motions = new Set<Animation>()
    const followMotion = () => {
      following = 0
      if (!current) return
      schedule()
      for (const motion of motions) if (!motion.pending && motion.playState !== 'running') motions.delete(motion)
      if (performance.now() < followUntil || motions.size > 0) following = requestAnimationFrame(followMotion)
    }
    const startFollowing = () => { if (!following) following = requestAnimationFrame(followMotion) }
    const onMotionStart = (event: Event) => {
      const target = event.target
      if (!(target instanceof Element) || !nativeViewportMotionTarget(target, element)) return
      for (const motion of target.getAnimations()) {
        // 无限旋转的加载图标不应让原生视口永久逐帧扫描。
        if (motion.effect && Number.isFinite(motion.effect.getComputedTiming().endTime)) motions.add(motion)
      }
      startFollowing()
    }
    // 侧栏属性先于 CSS 过渡生效，保留原来的短时跟踪。
    const onMutations = (records: MutationRecord[]) => {
      schedule()
      if (records.some(record => record.attributeName === 'data-collapsible' || record.attributeName === 'data-state' || record.attributeName === 'data-layout-collapsible')) {
        followUntil = performance.now() + SIDEBAR_FOLLOW_MS
        startFollowing()
      }
    }
    const resize = new ResizeObserver(schedule), mutations = new MutationObserver(onMutations)
    // 页面缩放后，即使固定 CSS 矩形没变，宿主侧的 DIP 边界也变了，必须重新提交。
    const onWindowResize = () => { last = ''; schedule() }
    resize.observe(element)
    mutations.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['class', 'style', 'hidden', 'inert', 'role', 'data-slot', 'data-open', 'data-closed', 'data-starting-style', 'data-ending-style', 'data-collapsible', 'data-state', 'data-layout-collapsible', 'data-sonner-toast', 'data-mounted', 'data-visible', 'data-removed'] })
    window.addEventListener('resize', onWindowResize)
    document.addEventListener('visibilitychange', schedule)
    document.addEventListener('scroll', schedule, true)
    document.addEventListener('transitionrun', onMotionStart, true)
    document.addEventListener('animationstart', onMotionStart, true)
    document.addEventListener('transitionend', schedule, true)
    document.addEventListener('animationend', schedule, true)
    document.addEventListener('transitioncancel', schedule, true)
    document.addEventListener('animationcancel', schedule, true)
    schedule()
    return () => {
      report('released', element.getBoundingClientRect(), null, 'ready' in layer.dataset)
      current = false
      callbacks.current.onVisibilityChange?.(false)
      generation++
      cancelAnimationFrame(scheduled)
      cancelAnimationFrame(painting)
      cancelAnimationFrame(following)
      motions.clear()
      clearTimeout(captureTimer)
      clearTimeout(hideTimer)
      resize.disconnect()
      mutations.disconnect()
      window.removeEventListener('resize', onWindowResize)
      document.removeEventListener('visibilitychange', schedule)
      document.removeEventListener('scroll', schedule, true)
      document.removeEventListener('transitionrun', onMotionStart, true)
      document.removeEventListener('animationstart', onMotionStart, true)
      document.removeEventListener('transitionend', schedule, true)
      document.removeEventListener('animationend', schedule, true)
      document.removeEventListener('transitioncancel', schedule, true)
      document.removeEventListener('animationcancel', schedule, true)
      layer.style.backgroundImage = ''
      delete layer.dataset.ready
      delete layer.dataset.obscured
      void api.hide().catch(() => {})
    }
  }, [surface, identity, active, snapshotKey])
  return (
    <div className={'native-viewport ' + className} ref={viewport}>
      <div className="native-viewport-snapshot" ref={snapshot}>
        <span className="native-viewport-paused" role="status">{t('workspace.previewObscured')}</span>
      </div>
      {children && <div className="native-viewport-content">{children}</div>}
    </div>
  )
}
