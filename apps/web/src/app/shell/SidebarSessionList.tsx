/**
 * [INPUT]: 依赖侧栏滚动容器、固定 32px 会话行与 2px 行距、完整会话摘要及行渲染回调。
 * [OUTPUT]: 长列表只挂载可见行与预留行，保留焦点和菜单锚点；仅在首次打开会话时定位，不追随归档移组；短列表动画结束后释放收起内容。
 * [POS]: 项目、置顶、时间分组与归档共用的侧栏列表，不改变完整列表上的多选与排序。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { Fragment, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { flushSync } from 'react-dom'
import { SidebarMenu } from '@monkeyai/ui/components/sidebar'
import type { SessionSummary } from '@/features/sessions/types'
import './sidebar-lists.css'

export const SIDEBAR_WINDOW_THRESHOLD = 40
const ROW_STEP = 34
const OVERSCAN = 6

type Refresh = () => void
const viewports = new WeakMap<HTMLElement, { subscribe(refresh: Refresh): () => void }>()

function subscribeViewport(viewport: HTMLElement, refresh: Refresh) {
  let shared = viewports.get(viewport)
  if (!shared) {
    const listeners = new Set<Refresh>()
    let frame = 0
    const schedule = () => {
      if (frame) return
      frame = window.requestAnimationFrame(() => {
        frame = 0
        listeners.forEach(listener => listener())
      })
    }
    const resize = new ResizeObserver(schedule)
    const sections = new Set<Element>()
    const observeSections = () => {
      for (const section of sections) {
        if (section.parentElement !== viewport) { resize.unobserve(section); sections.delete(section) }
      }
      for (const section of viewport.children) {
        if (!sections.has(section)) { sections.add(section); resize.observe(section) }
      }
      schedule()
    }
    resize.observe(viewport)
    observeSections()
    const mutations = new MutationObserver(observeSections)
    mutations.observe(viewport, { childList: true })
    viewport.addEventListener('scroll', schedule, { passive: true })
    viewport.addEventListener('focusin', schedule)
    viewport.addEventListener('focusout', schedule)
    window.addEventListener('resize', schedule)
    shared = {
      subscribe(listener) {
        listeners.add(listener)
        return () => {
          listeners.delete(listener)
          if (listeners.size) return
          window.cancelAnimationFrame(frame)
          resize.disconnect()
          mutations.disconnect()
          viewport.removeEventListener('scroll', schedule)
          viewport.removeEventListener('focusin', schedule)
          viewport.removeEventListener('focusout', schedule)
          window.removeEventListener('resize', schedule)
          viewports.delete(viewport)
        }
      },
    }
    viewports.set(viewport, shared)
  }
  return shared.subscribe(refresh)
}

export function SidebarListCollapse({ open, count, children }: { open: boolean; count: number; children(): ReactNode }) {
  const [retained, setRetained] = useState(open)
  const instant = count > SIDEBAR_WINDOW_THRESHOLD
  useLayoutEffect(() => {
    if (open) { setRetained(true); return }
    if (instant || window.matchMedia('(prefers-reduced-motion: reduce)').matches) { setRetained(false); return }
    const timer = window.setTimeout(() => setRetained(false), 240)
    return () => window.clearTimeout(timer)
  }, [open, instant])
  return <div className="sidebar-list-clip" data-expanded={open || undefined} data-instant={instant || undefined}
    aria-hidden={!open} inert={!open}
    onTransitionEnd={event => {
      if (!open && event.target === event.currentTarget && event.propertyName === 'grid-template-rows') setRetained(false)
    }}>
    <div className="sidebar-list-clip-body">{(open || (!instant && retained)) && children()}</div>
  </div>
}

interface WindowRange { start: number; end: number; retained: number[] }

export function SidebarSessionList({ sessions, renderSession, navigationReveal, className, position }: {
  sessions: SessionSummary[]
  renderSession(session: SessionSummary, position: number, total: number): ReactNode
  navigationReveal?: { id: string; handled: boolean }
  className?: string
  position?: number
}) {
  const ref = useRef<HTMLUListElement>(null)
  const refreshRef = useRef<Refresh>(() => {})
  const [range, setRange] = useState<WindowRange>({ start: 0, end: SIDEBAR_WINDOW_THRESHOLD, retained: [] })
  const windowed = sessions.length > SIDEBAR_WINDOW_THRESHOLD
  const byId = useMemo(() => new Map(sessions.map((session, index) => [session.id, index])), [sessions])

  const geometry = () => {
    const list = ref.current
    const viewport = list?.closest<HTMLElement>('.sidebar-content')
    if (!list || !viewport) return
    const bounds = list.getBoundingClientRect()
    const scale = bounds.height / list.offsetHeight || 1
    const top = bounds.top + (parseFloat(getComputedStyle(list).paddingTop) || 0) * scale
    return { list, viewport, top, scale, bounds: viewport.getBoundingClientRect() }
  }
  const reveal = (index: number) => {
    const layout = geometry()
    if (!layout || !layout.viewport.clientHeight) return
    const top = layout.top + index * ROW_STEP * layout.scale
    const bottom = top + 32 * layout.scale
    const viewTop = layout.bounds.top + 10 * layout.scale
    const viewBottom = layout.bounds.top + layout.viewport.clientHeight * layout.scale - 16 * layout.scale
    if (top < viewTop) layout.viewport.scrollTop += (top - viewTop) / layout.scale
    else if (bottom > viewBottom) layout.viewport.scrollTop += (bottom - viewBottom) / layout.scale
  }
  refreshRef.current = () => {
    if (!windowed) return
    const layout = geometry()
    if (!layout || !layout.viewport.clientHeight) return
    const offset = (layout.bounds.top - layout.top) / layout.scale
    const start = Math.max(0, Math.min(sessions.length, Math.floor(offset / ROW_STEP) - OVERSCAN))
    const end = Math.max(start, Math.min(sessions.length, Math.ceil((offset + layout.viewport.clientHeight) / ROW_STEP) + OVERSCAN))
    const retained: number[] = []
    for (const row of layout.list.querySelectorAll<HTMLElement>('[data-context-session]')) {
      if (!row.contains(document.activeElement) && !row.hasAttribute('data-menu-open')) continue
      const index = byId.get(row.dataset.contextSession!)
      if (index !== undefined && (index < start || index >= end)) retained.push(index)
    }
    setRange(current => current.start === start && current.end === end &&
      current.retained.length === retained.length && current.retained.every((index, at) => index === retained[at])
      ? current : { start, end, retained })
  }

  useLayoutEffect(() => {
    const viewport = ref.current?.closest<HTMLElement>('.sidebar-content')
    if (!windowed || !viewport) return
    return subscribeViewport(viewport, () => refreshRef.current())
  }, [windowed])

  useLayoutEffect(() => {
    if (navigationReveal && !navigationReveal.handled) {
      const index = byId.get(navigationReveal.id)
      if (index !== undefined) {
        // 短列表也要消费本次导航，否则归档到长列表时会被当成刚打开的会话。
        navigationReveal.handled = true
        if (windowed) reveal(index)
      }
    }
    refreshRef.current()
  })

  const start = Math.min(range.start, sessions.length)
  const end = Math.min(range.end, sessions.length)
  const indexes = windowed
    ? [...new Set([
      ...Array.from({ length: Math.max(0, end - start) }, (_, at) => start + at),
      ...range.retained.filter(index => index < sessions.length),
    ])].sort((a, b) => a - b)
    : sessions.map((_, index) => index)
  const spacer = (from: number, to: number) => to > from
    ? <li key={'gap-' + from} className="sidebar-session-spacer" aria-hidden="true" role="presentation" style={{ height: (to - from) * ROW_STEP - 2 }} />
    : null

  return <SidebarMenu ref={ref} className={['sidebar-session-list', className].filter(Boolean).join(' ')}
    data-windowed={windowed || undefined} data-position={position}
    onKeyDown={event => {
      if (!windowed || event.key !== 'Tab' || event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return
      const row = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-context-session]') : null
      const index = row ? byId.get(row.dataset.contextSession!) : undefined
      if (!row || index === undefined) return
      const controls = [...row.querySelectorAll<HTMLElement>('a[href], button:not([disabled])')].filter(node => node.tabIndex >= 0)
      if (document.activeElement !== (event.shiftKey ? controls[0] : controls.at(-1))) return
      const next = index + (event.shiftKey ? -1 : 1)
      if (next < 0 || next >= sessions.length) return
      if ([...ref.current!.querySelectorAll<HTMLElement>('[data-context-session]')].some(node => node.dataset.contextSession === sessions[next].id)) return
      event.preventDefault()
      reveal(next)
      flushSync(() => setRange({ start: Math.max(0, next - OVERSCAN), end: Math.min(sessions.length, next + OVERSCAN + 1), retained: [] }))
      const target = [...ref.current!.querySelectorAll<HTMLElement>('[data-context-session]')].find(node => node.dataset.contextSession === sessions[next].id)
      const targets = target?.querySelectorAll<HTMLElement>('a[href], button:not([disabled])')
      const focus = event.shiftKey ? targets?.[targets.length - 1] : targets?.[0]
      focus?.focus()
    }}>
    {indexes.map((index, at) => <Fragment key={sessions[index].id}>
      {windowed && spacer(at ? indexes[at - 1] + 1 : 0, index)}
      {renderSession(sessions[index], index + 1, sessions.length)}
    </Fragment>)}
    {windowed && spacer(indexes.length ? indexes[indexes.length - 1] + 1 : 0, sessions.length)}
  </SidebarMenu>
}
