import { useEffect, useRef, useState, type CSSProperties } from 'react'
import { createPortal } from 'react-dom'
import { EditorContent, useEditor, useEditorState, type Editor } from '@tiptap/react'
import StarterKit from '@tiptap/starter-kit'
import { Markdown } from '@tiptap/markdown'
import { TableKit } from '@tiptap/extension-table'
import type { TextCanvasNode } from '@monkeyai/protocol'
import { HugeiconsIcon } from '@hugeicons/react'
import { Logout01Icon } from '@hugeicons/core-free-icons'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@monkeyai/ui/components/dialog'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@monkeyai/ui/components/alert-dialog'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@monkeyai/ui/components/dropdown-menu'
import { TEXT_ROLE_LABELS, TEXT_WORKFLOW_LABELS, assetVisualAction, nextTextAction, type TextWorkflowAction } from './text-workflow'
import './text-whiteboard.css'

function WhiteboardIcon({ name }: { name: 'document' | 'write' | 'spark' | 'arrow' | 'close' | 'list' | 'ordered' | 'undo' | 'redo' | 'history' | 'chevron' }) {
  return <svg className="text-whiteboard-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {name === 'document' && <><path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z" /><path d="M14 3v6h6M8 13h8M8 17h5" /></>}
    {name === 'write' && <><path d="m15 5 4 4M5 19l4-1L20 7a2.8 2.8 0 0 0-4-4L5 14z" /><path d="M13 20h7" /></>}
    {name === 'spark' && <><path d="m12 4 2.2 5.8L20 12l-5.8 2.2L12 20l-2.2-5.8L4 12l5.8-2.2zM20 2v4M18 4h4" /></>}
    {name === 'arrow' && <path d="M5 12h14m-5-5 5 5-5 5" />}
    {name === 'close' && <path d="m6 6 12 12M6 18 18 6" />}
    {name === 'list' && <><path d="M9 6h11M9 12h11M9 18h11" /><path d="M4 6h.01M4 12h.01M4 18h.01" strokeWidth="3" /></>}
    {name === 'ordered' && <><path d="M10 6h10M10 12h10M10 18h10M3 4h1v5M3 9h2M3 15c0-2 3-2 3 0 0 1-3 2-3 4h3" /></>}
    {name === 'undo' && <path d="m8 4-5 5 5 5M3 9h11a6 6 0 0 1 0 12" />}
    {name === 'redo' && <path d="m16 4 5 5-5 5M21 9H10a6 6 0 0 0 0 12" />}
    {name === 'history' && <><path d="M3 11a9 9 0 1 1 2.7 7M3 4v7h7" /><path d="M12 7v5l3 2" /></>}
    {name === 'chevron' && <path d="m7 10 5 5 5-5" />}
  </svg>
}

const extensions = () => [StarterKit.configure({ heading: { levels: [1, 2, 3] }, link: false }), Markdown, TableKit.configure({ table: { resizable: false } })]
const initialContent = (node: TextCanvasNode) => node.contentFormat === 'markdown' ? node.content : { type: 'doc', content: node.content.split('\n').map(line => ({ type: 'paragraph', ...(line ? { content: [{ type: 'text', text: line }] } : {}) })) }

export function TextNodeCard({ node }: { node: TextCanvasNode }) {
  const editor = useEditor({ extensions: extensions(), content: initialContent(node), contentType: node.contentFormat === 'markdown' ? 'markdown' : undefined, editable: false, immediatelyRender: false, editorProps: { attributes: { tabindex: '-1', 'aria-label': '文本预览' } } }, [node.id])
  useEffect(() => { editor?.commands.setContent(initialContent(node), { contentType: node.contentFormat === 'markdown' ? 'markdown' : undefined, emitUpdate: false }) }, [editor, node.content, node.contentFormat])
  const style: CSSProperties = { fontFamily: node.fontFamily, fontSize: node.fontSize, fontWeight: node.fontWeight, color: node.color === '#111111' ? 'var(--foreground)' : node.color, textAlign: node.textAlign, lineHeight: node.lineHeight, letterSpacing: node.letterSpacing, backgroundColor: node.backgroundColor, opacity: node.opacity }
  return <div className="text-whiteboard-card" style={style}>
    <div className="text-whiteboard-card-kind"><span className="text-whiteboard-card-label"><WhiteboardIcon name="document" />{TEXT_ROLE_LABELS[node.textRole ?? 'note']}</span></div>
    {node.content.trim() ? <div className="text-whiteboard-card-body"><EditorContent editor={editor} /></div> : <div className="text-whiteboard-empty">
      <div className="text-whiteboard-empty-copy"><strong>写下你的想法</strong><p>灵感、备忘，或一个故事的开头</p></div>
    </div>}
  </div>
}

