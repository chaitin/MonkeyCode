/**
 * [INPUT]: 依赖画布快捷键目录、当前语言、工具上下文及页面注入的设置与反馈入口。
 * [OUTPUT]: 帮助入口的悬停提示和读屏名称使用同一词条。提供 CanvasHelpMenu，展开指南、反馈和当前画布可用的快捷键。
 * [POS]: 画布帮助入口；跨功能的弹窗由页面回调打开，按键说明复用独立目录。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { ArrowRight01Icon, BulbIcon, Comment01Icon, HelpCircleIcon, InboxIcon, KeyboardIcon } from '@hugeicons/core-free-icons'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@monkeyai/ui/components/dropdown-menu'
import { canvasShortcutGroups, canvasShortcutKeys, type CanvasShortcutContext, type ShortcutChord, type ShortcutGroup } from './canvas-shortcuts'

type HelpPanel = 'tutorial' | 'feedback' | 'wish' | 'shortcuts'

/** 设置与反馈弹窗属于别的 feature，features 之间不许互相 import，打开动作由页面层传进来 */
export interface CanvasHelpMenuProps {
  onOpenSettings(section: 'diagnostics' | 'shortcuts'): void
  onOpenFeedback(category: 'bug' | 'feature'): void
  shortcutContext?: CanvasShortcutContext
}

const items: Array<{ id: HelpPanel; icon: typeof BulbIcon }> = [
  { id: 'tutorial', icon: BulbIcon },
  { id: 'feedback', icon: InboxIcon },
  { id: 'wish', icon: Comment01Icon },
  { id: 'shortcuts', icon: KeyboardIcon },
]

function chordText(chord: ShortcutChord): string {
  const symbolic = chord.keys.every(key => key.length <= 1 || key === '⌫' || key === '⌥' || key === '⇧' || key === '⌘')
  return chord.keys.join(symbolic ? '' : '+')
}

function ShortcutKeys({ chords }: { chords: ShortcutChord[] }) {
  const { t } = useTranslation()
  return <span className="design-help-keys" dir="ltr">
    {chords.map((chord, chordIndex) => <span key={chordIndex} className="design-help-chord">
      {chordIndex > 0 && <span className="design-help-key-sep">{t('canvasHelp.or')}</span>}
      {chord.keys.map((key, keyIndex) => <kbd key={`${chordIndex}-${keyIndex}`}>{key}</kbd>)}
    </span>)}
  </span>
}

function ShortcutGroups({ context }: { context?: CanvasShortcutContext }) {
  const { t } = useTranslation()
  const groups = canvasShortcutGroups(t, context)
  const [override, setOverride] = useState<Record<string, boolean>>({})
  const toggle = (group: ShortcutGroup) => setOverride(current => ({ ...current, [group.id]: !(current[group.id] ?? group.open) }))
  return <div className="design-help-shortcuts" onWheel={event => event.stopPropagation()}>
    {groups.map(group => {
      const open = override[group.id] ?? group.open
      return <section key={group.id} className={open ? 'is-open' : undefined}>
        <button type="button" aria-expanded={open} onClick={() => toggle(group)}>
          <span>{group.title}</span>
          {open ? <span className="design-help-shortcut-chevron" aria-hidden="true" /> : <span className="design-help-shortcut-summary">{group.rows.slice(0, 3).map((item, index) => <span key={item.id}>{index > 0 && ' · '}<bdi dir="ltr">{chordText(item.chords[0]!)}</bdi> {item.label}</span>)}</span>}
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
  const { t } = useTranslation()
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

  return <div className="design-global-help-anchor" data-tooltip={t('canvasHelp.guide')}>
    <DropdownMenu open={menuOpen} onOpenChange={open => { setMenuOpen(open); if (open) setPanel(null) }}>
      <DropdownMenuTrigger className="design-global-help" aria-label={t('canvasHelp.guide')}>
        <HugeiconsIcon icon={HelpCircleIcon} size={16} strokeWidth={1.5} aria-hidden="true" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" side="top" sideOffset={36} className="design-help-menu" onPointerDown={event => event.stopPropagation()}>
        {items.map(item => <DropdownMenuItem key={item.id} className="design-help-menu-item" onClick={() => { setMenuOpen(false); setPanel(item.id) }}>
          <HugeiconsIcon icon={item.icon} size={16} strokeWidth={1.6} aria-hidden="true" />
          <span>{t('canvasHelp.' + item.id)}</span>
          <HugeiconsIcon icon={ArrowRight01Icon} size={14} strokeWidth={1.8} className="design-help-menu-chevron" aria-hidden="true" />
        </DropdownMenuItem>)}
      </DropdownMenuContent>
    </DropdownMenu>
    {panel && <section className={'design-help-panel' + (panel === 'shortcuts' ? ' is-shortcuts' : '')} role="dialog" aria-label={t('canvasHelp.' + panel)}>
      <header>
        <strong>{t('canvasHelp.' + panel)}</strong>
        <button type="button" aria-label={t('canvasHelp.close')} onClick={() => setPanel(null)}><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 4 12 12M12 4 4 12" /></svg></button>
      </header>
      {panel === 'tutorial' && <ol>
        <li>{t('canvasHelp.selectGuide')}</li>
        <li>{t('canvasHelp.panGuide', { mod: canvasShortcutKeys(shortcutContext?.mac).mod })}</li>
        <li>{t('canvasHelp.topGuide')}</li>
        <li>{t('canvasHelp.layersGuide')}</li>
      </ol>}
      {panel === 'feedback' && <div className="design-help-panel-body">
        <p>{t('canvasHelp.reportHint')}</p>
        <button type="button" onClick={() => { setPanel(null); showFeedback('bug') }}>{t('canvasHelp.report')}</button>
        <button type="button" onClick={() => { setPanel(null); show('diagnostics') }}>{t('canvasHelp.diagnostics')}</button>
      </div>}
      {panel === 'wish' && <div className="design-help-panel-body">
        <p>{t('canvasHelp.wishHint')}</p>
        <button type="button" onClick={() => { setPanel(null); showFeedback('feature') }}>{t('canvasHelp.request')}</button>
      </div>}
      {panel === 'shortcuts' && <div className="design-help-panel-body">
        <ShortcutGroups key={shortcutKey} context={shortcutContext} />
        <button type="button" onClick={() => { setPanel(null); show('shortcuts') }}>{t('canvasHelp.appKeys')}</button>
      </div>}
    </section>}
  </div>
}
