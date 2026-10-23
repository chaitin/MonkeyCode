/**
 * [INPUT]: 依赖画布快捷键目录、当前工具上下文及页面注入的设置与反馈入口。
 * [OUTPUT]: 提供 CanvasHelpMenu，展开指南、反馈和当前画布可用的快捷键。
 * [POS]: 画布帮助入口；跨功能的弹窗由页面回调打开，按键说明复用独立目录。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useState } from 'react'
import { HugeiconsIcon } from '@hugeicons/react'
import { ArrowRight01Icon, BulbIcon, Comment01Icon, HelpCircleIcon, InboxIcon, KeyboardIcon } from '@hugeicons/core-free-icons'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@monkeyai/ui/components/dropdown-menu'
import { canvasShortcutGroups, type CanvasShortcutContext, type ShortcutChord, type ShortcutGroup } from './canvas-shortcuts'

type HelpPanel = 'tutorial' | 'feedback' | 'wish' | 'shortcuts'

/** 设置与反馈弹窗属于别的 feature，features 之间不许互相 import，打开动作由页面层传进来 */
export interface CanvasHelpMenuProps {
  onOpenSettings(section: 'diagnostics' | 'shortcuts'): void
  onOpenFeedback(category: 'bug' | 'feature'): void
  shortcutContext?: CanvasShortcutContext
}

const items: Array<{ id: HelpPanel; label: string; icon: typeof BulbIcon }> = [
  { id: 'tutorial', label: '教程', icon: BulbIcon },
  { id: 'feedback', label: '反馈', icon: InboxIcon },
  { id: 'wish', label: '功能许愿', icon: Comment01Icon },
  { id: 'shortcuts', label: '快捷键', icon: KeyboardIcon },
]

function chordText(chord: ShortcutChord): string {
  const symbolic = chord.keys.every(key => key.length <= 1 || key === '⌫' || key === '⌥' || key === '⇧' || key === '⌘')
  return chord.keys.join(symbolic ? '' : '+')
}

function ShortcutKeys({ chords }: { chords: ShortcutChord[] }) {
  return <span className="design-help-keys">
    {chords.map((chord, chordIndex) => <span key={chordIndex} className="design-help-chord">
      {chordIndex > 0 && <span className="design-help-key-sep">或</span>}
      {chord.keys.map((key, keyIndex) => <kbd key={`${chordIndex}-${keyIndex}`}>{key}</kbd>)}
    </span>)}
  </span>
}

function ShortcutGroups({ context }: { context?: CanvasShortcutContext }) {
  const groups = canvasShortcutGroups(context)
  const [override, setOverride] = useState<Record<string, boolean>>({})
  const toggle = (group: ShortcutGroup) => setOverride(current => ({ ...current, [group.id]: !(current[group.id] ?? group.open) }))
  return <div className="design-help-shortcuts" onWheel={event => event.stopPropagation()}>
    {groups.map(group => {
      const open = override[group.id] ?? group.open
      return <section key={group.id} className={open ? 'is-open' : undefined}>
        <button type="button" aria-expanded={open} onClick={() => toggle(group)}>
          <span>{group.title}</span>
          {open ? <span className="design-help-shortcut-chevron" aria-hidden="true" /> : <span className="design-help-shortcut-summary">{group.rows.slice(0, 3).map(item => `${chordText(item.chords[0]!)} ${item.label}`).join(' · ')}</span>}
        </button>
        {open && <>
          <ul>
            {group.rows.map(item => <li key={item.id}><ShortcutKeys chords={item.chords} /><span>{item.label}</span></li>)}
          </ul>
          {group.note && <p className="design-help-shortcut-note">{group.note}</p>}
        </>}
      </section>
    })}
  </div>
}

export function CanvasHelpMenu({ onOpenSettings: show, onOpenFeedback: showFeedback, shortcutContext }: CanvasHelpMenuProps) {
  const [menuOpen, setMenuOpen] = useState(false)
  const [panel, setPanel] = useState<HelpPanel | null>(null)
  const shortcutKey = [
    shortcutContext?.tool ?? '',
    shortcutContext?.nodeTypes?.join(',') ?? '',
    shortcutContext?.selectedTypes?.join(',') ?? '',
    shortcutContext?.textEditing ? '1' : '0',
    shortcutContext?.composition ? '1' : '0',
    shortcutContext?.inGroup ? '1' : '0',
    shortcutContext?.mac === undefined ? '' : shortcutContext.mac ? 'mac' : 'other',
  ].join('|')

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
        <HugeiconsIcon icon={HelpCircleIcon} size={16} strokeWidth={1.5} aria-hidden="true" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" side="top" sideOffset={36} className="design-help-menu" onPointerDown={event => event.stopPropagation()}>
        {items.map(item => <DropdownMenuItem key={item.id} className="design-help-menu-item" onClick={() => { setMenuOpen(false); setPanel(item.id) }}>
          <HugeiconsIcon icon={item.icon} size={16} strokeWidth={1.6} aria-hidden="true" />
          <span>{item.label}</span>
          <HugeiconsIcon icon={ArrowRight01Icon} size={14} strokeWidth={1.8} className="design-help-menu-chevron" aria-hidden="true" />
        </DropdownMenuItem>)}
      </DropdownMenuContent>
    </DropdownMenu>
    {panel && <section className={'design-help-panel' + (panel === 'shortcuts' ? ' is-shortcuts' : '')} role="dialog" aria-label={items.find(item => item.id === panel)?.label}>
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
        <ShortcutGroups key={shortcutKey} context={shortcutContext} />
        <button type="button" onClick={() => { setPanel(null); show('shortcuts') }}>应用快捷键</button>
      </div>}
    </section>}
  </div>
}
