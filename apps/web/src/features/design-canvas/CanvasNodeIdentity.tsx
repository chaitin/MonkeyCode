/**
 * [INPUT]: 读取画布节点类型、设计场景、用户标题和桌面词表。
 * [OUTPUT]: 提供画布标签、类型徽标和选中物件的工具栏标题。
 * [POS]: 标签测宽、画布与右键菜单共用名称规则。已有标题保留原文。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { CSSProperties } from 'react'
import { useTranslation } from 'react-i18next'
import type { CanvasNode, DesignType } from '@monkeyai/protocol'

type ContainerKind = 'image' | 'video' | 'audio' | 'html' | 'slide' | 'text' | 'group'
type Translate = (key: string) => string

function defaultNodeLabel(node: CanvasNode, t: Translate): string {
  switch (node.type) {
    case 'html': return 'HTML'
    case 'group': return t('canvasItem.group')
    case 'image': return t('canvasResults.image')
    case 'video': return t('canvasResults.video')
    case 'audio': return t('canvasItem.audio')
    case 'text': return t('canvasItem.text')
    case 'media-project': return t(node.projectKind === 'video' ? 'mediaExport.videoProject' : 'mediaExport.audioProject')
  }
}

export function canvasNodeLabel(node: CanvasNode, t: Translate): string {
  return node.title?.trim() ? node.title : defaultNodeLabel(node, t)
}

export function containerTypeTag(node: CanvasNode, t: Translate, designType?: DesignType): { kind: ContainerKind; label: string } {
  if (node.type === 'video' && node.clips?.length) return { kind: 'video', label: t('canvasItem.gif') }
  if (node.type === 'html') {
    if (node.passThrough) return { kind: 'text', label: t('canvasItem.textLayer') }
    if (node.slideIndex !== undefined || designType === 'slide_deck') return { kind: 'slide', label: t('canvasItem.slide') }
    if (designType === 'prototype' || designType === 'mobile' || designType === 'wireframe') return { kind: 'html', label: t('canvasItem.web') }
  }
  return { kind: node.type === 'media-project' ? node.projectKind : node.type, label: defaultNodeLabel(node, t) }
}

function ContainerTypeIcon({ kind }: { kind: ContainerKind }) {
  if (kind === 'group') return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><path d="M3 7a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v10H3Z" /></svg>
  if (kind === 'audio') return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><path d="M9 18V6l10-2v12" /><circle cx="6" cy="18" r="3" /><circle cx="16" cy="16" r="3" /></svg>
  if (kind === 'video') return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><rect x="3" y="5" width="14" height="14" rx="2" /><path d="m17 10 4-2v8l-4-2z" /></svg>
  if (kind === 'slide') return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><rect x="3" y="4" width="18" height="12" rx="1.5" /><path d="M8 20h8M12 16v4" /></svg>
  if (kind === 'text') return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><path d="M5 6h14M12 6v12M8 18h8" /></svg>
  if (kind === 'html') return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><path d="m9 8-4 4 4 4M15 8l4 4-4 4" /></svg>
  return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2" /><circle cx="9" cy="10" r="2" /><path d="m4 18 5-5 4 4 2-2 5 5" /></svg>
}

export function ContainerTypeTag({ node, designType, side = false, style }: { node: CanvasNode; designType?: DesignType; side?: boolean; style?: CSSProperties }) {
  const { t } = useTranslation()
  const typeTag = containerTypeTag(node, t, designType)
  return <span className={`design-canvas-node-type is-${typeTag.kind}${side ? ' is-side' : ''}`} style={style}><ContainerTypeIcon kind={typeTag.kind} /><span>{typeTag.label}</span></span>
}

export function ToolbarIdentity({ node }: { node: CanvasNode }) {
  const { t, i18n } = useTranslation()
  const rawTitle = canvasNodeLabel(node, t)
  const slideIndex = node.type === 'html' ? node.slideIndex : undefined
  const index = slideIndex === undefined ? undefined : slideIndex.toLocaleString(i18n.language, { minimumIntegerDigits: 2, useGrouping: false })
  const title = index ? rawTitle.replace(new RegExp(`^(?:第\\s*)?0*${slideIndex}(?:\\s*[.、:：-]|\\s+)`), '').trim() || rawTitle : rawTitle
  return <>
    {index && <span className="design-canvas-image-toolbar-index">{index}</span>}
    <span className="design-canvas-image-toolbar-title" dir="auto">{title}</span>
  </>
}
