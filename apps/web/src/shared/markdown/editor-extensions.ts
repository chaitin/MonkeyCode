/**
 * [INPUT]: 依赖 Tiptap 的 Markdown、基础格式、表格、任务列表、图片扩展与图片节点视图。
 * [OUTPUT]: 提供编辑扩展和 Markdown 往返校验；不支持的语法保留在源码模式。
 * [POS]: Markdown 编辑器的格式边界；图片保留原始地址，显示由上层注入能力决定。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { decodeHtmlEntities, ReactNodeViewRenderer, type Editor } from '@tiptap/react'
import StarterKit from '@tiptap/starter-kit'
import { Markdown } from '@tiptap/markdown'
import { TableKit } from '@tiptap/extension-table'
import { TaskItem, TaskList } from '@tiptap/extension-list'
import Image from '@tiptap/extension-image'
import { MarkdownEditorImage } from './MarkdownEditorImage'

const ReferenceImage = Image.extend({
  addNodeView() {
    return ReactNodeViewRenderer(MarkdownEditorImage)
  },
})

export const markdownEditorExtensions = () => [
  StarterKit.configure({ underline: false, trailingNode: false, link: { openOnClick: false, autolink: false } }),
  Markdown,
  TableKit.configure({ table: { resizable: false } }),
  TaskList, TaskItem.configure({ nested: true }),
  ReferenceImage.configure({ inline: true, allowBase64: true }),
]

// 比较语义 token，忽略列表符号、缩进和空行等书写差异。
// 不能仅比较 Tiptap 文档：解析时丢失的节点在往返后仍然缺失。
function semanticTokens(value: unknown): unknown {
  if (Array.isArray(value)) {
    const result: unknown[] = []
    for (const item of value) {
      if ((item as { type?: string } | null)?.type === 'space') continue
      const next = semanticTokens(item) as { type?: string; text?: string } | null
      const previous = result.at(-1) as typeof next
      if (next?.type === 'text' && typeof next.text === 'string' && previous?.type === 'text' && typeof previous.text === 'string') previous.text += next.text
      else result.push(next)
    }
    return result
  }
  if (!value || typeof value !== 'object') return value
  const token = value as Record<string, unknown>
  return Object.fromEntries(Object.keys(token).sort().flatMap(key => {
    if (['raw', 'loose', 'escaped'].includes(key) || key === 'text' && Array.isArray(token.tokens) || token[key] == null || token[key] === '') return []
    if (key === 'text' && token.type === 'text') return [[key, decodeHtmlEntities(String(token[key]))]]
    return [[key, key === 'type' && token[key] === 'escape' ? 'text' : semanticTokens(token[key])]]
  }))
}

export function prepareMarkdown(editor: Editor, source: string) {
  const manager = editor.markdown!
  const tokens = manager.instance.lexer(source)
  // HTML、公式和脚注不属于这套富文本 schema；源码及阅读预览仍完整支持。
  const hasHtml = (value: unknown): boolean => Array.isArray(value)
    ? value.some(hasHtml)
    : Boolean(value && typeof value === 'object' && ((value as { type?: string }).type === 'html' || Object.values(value).some(hasHtml)))
  if (hasHtml(tokens) || /\$[^$\n]+\$|\\[([]|^\s*\$\$|\[\^[^\]]+\]/m.test(source)) return null
  try {
    const doc = manager.parse(source)
    const roundtrip = manager.instance.lexer(manager.serialize(doc))
    return JSON.stringify(semanticTokens(tokens)) === JSON.stringify(semanticTokens(roundtrip)) ? doc : null
  } catch { return null }
}
