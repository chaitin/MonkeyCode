/**
 * [INPUT]: 依赖 markstream 列表节点的起始编号与条目。
 * [OUTPUT]: 导出 MarkdownList，按最长编号预留列表缩进。
 * [POS]: Markdown 的列表适配器；保留原生编号与嵌套结构。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { ComponentProps, CSSProperties } from 'react'
import { ListNode } from 'markstream-react'

/** 等宽字体的编号比默认缩进宽，按最长编号为原生 marker 留出位置。 */
export function MarkdownList(props: ComponentProps<typeof ListNode>) {
  const { node } = props
  if (!node.ordered) return <ListNode {...props} />

  const start = node.start ?? 1
  const end = start + Math.max(0, (node.items?.length ?? 0) - 1)
  const digits = Math.max(String(start).length, String(end).length)
  const style = {
    display: 'contents',
    '--markdown-list-gutter': 'calc(' + (digits + 2) + 'ch + 0.5em)',
  } as CSSProperties

  // 保留原生 ol/li、起始编号和列表子节点，嵌套列表单独计算自己的编号宽度。
  return <div className="markdown-list" style={style}><ListNode {...props} /></div>
}
