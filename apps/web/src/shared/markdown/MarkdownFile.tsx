/**
 * [INPUT]: Markdown 节点和上层注入的会话文件验证/打开通道。
 * [OUTPUT]: 显式失效引用展示原因和路径；共用纯函数验证回退；未确认的自动推断保持原文；显式或已验证引用可拖选复制且不误开，单击和键盘打开保持可用，暂不可用时可重试，裸名按根目录优先解析，每次打开重新验证。
 * [POS]: 正文、附件与执行记录共用文件验证呈现；允许上层注入样式，不依赖会话或工作区 store。
 * 网页链接显式传入主题文字色，不沿用组件默认蓝色。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ComponentProps, type ReactNode } from 'react'
import { InlineCodeNode, LinkNode } from 'markstream-react'
import { useTranslation } from 'react-i18next'
import type { WorkspaceReference } from '@monkeyai/protocol'
import { fileCandidate, resolveCandidate, type FileCandidate, type FilePosition } from './file-reference'
import './file-reference.css'

export interface MarkdownFiles {
  /** Keeps an already verified block's layout during refresh; never grants access. */
  contextKey?: string
  root?: string
  paths?: readonly string[]
  resolve(path: string, refresh?: boolean): Promise<WorkspaceReference>
  open(file: Extract<WorkspaceReference, { status: 'resolved' }>, position?: FilePosition): void
}
export const MarkdownFileContext = createContext<MarkdownFiles | null>(null)
const WithinLink = createContext(false)

export function FileReference({ candidate, inferred = false, initialResult, onResolved, className, children }: { candidate: FileCandidate; inferred?: boolean; initialResult?: WorkspaceReference; className?: string; onResolved?(value: Extract<WorkspaceReference, { status: 'resolved' }>): void; children: ReactNode | ((reference: WorkspaceReference | null) => ReactNode) }) {
  const files = useContext(MarkdownFileContext)!
  const { t } = useTranslation()
  const key = JSON.stringify([candidate.path, candidate.fallbackPath])
  const [snapshot, setSnapshot] = useState<{ files: MarkdownFiles; key: string; value: WorkspaceReference; verified: boolean } | null>(null)
  const currentSnapshot = snapshot?.files === files && snapshot.key === key ? snapshot : null
  const result = currentSnapshot?.value ?? null
  const publish = useCallback((value: WorkspaceReference) => setSnapshot(previous => ({
    files, key, value,
    // Retain retry eligibility only for transient failures in this exact file context.
    verified: value.status === 'resolved' || Boolean(value.status === 'unavailable' && previous?.files === files && previous.key === key && previous.verified),
  })), [files, key])
  const generation = useRef(0)
  const busy = useRef(false)
  const [opening, setOpening] = useState(false)
  useEffect(() => {
    const current = ++generation.current
    const accept = (value: WorkspaceReference) => { if (generation.current === current) publish(value) }
    busy.current = false
    setOpening(false)
    if (initialResult) accept(initialResult)
    else void resolveCandidate(files, candidate).then(accept, () => accept({ input: candidate.path, status: 'unavailable' }))
    return () => { generation.current++ }
  }, [files, key, initialResult, publish])
  const status = opening ? 'checking' : result?.status ?? 'checking'
  const label = t('files.reference.' + (status === 'resolved' ? result?.status === 'resolved' && result.kind === 'directory' ? 'openDirectory' : 'open' : status))
  const title = `${result?.status === 'resolved' && result.input === candidate.fallbackPath ? result.path : candidate.path}\n${label}`
  const content = typeof children === 'function' ? children(result) : children
  const referenceClass = ['markdown-file-reference', className].filter(Boolean).join(' ')
  const activate = async () => {
    if (busy.current) return
    busy.current = true
    const current = generation.current
    setOpening(true)
    try {
      const next = await resolveCandidate(files, candidate, true)
      if (generation.current !== current) return
      publish(next)
      if (next.status === 'resolved') { onResolved?.(next); files.open(next, candidate.position) }
    } catch { if (generation.current === current) publish({ input: candidate.path, status: 'unavailable' }) }
    finally { if (generation.current === current) { busy.current = false; setOpening(false) } }
  }
  // Never offer speculative links; previously verified files can retry a transient failure.
  if (inferred && result?.status !== 'resolved' && !(result?.status === 'unavailable' && currentSnapshot?.verified)) return className ? <span className={className} data-file-status={status}>{content}</span> : <>{content}</>
  const failure = !inferred && result && status !== 'resolved' && status !== 'checking'
    ? <span className="markdown-file-failure-detail select-text">{label} · <code>{candidate.path}</code></span> : null
  if (result?.status !== 'resolved' && result?.status !== 'unavailable') {
    const reference = <span className={referenceClass} data-file-status={status} title={title} aria-busy={status === 'checking' || undefined}>{content}</span>
    return failure ? <span className="markdown-file-failure">{reference}{failure}</span> : reference
  }
  const reference = <button type="button" className={referenceClass + ' select-text'} data-file-status={status} title={title} aria-label={`${label}: ${candidate.path}`} aria-busy={opening || undefined} aria-disabled={opening || undefined} onClick={event => {
    // 拖选结束也会产生 click；键盘激活不应被已有选区挡住。
    const selection = event.currentTarget.ownerDocument.getSelection()
    if (event.detail > 0 && selection && !selection.isCollapsed && selection.getRangeAt(0).intersectsNode(event.currentTarget)) return
    void activate()
  }}>{content}</button>
  return failure ? <span className="markdown-file-failure">{reference}{failure}</span> : reference
}

export function MarkdownInlineCode(props: ComponentProps<typeof InlineCodeNode>) {
  const files = useContext(MarkdownFileContext)
  const withinLink = useContext(WithinLink)
  const node = props.node as typeof props.node & { loading?: boolean; raw?: string }
  // markstream also emits inline_code for unfinished backticks without a loading flag.
  // Defer inference until the answer ends; explicit closed Markdown links can resolve during streaming.
  const candidate = files && !withinLink && !node.loading && props.ctx?.final !== false ? fileCandidate(node.code, true, files.paths) : null
  const content = <InlineCodeNode {...props} />
  return candidate ? <FileReference candidate={candidate} inferred>{content}</FileReference> : content
}

export function MarkdownLink(props: ComponentProps<typeof LinkNode>) {
  const files = useContext(MarkdownFileContext)
  const candidate = fileCandidate(props.node.href)
  const content = props.node.children?.length && props.renderNode && props.ctx
    ? props.node.children.map((node, index) => props.renderNode!(node, `${String(props.indexKey)}-file-${index}`, props.ctx!))
    : props.node.text
  return <WithinLink.Provider value={true}>
    {candidate
      ? files && !props.node.loading ? <FileReference candidate={candidate}>{content}</FileReference> : <span>{content}</span>
      : <LinkNode {...props} color="var(--primary-text)" />}
  </WithinLink.Provider>
}
