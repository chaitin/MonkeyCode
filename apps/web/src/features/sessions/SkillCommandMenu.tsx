/**
 * [INPUT]: 依赖技能命令候选、输入框传入的定位与选择回调、翻译文案和 SkillName。
 * [OUTPUT]: 展示斜杠命令列表、当前动作与技能下载准备状态，滚动保持当前选项可见。
 * [POS]: 输入框斜杠菜单的展示组件；命令筛选、键盘选择和技能准备由输入框协调。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useRef, type CSSProperties } from 'react'
import { useTranslation } from 'react-i18next'
import type { SkillCommand } from '@monkeyai/protocol'
import { Spinner } from '@monkeyai/ui/components/spinner'
import { SkillName } from '@/shared/ui/SkillName'

export function SkillCommandMenu({ id, commands, activeIndex, onActiveChange, onChoose, loading, resolving, style }: {
  id: string
  commands: SkillCommand[]
  activeIndex: number
  onActiveChange(index: number): void
  onChoose(command: SkillCommand): void
  loading?: boolean
  /** 正在准备的技能（resolveId），下载完才知道命令名 */
  resolving?: string | null
  style?: CSSProperties
}) {
  const { t } = useTranslation()
  const list = useRef<HTMLDivElement>(null)
  const commandNames = commands.map(command => command.name).join('\n')
  useEffect(() => { list.current?.querySelector<HTMLElement>('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' }) }, [activeIndex, commandNames])
  const active = commands[activeIndex]
  const hint = active?.builtin && active.name === 'goal' ? 'capabilities.skills.goalPickHint' : 'capabilities.skills.pickHint'
  return <div data-slot="popover-content" className="composer-menu composer-skill-menu" style={style} onMouseDown={event => event.preventDefault()}>
    <div className="composer-skill-menu-heading"><span>{t('capabilities.skills.commandMenu')}</span>{active && !loading && <span>{t(hint)}</span>}</div>
    <div id={id} ref={list} role="listbox" aria-label={t('capabilities.skills.commandMenu')} className="composer-skill-options">
      {!loading && commands.map((command, index) => <button type="button" role="option" id={id + '-' + index} key={command.resolveId ?? command.name} aria-selected={index === activeIndex} tabIndex={-1}
        className="composer-skill-option" aria-busy={command.resolveId !== undefined && command.resolveId === resolving || undefined}
        title={command.description}
        onMouseMove={() => onActiveChange(index)} onClick={() => onChoose(command)}>
        {/* 启用、下载都是选中后在背后完成的，候选不区分；只有要等下载时在这一项上显示准备中 */}
        <span className="composer-skill-name"><span className="capability-name"><SkillName command={command.name} name={command.title ?? command.name} /></span>
          {command.resolveId && command.resolveId === resolving && <span className="composer-skill-badge"><Spinner className="size-3" />{t('capabilities.skills.preparing')}</span>}</span>
        <span className="capability-description">{command.description}</span>
      </button>)}
      {(loading || !commands.length) && <p className="capability-empty" role="status">{loading ? t('session.loading') : t('capabilities.skills.noCommands')}</p>}
    </div>
  </div>
}
