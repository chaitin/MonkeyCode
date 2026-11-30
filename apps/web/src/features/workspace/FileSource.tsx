/**
 * [INPUT]: 文件原文、路径、引用行号、JSON 排版与共享 Shiki 语法层。
 * [OUTPUT]: 带语法高亮和行号的单滚动源码视图；同步横向滚动位置，源码与行号固定从左至右，供壁纸下的透明行号裁切正文；JSON 可切回原文，复制保留原始文本。
 * [POS]: 内容与会话写入记录共用的读取器；引用行号禁止自动排版，异步高亮按内容和主题隔离，大文件回退原文。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { Fragment, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '@monkeyai/ui/components/button'
import type { FilePosition } from '@/shared/markdown/file-reference'
import { ToolCopyButton } from '@/shared/ui/ToolCopyButton'
import { useIsDark } from '@/shared/theme/ThemeProvider'
import { highlightFile, type FileToken } from './file-highlight'
import { FileSelectionButton } from './FileSelectionAction'
import { formatFileJson } from './file-source'
import './file-changes.css'

export function FileSource({ content, position, path = '', caption, hint, selectionPath }: { content: string; position?: FilePosition; path?: string; caption?: string; hint?: string; selectionPath?: string }) {
  const { t } = useTranslation()
  const dark = useIsDark()
  const source = useRef<HTMLPreElement>(null)
  const selected = useRef<HTMLElement>(null)
  const [formatted, setFormatted] = useState(true)
  const json = useMemo(() => /\.json$/i.test(path) && !position ? formatFileJson(content) : null, [content, path, position])
  const raw = content.replace(/\r\n/g, '\n')
  const display = formatted && json !== null ? json : raw
  const count = display.split('\n').length
  const numbers = useMemo(() => count <= 20_000 ? Array.from({ length: count }, (_, index) => index + 1).join('\n') : null, [count])
  const [highlight, setHighlight] = useState<{ content: string; path: string; dark: boolean; tokens: FileToken[][] | null } | null>(null)
  useEffect(() => {
    let active = true
    void highlightFile(display, path, dark).then(tokens => { if (active) setHighlight({ content: display, path, dark, tokens }) })
    return () => { active = false }
  }, [display, path, dark])
  const tokens = highlight?.content === display && highlight.path === path && highlight.dark === dark ? highlight.tokens : null
  const highlighted = useMemo(() => tokens?.map((line, index) => {
    const text = line.map((token, offset) => <span key={offset} style={{ color: token.color }}>{token.content}</span>)
    return <Fragment key={index}>{index > 0 ? '\n' : ''}{position?.line === index + 1
      ? <mark ref={selected} className="file-panel-source-selection" data-line={position.line}>{text}</mark> : text}</Fragment>
  }), [tokens, position?.line])
  const parts = useMemo(() => {
    if (!position || position.line < 1) return null
    const lines = raw.split('\n')
    if (position.line > lines.length) return null
    return { before: lines.slice(0, position.line - 1).join('\n'), line: lines[position.line - 1]!, after: lines.slice(position.line).join('\n'), last: position.line === lines.length }
  }, [raw, position])
  useEffect(() => {
    const line = selected.current, body = line?.closest('.file-source-scroll')
    if (line && body instanceof HTMLElement) body.scrollTop += line.getBoundingClientRect().top - body.getBoundingClientRect().top - body.clientHeight / 2
  }, [content, position])
  return <div className="file-source-view">
    {selectionPath && display === raw && <FileSelectionButton source={source} content={content} path={selectionPath} />}
    <div className="file-source-bar">
      <span className="file-source-caption" title={hint}>{caption ?? (path.split('.').at(-1)?.toUpperCase() || t('files.content'))}</span>
      {hint && <span className="file-source-hint" title={hint}>{hint}</span>}
      <span className="file-source-count">{t('workspace.fileTree.lines', { count })}</span>
      <div className="file-source-actions">
        {json !== null && <Button variant="ghost" size="xs" aria-pressed={formatted} onClick={() => setFormatted(value => !value)}>{t(formatted ? 'workspace.fileTree.raw' : 'workspace.fileTree.format')}</Button>}
        <ToolCopyButton text={content} />
      </div>
    </div>
    <div className="file-source-scroll" dir="ltr" tabIndex={0} aria-label={t('files.content')} onScroll={event => event.currentTarget.style.setProperty('--file-source-scroll-left', `${event.currentTarget.scrollLeft}px`)}>
      <div className="file-source-code">
        {numbers && <pre className="file-source-gutter" aria-hidden="true">{numbers}</pre>}
        <pre ref={source} className="file-panel-source select-text">{highlighted ?? (parts ? <>
          {parts.before}{position!.line > 1 ? '\n' : ''}<mark ref={selected} className="file-panel-source-selection" data-line={position!.line}>{parts.line}</mark>{!parts.last ? '\n' : ''}{parts.after}
        </> : display)}</pre>
      </div>
    </div>
  </div>
}
