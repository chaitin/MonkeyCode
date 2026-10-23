/**
 * [INPUT]: 文件文本和聊天引用携带的行列位置。
 * [OUTPUT]: 可选择复制原文的源码视图，只为指定行增加高亮与面板内定位。
 * [POS]: 文件预览的源码呈现；不为大文件创建逐行 DOM。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useMemo, useRef } from 'react'
import type { FilePosition } from '@/shared/markdown/file-reference'

export function FileSource({ content, position }: { content: string; position?: FilePosition }) {
  const selected = useRef<HTMLElement>(null)
  const parts = useMemo(() => {
    if (!position || position.line < 1) return null
    const lines = content.split('\n')
    if (position.line > lines.length) return null
    return { before: lines.slice(0, position.line - 1).join('\n'), line: lines[position.line - 1]!, after: lines.slice(position.line).join('\n'), last: position.line === lines.length }
  }, [content, position])
  useEffect(() => {
    const line = selected.current, body = line?.closest('.file-panel-body')
    if (line && body instanceof HTMLElement) body.scrollTop += line.getBoundingClientRect().top - body.getBoundingClientRect().top - body.clientHeight / 2
  }, [content, position])
  return <pre className="file-panel-source select-text">{parts ? <>
    {parts.before}{position!.line > 1 ? '\n' : ''}<mark ref={selected} className="file-panel-source-selection" data-line={position!.line}>{parts.line}</mark>{!parts.last ? '\n' : ''}{parts.after}
  </> : content}</pre>
}
