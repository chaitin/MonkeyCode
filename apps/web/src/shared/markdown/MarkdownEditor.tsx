/**
 * [INPUT]: 依赖受控 Markdown 草稿、Tiptap 编辑扩展、上层图片能力、共享阅读组件与当前语言的控件标签。
 * [OUTPUT]: 导出编辑器与视图类型；真实编辑才回传 Markdown，fill 填满父容器，view 将模式切换交给页面菜单。
 * [POS]: 共享正文编辑边界；正文按原文决定书写方向，保存、容量、权限和冲突由调用方控制。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useDeferredValue, useEffect, useRef, useState } from 'react'
import { EditorContent, useEditor, type Editor } from '@tiptap/react'
import { Button } from '@monkeyai/ui/components/button'
import { Textarea } from '@monkeyai/ui/components/textarea'
import { Markdown } from '@/shared/markdown/Markdown'
import { MarkdownImageContext, type MarkdownImages } from './MarkdownImage'
import { MarkdownEditorToolbar, type MarkdownEditorLabels } from './MarkdownEditorToolbar'
import { markdownEditorExtensions, prepareMarkdown } from './editor-extensions'
import './markdown-editor.css'

export type MarkdownEditorMode = 'rich' | 'source' | 'preview'
export function MarkdownEditor({ value, onChange, disabled = false, fill = false, id, label, describedBy, invalid, labels, view, images }: {
  value: string; onChange(value: string): void; disabled?: boolean; fill?: boolean; id: string; label: string
  describedBy?: string; invalid?: boolean; labels: MarkdownEditorLabels
  view?: { mode: MarkdownEditorMode; onChange(mode: MarkdownEditorMode): void }
  images?: MarkdownImages
}) {
  const [localMode, setLocalMode] = useState<MarkdownEditorMode>('rich')
  const mode = view?.mode ?? localMode
  const setMode = view?.onChange ?? setLocalMode
  const [unsupported, setUnsupported] = useState(false)
  const emitted = useRef<string | null>(null)
  const baseline = useRef<{ source: string; doc: Editor['state']['doc'] } | null>(null)
  const onChangeRef = useRef(onChange)
  onChangeRef.current = onChange
  const preview = useDeferredValue(value)
  const editor = useEditor({
    extensions: markdownEditorExtensions(), content: '', immediatelyRender: false,
    editorProps: { attributes: { dir: 'auto', id: mode === 'rich' ? id : id + '-rich', role: 'textbox', 'aria-label': label, 'aria-multiline': 'true', 'aria-describedby': describedBy ?? '', 'aria-invalid': String(Boolean(invalid)), 'aria-readonly': String(disabled) } },
    onUpdate: ({ editor: current }) => {
      if (!baseline.current) return
      const next = current.state.doc.eq(baseline.current.doc) ? baseline.current.source : current.getMarkdown()
      emitted.current = next
      onChangeRef.current(next)
    },
  })
  useEffect(() => {
    if (!editor || mode !== 'rich' || emitted.current === value) return
    const doc = prepareMarkdown(editor, value)
    if (!doc) { setUnsupported(true); setMode('source'); return }
    let active = true
    // React 图片节点会同步挂载；离开 effect 栈再更新，取消已过期的正文同步。
    queueMicrotask(() => {
      if (!active || editor.isDestroyed) return
      editor.chain().setMeta('addToHistory', false).setContent(doc, { emitUpdate: false }).run()
      baseline.current = { source: value, doc: editor.state.doc }
      emitted.current = value
      setUnsupported(false)
    })
    return () => { active = false }
  }, [editor, value, mode, setMode])
  useEffect(() => { editor?.setEditable(!disabled && mode === 'rich', false) }, [editor, disabled, mode])
  return <div className="markdown-editor" data-fill={fill || undefined} data-disabled={disabled || undefined} data-invalid={invalid || undefined}>
    {!view && <div className="markdown-editor-topbar">
      <div className="markdown-editor-modes" role="group" aria-label={label}>
        {(['rich', 'source', 'preview'] as const).map(item => <Button type="button" size="sm" variant="ghost" key={item} aria-pressed={mode === item} onClick={() => setMode(item)}>{labels(item)}</Button>)}
      </div>
      <span className="markdown-editor-format">Markdown</span>
    </div>}
    {unsupported && mode === 'source' && <p className="markdown-editor-notice" role="status">{labels('unsupported')}</p>}
    <div className="markdown-editor-rich" hidden={mode !== 'rich'}>
      {editor && <MarkdownEditorToolbar editor={editor} disabled={disabled} labels={labels} />}
      <MarkdownImageContext.Provider value={images ?? null}><EditorContent editor={editor} className="markdown-editor-body" /></MarkdownImageContext.Provider>
    </div>
    {mode === 'source' && <Textarea dir="auto" id={id} aria-label={label} aria-describedby={describedBy} aria-invalid={invalid || undefined} readOnly={disabled} value={value} onChange={event => { emitted.current = null; onChange(event.target.value) }} className="markdown-editor-source" spellCheck={false} />}
    {mode === 'preview' && <div className="markdown-editor-preview" dir={preview.trim() ? 'auto' : undefined}>{preview.trim() ? <Markdown text={preview} images={images} /> : <p className="text-muted-foreground">{labels('empty')}</p>}</div>}
  </div>
}
