/**
 * [INPUT]: 读取文本节点、历史快照、桌面词表与 Tiptap Markdown 编辑器。
 * [OUTPUT]: 提供文本卡片、只读预览与可保存的白板编辑器。
 * [POS]: 画布文稿编辑边界。切换语言保留同一编辑器、选区和草稿。历史版本先载入草稿，显式保存才写回工程。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useRef, useState, type CSSProperties } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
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
import { canvasShortcutKeys } from './canvas-shortcuts'
import './text-whiteboard.css'

function WhiteboardIcon({ name }: { name: 'document' | 'close' | 'list' | 'ordered' | 'undo' | 'redo' | 'history' | 'chevron' }) {
  return <svg className="text-whiteboard-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {name === 'document' && <><path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z" /><path d="M14 3v6h6M8 13h8M8 17h5" /></>}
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
const DOCUMENT_LENGTH_LIMIT = 20_000
const initialContent = (node: TextCanvasNode) => node.contentFormat === 'markdown' ? node.content : { type: 'doc', content: node.content.split('\n').map(line => ({ type: 'paragraph', ...(line ? { content: [{ type: 'text', text: line }] } : {}) })) }

/** Tiptap 只在节点切换时重建。语言变化只更新可访问名称。 */
function useEditorLabel(editor: Editor | null, label: string) {
  useEffect(() => {
    if (!editor || editor.isDestroyed || editor.view.dom.getAttribute('aria-label') === label) return
    const props = editor.options.editorProps
    editor.setOptions({ editorProps: { ...props, attributes: { ...props.attributes, 'aria-label': label } } })
  }, [editor, label])
}

function useReadOnlyDocument(node: TextCanvasNode, label: string, tabIndex: string) {
  const editor = useEditor({ extensions: extensions(), content: initialContent(node), contentType: node.contentFormat === 'markdown' ? 'markdown' : undefined, editable: false, immediatelyRender: false, editorProps: { attributes: { tabindex: tabIndex, 'aria-label': label, dir: 'auto' } } }, [node.id])
  useEditorLabel(editor, label)
  useEffect(() => { editor?.commands.setContent(initialContent(node), { contentType: node.contentFormat === 'markdown' ? 'markdown' : undefined, emitUpdate: false }) }, [editor, node.content, node.contentFormat])
  return editor
}

export function TextNodeCard({ node }: { node: TextCanvasNode }) {
  const { t } = useTranslation()
  const editor = useReadOnlyDocument(node, t('whiteboard.cardLabel'), '-1')
  const style: CSSProperties = { fontFamily: node.fontFamily, fontSize: node.fontSize, fontWeight: node.fontWeight, color: node.color === '#111111' ? 'var(--foreground)' : node.color, textAlign: node.textAlign, lineHeight: node.lineHeight, letterSpacing: node.letterSpacing, backgroundColor: node.backgroundColor, opacity: node.opacity }
  return <div className="text-whiteboard-card" style={style}>
    <div className="text-whiteboard-card-kind"><span className="text-whiteboard-card-label"><WhiteboardIcon name="document" />{t(`whiteboard.${node.textRole ?? 'note'}`)}</span></div>
    {node.content.trim() ? <div className="text-whiteboard-card-body"><EditorContent editor={editor} /></div> : <div className="text-whiteboard-empty">
      <div className="text-whiteboard-empty-copy"><strong>{t('whiteboard.emptyTitle')}</strong><p>{t('whiteboard.emptyDescription')}</p></div>
    </div>}
  </div>
}

