/**
 * [INPUT]: 接收知识库纯文本或源码正文，依赖 knowledge-bases.css 的离屏排版与行高。
 * [OUTPUT]: 提供 KnowledgePlainText。短正文直接显示，长正文按原文顺序分块，允许连续选择和复制。
 * [POS]: 知识库阅读页的纯文本视图。学习状态更新时复用相同正文。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { memo } from 'react'

const CHUNK_LENGTH = 4096

export const KnowledgePlainText = memo(function KnowledgePlainText({ text }: { text: string }) {
  if (text.length <= CHUNK_LENGTH * 4) return <div className="knowledge-plain-text select-text">{text}</div>

  const chunks = []
  for (let start = 0; start < text.length;) {
    let end = Math.min(start + CHUNK_LENGTH, text.length)
    if (end < text.length) {
      // 只在块的后半段找断点，避免无换行的文件反复扫描先前正文。
      const tail = text.slice(end - CHUNK_LENGTH / 2, end)
      const newline = Math.max(tail.lastIndexOf('\n'), tail.lastIndexOf('\r'))
      const boundary = newline >= 0 ? newline : Math.max(tail.lastIndexOf(' '), tail.lastIndexOf('\t'))
      if (boundary >= 0) end -= tail.length - boundary - 1
      if ((text[end - 1] === '\r' && text[end] === '\n') || text.codePointAt(end - 1)! > 0xffff) end++
    }
    const part = text.slice(start, end)
    // 首次进入视口前估算折行与硬换行；auto 会记住排版后的真实高度。
    const lines = Math.ceil(part.length / 90) + (part.match(/\r\n|[\r\n]/g)?.length ?? 0)
    // 末尾的空行也要可选，否则浏览器在复制时会省略最后一个换行符。
    const finalBreak = end === text.length && /[\r\n]$/.test(part)
    chunks.push(<span key={start} className="knowledge-text-chunk" style={{ containIntrinsicBlockSize: `auto ${lines * 1.9}em` }}>{part}{finalBreak && <br />}</span>)
    start = end
  }
  return <div className="knowledge-plain-text select-text">{chunks}</div>
})
