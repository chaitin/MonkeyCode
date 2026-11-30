/**
 * [INPUT]: 读取文件预览原因、HTML 引用错误、原始异常链与当前窗口词表。
 * [OUTPUT]: 翻译已知的合成错误格式，保留路径与原始原因。提取可重试的缺失原因，并生成带作品路径、素材路径和底层原因的提示。
 * [POS]: 画布读取与展示的边界。组件保存原始异常，切换语言时无需重新读取资源。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { SessionFilePreview } from '@monkeyai/protocol'
import { HtmlArtifactImageError } from '@monkeyai/protocol/html-artifact'
import type { TFunction } from 'i18next'
import { errorMessage } from '@/shared/errors'

export function previewErrorChain(error: unknown): unknown[] {
  const chain: unknown[] = []
  for (let current = error; current != null && !chain.includes(current) && chain.length < 6;) {
    chain.push(current)
    current = typeof current === 'object' ? (current as { cause?: unknown }).cause : undefined
  }
  return chain.length ? chain : [error]
}

export function missingPreviewResource(error: unknown) {
  if (error instanceof HtmlArtifactImageError) return error.reason === 'missing'
  return /\b(?:missing|workspace_missing|ENOENT)\b/.test(errorMessage(error))
}

export function compositeFailureDetail(detail: string, t: TFunction): string {
  if (detail === 'canvas_preview_blank' || detail === '合成结果为空白，请重新合成') return t('canvasStatus.blankComposite')
  const match = /^合成失败：([\s\S]+)\n路径：([^\n]+)$/.exec(detail)
  if (!match) return detail
  return [match[1], t('canvasStatus.path', { path: match[2] })].join('\n')
}

export function previewFailureDetail(data: SessionFilePreview & { loadErrors?: unknown[] }, t: TFunction): string {
  const lines: string[] = []
  if (data.loadErrors) {
    const messages = data.loadErrors.map(error => {
      if (!(error instanceof HtmlArtifactImageError)) return errorMessage(error)
      if (error.kind === 'read' || error.kind === 'linkRequest') return t('canvasStatus.imageRead', { path: error.path })
      if (error.kind === 'link') return t('canvasStatus.imageLink', { path: error.path })
      return t('canvasStatus.imageUnavailable', { path: error.path, reason: error.reason ?? 'unavailable' })
    })
    for (const message of new Set(messages)) lines.push(lines.length ? t('canvasStatus.cause', { message }) : message)
  } else {
    const reason = data.reason
    const key = reason === 'missing' || reason === 'binary' || reason === 'not_file' || reason === 'too_large' ? reason : 'unavailable'
    const message = t('canvasStatus.' + key)
    lines.push(reason ? t('canvasStatus.withReason', { message, reason }) : message)
  }
  if (data.path) lines.push(t('canvasStatus.path', { path: data.path }))
  return lines.join('\n')
}