export function TextWhiteboardPreview({ node, onClose }: { node: TextCanvasNode; onClose(): void }) {
  const { t } = useTranslation()
  const editor = useReadOnlyDocument(node, t('whiteboard.previewBody'), '0')
  return <Dialog open onOpenChange={open => { if (!open) onClose() }}>
    <DialogContent className="text-whiteboard-dialog whiteboard-preview" showCloseButton={false} onPointerDown={event => event.stopPropagation()} onDoubleClick={event => event.stopPropagation()} onWheel={event => event.stopPropagation()} onKeyDown={event => event.stopPropagation()}>
      <header><div className="text-whiteboard-heading"><span className="text-whiteboard-heading-icon"><WhiteboardIcon name="document" /></span><div><span>{t(`whiteboard.${node.textRole ?? 'note'}`)}</span><DialogTitle><bdi>{node.title || t('canvasCreate.text')}</bdi></DialogTitle></div></div></header>
      <button type="button" className="whiteboard-preview-close" aria-label={t('whiteboard.closePreview')} onClick={onClose}><WhiteboardIcon name="close" /></button>
      <DialogDescription className="sr-only">{t('whiteboard.previewDescription')}</DialogDescription>
      <div className="text-whiteboard-page"><EditorContent editor={editor} />{!node.content.trim() && <span className="text-whiteboard-placeholder">{t('whiteboard.emptyPreview')}</span>}</div>
      <footer><div className="text-whiteboard-status"><span>{t('whiteboard.readOnly')}<span className="text-whiteboard-footer-separator">·</span>{t('whiteboard.characters', { count: node.content.length })}</span></div></footer>
    </DialogContent>
  </Dialog>
}

function FormatBar({ editor, disabled }: { editor: Editor; disabled: boolean }) {
  const { t } = useTranslation()
  const withShortcut = (action: string, shortcut: string) => t('whiteboard.shortcut', { action, shortcut })
  const keys = canvasShortcutKeys()
  const state = useEditorState({ editor, selector: ({ editor: current }) => ({ bold: current.isActive('bold'), italic: current.isActive('italic'), heading: current.isActive('heading', { level: 2 }), bullet: current.isActive('bulletList'), ordered: current.isActive('orderedList') }) })
  return <div className="text-whiteboard-format" role="toolbar" aria-label={t('whiteboard.toolbar')} onMouseDown={event => event.preventDefault()}>
    <button type="button" disabled={disabled} aria-label={t('whiteboard.heading')} aria-pressed={state.heading} onClick={() => editor.chain().focus().toggleHeading({ level: 2 }).run()}>{t('whiteboard.heading')}</button>
    <button type="button" disabled={disabled} aria-label={t('whiteboard.bold')} title={withShortcut(t('whiteboard.bold'), `${keys.mod}B`)} aria-pressed={state.bold} onClick={() => editor.chain().focus().toggleBold().run()}><b>B</b></button>
    <button type="button" disabled={disabled} aria-label={t('whiteboard.italic')} title={withShortcut(t('whiteboard.italic'), `${keys.mod}I`)} aria-pressed={state.italic} onClick={() => editor.chain().focus().toggleItalic().run()}><i>I</i></button>
    <span />
    <button type="button" disabled={disabled} aria-label={t('whiteboard.bullet')} title={t('whiteboard.bullet')} aria-pressed={state.bullet} onClick={() => editor.chain().focus().toggleBulletList().run()}><WhiteboardIcon name="list" /></button>
    <button type="button" disabled={disabled} aria-label={t('whiteboard.ordered')} title={t('whiteboard.ordered')} aria-pressed={state.ordered} onClick={() => editor.chain().focus().toggleOrderedList().run()}><WhiteboardIcon name="ordered" /></button>
    <span />
    <button type="button" disabled={disabled} aria-label={t('edit.undo')} title={withShortcut(t('edit.undo'), `${keys.mod}Z`)} onClick={() => editor.chain().focus().undo().run()}><WhiteboardIcon name="undo" /></button>
    <button type="button" disabled={disabled} aria-label={t('edit.redo')} title={withShortcut(t('edit.redo'), `${keys.mod}${keys.shift}Z`)} onClick={() => editor.chain().focus().redo().run()}><WhiteboardIcon name="redo" /></button>
  </div>
}

