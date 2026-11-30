/**
 * [INPUT]: 依赖 Git 差异、会话工具输入、FileSource 与共享复制按钮。
 * [OUTPUT]: 展示带行号的文件差异或真实写入记录；不展示执行结果，不推断缺失基线。
 * [POS]: 文件查看器的差异正文；Git 与会话共用从左至右的代码行。长差异分批展开，每批提示可以继续读取。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { WorkspaceDiff } from '@monkeyai/protocol'
import type { ToolCallView } from '@/entities/tool-call/types'
import { ToolCopyButton } from '@/shared/ui/ToolCopyButton'
import { Button } from '@monkeyai/ui/components/button'
import { FileSource } from './FileSource'
import { diffLines, sessionFileChange, type FileDiffLine } from './file-change'
import './file-changes.css'

const linesOf = (content: string) => content ? content.replace(/\n$/, '').split('\n') : []

export function FileChanges({ diff, content, tool, path, cwd }: { diff?: WorkspaceDiff | null; content?: string; tool?: ToolCallView; path: string; cwd: string }) {
  const { t } = useTranslation()
  const change = useMemo(() => sessionFileChange(tool, path, cwd), [tool, path, cwd])
  const rows = useMemo((): FileDiffLine[] => {
    if (diff) return diff.untracked ? linesOf(content ?? '').map((text, index) => ({ text, kind: 'add', after: index + 1 })) : diffLines(diff.diff)
    if (change.kind === 'patch') return diffLines(change.content, false)
    if (change.kind === 'edit') return change.edits.flatMap((edit, index) => [
      { text: t('workspace.fileTree.fragment', { count: index + 1 }) + (edit.all ? ' · ' + t('tools.replaceAll') : ''), kind: 'hunk' as const },
      ...linesOf(edit.before).map((text, line) => ({ text, kind: 'remove' as const, before: line + 1 })),
      ...linesOf(edit.after).map((text, line) => ({ text, kind: 'add' as const, after: line + 1 })),
    ])
    return []
  }, [diff, content, change, t])
  if (!diff && (change.kind === 'write' || change.kind === 'notebook')) return <FileSource content={change.content} path={change.kind === 'write' ? path : ''} caption={t(change.kind === 'write' ? 'workspace.fileTree.written' : 'workspace.fileTree.cellWritten')} hint={t('workspace.fileTree.noBaseline')} />
  const basis = t(diff?.untracked ? 'workspace.fileTree.untrackedBasis' : diff ? 'workspace.fileTree.gitBasis' : 'workspace.fileTree.sessionBasis')
  return <DiffView key={JSON.stringify([Boolean(diff), tool?.id, path])} rows={rows} basis={basis} truncated={diff?.truncated} copy={diff ? diff.untracked ? content ?? '' : diff.diff : change.kind === 'patch' ? change.content : undefined} empty={t(change.kind === 'deleted' && !diff ? 'workspace.fileTree.deletedWithoutBaseline' : 'workspace.fileTree.noDiff')} />
}

function DiffView({ rows, basis, truncated, copy, empty }: { rows: FileDiffLine[]; basis: string; truncated?: boolean; copy?: string; empty: string }) {
  const { t, i18n } = useTranslation()
  const [limit, setLimit] = useState(1500)
  const added = rows.filter(row => row.kind === 'add').length
  const removed = rows.filter(row => row.kind === 'remove').length
  return <div className="file-change-view">
    <div className="file-source-bar">
      <span className="files-diff-basis" title={basis}>{basis}</span>
      {(added > 0 || removed > 0) && <span className="file-diff-counts" aria-label={t('workspace.fileTree.changeLines', { added, removed })}><bdi dir="ltr" data-diff="add">+{added.toLocaleString(i18n.language)}</bdi><bdi dir="ltr" data-diff="remove">−{removed.toLocaleString(i18n.language)}</bdi></span>}
      {copy !== undefined && <div className="file-source-actions"><ToolCopyButton text={copy} /></div>}
    </div>
    <div className="file-diff-scroll" tabIndex={0} aria-label={t('workspace.fileTree.diff')}>
      {rows.length ? <div className="workspace-diff file-diff-lines select-text" dir="ltr">{rows.slice(0, limit).map((row, index) => row.kind === 'hunk'
        ? <div className="file-diff-hunk" key={index}><bdi>{row.text}</bdi></div>
        : <div className="file-diff-line" data-diff={row.kind} key={index}>
          <span className="file-diff-number" aria-hidden="true">{row.before}</span><span className="file-diff-number" aria-hidden="true">{row.after}</span>
          <span className="file-diff-sign" aria-hidden="true">{row.kind === 'add' ? '+' : row.kind === 'remove' ? '−' : ' '}</span><code>{row.text || '\u00a0'}</code>
        </div>)}</div> : <p className="file-panel-empty">{empty}</p>}
      {rows.length > limit && <Button variant="ghost" size="sm" className="file-diff-more" onClick={() => setLimit(value => value + 1500)}>{t('workspace.files.more')}</Button>}
      {truncated && <p className="file-panel-notice">{t('workspace.changes.truncated')}</p>}
    </div>
  </div>
}