export function TextWhiteboardPreview({ node, onClose }: { node: TextCanvasNode; onClose(): void }) {
  const editor = useEditor({ extensions: extensions(), content: initialContent(node), contentType: node.contentFormat === 'markdown' ? 'markdown' : undefined, editable: false, immediatelyRender: false, editorProps: { attributes: { tabindex: '0', 'aria-label': '文本预览正文' } } }, [node.id])
  useEffect(() => { editor?.commands.setContent(initialContent(node), { contentType: node.contentFormat === 'markdown' ? 'markdown' : undefined, emitUpdate: false }) }, [editor, node.content, node.contentFormat])
  return <Dialog open onOpenChange={open => { if (!open) onClose() }}>
    <DialogContent className="text-whiteboard-dialog whiteboard-preview" showCloseButton={false} onPointerDown={event => event.stopPropagation()} onDoubleClick={event => event.stopPropagation()} onWheel={event => event.stopPropagation()} onKeyDown={event => event.stopPropagation()}>
      <header><div className="text-whiteboard-heading"><span className="text-whiteboard-heading-icon"><WhiteboardIcon name="document" /></span><div><span>{TEXT_ROLE_LABELS[node.textRole ?? 'note']}</span><DialogTitle>{node.title || '文本容器'}</DialogTitle></div></div></header>
      <button type="button" className="whiteboard-preview-close" aria-label="关闭文本预览" onClick={onClose}><WhiteboardIcon name="close" /></button>
      <DialogDescription className="sr-only">只读预览文本内容，可滚动阅读和复制，不会修改文稿。</DialogDescription>
      <div className="text-whiteboard-page"><EditorContent editor={editor} />{!node.content.trim() && <span className="text-whiteboard-placeholder">暂无文本内容</span>}</div>
      <footer><div><span>只读预览<span className="text-whiteboard-footer-separator">·</span>{node.content.length.toLocaleString()} 字</span></div></footer>
    </DialogContent>
  </Dialog>
}

function FormatBar({ editor, disabled }: { editor: Editor; disabled: boolean }) {
  const state = useEditorState({ editor, selector: ({ editor: current }) => ({ bold: current.isActive('bold'), italic: current.isActive('italic'), heading: current.isActive('heading', { level: 2 }), bullet: current.isActive('bulletList'), ordered: current.isActive('orderedList') }) })
  return <div className="text-whiteboard-format" role="toolbar" aria-label="富文本格式" onMouseDown={event => event.preventDefault()}>
    <button type="button" disabled={disabled} aria-label="标题" aria-pressed={state.heading} onClick={() => editor.chain().focus().toggleHeading({ level: 2 }).run()}>标题</button>
    <button type="button" disabled={disabled} aria-label="加粗" aria-pressed={state.bold} onClick={() => editor.chain().focus().toggleBold().run()}><b>B</b></button>
    <button type="button" disabled={disabled} aria-label="斜体" aria-pressed={state.italic} onClick={() => editor.chain().focus().toggleItalic().run()}><i>I</i></button>
    <span />
    <button type="button" disabled={disabled} aria-label="无序列表" title="无序列表" aria-pressed={state.bullet} onClick={() => editor.chain().focus().toggleBulletList().run()}><WhiteboardIcon name="list" /></button>
    <button type="button" disabled={disabled} aria-label="有序列表" title="有序列表" aria-pressed={state.ordered} onClick={() => editor.chain().focus().toggleOrderedList().run()}><WhiteboardIcon name="ordered" /></button>
    <span />
    <button type="button" disabled={disabled} aria-label="撤销" title="撤销" onClick={() => editor.chain().focus().undo().run()}><WhiteboardIcon name="undo" /></button>
    <button type="button" disabled={disabled} aria-label="重做" title="重做" onClick={() => editor.chain().focus().redo().run()}><WhiteboardIcon name="redo" /></button>
  </div>
}

