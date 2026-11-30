/**
 * [INPUT]: 分组及其成员、桌面语言、重命名回调和分镜制作方案的可用状态。
 * [OUTPUT]: 提供分组卡片、原位重命名、进入分组和创建制作方案的入口。
 * [POS]: 画布上的分组预览；保存用户输入的名称，临时标题和成员计数随界面语言更新。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useTranslation } from 'react-i18next'
import { useRef, useState } from 'react'
import { HugeiconsIcon } from '@hugeicons/react'
import { FolderOpenIcon } from '@hugeicons/core-free-icons'
import type { CanvasNode, GroupCanvasNode } from '@monkeyai/protocol'
import './canvas-groups.css'

export function CanvasGroupCard({ node, members, dropActive = false, renameDisabled = false, onGenerateVideoPlan, videoPlanDisabledReason, onRename, onEnter }: { node: GroupCanvasNode; members: CanvasNode[]; dropActive?: boolean; renameDisabled?: boolean; onGenerateVideoPlan?(): void; videoPlanDisabledReason?: string; onRename?(title: string): void; onEnter(): void }) {
  const { t } = useTranslation()
  const groupName = node.title?.trim() || t('canvasResults.unnamedGroup')
  const storyboard = members.length > 0 && members.every(member => member.type === 'text' && member.textRole === 'storyboard')
  const [draft, setDraft] = useState<string>()
  // Escape 会先卸载输入框，显式丢弃待提交名称。
  const cancelled = useRef(false)
  const startRename = () => {
    if (renameDisabled) return
    cancelled.current = false
    setDraft(node.title?.trim() ?? '')
  }
  const commit = () => {
    if (cancelled.current) { cancelled.current = false; return }
    if (draft === undefined) return
    const title = draft.trim()
    setDraft(undefined)
    if (title && title !== (node.title?.trim() ?? '')) onRename?.(title)
  }
  const enterButton = <button type="button" aria-label={t('canvasGroup.openNamed', { name: groupName })} onPointerDown={event => event.stopPropagation()} onClick={onEnter}><HugeiconsIcon icon={FolderOpenIcon} size="1.25em" strokeWidth={1.7} aria-hidden="true" /><span>{t('canvasGroup.enter')}</span></button>
  return <div className="design-canvas-group-card" style={{ fontSize: node.width / 300 * 14 }}>
    <div className="design-canvas-group-heading">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true"><path d="M3 7a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v10H3Z" /></svg>
      <span>{t(storyboard ? 'canvasGroup.storyGroup' : 'canvasGroup.itemGroup')}</span><span>{t(storyboard ? 'canvasGroup.shots' : 'canvasGroup.items', { count: members.length })}</span>
    </div>
    {draft === undefined
      ? <strong
        className="design-canvas-group-title" dir="auto"
        role={renameDisabled ? undefined : 'button'}
        tabIndex={renameDisabled ? undefined : 0}
        title={renameDisabled ? undefined : t('canvasGroup.renameHint')}
        onPointerDown={event => event.stopPropagation()}
        onClick={startRename}
        onKeyDown={event => {
          if (renameDisabled || (event.key !== 'Enter' && event.key !== ' ')) return
          // 空格用于重命名时，阻止画布接手平移。
          event.preventDefault()
          event.stopPropagation()
          startRename()
        }}
      >{groupName}</strong>
      : <input
        className="design-canvas-group-title design-canvas-group-title-input"
        autoFocus dir="auto"
        aria-label={t('canvasGroup.name')}
        maxLength={80}
        value={draft}
        onPointerDown={event => event.stopPropagation()}
        onClick={event => event.stopPropagation()}
        onChange={event => setDraft(event.target.value)}
        onBlur={commit}
        onKeyDown={event => {
          if (event.key === 'Enter') { event.preventDefault(); commit() }
          else if (event.key === 'Escape') { event.preventDefault(); cancelled.current = true; setDraft(undefined) }
        }}
      />}
    <div className="design-canvas-group-preview">
      {members.slice(0, 3).map(member => <div key={member.id}><span aria-hidden="true" /><span dir="auto">{member.title?.trim() || (member.type === 'text' ? member.content.trim().split('\n')[0]?.replace(/^#+\s*/, '') : '') || t('canvasGroup.unnamedItem')}</span></div>)}
      {!members.length && <span>{t('canvasGroup.empty')}</span>}
    </div>
    {dropActive && <div className="design-canvas-group-drop-label" role="status">{t('canvasGroup.drop')}</div>}
    {storyboard && onGenerateVideoPlan ? <div className="design-canvas-group-plan-actions">
      <button type="button" disabled={Boolean(videoPlanDisabledReason)} title={videoPlanDisabledReason ?? t('canvasGroup.planHint')} onPointerDown={event => event.stopPropagation()} onClick={event => { event.stopPropagation(); onGenerateVideoPlan() }}>{t('canvasGroup.plan')}</button>
      {enterButton}
    </div> : enterButton}
  </div>
}
