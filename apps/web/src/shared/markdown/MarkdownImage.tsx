/**
 * [INPUT]: 依赖图片节点、上层注入的图片读取能力与宿主外链入口。
 * [OUTPUT]: 导出 MarkdownImage、MarkdownImageContext 与 MarkdownImages。
 * [POS]: Markdown 的图片边界；区分内嵌、远程与工作区图片，不自行读取文件。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { createContext, useContext, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { Image01Icon, LinkSquare02Icon } from '@hugeicons/core-free-icons'
import type { NodeComponentProps } from 'markstream-react'
import { host } from '@/services/host'

// 模型回复里的图片。内容不受信，三种来源分开处理：
// data: 直接显示（CSP 已放行）；远程链接不自动请求，上层能加载时显示“点击加载”的占位，否则只给在系统浏览器打开的入口；
// 其余当作工作区里的路径，由上层（会话）决定怎么读——这里不知道会话，也不能依赖 entities。

export interface MarkdownImages {
  /** 工作区路径的图片；返回 null 表示这条路径无法显示 */
  render(path: string, alt: string): ReactNode | null
  /** 远程图片：由上层决定是否提供点击加载；不提供时只能在系统浏览器打开 */
  renderRemote?(url: string, alt: string): ReactNode | null
}

export const MarkdownImageContext = createContext<MarkdownImages | null>(null)

type ImageNode = { type: 'image'; src: string; alt: string; title: string | null; raw: string; loading?: boolean }

const REMOTE = /^https?:\/\//i
const DATA_IMAGE = /^data:image\//i
/** markdown-it 会把链接目标按 URL 编码；本地路径要还原成真实文件名 */
function decodePath(src: string): string {
  try {
    return decodeURIComponent(src)
  } catch {
    return src
  }
}
const basename = (path: string) => path.split(/[\\/]/).filter(Boolean).at(-1) ?? path

export function MarkdownImage({ node }: NodeComponentProps<ImageNode>) {
  const { t } = useTranslation()
  const images = useContext(MarkdownImageContext)
  const src = (node.src ?? '').trim()
  const alt = node.alt || basename(decodePath(src)) || t('image.unavailable')
  if (!src) return null
  if (DATA_IMAGE.test(src)) return <img className="markdown-image" src={src} alt={alt} title={node.title ?? undefined} loading="lazy" />
  if (REMOTE.test(src)) {
    const deferred = images?.renderRemote?.(src, alt)
    if (deferred) return <>{deferred}</>
    return (
      <button type="button" className="markdown-image-remote" title={src} onClick={() => void host.openExternal(src).catch(() => {})}>
        <HugeiconsIcon icon={LinkSquare02Icon} size={13} strokeWidth={1.6} aria-hidden="true" />
        <span className="markdown-image-remote-label">{alt}</span>
        <span className="markdown-image-remote-hint">{t('image.openExternal')}</span>
      </button>
    )
  }
  const rendered = images?.render(decodePath(src), alt)
  if (rendered) return <>{rendered}</>
  return (
    <span className="markdown-image-unavailable" title={src}>
      <HugeiconsIcon icon={Image01Icon} size={13} strokeWidth={1.6} aria-hidden="true" />
      <span>{alt}</span>
    </span>
  )
}
