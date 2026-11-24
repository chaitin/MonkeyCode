/** 首行页签按面板可见宽度对齐窗口顶栏；下排页签随面板进入本地灰色栏。 */
import { createContext, useLayoutEffect, useState } from 'react'

const names = ['chat', 'file', 'browser', 'terminal'] as const
type TabHosts = Record<typeof names[number], HTMLDivElement | null>
const emptyHosts: TabHosts = { chat: null, file: null, browser: null, terminal: null }
export const LocalTabHosts = createContext(emptyHosts)

export const ToolTitleTarget = createContext<HTMLDivElement | null>(null)
export const BrowserPaneAnchor = createContext<((pane: HTMLElement | null) => void) | undefined>(undefined)
export const TerminalPaneAnchor = createContext<((pane: HTMLElement | null) => void) | undefined>(undefined)

export function usePanelTabLayout(area: HTMLDivElement | null, file: HTMLElement | null, browser: HTMLElement | null, terminal: HTMLElement | null, chatSlot: HTMLDivElement | null) {
  const [hosts, setHosts] = useState(emptyHosts)
  useLayoutEffect(() => {
    const anchor = file ?? browser ?? terminal ?? chatSlot
    const workspace = anchor?.closest('.session-workspace')
    if (!area || !workspace) { setHosts(emptyHosts); return }
    const viewport = workspace.querySelector('.workbench-grid-scroll')
    const chat = chatSlot?.parentElement
    const tools = workspace.querySelector<HTMLElement>('.session-workspace-tools')
    const reset = () => names.forEach(name => {
      for (const side of ['left', 'right']) area.style.removeProperty('--' + name + '-lane-' + side)
    })
    const align = () => {
      const clip = (viewport ?? workspace).getBoundingClientRect()
      // offsetTop 取布局行的位置，不受网格内部滚动影响；窄窗口自动堆叠也走同一路径。
      const toolsBelow = chat && tools && tools.offsetTop > chat.offsetTop
      const toolSlot = (pane: HTMLElement | null) => pane && (toolsBelow || pane.offsetTop > 0) ? pane.querySelector<HTMLDivElement>(':scope > .panel-tab-area') : null
      const next = { chat: chat && tools && (chat.offsetTop > tools.offsetTop || workspace.classList.contains('is-docking')) ? chatSlot : null, file: toolSlot(file), browser: toolSlot(browser), terminal: toolSlot(terminal) }
      setHosts(old => names.every(name => old[name] === next[name]) ? old : next)
      const panes = [area.querySelector('.window-task-strip:not([hidden])') && chat, file, area.querySelector('.window-browser-strip') && browser, area.querySelector('.window-terminal-strip:not([hidden])') && terminal]
      const lanes = panes.flatMap((pane, i) => {
        if (!pane || next[names[i]]) return []
        const r = pane.getBoundingClientRect()
        const left = i ? Math.max(clip.left, r.left) : r.left, right = i ? Math.min(clip.right, r.right) : r.right
        return [{ name: names[i], left, right: Math.max(left, right) }]
      }).sort((a, b) => (a.left + a.right) - (b.left + b.right))
      for (let i = 1; i < lanes.length; i++) {
        const prev = lanes[i - 1], next = lanes[i]
        const start = Math.max(prev.left, next.left), end = Math.min(prev.right, next.right)
        if (start < end) prev.right = next.left = (start + end) / 2
      }
      reset()
      for (const lane of lanes) {
        area.style.setProperty('--' + lane.name + '-lane-left', lane.left + 'px')
        area.style.setProperty('--' + lane.name + '-lane-right', lane.right + 'px')
      }
    }
    align()
    const sizes = new ResizeObserver(align)
    for (const node of [area, file, browser, terminal, workspace, viewport, chat]) if (node) sizes.observe(node)
    const moves = new MutationObserver(align)
    moves.observe(area, { childList: true, subtree: true, attributes: true, attributeFilter: ['hidden'] })
    moves.observe(workspace, { attributes: true, attributeFilter: ['class'] })
    for (const pane of [file, browser, terminal]) if (pane) moves.observe(pane, { attributes: true, attributeFilter: ['style'] })
    viewport?.addEventListener('scroll', align, { passive: true })
    return () => { sizes.disconnect(); moves.disconnect(); viewport?.removeEventListener('scroll', align); reset() }
  }, [area, file, browser, terminal, chatSlot])
  return hosts
}
