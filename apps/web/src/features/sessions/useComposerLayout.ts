/**
 * [INPUT]: 依赖输入节点、展开状态、候选可见性与页面标记的内容区。
 * [OUTPUT]: 在会话正文或宿主内容区与视口的交集内定位候选浮层；同步展开面板、遮罩边界与内容区圆角，聚焦输入并按 Escape 收起。
 * [POS]: ConversationComposer 的布局副作用；将视口坐标换算到实际 fixed 包含块，兼容 Chromium 108 的容器查询布局。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useLayoutEffect, useState, type RefObject } from 'react'

export function useComposerLayout(input: RefObject<HTMLTextAreaElement | null>, expanded: boolean, setExpanded: (expanded: boolean) => void, suggestionsOpen: boolean) {
  const [placement, setPlacement] = useState<{ above: boolean; height: number; inset?: number }>({ above: true, height: 280 })

  // -- 展开定位：遮罩与面板共用包含块，不假定 fixed 总以视口为原点。 --
  useLayoutEffect(() => {
    if (!expanded) return
    const root = input.current?.closest<HTMLElement>('.conversation-composer')
    const region = root?.closest('[data-composer-region]')
    const scrim = root?.querySelector<HTMLElement>('.composer-scrim')
    if (!root || !region || !scrim) return
    const measure = () => {
      const rect = region.getBoundingClientRect()
      const scrimRect = scrim.getBoundingClientRect()
      const scrimStyle = getComputedStyle(scrim)
      // Chromium 108 的 inline-size 容器建立 fixed 包含块。
      // 实际位置减去当前 CSS 偏移，得到包含块原点；重复测量不会累加偏移。
      const originLeft = scrimRect.left - parseFloat(scrimStyle.left)
      const originTop = scrimRect.top - parseFloat(scrimStyle.top)
      const left = Math.max(0, rect.left), top = Math.max(0, rect.top)
      root.style.setProperty('--composer-region-left', `${left - originLeft}px`)
      root.style.setProperty('--composer-region-top', `${top - originTop}px`)
      root.style.setProperty('--composer-region-width', `${Math.max(0, Math.min(window.innerWidth, rect.right) - left)}px`)
      root.style.setProperty('--composer-region-height', `${Math.max(0, Math.min(window.innerHeight, rect.bottom) - top)}px`)
      root.style.setProperty('--composer-region-radius', getComputedStyle(region).borderRadius)
    }
    measure()
    const resize = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure)
    resize?.observe(region)
    window.addEventListener('resize', measure)
    window.addEventListener('scroll', measure, true)
    return () => {
      resize?.disconnect()
      window.removeEventListener('resize', measure)
      window.removeEventListener('scroll', measure, true)
      for (const side of ['left', 'top', 'width', 'height', 'radius']) root.style.removeProperty(`--composer-region-${side}`)
    }
  }, [input, expanded])

  // -- 展开交互：输入节点留在原处，保留草稿和原生编辑状态。 --
  useEffect(() => {
    if (!expanded) return
    input.current?.focus()
    const onEscape = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing || event.keyCode === 229) return
      if ((event.target as Element | null)?.closest?.('[role="menu"], [role="listbox"], [role="dialog"]')) return
      event.preventDefault()
      if (!event.repeat) setExpanded(false)
    }
    document.addEventListener('keydown', onEscape)
    return () => document.removeEventListener('keydown', onEscape)
  }, [input, expanded, setExpanded])

  // -- 候选定位：收起时遵守内容区边界，展开时挂在面板内的工具栏上方。 --
  useLayoutEffect(() => {
    if (!suggestionsOpen || !input.current) return
    const surface = input.current.closest('[data-slot="input-group"]') ?? input.current
    const region = surface.closest('.chat-main, [data-composer-region]')
    const menuHeight = (space: number) => Math.max(40, Math.min(280, space))
    const measure = () => {
      const rect = surface.getBoundingClientRect()
      const toolbar = surface.querySelector('.composer-toolbar')
      const toolbarTop = toolbar ? toolbar.getBoundingClientRect().top : rect.bottom
      if (expanded) {
        const inset = Math.round(rect.bottom - toolbarTop + 8)
        const height = menuHeight(toolbarTop - rect.top - 12)
        setPlacement(previous => previous.above && previous.inset === inset && previous.height === height ? previous : { above: true, height, inset })
        return
      }
      // 首页可滚动，菜单不能占用内容区之外的标题栏空间。
      const bounds = region?.getBoundingClientRect()
      const top = Math.max(0, bounds?.top ?? 0)
      const bottom = Math.min(window.innerHeight, bounds?.bottom ?? window.innerHeight)
      const above = Math.max(0, rect.top - top - 12), below = Math.max(0, bottom - rect.bottom - 12)
      const onTop = above >= 180 || above >= below
      const height = menuHeight(onTop ? above : below)
      setPlacement(previous => previous.inset === undefined && previous.above === onTop && previous.height === height ? previous : { above: onTop, height })
    }
    measure()
    window.addEventListener('resize', measure)
    window.addEventListener('scroll', measure, true)
    const resize = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure)
    resize?.observe(surface)
    if (region) resize?.observe(region)
    return () => { window.removeEventListener('resize', measure); window.removeEventListener('scroll', measure, true); resize?.disconnect() }
  }, [input, suggestionsOpen, expanded])

  return placement
}
