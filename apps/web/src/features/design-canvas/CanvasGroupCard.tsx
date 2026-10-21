import { useRef, useState } from 'react'
import { HugeiconsIcon } from '@hugeicons/react'
import { FolderOpenIcon } from '@hugeicons/core-free-icons'
import type { CanvasNode, GroupCanvasNode } from '@monkeyai/protocol'
import './canvas-groups.css'

export function CanvasGroupCard({ node, members, dropActive = false, renameDisabled = false, onGenerateVideoPlan, videoPlanDisabledReason, onRename, onEnter }: { node: GroupCanvasNode; members: CanvasNode[]; dropActive?: boolean; renameDisabled?: boolean; onGenerateVideoPlan?(): void; videoPlanDisabledReason?: string; onRename?(title: string): void; onEnter(): void }) {
  const storyboard = members.length > 0 && members.every(member => member.type === 'text' && member.textRole === 'storyboard')
  const [draft, setDraft] = useState<string>()
  // Escape unmounts the input before it can blur, so the pending commit has to be discarded explicitly.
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
  const enterButton = <button type="button" aria-label={`进入分组：${node.title || '未命名分组'}`} onPointerDown={event => event.stopPropagation()} onClick={onEnter}><HugeiconsIcon icon={FolderOpenIcon} size="1.25em" strokeWidth={1.7} aria-hidden="true" /><span>进入分组</span></button>
  return <div className="design-canvas-group-card" style={{ fontSize: node.width / 300 * 14 }}>
    <div className="design-canvas-group-heading">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true"><path d="M3 7a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v10H3Z" /></svg>
      <span>{storyboard ? '分镜组' : '容器组'}</span><span>{members.length} 个{storyboard ? '分镜' : '容器'}</span>
    </div>
    {draft === undefined
      ? <strong
        className="design-canvas-group-title"
        role={renameDisabled ? undefined : 'button'}
        tabIndex={renameDisabled ? undefined : 0}
        title={renameDisabled ? undefined : '点击重命名'}
        onPointerDown={event => event.stopPropagation()}
        onClick={startRename}
        onKeyDown={event => {
          if (renameDisabled || (event.key !== 'Enter' && event.key !== ' ')) return
          // Space would otherwise start canvas panning before the input takes focus.
          event.preventDefault()
          event.stopPropagation()
          startRename()
        }}
      >{node.title?.trim() || '未命名分组'}</strong>
      : <input
        className="design-canvas-group-title design-canvas-group-title-input"
        autoFocus
        aria-label="分组名称"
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
      {members.slice(0, 3).map(member => <div key={member.id}><span aria-hidden="true" /><span>{member.title?.trim() || (member.type === 'text' ? member.content.trim().split('\n')[0]?.replace(/^#+\s*/, '') : '') || '未命名容器'}</span></div>)}
      {!members.length && <span>还没有容器</span>}
    </div>
    {dropActive && <div className="design-canvas-group-drop-label" role="status">松手加入分组</div>}
    {storyboard && onGenerateVideoPlan ? <div className="design-canvas-group-plan-actions">
      <button type="button" disabled={Boolean(videoPlanDisabledReason)} title={videoPlanDisabledReason ?? '仅生成方案文稿，不提交视频生成'} onPointerDown={event => event.stopPropagation()} onClick={event => { event.stopPropagation(); onGenerateVideoPlan() }}>生成视频制作方案</button>
      {enterButton}
    </div> : enterButton}
  </div>
}
