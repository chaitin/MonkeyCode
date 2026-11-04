/**
 * [INPUT]: 依赖显式会话归属、独立工具开关、真实面板渲染回调、工作区工具能力判断、终端能力、按账号/会话保存的布局与 Hugeicons 图标。
 * [OUTPUT]: 会话标题旁 28px 按钮与 16px 图标的工具菜单入口及可排序、双向缩放的多面板工作台；菜单直接从工具选项开始，不额外展示标题，宿主支持的工具独立勾选，不挂载不支持的面板，排列选项仅在多面板时出现；预览区不额外显示会话名或工具标题，关闭不销毁内容。
 * [POS]: 工作台布局层；可注入共用五工具导航，拖拽仅由独立手柄承担；恢复布局不创建终端，不持有画布业务，显式点击终端入口才产生创建意图。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type CSSProperties, type PointerEvent, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import type { WorkspaceScope } from '@monkeyai/host-bridge'
import { HugeiconsIcon } from '@hugeicons/react'
import { AiDrawingIcon, ComputerTerminal01Icon, Folder01Icon, GitCompareIcon, Globe02Icon, ToolsIcon } from '@hugeicons/core-free-icons'
import { clientTerminals } from '@/services/terminal/index.ts'
import { readSessionUiState, writeSessionUiState, type WorkbenchLayout, type WorkbenchTool } from '@/shared/session-ui-state'
import { DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuGroup, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@monkeyai/ui/components/dropdown-menu'
import { supportsWorkbenchTool, useWorkspacePanel } from './store'
import './workbench.css'

export const WORKBENCH_TOOLS: WorkbenchTool[] = ['browser', 'files', 'canvas', 'changes', 'terminal']
const icons = { browser: Globe02Icon, files: Folder01Icon, canvas: AiDrawingIcon, changes: GitCompareIcon, terminal: ComputerTerminal01Icon }
export const workbenchPanelId = (scope: WorkspaceScope, tool: WorkbenchTool) => `workbench-${encodeURIComponent(scope.accountId)}-${encodeURIComponent(scope.sessionId)}-${tool}`

export function WorkbenchIcon({ tool }: { tool: WorkbenchTool }) {
  return <HugeiconsIcon icon={icons[tool]} size={16} aria-hidden="true" />
}

export function WorkbenchToolButtons({ scope, sessionTitle, panels, layout, onOpen, onClose, onLayoutChange }: {
  scope: WorkspaceScope
  sessionTitle: string
  panels: WorkbenchTool[]
  layout: WorkbenchLayout
  onOpen(tool: WorkbenchTool): void
  onClose(tool: WorkbenchTool): void
  onLayoutChange(layout: WorkbenchLayout): void
}) {
  const { t } = useTranslation()
  const terminal = useSyncExternalStore(clientTerminals.subscribe, clientTerminals.snapshot)
  const title = sessionTitle || t('nav.newSession')
  const label = t('workbench.forSession', { title })
  if (!scope.sessionId) return null
  return <div className="workbench-tool-buttons">
    <DropdownMenu>
      <DropdownMenuTrigger render={<button type="button" className="workbench-tool-button session-header-action" data-active={panels.length > 0} aria-label={label} title={label} />}>
        <HugeiconsIcon icon={ToolsIcon} size={16} strokeWidth={1.6} aria-hidden="true" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="workbench-tools-menu" aria-label={label}>
        <DropdownMenuGroup>
          {WORKBENCH_TOOLS.filter(supportsWorkbenchTool).map(tool => {
            const open = panels.includes(tool)
            const name = t('workbench.' + tool)
            const unavailable = tool === 'terminal' && !terminal && !open
            return <DropdownMenuCheckboxItem key={tool} className="workbench-tool-item" checked={open} closeOnClick
              aria-label={name} aria-controls={workbenchPanelId(scope, tool)} disabled={unavailable}
              onCheckedChange={checked => {
                if (!checked) onClose(tool)
                else {
                  onOpen(tool)
                  if (tool === 'terminal') { const entry = clientTerminals.session(scope); void entry.firstOpen().catch(error => entry.report(error)) }
                }
              }}>
              <WorkbenchIcon tool={tool} /><span className="workbench-tool-copy"><span>{name}</span>{unavailable && <span className="workbench-tool-unavailable">{t('errors.codes.terminal_unavailable')}</span>}</span>
            </DropdownMenuCheckboxItem>
          })}
        </DropdownMenuGroup>
        {panels.length > 1 && <>
          <DropdownMenuSeparator />
          <DropdownMenuGroup>
            <DropdownMenuLabel>{t('workbench.layout')}</DropdownMenuLabel>
            <DropdownMenuRadioGroup value={layout} onValueChange={value => onLayoutChange(value as WorkbenchLayout)}>
              {(['grid', 'columns', 'rows'] as const).map(value => <DropdownMenuRadioItem key={value} value={value} closeOnClick><LayoutIcon layout={value} />{t('workbench.' + value)}</DropdownMenuRadioItem>)}
            </DropdownMenuRadioGroup>
          </DropdownMenuGroup>
        </>}
      </DropdownMenuContent>
    </DropdownMenu>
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

export function WorkbenchPanels({ scope, panels, onClose, onReorder, renderPanel, renderNavigation }: {
  scope: WorkspaceScope
  panels: WorkbenchTool[]
  onClose(tool: WorkbenchTool): void
  onReorder(panels: WorkbenchTool[]): void
  renderPanel(tool: WorkbenchTool, active: boolean): ReactNode
  renderNavigation?(tool: WorkbenchTool): ReactNode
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
  const mounted = WORKBENCH_TOOLS.filter(tool => supportsWorkbenchTool(tool) && (visited.includes(tool) || panels.includes(tool)))
  return <div className="workbench" data-layout={layout} data-session-id={scope.sessionId}>
    <div className="workbench-grid-scroll"><div ref={grid} className="workbench-grid" style={{ minWidth: columns * 240 + (columns - 1) * 8, minHeight: rows * 200 + (rows - 1) * 8, gridTemplateColumns: columnSizes.map(size => `minmax(0, ${size}fr)`).join(' '), gridTemplateRows: rowSizes.map(size => `minmax(0, ${size}fr)`).join(' ') }}>
      {mounted.map(tool => {
        const index = panels.indexOf(tool), active = index !== -1
        const name = t('workbench.' + tool)
        const style: CSSProperties = active ? { gridColumn: index === panels.length - 1 && columns === 2 && panels.length % 2 ? '1 / -1' : index % columns + 1, gridRow: Math.floor(index / columns) + 1 } : {}
        return <section key={tool} id={workbenchPanelId(scope, tool)} data-tool={tool} className={`workbench-pane${dropTarget === tool ? ' is-drop-target' : ''}`} style={style} hidden={!active}
          aria-label={name} onPointerDownCapture={() => { if (grid.current) grid.current.dataset.activeTool = tool }} onFocusCapture={() => { if (grid.current) grid.current.dataset.activeTool = tool }} onDragOver={event => { if (dragging && dragging !== tool) { event.preventDefault(); event.dataTransfer.dropEffect = 'move'; setDropTarget(tool) } }}
          onDrop={event => { if (dragging && dragging !== tool) { event.preventDefault(); move(dragging, index) }; setDragging(null); setDropTarget(null) }}>
          <div className={`workbench-pane-header${renderNavigation ? ' has-navigation' : ''}`}>
            {renderNavigation?.(tool)}
            <button type="button" className="workbench-pane-drag" hidden={Boolean(renderNavigation) && panels.length < 2} draggable aria-label={name + ' · ' + t('workbench.move')} title={t('workbench.move')}
              onDragStart={event => { setDragging(tool); event.dataTransfer.effectAllowed = 'move'; event.dataTransfer.setData('text/x-monkeyai-workbench', tool) }}
              onDragEnd={() => { setDragging(null); setDropTarget(null) }}
              onKeyDown={event => { if (['ArrowLeft', 'ArrowUp', 'ArrowRight', 'ArrowDown'].includes(event.key)) { event.preventDefault(); move(tool, index + (event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 1)) } }}>
              {!renderNavigation && <><WorkbenchIcon tool={tool} /><span>{name}</span></>}<svg className="workbench-grip" width="12" height="16" viewBox="0 0 12 16" fill="currentColor" aria-hidden="true"><circle cx="4" cy="4" r="1" /><circle cx="8" cy="4" r="1" /><circle cx="4" cy="8" r="1" /><circle cx="8" cy="8" r="1" /><circle cx="4" cy="12" r="1" /><circle cx="8" cy="12" r="1" /></svg>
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
