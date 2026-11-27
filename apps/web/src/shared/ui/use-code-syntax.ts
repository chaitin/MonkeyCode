import { useEffect, useMemo, useState } from 'react'
import { useIsDark } from '@/shared/theme/ThemeProvider'
import { highlightCode, type CodeSyntax } from './code-highlight'

export function useCodeSyntax(content: string, language: string | undefined, streaming = false) {
  const dark = useIsDark()
  const [attempt, setAttempt] = useState(0)
  const key = useMemo(() => ({ content, language, dark, streaming, attempt }), [content, language, dark, streaming, attempt])
  const [result, setResult] = useState<{ key: typeof key; syntax: CodeSyntax } | null>(null)
  useEffect(() => {
    if (key.streaming) return
    let active = true
    void highlightCode(key.content, key.language, key.dark).then(syntax => { if (active) setResult({ key, syntax }) })
    return () => { active = false }
  }, [key])
  const syntax = result?.key === key ? result.syntax : null
  return { syntax, retry: syntax?.status === 'failed' ? () => setAttempt(value => value + 1) : undefined }
}