export function TextWhiteboardEditor({ node, disabled = false, onClose, onSave }: { node: TextCanvasNode; disabled?: boolean; onClose(): void; onSave(content: string): Promise<void> }) {
  const { t, i18n } = useTranslation()
  const shortcutKeys = canvasShortcutKeys()
  const original = useRef({ content: node.content, format: node.contentFormat })
  const savedDocument = useRef<Editor['state']['doc'] | null>(null)
  const savingRef = useRef(false)
  const [dirty, setDirty] = useState(false)
  const [length, setLength] = useState(node.content.length)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<{ detail?: string }>()
  const [discardOpen, setDiscardOpen] = useState(false)
  const updateDraft = (current: Editor) => {
    if (!savedDocument.current) return
    setDirty(!current.state.doc.eq(savedDocument.current))
    setLength(current.getMarkdown().length)
  }
  const editor = useEditor({ extensions: extensions(), content: initialContent(node), contentType: node.contentFormat === 'markdown' ? 'markdown' : undefined, immediatelyRender: false, autofocus: 'end', editable: !disabled,
    editorProps: { attributes: { role: 'textbox', 'aria-label': t('whiteboard.body'), 'aria-multiline': 'true', dir: 'auto' } },
    // 按解析后的文档比较草稿，Markdown 的格式规范化不产生修改记录。
    onCreate: ({ editor: current }) => { savedDocument.current = current.state.doc; updateDraft(current) },
    onUpdate: ({ editor: current, transaction }) => { if (transaction.docChanged) updateDraft(current) },
  }, [node.id])
  useEditorLabel(editor, t('whiteboard.body'))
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
  const save = async () => {
    if (!editor || disabled || savingRef.current || discardOpen || conflict || length > DOCUMENT_LENGTH_LIMIT) return
    savingRef.current = true; setSaving(true); setError(undefined)
    try {
      if (dirty) {
        const content = editor.getMarkdown()
        const submittedDocument = editor.state.doc
        await onSave(content)
        original.current = { content, format: 'markdown' }
        savedDocument.current = submittedDocument; updateDraft(editor)
      }
      onClose()
    } catch (cause) { setError({ detail: cause instanceof Error ? cause.message : undefined }) }
    finally { savingRef.current = false; setSaving(false) }
  }
  const history = node.versions ?? []
  const firstDraft = history.findIndex(version => version.content.trim())
  const counts = new Map<NonNullable<TextCanvasNode['textRole']>, number>()
  const versions = (firstDraft < 0 ? [] : history.slice(firstDraft)).map(version => {
    const role = version.textRole ?? 'note'
    const number = (counts.get(role) ?? 0) + 1
    counts.set(role, number)
    return { ...version, label: t('whiteboard.version', { role: t(`whiteboard.${role === 'note' ? 'idea' : role}`), index: number }) }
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
    <section ref={panel} className="text-whiteboard-dialog" role="dialog" aria-modal="true" aria-label={t('whiteboard.editor')} tabIndex={-1} inert={discardOpen}>
      <header><div className="text-whiteboard-heading"><span className="text-whiteboard-heading-icon"><WhiteboardIcon name="document" /></span><div><span>{t(`whiteboard.${node.textRole ?? 'note'}`)}</span><h2><bdi>{node.title || t('canvasCreate.text')}</bdi></h2></div></div><div className="text-whiteboard-heading-actions"><span className="text-whiteboard-key" dir="ltr" aria-hidden="true"><kbd>Esc</kbd></span><button type="button" aria-label={t('whiteboard.closeEditor')} title={t('whiteboard.exitEditor')} disabled={saving} onClick={close}><HugeiconsIcon icon={Logout01Icon} size={18} strokeWidth={1.65} aria-hidden="true" /></button></div></header>
      {conflict && <p className="text-whiteboard-error" role="alert">{t('whiteboard.conflict')}</p>}
      {editor && <FormatBar editor={editor} disabled={disabled || saving} />}
      <div className="text-whiteboard-page"><EditorContent editor={editor} />{!node.content && !dirty && <span className="text-whiteboard-placeholder">{t('whiteboard.placeholder')}</span>}</div>
      <footer><div className="text-whiteboard-status"><span>{t(dirty ? 'whiteboard.dirty' : 'whiteboard.saved')}<span className="text-whiteboard-footer-separator">·</span>{t('whiteboard.characters', { count: length })}</span>{error && <span className="text-whiteboard-error" role="alert">{t('whiteboard.saveFailed')}{error.detail && <> <bdi>{error.detail}</bdi></>}</span>}{length > DOCUMENT_LENGTH_LIMIT && <span className="text-whiteboard-error" role="alert">{t('whiteboard.tooLong', { limit: DOCUMENT_LENGTH_LIMIT })}</span>}</div>
        <div className="text-whiteboard-footer-actions">{Boolean(versions.length) && <DropdownMenu>
          <DropdownMenuTrigger render={<button type="button" className="text-whiteboard-history-trigger" aria-label={t('whiteboard.historyAction')} disabled={disabled || saving} />}><WhiteboardIcon name="history" /><span>{t('whiteboard.history')}</span><WhiteboardIcon name="chevron" /></DropdownMenuTrigger>
          <DropdownMenuContent portalContainer={backdrop} side="top" align="end" sideOffset={8} className="text-whiteboard-history-menu" aria-label={t('whiteboard.historyMenu')} onKeyDown={event => event.stopPropagation()}>
            <div className="text-whiteboard-history-heading"><span>{t('whiteboard.history')}</span><small>{t('whiteboard.historyHint')}</small></div>
            <div className="text-whiteboard-history-list">{versions.map((version, index) => <DropdownMenuItem key={index} className="text-whiteboard-history-item" disabled={disabled || saving} onClick={() => {
              if (editor && !disabled && !saving) { editor.commands.setContent(initialContent({ ...node, content: version.content, contentFormat: version.contentFormat }), { contentType: version.contentFormat === 'markdown' ? 'markdown' : undefined }); updateDraft(editor) }
            }}><span>{version.label}</span><time dateTime={new Date(version.createdAt).toISOString()}>{new Date(version.createdAt).toLocaleString(i18n.language)}</time></DropdownMenuItem>)}</div>
          </DropdownMenuContent>
        </DropdownMenu>}
        <div className="text-whiteboard-save-group"><button type="button" disabled={disabled || saving || conflict || length > DOCUMENT_LENGTH_LIMIT} title={t('whiteboard.shortcut', { action: t('whiteboard.saveAndClose'), shortcut: `${shortcutKeys.mod}S` })} onClick={() => void save()}>{t(saving ? 'subtitleEditor.saving' : 'common.save')}</button><span className="text-whiteboard-key" dir="ltr" aria-hidden="true"><kbd>{shortcutKeys.mod}</kbd><kbd>S</kbd></span></div></div>
      </footer><p className="text-whiteboard-footnote">{t('whiteboard.footnote')}</p>
    </section>
    <AlertDialog open={discardOpen} onOpenChange={setDiscardOpen}>
      <AlertDialogContent portalContainer={backdrop} className="whiteboard-discard-confirm" onPointerDown={event => event.stopPropagation()} onDoubleClick={event => event.stopPropagation()} onWheel={event => event.stopPropagation()} onKeyDown={event => { event.stopPropagation(); if (event.key === 'Escape') { event.preventDefault(); setDiscardOpen(false) } }}>
        <AlertDialogHeader><AlertDialogTitle>{t('desktopWorkbench.discardTitle')}</AlertDialogTitle><AlertDialogDescription>{t('whiteboard.discardBody')}</AlertDialogDescription></AlertDialogHeader>
        <AlertDialogFooter><AlertDialogCancel>{t('desktopWorkbench.keepEditing')}</AlertDialogCancel><AlertDialogAction variant="destructive" onClick={onClose}>{t('whiteboard.discard')}</AlertDialogAction></AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </div>, document.body)
}
