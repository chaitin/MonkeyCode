/**
 * [INPUT]: 依赖 Tiptap 编辑实例、共享按钮和菜单，以及调用方的双语标签。
 * [OUTPUT]: 提供标题、行内格式、列表、引用、代码、表格、链接及图片地址操作。
 * [POS]: MarkdownEditor 的格式栏；命令作用于当前选区，不保存文档或上传图片。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useState } from 'react'
import { useEditorState, type Editor } from '@tiptap/react'
import { HugeiconsIcon } from '@hugeicons/react'
import { TextBoldIcon, TextItalicIcon, TextStrikethroughIcon, LeftToRightListBulletIcon, LeftToRightListNumberIcon, QuoteUpIcon, CodeIcon, Table01Icon, Link01Icon, Image01Icon, UndoIcon, RedoIcon, CheckListIcon } from '@hugeicons/core-free-icons'
import { Button } from '@monkeyai/ui/components/button'
import { Input } from '@monkeyai/ui/components/input'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@monkeyai/ui/components/dropdown-menu'

export type MarkdownEditorLabels = (key: 'formatting' | 'paragraph' | 'heading' | 'bold' | 'italic' | 'strike' | 'bullet' | 'ordered' | 'task' | 'quote' | 'code' | 'table' | 'addRow' | 'addColumn' | 'deleteRow' | 'deleteColumn' | 'deleteTable' | 'link' | 'image' | 'url' | 'apply' | 'removeLink' | 'undo' | 'redo' | 'rich' | 'source' | 'preview' | 'unsupported' | 'empty') => string

export function MarkdownEditorToolbar({ editor, disabled, labels }: { editor: Editor; disabled: boolean; labels: MarkdownEditorLabels }) {
  const [address, setAddress] = useState<{ type: 'link' | 'image'; value: string } | null>(null)
  const state = useEditorState({ editor, selector: ({ editor: current }) => ({
    bold: current.isActive('bold'), italic: current.isActive('italic'), strike: current.isActive('strike'),
    bullet: current.isActive('bulletList'), ordered: current.isActive('orderedList'), task: current.isActive('taskList'),
    quote: current.isActive('blockquote'), code: current.isActive('codeBlock'), table: current.isActive('table'), link: current.isActive('link'),
    heading: current.getAttributes('heading').level as number | undefined, undo: current.can().undo(), redo: current.can().redo(),
  }) })
  const actions = [
    { key: 'bold', icon: TextBoldIcon, run: () => editor.chain().focus().toggleBold().run() },
    { key: 'italic', icon: TextItalicIcon, run: () => editor.chain().focus().toggleItalic().run() },
    { key: 'strike', icon: TextStrikethroughIcon, run: () => editor.chain().focus().toggleStrike().run() },
    { key: 'bullet', icon: LeftToRightListBulletIcon, run: () => editor.chain().focus().toggleBulletList().run() },
    { key: 'ordered', icon: LeftToRightListNumberIcon, run: () => editor.chain().focus().toggleOrderedList().run() },
    { key: 'task', icon: CheckListIcon, run: () => editor.chain().focus().toggleTaskList().run() },
    { key: 'quote', icon: QuoteUpIcon, run: () => editor.chain().focus().toggleBlockquote().run() },
    { key: 'code', icon: CodeIcon, run: () => editor.chain().focus().toggleCodeBlock().run() },
  ] as const
  const applyAddress = () => {
    const href = address?.value.trim()
    if (!href || disabled) return
    if (address?.type === 'image') editor.chain().focus().setImage({ src: href, alt: editor.state.doc.textBetween(editor.state.selection.from, editor.state.selection.to) || labels('image') }).run()
    else {
      const chain = editor.chain().focus().extendMarkRange('link').setLink({ href })
      if (editor.state.selection.empty && !state.link) chain.insertContent({ type: 'text', text: href }).unsetLink()
      chain.run()
    }
    setAddress(null)
  }
  return <>
    <div className="markdown-editor-toolbar" role="group" aria-label={labels('formatting')}>
      <DropdownMenu>
        <DropdownMenuTrigger render={<Button type="button" size="sm" variant="ghost" disabled={disabled} />} aria-label={labels('heading')}>{state.heading ? `H${state.heading}` : labels('paragraph')}</DropdownMenuTrigger>
        <DropdownMenuContent align="start">
          <DropdownMenuItem disabled={disabled} onClick={() => editor.chain().focus().setParagraph().run()}>{labels('paragraph')}</DropdownMenuItem>
          {([1, 2, 3, 4, 5, 6] as const).map(level => <DropdownMenuItem key={level} disabled={disabled} onClick={() => editor.chain().focus().toggleHeading({ level }).run()}>{labels('heading')} {level}</DropdownMenuItem>)}
        </DropdownMenuContent>
      </DropdownMenu>
      <span className="markdown-editor-separator" />
      {actions.map(({ key, icon, run }) => <Button key={key} type="button" size="icon-sm" variant="ghost" title={labels(key)} aria-label={labels(key)} aria-pressed={state[key]} disabled={disabled} onMouseDown={event => event.preventDefault()} onClick={run}><HugeiconsIcon icon={icon} size={16} /></Button>)}
      <span className="markdown-editor-separator" />
      <DropdownMenu>
        <DropdownMenuTrigger render={<Button type="button" size="icon-sm" variant="ghost" disabled={disabled} aria-label={labels('table')} title={labels('table')} />}><HugeiconsIcon icon={Table01Icon} size={16} /></DropdownMenuTrigger>
        <DropdownMenuContent align="start">
          <DropdownMenuItem disabled={disabled || state.table} onClick={() => editor.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run()}>{labels('table')}</DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem disabled={disabled || !state.table} onClick={() => editor.chain().focus().addRowAfter().run()}>{labels('addRow')}</DropdownMenuItem>
          <DropdownMenuItem disabled={disabled || !state.table} onClick={() => editor.chain().focus().addColumnAfter().run()}>{labels('addColumn')}</DropdownMenuItem>
          <DropdownMenuItem disabled={disabled || !state.table} onClick={() => editor.chain().focus().deleteRow().run()}>{labels('deleteRow')}</DropdownMenuItem>
          <DropdownMenuItem disabled={disabled || !state.table} onClick={() => editor.chain().focus().deleteColumn().run()}>{labels('deleteColumn')}</DropdownMenuItem>
          <DropdownMenuItem disabled={disabled || !state.table} onClick={() => editor.chain().focus().deleteTable().run()}>{labels('deleteTable')}</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      {(['link', 'image'] as const).map(type => <Button type="button" size="icon-sm" variant="ghost" key={type} aria-label={labels(type)} title={labels(type)} disabled={disabled} onMouseDown={event => event.preventDefault()} onClick={() => setAddress(address?.type === type ? null : { type, value: type === 'link' ? String(editor.getAttributes('link').href ?? '') : '' })}><HugeiconsIcon icon={type === 'link' ? Link01Icon : Image01Icon} size={16} /></Button>)}
      <span className="markdown-editor-separator" />
      <Button type="button" size="icon-sm" variant="ghost" aria-label={labels('undo')} title={labels('undo')} disabled={disabled || !state.undo} onClick={() => editor.chain().focus().undo().run()}><HugeiconsIcon icon={UndoIcon} size={16} /></Button>
      <Button type="button" size="icon-sm" variant="ghost" aria-label={labels('redo')} title={labels('redo')} disabled={disabled || !state.redo} onClick={() => editor.chain().focus().redo().run()}><HugeiconsIcon icon={RedoIcon} size={16} /></Button>
    </div>
    {address && <div className="markdown-editor-address">
      <Input aria-label={labels('url')} placeholder="https://" value={address.value} disabled={disabled} autoFocus onChange={event => setAddress({ ...address, value: event.target.value })} onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); applyAddress() } if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); setAddress(null); editor.commands.focus() } }} />
      <Button type="button" size="sm" variant="outline" disabled={disabled || !address.value.trim()} onClick={applyAddress}>{labels('apply')}</Button>
      {address.type === 'link' && state.link && <Button type="button" size="sm" variant="ghost" disabled={disabled} onClick={() => { editor.chain().focus().extendMarkRange('link').unsetLink().run(); setAddress(null) }}>{labels('removeLink')}</Button>}
    </div>}
  </>
}