export function TextWhiteboardEditor({ node, disabled = false, workflowDisabled = false, onClose, onSave, onWorkflow }: { node: TextCanvasNode; disabled?: boolean; workflowDisabled?: boolean; onClose(): void; onSave(content: string): Promise<void>; onWorkflow?(action: TextWorkflowAction): void | Promise<void> }) {
  const original = useRef({ content: node.content, format: node.contentFormat })
  const savedDocument = useRef<Editor['state']['doc'] | null>(null)
  const savingRef = useRef(false)
  const [dirty, setDirty] = useState(false)
  const [length, setLength] = useState(node.content.length)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [discardOpen, setDiscardOpen] = useState(false)
  const updateDraft = (current: Editor) => {
    if (!savedDocument.current) return
    setDirty(!current.state.doc.eq(savedDocument.current))
    setLength(current.getMarkdown().length)
  }
  const editor = useEditor({ extensions: extensions(), content: initialContent(node), contentType: node.contentFormat === 'markdown' ? 'markdown' : undefined, immediatelyRender: false, autofocus: 'end', editable: !disabled,
    editorProps: { attributes: { role: 'textbox', 'aria-label': '白板正文', 'aria-multiline': 'true' } },
    // Compare parsed documents: Markdown normalization is not a user edit.
    onCreate: ({ editor: current }) => { savedDocument.current = current.state.doc; updateDraft(current) },
    onUpdate: ({ editor: current, transaction }) => { if (transaction.docChanged) updateDraft(current) },
  }, [node.id])
  const panel = useRef<HTMLElement>(null)
  const backdrop = useRef<HTMLDivElement>(null)
  useEffect(() => { editor?.setEditable(!disabled && !saving, false) }, [editor, disabled, saving])
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null
    panel.current?.focus()
    return () => previous?.focus()
  }, [])
  const conflict = node.content !== original.current.content || node.contentFormat !== original.current.format
  const close = () => { if (saving) return; if (dirty) setDiscardOpen(true); else onClose() }
  const save = async (action?: TextWorkflowAction) => {
    if (!editor || disabled || savingRef.current || discardOpen || conflict || length > 20000 || action && workflowDisabled) return
    savingRef.current = true; setSaving(true); setError('')
    try {
      if (dirty) {
        const content = editor.getMarkdown()
        const submittedDocument = editor.state.doc
        await onSave(content)
        original.current = { content, format: 'markdown' }
        savedDocument.current = submittedDocument; updateDraft(editor)
      }
      if (action) await onWorkflow?.(action)
      onClose()
    } catch (cause) { setError(cause instanceof Error ? cause.message : '保存或发送失败，请重试') }
    finally { savingRef.current = false; setSaving(false) }
  }
  const next = nextTextAction(node)
  const visual = assetVisualAction(node)
  const history = node.versions ?? []
  const firstDraft = history.findIndex(version => version.content.trim())
  const counts = new Map<NonNullable<TextCanvasNode['textRole']>, number>()
  const versions = (firstDraft < 0 ? [] : history.slice(firstDraft)).map(version => {
    const role = version.textRole ?? 'note'
    const number = (counts.get(role) ?? 0) + 1
    counts.set(role, number)
    return { ...version, label: `${role === 'note' ? '想法' : TEXT_ROLE_LABELS[role]} ${number}` }
  })
  return createPortal(<div ref={backdrop} className="text-whiteboard-backdrop" onPointerDown={event => event.stopPropagation()} onDoubleClick={event => event.stopPropagation()} onWheel={event => event.stopPropagation()} onKeyDown={event => {
    event.stopPropagation()
    if (discardOpen) { if (event.key === 'Escape') { event.preventDefault(); setDiscardOpen(false) } return }
    if (event.key === 'Escape') { event.preventDefault(); close() }
    if ((event.metaKey || event.ctrlKey) && event.key === 's') { event.preventDefault(); void save() }
    if (event.key === 'Tab') {
      const elements = [...(panel.current?.querySelectorAll<HTMLElement>('button:not(:disabled), [contenteditable="true"]') ?? [])]
      const first = elements[0], last = elements.at(-1)
      if (event.shiftKey && (document.activeElement === first || document.activeElement === panel.current)) { event.preventDefault(); last?.focus() }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus() }
    }
  }}>
    <section ref={panel} className="text-whiteboard-dialog" role="dialog" aria-modal="true" aria-label="编辑文本白板" tabIndex={-1} inert={discardOpen}>
      <header><div className="text-whiteboard-heading"><span className="text-whiteboard-heading-icon"><WhiteboardIcon name="document" /></span><div><span>{TEXT_ROLE_LABELS[node.textRole ?? 'note']}</span><h2>{node.title || '文本容器'}</h2></div></div><button type="button" aria-label="关闭白板" title="退出编辑" disabled={saving} onClick={close}><HugeiconsIcon icon={Logout01Icon} size={18} strokeWidth={1.65} aria-hidden="true" /></button></header>
      <div className="text-whiteboard-flow">{(['note', 'outline', 'script', 'assets', 'storyboard'] as const).map((role, index) => <span key={role} className={'text-whiteboard-flow-step' + ((node.textRole ?? 'note') === role ? ' is-current' : '')}><span className="text-whiteboard-flow-number">{index + 1}</span>{role === 'note' ? '想法' : TEXT_ROLE_LABELS[role]}{index < 4 && <span className="text-whiteboard-flow-line" />}</span>)}</div>
      {conflict && <p className="text-whiteboard-error" role="alert">文稿已在其他地方更新。请保留需要的草稿文字，关闭后重新打开，避免覆盖新内容。</p>}
      {editor && <FormatBar editor={editor} disabled={disabled || saving} />}
      <div className="text-whiteboard-page"><EditorContent editor={editor} />{!node.content && !dirty && <span className="text-whiteboard-placeholder">写下灵感、备忘，或一个故事的开头…</span>}</div>
      <footer><div><span>{dirty ? '未保存修改' : '文稿已保存'}<span className="text-whiteboard-footer-separator">·</span>{length.toLocaleString()} 字</span>{error && <span className="text-whiteboard-error" role="alert">{error}</span>}{length > 20000 && <span className="text-whiteboard-error" role="alert">正文超出长度限制</span>}</div>
        {Boolean(versions.length) && <DropdownMenu>
          <DropdownMenuTrigger render={<button type="button" className="text-whiteboard-history-trigger" aria-label="恢复历史文稿" disabled={disabled || saving} />}><WhiteboardIcon name="history" /><span>历史版本</span><WhiteboardIcon name="chevron" /></DropdownMenuTrigger>
          <DropdownMenuContent portalContainer={backdrop} side="top" align="end" sideOffset={8} className="text-whiteboard-history-menu" aria-label="历史文稿版本" onKeyDown={event => event.stopPropagation()}>
            <div className="text-whiteboard-history-heading"><span>历史版本</span><small>选择后恢复为草稿</small></div>
            <div className="text-whiteboard-history-list">{versions.map((version, index) => <DropdownMenuItem key={index} className="text-whiteboard-history-item" disabled={disabled || saving} onClick={() => {
              if (editor && !disabled && !saving) { editor.commands.setContent(initialContent({ ...node, content: version.content, contentFormat: version.contentFormat }), { contentType: version.contentFormat === 'markdown' ? 'markdown' : undefined }); updateDraft(editor) }
            }}><span>{version.label}</span><time dateTime={new Date(version.createdAt).toISOString()}>{new Date(version.createdAt).toLocaleString()}</time></DropdownMenuItem>)}</div>
          </DropdownMenuContent>
        </DropdownMenu>}
        <button type="button" disabled={disabled || saving || conflict || length > 20000} onClick={() => void save()}>{saving ? '保存中…' : '保存'}</button>
        {onWorkflow && visual && <button type="button" disabled={disabled || workflowDisabled || saving || conflict || length > 20000} onClick={() => void save(visual)}><WhiteboardIcon name="spark" />{TEXT_WORKFLOW_LABELS[visual]}</button>}
        {onWorkflow && next && <button type="button" className="is-primary" disabled={disabled || workflowDisabled || saving || conflict || length > 20000} onClick={() => void save(next)}><WhiteboardIcon name="spark" />{TEXT_WORKFLOW_LABELS[next]}<WhiteboardIcon name="arrow" /></button>}
      </footer><p className="text-whiteboard-footnote">点击流程按钮会先保存文稿并直接发送请求；每一步仍需点击确认，不会自动连跑。</p>
    </section>
    <AlertDialog open={discardOpen} onOpenChange={setDiscardOpen}>
      <AlertDialogContent portalContainer={backdrop} className="whiteboard-discard-confirm" onPointerDown={event => event.stopPropagation()} onDoubleClick={event => event.stopPropagation()} onWheel={event => event.stopPropagation()} onKeyDown={event => { event.stopPropagation(); if (event.key === 'Escape') { event.preventDefault(); setDiscardOpen(false) } }}>
        <AlertDialogHeader><AlertDialogTitle>放弃未保存的修改？</AlertDialogTitle><AlertDialogDescription>当前文稿有未保存的修改，恢复的历史版本也需要保存。放弃后将保留上次保存的内容，历史版本不会被删除。</AlertDialogDescription></AlertDialogHeader>
        <AlertDialogFooter><AlertDialogCancel>继续编辑</AlertDialogCancel><AlertDialogAction variant="destructive" onClick={onClose}>放弃修改</AlertDialogAction></AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </div>, document.body)
}
