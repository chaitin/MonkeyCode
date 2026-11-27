import { useEffect, useId, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '@monkeyai/ui/components/button'
import { CodeBlock, CodeBlockContent, CodeBlockFooter, CodeBlockLine } from '@monkeyai/ui/components/code-block'
import { useIsDark } from '@/shared/theme/ThemeProvider'
import { CodeToolbar } from './CodeToolbar'
import { highlightCode, type FileToken } from './code-highlight'

const extensions: Record<string, string> = { typescript: 'ts', javascript: 'js', python: 'py', rust: 'rs', bash: 'sh', shell: 'sh', markdown: 'md', plaintext: 'txt', text: 'txt' }
export function CodeSnippet({ code, language = '', title, loading = false, compact = false, maxHeight = 480, startLine = 1, value = code, copyAction, expandable = true }: {
  code: string; language?: string; title?: string; loading?: boolean; compact?: boolean; maxHeight?: number
  startLine?: number; value?: string; copyAction?: ReactNode; expandable?: boolean
}) {
  const { t } = useTranslation()
  const dark = useIsDark(), id = useId()
  const [wrap, setWrap] = useState(false), [expanded, setExpanded] = useState(false), [hidden, setHidden] = useState(false)
  const [canExpand, setCanExpand] = useState(false)
  const pre = useRef<HTMLPreElement>(null)
  const [result, setResult] = useState<{ code: string; language: string; dark: boolean; tokens: FileToken[][] } | null>(null)
  useEffect(() => {
    if (loading) return
    let active = true
    void highlightCode(code, language, dark).then(tokens => { if (active && tokens) setResult({ code, language, dark, tokens }) })
    return () => { active = false }
  }, [code, language, dark, loading])
  const tokens = !loading && result?.code === code && result.language === language && result.dark === dark ? result.tokens : null
  const lines = useMemo(() => code.split('\n'), [code])
  const plain = lines.length > 20_000
  const streamingText = loading && !wrap && !plain
  const numbers = useMemo(() => streamingText ? Array.from({ length: lines.length }, (_, i) => i + startLine).join('\n') : undefined, [streamingText, lines.length, startLine])
  const rows = useMemo(() => plain || streamingText ? code : lines.map((line, index) => <CodeBlockLine key={index} number={index + startLine}
    variant={language === 'diff' ? line.startsWith('+') ? 'added' : line.startsWith('-') ? 'removed' : undefined : undefined}>
    {tokens?.[index]?.map((token, offset) => <span key={offset} style={{ color: token.color }}>{token.content}</span>) ?? line}{index < lines.length - 1 ? '\n' : ''}
  </CodeBlockLine>), [code, lines, language, plain, streamingText, tokens, startLine])
  useEffect(() => {
    const el = pre.current
    if (!el || hidden || loading || !expandable) return
    const measure = () => setCanExpand(el.scrollHeight > maxHeight)
    const observer = new ResizeObserver(measure)
    observer.observe(el); observer.observe(el.firstElementChild!); measure()
    return () => observer.disconnect()
  }, [hidden, loading, maxHeight, code, wrap, expandable])
  const label = title || language || t('codeBlock.plain')
  const ext = extensions[language] ?? (/^[a-z0-9]{1,10}$/i.test(language) ? language : 'txt')
  return <CodeBlock className="source-block" data-compact={compact || undefined} style={{ '--gutter-width': Math.max(2, String(startLine + lines.length - 1).length) + 'ch' } as CSSProperties}>
    <CodeToolbar title={<button type="button" className="truncate" title={label} aria-label={t(hidden ? 'codeBlock.open' : 'codeBlock.hide')} aria-controls={id} aria-expanded={!hidden} onClick={() => setHidden(!hidden)}>{label}</button>}
      text={value} filename={'snippet.' + ext} wrap={wrap} onWrap={() => setWrap(!wrap)} loading={loading} copyAction={copyAction} />
    <CodeBlockContent ref={pre} id={id} hidden={hidden} wrap={wrap} data-language={language} aria-label={label} className="select-text" data-streaming-code={streamingText || undefined} data-highlighted={tokens ? true : undefined}
      style={{ maxHeight: expandable && expanded && canExpand ? undefined : maxHeight }}>{streamingText && <span data-gutter="" data-number={numbers} aria-hidden="true" />}{rows}</CodeBlockContent>
    {!hidden && !loading && expandable && canExpand && <CodeBlockFooter className="px-3 pb-2 text-center"><Button type="button" variant="ghost" size="xs" aria-controls={id} aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>{t(expanded ? 'codeBlock.less' : 'codeBlock.more')}</Button></CodeBlockFooter>}
  </CodeBlock>
}
