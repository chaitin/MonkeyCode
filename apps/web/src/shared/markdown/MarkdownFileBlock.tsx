/**
 * [INPUT]: 已闭合纯路径代码块、候选行和 Markdown 文件验证通道。
 * [OUTPUT]: 验证成功后显示紧凑入口，刷新期间保持布局并暂停打开；验证失败保留原代码块，复制实际目标。
 * [POS]: 代码块中的路径列表呈现；普通程序代码继续使用原高亮组件。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useContext, useEffect, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { Alert02Icon, Copy01Icon, File01Icon, Folder01Icon, Tick02Icon } from '@hugeicons/core-free-icons'
import { Button } from '@monkeyai/ui/components/button'
import type { WorkspaceReference } from '@monkeyai/protocol'
import { workspaceAbsolutePath } from '@/shared/workspace-path'
import { FileReference, MarkdownFileContext, resolveCandidate, type MarkdownFiles } from './MarkdownFile'
import type { FileCandidate, fileBlockCandidates } from './file-reference'

type Resolved = Extract<WorkspaceReference, { status: 'resolved' }>

function FileRow({ candidate, reference, verified }: { candidate: FileCandidate; reference: Resolved; verified: boolean }) {
  const { t } = useTranslation()
  const files = useContext(MarkdownFileContext)!
  const [target, setTarget] = useState(reference)
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle')
  useEffect(() => {
    if (state === 'idle') return
    const timer = setTimeout(() => setState('idle'), 2000)
    return () => clearTimeout(timer)
  }, [state])
  const copy = async () => {
    setState('idle')
    const path = files.root ? target.path === '.' ? files.root : workspaceAbsolutePath(target.path, files.root) : target.path
    try { await navigator.clipboard.writeText(path); setState('copied') }
    catch { setState('failed') }
  }
  const label = t(`files.reference.${state === 'idle' ? 'copy' : state === 'copied' ? 'copied' : 'copyFailed'}`)
  const location = candidate.position ? `:${candidate.position.line}${candidate.position.column ? `:${candidate.position.column}` : ''}` : ''
  return <div className="markdown-file-row" role="listitem">
    <FileReference candidate={candidate} initialResult={verified ? reference : undefined} onResolved={setTarget}>{value => {
      const resolved = value?.status === 'resolved' ? value : reference
      const workspace = resolved.path === '.'
      const directory = resolved.kind === 'directory'
      return <>
        <HugeiconsIcon icon={directory ? Folder01Icon : File01Icon} size={16} aria-hidden="true" />
        <span className="markdown-file-name">{workspace ? t('files.reference.workspace') : resolved.path + location}</span>
      </>
    }}</FileReference>
    <Button type="button" variant="ghost" size="icon-xs" className="markdown-file-copy" aria-label={label} title={label} onClick={() => void copy()}>
      <HugeiconsIcon icon={state === 'copied' ? Tick02Icon : state === 'failed' ? Alert02Icon : Copy01Icon} size={14} aria-hidden="true" />
      <span className="sr-only" role="status">{state === 'idle' ? '' : label}</span>
    </Button>
  </div>
}

export function MarkdownFileBlock({ rows, fallback }: { rows: NonNullable<ReturnType<typeof fileBlockCandidates>>; fallback: ReactNode }) {
  const files = useContext(MarkdownFileContext)!
  const candidates = rows.flatMap(row => row.candidate ? [row.candidate] : [])
  const key = JSON.stringify(candidates)
  const [snapshot, setSnapshot] = useState<{ files: MarkdownFiles; key: string; values: Resolved[] | null } | null>(null)
  useEffect(() => {
    let current = true
    void Promise.all(candidates.map(candidate => resolveCandidate(files, candidate))).then(values => {
      if (current) setSnapshot({ files, key, values: values.every((value): value is Resolved => value.status === 'resolved') ? values : null })
    }).catch(() => { if (current) setSnapshot({ files, key, values: null }) })
    return () => { current = false }
  }, [files, key])
  const sameContext = snapshot?.files === files || Boolean(files.contextKey && snapshot?.files.contextKey === files.contextKey)
  if (!sameContext || snapshot?.key !== key || !snapshot.values) return fallback
  // Retain only the presentation while metadata refreshes; controls must revalidate in the new context.
  const values = snapshot.values
  return <div className="markdown-file-list" role="list">{candidates.map((candidate, index) => <FileRow key={`${index}:${values[index]!.path}`} candidate={candidate} reference={values[index]!} verified={snapshot.files === files} />)}</div>
}
