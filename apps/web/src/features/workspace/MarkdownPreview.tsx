/**
 * [INPUT]: 依赖来源会话、文档路径和读取版本、工作区图片组件、共享 Markdown 渲染器与 Marp 渲染。
 * [OUTPUT]: 提供 MarkdownPreview。普通正文按文档目录读取图片，Marp 幻灯片使用隔离预览。
 * [POS]: workspace Markdown 入口；幻灯片经 HtmlPreview 隔离样式。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { CodeSnippet } from '@/shared/ui/CodeSnippet'
import type { WorkspaceScope } from '@monkeyai/host-bridge'
import { Spinner } from '@monkeyai/ui/components/spinner'
import { AttachmentImage } from '@/entities/image-preview/AttachmentImage'
import type { ImagePreviewCache } from '@/entities/image-preview/preview'
import { Markdown, type MarkdownImages } from '@/shared/markdown/Markdown'
import { workspaceDocumentImagePath } from './workspace-path'
import { HtmlPreview } from './HtmlPreview'
import { markdownFrontmatter } from './markdown-frontmatter'

interface Props {
  scope: WorkspaceScope
  path: string
  content: string
  active: boolean
  revision: number
}

export function MarkdownPreview({ scope, path, content, active, revision }: Props) {
  const document = useMemo(() => markdownFrontmatter(content), [content])
  const images = useMemo<MarkdownImages>(() => {
    const cache: ImagePreviewCache = new Map()
    return {
      resolvePath: src => workspaceDocumentImagePath(path, src),
      render: (imagePath, alt) => <AttachmentImage variant="inline" cache={cache} source={{ kind: 'workspace', sessionId: scope.sessionId, path: imagePath }} name={alt} />,
    }
  }, [scope.accountId, scope.sessionId, path, revision])
  if (document.marp) return active ? <MarpPreview key={path} scope={scope} path={path} content={content} images={images} /> : null
  return <MarkdownDocument {...document} images={images} />
}

function MarkdownDocument({ body, frontmatter, images }: { body: string; frontmatter?: string; images: MarkdownImages }) {
  return <div className="workspace-markdown-document">
    {frontmatter !== undefined && <div className="mb-4"><CodeSnippet language="yaml" title="YAML" code={frontmatter} startLine={2} compact /></div>}
    <Markdown text={body} images={images} />
  </div>
}

function MarpPreview({ scope, path, content, images }: Pick<Props, 'scope' | 'path' | 'content'> & { images: MarkdownImages }) {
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
    <MarkdownDocument {...markdownFrontmatter(content)} images={images} />
  </>
  return <HtmlPreview scope={scope} path={path} content={result.html!} />
}
