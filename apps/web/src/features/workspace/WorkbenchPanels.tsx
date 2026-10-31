/**
 * [INPUT]: 依赖独立工具开关、真实面板渲染回调、终端能力与按账号/会话保存的布局。
 * [OUTPUT]: 侧栏里的五个竖排工具入口（只显示图标和名称，不显示文件数量）及可排序、双向缩放的多面板工作台；展开时只显示图标和名称，不再另叠打开提示；收起时只留图标，面板标题不展示画布、浏览器等文字，多个工具可同时高亮，排列选项仅在多面板时收入同一组菜单，关闭不销毁内容。
 * [POS]: 工作台布局层；恢复布局不创建终端，不持有画布业务，显式点击终端入口才产生创建意图。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type CSSProperties, type PointerEvent, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import type { WorkspaceScope } from '@monkeyai/host-bridge'
import { HugeiconsIcon } from '@hugeicons/react'
import { ComputerTerminal01Icon, Folder01Icon, GitCompareIcon, Globe02Icon } from '@hugeicons/core-free-icons'
import { clientTerminals } from '@/services/terminal/index.ts'
import { readSessionUiState, writeSessionUiState, type WorkbenchLayout, type WorkbenchTool } from '@/shared/session-ui-state'
import { DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from '@monkeyai/ui/components/dropdown-menu'
import { useWorkspacePanel } from './store'
import { useContextPanel } from '@/features/workspace/useContextPanel'
import './workbench.css'

export const WORKBENCH_TOOLS: WorkbenchTool[] = ['browser', 'files', 'canvas', 'changes', 'terminal']
const icons = { browser: Globe02Icon, files: Folder01Icon, changes: GitCompareIcon, terminal: ComputerTerminal01Icon }
export const workbenchPanelId = (scope: WorkspaceScope, tool: WorkbenchTool) => `workbench-${encodeURIComponent(scope.accountId)}-${encodeURIComponent(scope.sessionId)}-${tool}`

export function WorkbenchIcon({ tool }: { tool: WorkbenchTool }) {
  return tool === 'canvas' ? <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" aria-hidden="true"><rect x="2.5" y="2.5" width="11" height="11" rx="2" /><path d="M2.5 6h11M6 6v7.5" /></svg> : <HugeiconsIcon icon={icons[tool]} size={16} aria-hidden="true" />
}

export function WorkbenchToolButtons() {
  const { t } = useTranslation()
  const panel = useContextPanel()
  const terminal = useSyncExternalStore(clientTerminals.subscribe, clientTerminals.snapshot)
  if (!panel.available && panel.scope.sessionId === '') return null
  return <div className="workbench-tool-buttons" role="group" aria-label={t('workbench.title')}>
    {WORKBENCH_TOOLS.map(tool => {
      const open = panel.panels.includes(tool)
      const name = t('workbench.' + tool)
      const unavailable = tool === 'terminal' && !terminal && !open
      const action = unavailable ? t('errors.codes.terminal_unavailable') : t(open ? 'workbench.close' : 'workbench.open', { name })
      return <button key={tool} type="button" className="workbench-tool-button session-header-action" aria-label={action}
        aria-pressed={open} aria-expanded={open} aria-controls={workbenchPanelId(panel.scope, tool)}
        disabled={unavailable} onClick={() => {
          if (open) panel.closeTool(tool)
          else {
            panel.showTool(tool)
            if (tool === 'terminal') { const entry = clientTerminals.session(panel.scope); void entry.firstOpen().catch(error => entry.report(error)) }
          }
        }}>
        <WorkbenchIcon tool={tool} /><span className="session-header-action-label">{name}</span>
      </button>
    })}
    {panel.panels.length > 1 && <DropdownMenu>
      <DropdownMenuTrigger render={<button type="button" className="workbench-tool-button workbench-layout-trigger" aria-label={t('workbench.layout')} />}>
        <LayoutIcon layout={panel.layout} /><span className="session-header-action-label">{t('workbench.layout')}</span>
      </DropdownMenuTrigger>
      <DropdownMenuContent side="right" align="start" className="w-40">
        <DropdownMenuRadioGroup value={panel.layout} onValueChange={value => panel.setLayout(value as WorkbenchLayout)}>
          {(['grid', 'columns', 'rows'] as const).map(value => <DropdownMenuRadioItem key={value} value={value} closeOnClick><LayoutIcon layout={value} />{t('workbench.' + value)}</DropdownMenuRadioItem>)}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>}
  </div>
}

function LayoutIcon({ layout }: { layout: WorkbenchLayout }) {
  return <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" aria-hidden="true">
    <rect x="2" y="2" width="12" height="12" rx="2" />
    {layout !== 'rows' && <path d="M8 2v12" />}{layout !== 'columns' && <path d="M2 8h12" />}
  </svg>
}

export function normalizedTracks(sizes: number[] | undefined, count: number): number[] {
  if (!count) return []
  if (sizes?.length !== count) return Array.from({ length: count }, () => 100 / count)
  const total = sizes.reduce((sum, size) => sum + size, 0)
  const normalized = sizes.map(size => size / total * 100)
  return normalized.some(size => size < 10) ? Array.from({ length: count }, () => 100 / count) : normalized
}

export function resizeTracks(sizes: number[], index: number, delta: number): number[] {
  const next = [...sizes]
  const total = next[index] + next[index + 1]
  next[index] = Math.max(10, Math.min(total - 10, next[index] + delta))
  next[index + 1] = total - next[index]
  return next
}

export function WorkbenchPanels({ scope, panels, onClose, onReorder, renderPanel }: {
  scope: WorkspaceScope
  panels: WorkbenchTool[]
  onClose(tool: WorkbenchTool): void
  onReorder(panels: WorkbenchTool[]): void
  renderPanel(tool: WorkbenchTool, active: boolean): ReactNode
}) {
  const { t } = useTranslation()
  const storageKey = `${scope.accountId}:${scope.sessionId}`
  const [saved, setSaved] = useState(() => readSessionUiState(storageKey))
  const [visited, setVisited] = useState<WorkbenchTool[]>(panels)
  const [narrow, setNarrow] = useState(false)
  const [dragging, setDragging] = useState<WorkbenchTool | null>(null)
  const [dropTarget, setDropTarget] = useState<WorkbenchTool | null>(null)
  const grid = useRef<HTMLDivElement>(null)
  const resizing = useRef<{ axis: 'columns' | 'rows'; index: number; start: number; extent: number; sizes: number[] } | null>(null)
  useLayoutEffect(() => {
    setVisited(current => panels.every(tool => current.includes(tool)) ? current : [...new Set([...current, ...panels])])
  }, [panels])
  useEffect(() => {
    const element = grid.current?.parentElement
    if (!element || typeof ResizeObserver === 'undefined') return
    const update = () => setNarrow(element.clientWidth < 600)
    update()
    const observer = new ResizeObserver(update)
    observer.observe(element)
    return () => observer.disconnect()
  }, [])
  const remember = (patch: typeof saved) => {
    setSaved(current => ({ ...current, ...patch }))
    writeSessionUiState(storageKey, patch)
  }
  const layout = useWorkspacePanel(state => state.views[storageKey]?.layout) ?? saved.workbenchLayout ?? 'grid'
  const columns = layout === 'rows' || layout === 'grid' && narrow ? 1 : layout === 'columns' ? Math.max(1, panels.length) : Math.min(2, Math.max(1, panels.length))
  const rows = Math.max(1, Math.ceil(panels.length / columns))
  const columnSizes = normalizedTracks(saved.workbenchColumnSizes, columns)
  const rowSizes = normalizedTracks(saved.workbenchRowSizes, rows)
  const move = (tool: WorkbenchTool, to: number) => {
    const next = panels.filter(id => id !== tool)
    next.splice(Math.max(0, Math.min(next.length, to)), 0, tool)
    onReorder(next)
  }
  const setTracks = (axis: 'columns' | 'rows', sizes: number[]) => remember(axis === 'columns' ? { workbenchColumnSizes: sizes } : { workbenchRowSizes: sizes })
  const beginResize = (event: PointerEvent<HTMLDivElement>, axis: 'columns' | 'rows', index: number) => {
    if (event.button !== 0 || !grid.current) return
    event.preventDefault()
    const bounds = grid.current.getBoundingClientRect()
    resizing.current = { axis, index, start: axis === 'columns' ? event.clientX : event.clientY, extent: axis === 'columns' ? bounds.width - (columns - 1) * 8 : bounds.height - (rows - 1) * 8, sizes: axis === 'columns' ? columnSizes : rowSizes }
    event.currentTarget.setPointerCapture(event.pointerId)
  }
  const separator = (axis: 'columns' | 'rows', index: number, position: number) => <div key={axis + index} className={`workbench-resize is-${axis}`}
    style={axis === 'columns' ? { left: `calc(${position}% + ${(index + .5) * 8 - (columns - 1) * 8 * position / 100}px)`, ...(columns === 2 && panels.length > 1 && panels.length % 2 ? { bottom: `calc(${rowSizes[rows - 1]}% + 4px)` } : {}) } : { top: `calc(${position}% + ${(index + .5) * 8 - (rows - 1) * 8 * position / 100}px)` }}
    role="separator" tabIndex={0} aria-label={t('workbench.resize')} aria-orientation={axis === 'columns' ? 'vertical' : 'horizontal'}
    aria-valuemin={10} aria-valuemax={90} aria-valuenow={Math.round((axis === 'columns' ? columnSizes : rowSizes)[index])}
    onPointerDown={event => beginResize(event, axis, index)} onPointerMove={event => {
      const drag = resizing.current
      if (!drag || drag.extent <= 0) return
      const delta = ((drag.axis === 'columns' ? event.clientX : event.clientY) - drag.start) / drag.extent * 100
      setTracks(drag.axis, resizeTracks(drag.sizes, drag.index, delta))
    }} onPointerUp={event => { resizing.current = null; if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId) }}
    onPointerCancel={() => { resizing.current = null }} onLostPointerCapture={() => { resizing.current = null }}
    onKeyDown={event => {
      const decrease = axis === 'columns' ? 'ArrowLeft' : 'ArrowUp', increase = axis === 'columns' ? 'ArrowRight' : 'ArrowDown'
      if (event.key !== decrease && event.key !== increase) return
      event.preventDefault()
      setTracks(axis, resizeTracks(axis === 'columns' ? columnSizes : rowSizes, index, event.key === decrease ? -3 : 3))
    }} />
  const mounted = WORKBENCH_TOOLS.filter(tool => visited.includes(tool) || panels.includes(tool))
  return <div className="workbench" data-layout={layout}>
    <div className="workbench-grid-scroll"><div ref={grid} className="workbench-grid" style={{ minWidth: columns * 240 + (columns - 1) * 8, minHeight: rows * 200 + (rows - 1) * 8, gridTemplateColumns: columnSizes.map(size => `minmax(0, ${size}fr)`).join(' '), gridTemplateRows: rowSizes.map(size => `minmax(0, ${size}fr)`).join(' ') }}>
      {mounted.map(tool => {
        const index = panels.indexOf(tool), active = index !== -1
        const name = t('workbench.' + tool)
        const style: CSSProperties = active ? { gridColumn: index === panels.length - 1 && columns === 2 && panels.length % 2 ? '1 / -1' : index % columns + 1, gridRow: Math.floor(index / columns) + 1 } : {}
        return <section key={tool} id={workbenchPanelId(scope, tool)} data-tool={tool} className={`workbench-pane${dropTarget === tool ? ' is-drop-target' : ''}`} style={style} hidden={!active}
          aria-label={name} onPointerDownCapture={() => { if (grid.current) grid.current.dataset.activeTool = tool }} onFocusCapture={() => { if (grid.current) grid.current.dataset.activeTool = tool }} onDragOver={event => { if (dragging && dragging !== tool) { event.preventDefault(); event.dataTransfer.dropEffect = 'move'; setDropTarget(tool) } }}
          onDrop={event => { if (dragging && dragging !== tool) { event.preventDefault(); move(dragging, index) }; setDragging(null); setDropTarget(null) }}>
          <div className="workbench-pane-header">
            <button type="button" className="workbench-pane-drag" draggable aria-label={name + ' · ' + t('workbench.move')} title={t('workbench.move')}
              onDragStart={event => { setDragging(tool); event.dataTransfer.effectAllowed = 'move'; event.dataTransfer.setData('text/x-monkeyai-workbench', tool) }}
              onDragEnd={() => { setDragging(null); setDropTarget(null) }}
              onKeyDown={event => { if (['ArrowLeft', 'ArrowUp', 'ArrowRight', 'ArrowDown'].includes(event.key)) { event.preventDefault(); move(tool, index + (event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 1)) } }}>
              <WorkbenchIcon tool={tool} /><span>{name}</span><svg className="workbench-grip" width="12" height="16" viewBox="0 0 12 16" fill="currentColor" aria-hidden="true"><circle cx="4" cy="4" r="1" /><circle cx="8" cy="4" r="1" /><circle cx="4" cy="8" r="1" /><circle cx="8" cy="8" r="1" /><circle cx="4" cy="12" r="1" /><circle cx="8" cy="12" r="1" /></svg>
            </button>
            <div className="workbench-pane-actions">
              <button type="button" className="workbench-move-button" hidden={panels.length < 2} disabled={index <= 0} aria-label={t('workbench.previous', { name })} title={t('workbench.previous', { name })} onClick={() => move(tool, index - 1)}>‹</button>
              <button type="button" className="workbench-move-button" hidden={panels.length < 2} disabled={index === panels.length - 1} aria-label={t('workbench.next', { name })} title={t('workbench.next', { name })} onClick={() => move(tool, index + 1)}>›</button>
              <button type="button" aria-label={t('workbench.close', { name })} title={t('workbench.close', { name })} onClick={() => onClose(tool)}><svg width="14" height="14" viewBox="0 0 14 14" stroke="currentColor" strokeWidth="1.5" aria-hidden="true"><path d="m3.5 3.5 7 7m0-7-7 7" /></svg></button>
            </div>
          </div>
          <div className="workbench-pane-content">{renderPanel(tool, active)}</div>
        </section>
      })}
      {panels.length > 1 && columnSizes.slice(0, -1).map((_, index) => separator('columns', index, columnSizes.slice(0, index + 1).reduce((sum, size) => sum + size, 0)))}
      {panels.length > 1 && rowSizes.slice(0, -1).map((_, index) => separator('rows', index, rowSizes.slice(0, index + 1).reduce((sum, size) => sum + size, 0)))}
    </div></div>
  </div>
}
