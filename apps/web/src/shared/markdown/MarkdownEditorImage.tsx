/**
 * [INPUT]: 依赖 Tiptap 图片节点与上层注入的 Markdown 图片能力。
 * [OUTPUT]: 在可视编辑器展示获准读取的图片；缺少能力时保留地址占位。
 * [POS]: 图片节点的 DOM 视图；仅改变显示，不把临时 data URL 写入文档或撤销历史。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useContext } from 'react'
import { NodeViewWrapper, type NodeViewProps } from '@tiptap/react'
import { MarkdownImage, MarkdownImageContext } from './MarkdownImage'

export function MarkdownEditorImage({ node }: NodeViewProps) {
  const images = useContext(MarkdownImageContext)
  const src = String(node.attrs.src ?? '')
  const alt = String(node.attrs.alt ?? '')
  return <NodeViewWrapper as="span" contentEditable={false} className={images ? 'inline-block max-w-full align-top' : 'markdown-editor-image'} title={src}>
    {images ? <MarkdownImage node={{ type: 'image', src, alt, title: node.attrs.title == null ? null : String(node.attrs.title), raw: '' }} /> : alt || src || 'Image'}
  </NodeViewWrapper>
}
