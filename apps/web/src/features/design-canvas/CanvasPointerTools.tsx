/**
 * [INPUT]: 读取当前指针工具、临时平移状态、窗口词表及画布的工具切换回调。
 * [OUTPUT]: 展示选择与平移工具、各自的快捷键以及当前生效的操作。
 * [POS]: 画布底部的指针工具菜单。键盘事件、空间坐标和临时平移仍由画布持有。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { ArrowDown01Icon, Cursor01Icon } from '@hugeicons/core-free-icons'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@monkeyai/ui/components/dropdown-menu'

type PointerTool = 'select' | 'hand'

function PointerIcon({ tool }: { tool: PointerTool }) {
  if (tool === 'select') return <HugeiconsIcon icon={Cursor01Icon} size={16} strokeWidth={1.5} aria-hidden="true" />
  return <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
    <path d="M5.3 7V3.8a1 1 0 0 1 2 0V7 3a1 1 0 0 1 2 0v4-2.4a1 1 0 0 1 2 0V7l.3-.9a1 1 0 0 1 1.9.6l-1 3.5A4 4 0 0 1 8.7 13H8a4 4 0 0 1-3.5-2.1L2.7 7.6a1 1 0 0 1 1.7-1L5.3 8V7Z" />
  </svg>
}

export function CanvasPointerTools({ active, onSelect }: { active?: PointerTool; onSelect(tool: PointerTool): void }) {
  const { t } = useTranslation()
  const current = active ?? 'select'
  const hint = t(`canvasAssets.tools.${current}Hint`)
  return <DropdownMenu>
    <DropdownMenuTrigger className="design-global-tool-picker" aria-label={hint}
      aria-keyshortcuts={current === 'hand' ? 'H Space' : 'V'} data-tip={hint}>
      <PointerIcon tool={current} /><span>{t(`canvasAssets.tools.${current}`)}</span>
      <HugeiconsIcon className="design-global-tool-chevron" icon={ArrowDown01Icon} size={12} strokeWidth={1.5} aria-hidden="true" />
    </DropdownMenuTrigger>
    <DropdownMenuContent align="start" side="top" sideOffset={10} className="design-tool-menu" onPointerDown={event => event.stopPropagation()}>
      {(['select', 'hand'] as const).map(tool => {
        const key = tool === 'select' ? 'V' : 'H'
        return <DropdownMenuItem key={tool} className={active === tool ? 'is-active' : undefined}
          title={t('canvasAssets.tools.shortcut', { key })} aria-keyshortcuts={key} onClick={() => onSelect(tool)}>
          <span className="design-tool-menu-check" aria-hidden="true">{active === tool ? '✓' : ''}</span>
          <PointerIcon tool={tool} /><span>{t(`canvasAssets.tools.${tool}`)}</span>
        </DropdownMenuItem>
      })}
    </DropdownMenuContent>
  </DropdownMenu>
}
