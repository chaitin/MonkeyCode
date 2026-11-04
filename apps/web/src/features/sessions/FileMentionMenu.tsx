/**
 * [INPUT]: 依赖工作区搜索结果、输入框传入的定位与选择回调、翻译文案和图标。
 * [OUTPUT]: 展示文件候选、当前选项和搜索状态，提供选择与重试入口。
 * [POS]: 输入框文件引用菜单的展示组件；与技能菜单共用布局和样式。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useRef, type CSSProperties } from 'react'
import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { File01Icon, Folder01Icon } from '@hugeicons/core-free-icons'
import type { WorkspaceSearchEntry, WorkspaceSearchResult } from '@monkeyai/protocol'
import { Button } from '@monkeyai/ui/components/button'

/** 输入框 @ 的文件候选浮层；结构和样式同技能菜单，每行是文件名加灰色目录 */
export function FileMentionMenu({ id, result, loading, error, activeIndex, onActiveChange, onChoose, onRetry, style }: {
  id: string
  result: WorkspaceSearchResult | null
  loading?: boolean
  error?: unknown
  activeIndex: number
  onActiveChange(index: number): void
  onChoose(entry: WorkspaceSearchEntry): void
  onRetry(): void
  style?: CSSProperties
}) {
  const { t } = useTranslation()
  const list = useRef<HTMLDivElement>(null)
  const entries = result?.entries ?? []
  const keys = entries.map((entry) => entry.path).join('\n')
  useEffect(() => { list.current?.querySelector<HTMLElement>('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' }) }, [activeIndex, keys])
  return <div data-slot="popover-content" className="composer-menu composer-skill-menu composer-mention-menu" style={style} onMouseDown={event => event.preventDefault()}>
    <div className="composer-skill-menu-heading"><span>{t('composer.mention.title')}</span><span>{t('composer.mention.pickHint')}</span></div>
    <div id={id} ref={list} role="listbox" aria-label={t('composer.mention.title')} aria-busy={loading || undefined} className="composer-skill-options">
      {entries.map((entry, index) => {
        const slash = entry.path.lastIndexOf('/')
        const name = entry.path.slice(slash + 1)
        const directory = slash > 0 ? entry.path.slice(0, slash) : ''
        return <button type="button" role="option" id={id + '-' + index} key={entry.path} aria-selected={index === activeIndex} tabIndex={-1}
          className="composer-skill-option composer-mention-option" title={entry.path} onMouseMove={() => onActiveChange(index)} onClick={() => onChoose(entry)}>
          <HugeiconsIcon icon={entry.kind === 'directory' ? Folder01Icon : File01Icon} size={15} strokeWidth={1.6} aria-hidden="true" />
          <span className="composer-mention-name">{entry.kind === 'directory' ? name + '/' : name}</span>
          {directory && <span className="composer-mention-dir">{directory}</span>}
        </button>
      })}
      {!entries.length && <p className="capability-empty" role="status">{error ? t('composer.mention.failed') : loading ? t('session.loading') : t('composer.mention.empty')}</p>}
    </div>
    {(Boolean(error) || result?.truncated) && <div className="composer-mention-footer">
      <span>{error ? t('composer.mention.failed') : t('composer.mention.truncated', { count: result?.indexed ?? 0 })}</span>
      {Boolean(error) && <Button type="button" size="xs" variant="ghost" onClick={onRetry}>{t('session.retry')}</Button>}
    </div>}
  </div>
}
