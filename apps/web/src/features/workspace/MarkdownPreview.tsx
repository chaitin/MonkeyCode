import { useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { WorkspaceScope } from '@monkeyai/host-bridge'
import { Spinner } from '@monkeyai/ui/components/spinner'
import { Markdown } from '@/shared/markdown/Markdown'
import { HtmlPreview } from './HtmlPreview'
import { markdownFrontmatter } from './markdown-frontmatter'

interface Props {
  scope: WorkspaceScope
  path: string
  content: string
  active: boolean
}

export function MarkdownPreview({ scope, path, content, active }: Props) {
  const document = useMemo(() => markdownFrontmatter(content), [content])
  if (document.marp) return active ? <MarpPreview key={path} scope={scope} path={path} content={content} /> : null
  return <MarkdownDocument {...document} />
}

function MarkdownDocument({ body, frontmatter }: { body: string; frontmatter?: string }) {
  return <div className="workspace-markdown-document">
    {frontmatter !== undefined && <pre className="workspace-markdown-frontmatter">{frontmatter}</pre>}
    <Markdown text={body} />
  </div>
}

function MarpPreview({ scope, path, content }: Omit<Props, 'active'>) {
  const { t } = useTranslation()
  const [result, setResult] = useState<{ source: string; html?: string; error?: boolean }>()
  useEffect(() => {
    let current = true
    // 幻灯片解析器只在打开 Marp 文件时加载。
    void import('./marp-preview').then(({ marpPreviewDocument }) => marpPreviewDocument(content))
      .then(html => { if (current) setResult({ source: content, html }) })
      .catch(() => { if (current) setResult({ source: content, error: true }) })
    return () => { current = false }
  }, [content])
  if (result?.source !== content) return <div className="file-panel-empty" role="status"><Spinner className="size-4" />{t('session.loading')}</div>
  if (result.error) return <>
    <p className="file-panel-notice" role="alert">{t('files.loadError')}</p>
    <MarkdownDocument {...markdownFrontmatter(content)} />
  </>
  return <HtmlPreview scope={scope} path={path} content={result.html!} />
}
