/**
 * [INPUT]: 设备级背景偏好及设置页的临时预览。
 * [OUTPUT]: 固定居中铺满的独立背景层；静图按已保存的方向给标题栏/侧栏共用 CSS 图，动图和视频只播一份并把当前帧画进壳层和浮层（含对话内搜索）。
 * [POS]: 主题外观层；不更改主题令牌或画布节点。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useLayoutEffect, useRef, type CSSProperties, type RefObject } from 'react'
import { usePrefs } from '@/shared/prefs/store'
import { useWallpaperSource } from './wallpaper-store'
import { useEffectiveAppearance } from './useEffectiveAppearance'
import './background.css'

/** Node 测试环境没有 HTMLVideoElement，直接 instanceof 会抛 ReferenceError。 */
const isVideo = (node: HTMLImageElement | HTMLVideoElement | null): node is HTMLVideoElement =>
  typeof HTMLVideoElement !== 'undefined' && node instanceof HTMLVideoElement

export function ThemeBackground() {
  const preview = usePrefs(s => s.backgroundPreview)
  // 品牌背景是构建期的普通 URL（不是 wallpaper: 引用），不能塞进 prefs.customBackground：
  // isCustomBackground 只接受 data URL 或 wallpaper 引用，sanitize 会在启动时静默丢掉它。
  const appearance = useEffectiveAppearance()
  const background = preview === undefined ? appearance.background : preview
  const media = useWallpaperSource(background?.image, background?.rotation)
  const motion = media.kind !== 'static'
  const visual = media.url
  const mediaRef = useRef<HTMLImageElement | HTMLVideoElement | null>(null)
  useLayoutEffect(() => {
    const root = document.documentElement
    const properties = ['--theme-background-image', '--theme-background-opacity', '--theme-background-blur'] as const
    const show = Boolean(background && (visual || (motion && !media.missing)))
    root.toggleAttribute('data-custom-background', show)
    root.toggleAttribute('data-animated-background', Boolean(show && motion && visual))
    if (show && background) {
      if (!motion && visual) root.style.setProperty(properties[0], `url("${visual}")`)
      else root.style.removeProperty(properties[0])
      root.style.setProperty(properties[1], String(background.opacity / 100))
      root.style.setProperty(properties[2], `${background.blur}px`)
    }
    return () => {
      root.removeAttribute('data-custom-background')
      root.removeAttribute('data-animated-background')
      for (const property of properties) root.style.removeProperty(property)
    }
  }, [background, visual, motion, media.missing])
  useWallpaperChrome(Boolean(motion && visual), mediaRef)
  useLayoutEffect(() => {
    const node = mediaRef.current
    if (!isVideo(node)) return
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)')
    const sync = () => {
      node.muted = true
      if (reduce.matches || document.hidden) node.pause()
      else void node.play().catch(() => {})
    }
    sync()
    reduce.addEventListener('change', sync)
    document.addEventListener('visibilitychange', sync)
    return () => {
      reduce.removeEventListener('change', sync)
      document.removeEventListener('visibilitychange', sync)
      node.pause()
    }
  }, [visual, media.kind])
  if (!background || media.missing) return null
  if (!visual) return <div className="theme-background" aria-hidden="true" />
  const opacity = background.opacity / 100
  return <div className="theme-background" aria-hidden="true" style={{ '--theme-background-blur': `${background.blur}px` } as CSSProperties}>
    {media.kind === 'video'
      ? <video ref={node => { mediaRef.current = node }} src={visual} muted loop autoPlay playsInline disablePictureInPicture tabIndex={-1} style={{ opacity }} />
      : <img ref={node => { mediaRef.current = node }} src={visual} alt="" draggable={false} style={{ opacity }} />}
  </div>
}

/** 需要和窗口同一张壁纸的浮层。窗口壁纸按窗口坐标画，弹窗只截自己盖住的那块。 */
const POPUP_SELECTOR = [
  '.sidebar-popup',
  '.composer-menu',
  '.search-dialog',
  '.conversation-search',
  '.design-canvas-settings',
  '.design-canvas-asset-sidebar',
  '[data-slot="dropdown-menu-content"]',
  '[data-slot="dropdown-menu-sub-content"]',
  '[data-slot="select-content"]',
  '[data-slot="popover-content"]',
  '[data-slot="dialog-content"]',
  '[data-slot="alert-dialog-content"]',
  '.conversation-outline-panel',
].join(',')

