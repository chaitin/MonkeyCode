import { useEffect, useRef, type CSSProperties } from 'react'
import { useTranslation } from 'react-i18next'
import type { SkillCommand } from '@monkeyai/protocol'

export function SkillCommandMenu({ id, commands, activeIndex, onActiveChange, onChoose, loading, error, style }: {
  id: string
  commands: SkillCommand[]
  activeIndex: number
  onActiveChange(index: number): void
  onChoose(command: SkillCommand): void
  loading?: boolean
  error?: string
  style?: CSSProperties
}) {
  const { t } = useTranslation()
  const list = useRef<HTMLDivElement>(null)
  const commandNames = commands.map(command => command.name).join('\n')
  useEffect(() => { list.current?.querySelector<HTMLElement>('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' }) }, [activeIndex, commandNames])
  return <div data-slot="popover-content" className="composer-menu composer-skill-menu" style={style} onMouseDown={event => event.preventDefault()}>
    <div className="composer-skill-menu-heading"><span>{t('capabilities.skills.use')}</span><span>{t('capabilities.skills.pickHint')}</span></div>
    <div id={id} ref={list} role="listbox" aria-label={t('capabilities.skills.use')} className="composer-skill-options">
      {!loading && commands.map((command, index) => <button type="button" role="option" id={id + '-' + index} key={command.name} aria-selected={index === activeIndex} tabIndex={-1}
        className="composer-skill-option" title={command.description} onMouseMove={() => onActiveChange(index)} onClick={() => onChoose(command)}>
        <span className="capability-name">/{command.name}</span><span className="capability-description">{command.description}</span>
      </button>)}
      {(loading || error || !commands.length) && <p className="capability-empty" role="status">{loading ? t('session.loading') : error || t('capabilities.skills.noCommands')}</p>}
    </div>
  </div>
}
