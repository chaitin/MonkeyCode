import { createContext, useContext, useEffect, useRef, useState, type RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import { TextSelectionToolbar } from '@/shared/ui/TextSelectionToolbar'
import { INLINE_SELECTION_CHARS, type SourceSelection } from '@monkeyai/protocol'
import { notifyError } from '@/shared/notify-error'

export const FileSelectionAction = createContext<((selection: SourceSelection) => boolean) | undefined>(undefined)

/** DOM 偏移是 UTF-16；文件列号是码点。CRLF 在显示层是一个换行，原文仍保留两个字符。 */
export function sourceRange(content: string, start: number, end: number) {
  const display = content.replace(/\r\n/g, '\n')
  if (start < 0 || end <= start || end > display.length) return null
  const point = (offset: number) => {
    const lines = display.slice(0, offset).split('\n')
    return { line: lines.length, column: Array.from(lines.at(-1)!).length + 1 }
  }
  const a = point(start), b = point(end)
  const original = content.split('\n')
  const sub = original.slice(a.line - 1, b.line)
  sub[sub.length - 1] = Array.from(sub.at(-1)!).slice(0, b.column - 1).join('')
  sub[0] = Array.from(sub[0]!).slice(a.column - 1).join('')
  return { startLine: a.line, startColumn: a.column, endLine: b.line, endColumn: b.column, text: sub.join('\n') }
}

export function FileSelectionButton({ source, path, content }: { source: RefObject<HTMLPreElement | null>; path: string; content: string }) {
  const add = useContext(FileSelectionAction), { t } = useTranslation()
  const [picked, setPicked] = useState<{ start: number; end: number; rect: DOMRect } | null>(null)
  const toolbar = useRef<HTMLDivElement>(null)
  const owner = useRef(0)
  useEffect(() => {
    const root = source.current
    if (!root || !add) return
    let dragging = false
    const clear = () => setPicked(null)
    const update = () => {
      const sel = document.getSelection()
      if (dragging || !sel || sel.isCollapsed || !sel.rangeCount) return clear()
      const r = sel.getRangeAt(0)
      if (!root.contains(r.startContainer) || !root.contains(r.endContainer)) return clear()
      const before = r.cloneRange(); before.selectNodeContents(root); before.setEnd(r.startContainer, r.startOffset)
      const start = before.toString().length
      setPicked({ start, end: start + r.toString().length, rect: r.getBoundingClientRect() })
    }
    const down = (e: PointerEvent) => { if (e.button === 0 && !toolbar.current?.contains(e.target as Node)) { dragging = true; clear() } }
    const up = (e: PointerEvent) => { if (e.button === 0) { dragging = false; if (!toolbar.current?.contains(e.target as Node)) update() } }
    const cancel = () => { dragging = false; clear() }
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') clear() }
    document.addEventListener('selectionchange', update)
    document.addEventListener('pointerdown', down, true); document.addEventListener('pointerup', up, true)
    document.addEventListener('pointercancel', cancel); document.addEventListener('keydown', key)
    window.addEventListener('blur', cancel); window.addEventListener('scroll', clear, true); window.addEventListener('resize', clear)
    return () => {
      owner.current++; clear()
      document.removeEventListener('selectionchange', update)
      document.removeEventListener('pointerdown', down, true); document.removeEventListener('pointerup', up, true)
      document.removeEventListener('pointercancel', cancel); document.removeEventListener('keydown', key)
      window.removeEventListener('blur', cancel); window.removeEventListener('scroll', clear, true); window.removeEventListener('resize', clear)
    }
  }, [add, source, content, path])
  if (!picked || !add) return null
  const readRange = () => {
    const range = sourceRange(content, picked.start, picked.end)
    if (!range || source.current?.textContent !== content.replace(/\r\n/g, '\n')) throw new Error(t('fileSelection.unavailable'))
    return range
  }
  const insert = async () => {
    const epoch = owner.current, range = readRange()
    const { text, ...coords } = range
    const snapshot = Array.from(text).length <= INLINE_SELECTION_CHARS ? { text } : { sha256: Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(content))), b => b.toString(16).padStart(2, '0')).join('') }
    if (epoch !== owner.current) return
    if (add({ path, ...coords, ...snapshot })) { document.getSelection()?.removeAllRanges(); setPicked(null) }
  }
  return <TextSelectionToolbar toolbar={toolbar} bounds={picked.rect} selection={picked} readText={() => readRange().text} onAdd={() => void insert().catch(error => notifyError(error))} />
}