function useWallpaperChrome(active: boolean, mediaRef: RefObject<HTMLImageElement | HTMLVideoElement | null>) {
  useLayoutEffect(() => {
    if (!active) return
    const canvases = new Set<HTMLCanvasElement>()
    const ensure = () => {
      const windowHosts = [
        ...document.querySelectorAll<HTMLElement>('.app-titlebar'),
        ...document.querySelectorAll<HTMLElement>('.app-shell .app-sidebar [data-slot="sidebar-inner"]'),
      ]
      // 弹窗和菜单也各画一块自己的画布：动图壁纸没有 CSS 图变量，只靠画布逐帧画。
      const popupHosts = [...document.querySelectorAll<HTMLElement>(POPUP_SELECTOR)]
      const hosts = [...windowHosts, ...popupHosts]
      const live = new Set<HTMLCanvasElement>()
      for (const host of hosts) {
        const local = popupHosts.includes(host)
        const name = local ? 'theme-background-popup' : 'theme-background-live'
        let canvas = host.querySelector<HTMLCanvasElement>(`:scope > canvas.${name}`)
        if (!canvas) {
          canvas = document.createElement('canvas')
          canvas.className = name
          canvas.setAttribute('aria-hidden', 'true')
          host.prepend(canvas)
        }
        if (local) canvas.dataset.wallpaperLocal = 'true'
        live.add(canvas)
        canvases.add(canvas)
      }
      for (const canvas of canvases) {
        if (live.has(canvas)) continue
        canvas.remove()
        canvases.delete(canvas)
      }
    }
    const draw = () => {
      const node = mediaRef.current
      if (!node) return
      const width = isVideo(node) ? node.videoWidth : node.naturalWidth
      const height = isVideo(node) ? node.videoHeight : node.naturalHeight
      if (!width || !height) return
      const dpr = Math.min(window.devicePixelRatio || 1, 2)
      const viewW = Math.max(1, Math.round(window.innerWidth * dpr))
      const viewH = Math.max(1, Math.round(window.innerHeight * dpr))
      const scale = Math.max(viewW / width, viewH / height)
      const dw = width * scale
      const dh = height * scale
      const dx = (viewW - dw) / 2
      const dy = (viewH - dh) / 2
      for (const canvas of canvases) {
        const host = canvas.parentElement
        let cw = viewW, ch = viewH, ox = 0, oy = 0
        // 弹窗只画它盖住的那一块：整张图铺进去会把窗口壁纸缩成一小团色斑。
        if (canvas.dataset.wallpaperLocal === 'true' && host) {
          const rect = host.getBoundingClientRect()
          cw = Math.max(1, Math.round(rect.width * dpr))
          ch = Math.max(1, Math.round(rect.height * dpr))
          ox = rect.left * dpr
          oy = rect.top * dpr
        }
        if (canvas.width !== cw || canvas.height !== ch) {
          canvas.width = cw
          canvas.height = ch
        }
        const context = canvas.getContext('2d')
        context?.drawImage(node, dx - ox, dy - oy, dw, dh)
      }
    }
    ensure()
    const observer = new MutationObserver(ensure)
    observer.observe(document.body, { childList: true, subtree: true })
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)')
    let frame = 0
    const stop = () => {
      if (frame) cancelAnimationFrame(frame)
      frame = 0
    }
    const loop = () => {
      draw()
      if (reduce.matches || document.hidden) return
      frame = requestAnimationFrame(loop)
    }
    const kick = () => {
      stop()
      ensure()
      draw()
      if (!reduce.matches && !document.hidden) loop()
    }
    kick()
    const node = mediaRef.current
    node?.addEventListener('loadeddata', kick)
    node?.addEventListener('loadedmetadata', kick)
    reduce.addEventListener('change', kick)
    document.addEventListener('visibilitychange', kick)
    window.addEventListener('resize', draw)
    return () => {
      stop()
      observer.disconnect()
      node?.removeEventListener('loadeddata', kick)
      node?.removeEventListener('loadedmetadata', kick)
      reduce.removeEventListener('change', kick)
      document.removeEventListener('visibilitychange', kick)
      window.removeEventListener('resize', draw)
      for (const canvas of canvases) canvas.remove()
    }
  }, [active, mediaRef])
}
