import { useEffect, useState } from 'react'
import { HugeiconsIcon } from '@hugeicons/react'
import { ArrowRight01Icon, BulbIcon, Comment01Icon, InboxIcon, KeyboardIcon } from '@hugeicons/core-free-icons'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@monkeyai/ui/components/dropdown-menu'
import { useSettingsDialog } from '@/features/settings/useSettingsDialog'

type HelpPanel = 'tutorial' | 'feedback' | 'wish' | 'shortcuts'

const items: Array<{ id: HelpPanel; label: string; icon: typeof BulbIcon }> = [
  { id: 'tutorial', label: '教程', icon: BulbIcon },
  { id: 'feedback', label: '反馈', icon: InboxIcon },
  { id: 'wish', label: '功能许愿', icon: Comment01Icon },
  { id: 'shortcuts', label: '快捷键', icon: KeyboardIcon },
]

const undoShortcut = typeof navigator !== 'undefined' && /Mac|iPhone|iPad|iPod/.test(navigator.platform) ? '⌘Z' : 'Ctrl+Z'
const canvasShortcuts = [
  ['V', '选择、框选容器'],
  ['H', '移动画布'],
  ['Space', '按住临时移动'],
  ['Z', '缩放工具'],
  ['C', '裁剪'],
  ['E', '消除'],
  ['Alt + 点击', '选择上层容器下方的图片'],
  ['Esc', '退出编辑或取消合成'],
  [undoShortcut, '撤销，Shift 重做'],
]

export function CanvasHelpMenu() {
  const { show } = useSettingsDialog()
  const [panel, setPanel] = useState<HelpPanel | null>(null)

  useEffect(() => {
    if (!panel) return
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') setPanel(null) }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [panel])

  return <div className="design-global-help-anchor">
    <DropdownMenu>
      <DropdownMenuTrigger className="design-global-help" aria-label="帮助指南">
        <span aria-hidden="true">?</span>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" side="top" sideOffset={36} className="design-help-menu" onPointerDown={event => event.stopPropagation()}>
        {items.map(item => <DropdownMenuItem key={item.id} className="design-help-menu-item" onClick={() => setPanel(item.id)}>
          <HugeiconsIcon icon={item.icon} size={16} strokeWidth={1.6} aria-hidden="true" />
          <span>{item.label}</span>
          <HugeiconsIcon icon={ArrowRight01Icon} size={14} strokeWidth={1.8} className="design-help-menu-chevron" aria-hidden="true" />
        </DropdownMenuItem>)}
      </DropdownMenuContent>
    </DropdownMenu>
    {panel && <section className="design-help-panel" role="dialog" aria-label={items.find(item => item.id === panel)?.label}>
      <header>
        <strong>{items.find(item => item.id === panel)?.label}</strong>
        <button type="button" aria-label="关闭帮助" onClick={() => setPanel(null)}><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 4 12 12M12 4 4 12" /></svg></button>
      </header>
      {panel === 'tutorial' && <ol>
        <li>用选择工具点选或框选容器，再编辑文字和图片。</li>
        <li>移动工具或按住空格拖动画布，滚轮缩放。</li>
        <li>点选上层容器即可编辑；按住 Alt 点击，可选择它下方的图片。</li>
        <li>图层可以调整上下顺序，合成图片会生成新的图片容器。</li>
      </ol>}
      {panel === 'feedback' && <div className="design-help-panel-body">
        <p>遇到问题可以导出诊断信息，方便定位。</p>
        <button type="button" onClick={() => { setPanel(null); show('diagnostics') }}>打开诊断</button>
      </div>}
      {panel === 'wish' && <p>功能许愿还没有在线入口。可以在当前对话里直接说你想要的能力。</p>}
      {panel === 'shortcuts' && <div className="design-help-panel-body">
        <ul>{canvasShortcuts.map(([key, label]) => <li key={key}><kbd>{key}</kbd><span>{label}</span></li>)}</ul>
        <button type="button" onClick={() => { setPanel(null); show('shortcuts') }}>应用快捷键</button>
      </div>}
    </section>}
  </div>
}
