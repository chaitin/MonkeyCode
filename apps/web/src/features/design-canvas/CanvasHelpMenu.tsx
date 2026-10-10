import { useEffect, useState } from 'react'
import { HugeiconsIcon } from '@hugeicons/react'
import { ArrowRight01Icon, BulbIcon, Comment01Icon, InboxIcon, KeyboardIcon } from '@hugeicons/core-free-icons'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@monkeyai/ui/components/dropdown-menu'

type HelpPanel = 'tutorial' | 'feedback' | 'wish' | 'shortcuts'

/** 设置与反馈弹窗属于别的 feature，features 之间不许互相 import，打开动作由页面层传进来 */
export interface CanvasHelpMenuProps {
  onOpenSettings(section: 'diagnostics' | 'shortcuts'): void
  onOpenFeedback(category: 'bug' | 'feature'): void
}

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
  ['Z', '按住临时缩放，松开恢复选择和平移'],
  ['+ / −', '放大 / 缩小'],
  ['C', '裁剪'],
  ['P', '钢笔抠图'],
  ['E', '消除'],
  ['Alt / Option', '闭合前拖锚点拉出手柄；闭合后拖直角锚点直接拉出手柄，按住 Alt 改为移动锚点'],
  ['Backspace / Delete', '钢笔模式下回退最后一个锚点'],
  ['Esc', '退出编辑或取消合成'],
  [undoShortcut, '撤销；钢笔模式下回退锚点，Shift 重做'],
]

export function CanvasHelpMenu({ onOpenSettings: show, onOpenFeedback: showFeedback }: CanvasHelpMenuProps) {
  const [menuOpen, setMenuOpen] = useState(false)
  const [panel, setPanel] = useState<HelpPanel | null>(null)

  useEffect(() => {
    if (!panel) return
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') setPanel(null) }
    // 画布自己会在冒泡阶段截住 pointerdown，所以必须在捕获阶段听，点外面才关得掉。
    const onPointer = (event: PointerEvent) => {
      const target = event.target instanceof Element ? event.target : event.target instanceof Node ? event.target.parentElement : null
      if (target?.closest('.design-help-panel, .design-help-menu, [data-slot="dropdown-menu-content"]')) return
      setPanel(null)
    }
    document.addEventListener('keydown', onKey)
    document.addEventListener('pointerdown', onPointer, true)
    return () => {
      document.removeEventListener('keydown', onKey)
      document.removeEventListener('pointerdown', onPointer, true)
    }
  }, [panel])

  return <div className="design-global-help-anchor">
    <DropdownMenu open={menuOpen} onOpenChange={open => { setMenuOpen(open); if (open) setPanel(null) }}>
      <DropdownMenuTrigger className="design-global-help" aria-label="帮助指南">
        <span aria-hidden="true">?</span>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" side="top" sideOffset={36} className="design-help-menu" onPointerDown={event => event.stopPropagation()}>
        {items.map(item => <DropdownMenuItem key={item.id} className="design-help-menu-item" onClick={() => { setMenuOpen(false); setPanel(item.id) }}>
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
        <li>移动工具或按住空格拖动画布。按住 Z 滚动滚轮缩放，松开后恢复选择和平移；Ctrl 或 ⌘ 加滚轮也可以，+ / − 以画布中心缩放。</li>
        <li>点选上层容器即可编辑。</li>
        <li>在画布列表里可以拖动或用箭头调整图层上下顺序，合成图片会生成新的图片容器。</li>
      </ol>}
      {panel === 'feedback' && <div className="design-help-panel-body">
        <p>遇到问题可以直接提交反馈，附上截图更容易定位；也可以导出诊断信息。</p>
        <button type="button" onClick={() => { setPanel(null); showFeedback('bug') }}>提交反馈</button>
        <button type="button" onClick={() => { setPanel(null); show('diagnostics') }}>打开诊断</button>
      </div>}
      {panel === 'wish' && <div className="design-help-panel-body">
        <p>想要什么能力可以告诉我们，也可以在当前对话里直接说。</p>
        <button type="button" onClick={() => { setPanel(null); showFeedback('feature') }}>提交许愿</button>
      </div>}
      {panel === 'shortcuts' && <div className="design-help-panel-body">
        <ul>{canvasShortcuts.map(([key, label]) => <li key={key}><kbd>{key}</kbd><span>{label}</span></li>)}</ul>
        <button type="button" onClick={() => { setPanel(null); show('shortcuts') }}>应用快捷键</button>
      </div>}
    </section>}
  </div>
}
