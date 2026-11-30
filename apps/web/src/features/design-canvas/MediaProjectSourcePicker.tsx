/**
 * [INPUT]: 依赖媒体工程、窗口语言、已导入素材和素材选择弹窗。
 * [OUTPUT]: 提供素材库网格、列表、试听及加入时间线的操作。
 * [POS]: 素材先进入当前素材库，再由用户加入轨道；卡片按窗口语言显示类型、时长和操作，具名片段保留作品名称。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useTranslation } from 'react-i18next'
import { useEffect, useMemo, useRef, useState } from 'react'
import type { DragEvent } from 'react'
import type { MediaProjectCanvasNode } from '@monkeyai/protocol'
import { MEDIA_PROJECT_SOURCE_DRAG_TYPE, mediaProjectSourceLabel, projectSourceAccepted, type MediaProjectSource } from './media-project-sources'
import { isSvgFile } from './media-project-files'
import { MediaProjectAudition, MediaProjectIcon, MediaProjectThumbnail } from './MediaProjectVisuals'
import { SlidingTrack } from '@monkeyai/ui/components/sliding-indicator'
import { MediaProjectMediaDialog } from './MediaProjectMediaDialog'

/** 素材库的两种浏览方式：网格是默认的两列卡片，列表占一整行。 */
const views = [{ id: 'grid', icon: 'grid' }, { id: 'list', icon: 'list' }] as const

export function MediaProjectSourcePicker({ sessionId, designPath, node, sources, imageOnly, onAdd }: {
  sessionId: string
  designPath: string
  node: MediaProjectCanvasNode
  sources: MediaProjectSource[]
  imageOnly?: boolean
  onAdd(source: MediaProjectSource): void
}) {
  const { t, i18n } = useTranslation()
  const seconds = useMemo(() => new Intl.NumberFormat(i18n.language, { style: 'unit', unit: 'second', minimumFractionDigits: 1, maximumFractionDigits: 1 }), [i18n.language])
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [view, setView] = useState<(typeof views)[number]['id']>('grid')
  const [dropped, setDropped] = useState<File[]>([])
  const [dragging, setDragging] = useState(false)
  const [removedSources, setRemovedSources] = useState(() => new Set<string>())
  // 导入只把素材放进库，用户点击卡片上的加号后才会生成时间轴片段。
  const [importedSources, setImportedSources] = useState<MediaProjectSource[]>([])
  // 正在试听/预览的素材：一次只播一个，换卡片时上一个卡片卸载就会自己停。
  const [audition, setAudition] = useState<string>()
  // 指针扫过子元素会连续触发 enter/leave，用计数抵消，避免拖拽高亮闪烁。
  const dragDepth = useRef(0)
  useEffect(() => {
    if (node.locked) { dragDepth.current = 0; setOpen(false); setDropped([]); setDragging(false) }
  }, [node.locked])
  // 时间线已有片段和已导入但尚未使用的素材都会出现在素材库；画布容器仍在弹窗里按需挑选。
  const assets = new Map<string, MediaProjectSource>()
  for (const track of node.tracks) for (const clip of track.clips) {
    if (clip.kind !== 'text' && !assets.has(clip.source)) assets.set(clip.source, { id: `project:${clip.source}`, kind: clip.kind, source: clip.source, title: clip.title || mediaProjectSourceLabel(clip.kind, t), durationMs: clip.durationMs, ...(clip.sourceStartMs === undefined ? {} : { sourceStartMs: clip.sourceStartMs, sourceEndMs: clip.sourceEndMs }), ...(clip.kind === 'video' && clip.subtitles?.length ? { subtitles: structuredClone(clip.subtitles) } : {}), ...(clip.kind === 'video' && clip.audioTracks?.length ? { audioTracks: structuredClone(clip.audioTracks) } : {}) })
  }
  for (const source of importedSources) if (!assets.has(source.source)) assets.set(source.source, source)
  const library = [...assets.values()].filter(source => !removedSources.has(source.source) && (!imageOnly || source.kind === 'image'))
  const visible = library.filter(source => source.title.toLowerCase().includes(query.trim().toLowerCase()))
  const importLabel = t(imageOnly ? 'mediaTimeline.assets.importImage' : 'mediaTimeline.assets.importMedia')
  const dragHasFiles = (event: DragEvent<HTMLElement>) => Array.from(event.dataTransfer?.types ?? []).includes('Files')
  return <div className={`media-project-source-browser${dragging ? ' is-drop-target' : ''}`} role="region" aria-label={t(imageOnly ? 'mediaTimeline.assets.imageAssets' : 'mediaTimeline.assets.mediaAssets')}
    onDragEnter={event => { if (node.locked || !dragHasFiles(event)) return; event.preventDefault(); dragDepth.current += 1; setDragging(true) }}
    onDragOver={event => { if (node.locked || !dragHasFiles(event)) return; event.preventDefault(); event.dataTransfer.dropEffect = 'copy' }}
    onDragLeave={event => { if (node.locked || !dragHasFiles(event)) return; dragDepth.current = Math.max(0, dragDepth.current - 1); if (!dragDepth.current) setDragging(false) }}
    onDrop={event => {
      if (node.locked || !dragHasFiles(event)) return
      event.preventDefault(); event.stopPropagation()
      dragDepth.current = 0; setDragging(false)
      // 拖入的文件先交给「添加媒体」弹窗暂存并勾选，确认后才写进工作区，与「本地上传」共用同一条路径。
      setDropped(Array.from(event.dataTransfer.files ?? [])); setOpen(true)
    }}>
    <div className="media-project-source-toolbar">
      <label className="media-project-source-search"><MediaProjectIcon name="search" size={14} /><input aria-label={t('mediaTimeline.assets.search')} placeholder={t(imageOnly ? 'mediaTimeline.assets.searchImages' : 'mediaTimeline.assets.searchMedia')} value={query} onChange={event => setQuery(event.target.value)} /></label>
      <SlidingTrack className="media-project-view-switch" role="group" aria-label={t('mediaTimeline.assets.views')}>{views.map(item => <button type="button" key={item.id} aria-label={t(`mediaTimeline.assets.${item.id}`)} title={t(`mediaTimeline.assets.${item.id}`)} aria-pressed={view === item.id} onClick={() => setView(item.id)}><MediaProjectIcon name={item.icon} size={15} /></button>)}</SlidingTrack>
    </div>
    <div className={`media-project-source-list is-${view}`}>
      {visible.length > 0 && <button type="button" className="media-project-add-media media-project-source-import" disabled={node.locked} onClick={() => setOpen(true)}><MediaProjectIcon name="plus" size={19} /><strong>{importLabel}</strong></button>}
      {visible.map(source => {
        const playing = audition === source.source
        // 图片和图形没有可播的内容，只有音视频卡片带试听/预览键。
        const playable = source.kind === 'audio' || source.kind === 'video'
        return <div className={`media-project-source-card${playing ? ' is-playing' : ''}`} key={source.source} draggable={!node.locked && projectSourceAccepted(node.projectKind, source)} onDragStart={event => { if (node.locked || !projectSourceAccepted(node.projectKind, source)) { event.preventDefault(); return }; event.dataTransfer.effectAllowed = 'copy'; event.dataTransfer.setData(MEDIA_PROJECT_SOURCE_DRAG_TYPE, JSON.stringify(source)) }}><div className="media-project-source-cover"><MediaProjectThumbnail sessionId={sessionId} path={`${designPath}/${source.source}`} kind={source.kind} />{playable && <MediaProjectAudition sessionId={sessionId} path={`${designPath}/${source.source}`} kind={source.kind === 'audio' ? 'audio' : 'video'} title={source.title} active={playing} onToggle={() => setAudition(current => current === source.source ? undefined : source.source)} />}<div className="media-project-source-actions"><button type="button" aria-label={t('mediaTimeline.assets.add', { name: source.title })} data-tooltip={t(projectSourceAccepted(node.projectKind, source) ? 'mediaTimeline.assets.addHint' : 'mediaTimeline.assets.audioOnly')} disabled={node.locked || !projectSourceAccepted(node.projectKind, source)} onClick={() => onAdd(source)}><MediaProjectIcon name="plus" size={17} /></button><button type="button" className="media-project-source-remove" aria-label={t('mediaTimeline.assets.remove', { name: source.title })} data-tooltip={t('mediaTimeline.assets.removeHint')} onClick={() => { if (playing) setAudition(undefined); setRemovedSources(previous => new Set(previous).add(source.source)) }}><MediaProjectIcon name="delete" size={15} /></button></div>{source.kind !== 'image' && <small>{seconds.format(source.durationMs / 1000)}</small>}</div><strong dir="auto" title={source.title}>{source.title}</strong><span className="media-project-source-kind">{isSvgFile(source.source) || isSvgFile(source.title) ? t('mediaTimeline.assets.graphic') : mediaProjectSourceLabel(source.kind, t)}</span></div>
      })}
      {visible.length === 0 && (library.length
        ? <p>{t('mediaTimeline.assets.noMatches')}</p>
        : <div className="media-project-source-empty"><span className="media-project-source-empty-icon" aria-hidden="true"><MediaProjectIcon name="export" size={26} /></span><strong>{t(imageOnly ? 'mediaTimeline.assets.emptyImages' : 'mediaTimeline.assets.emptyMedia')}</strong><small>{t(imageOnly ? 'mediaTimeline.assets.imageHint' : 'mediaTimeline.assets.mediaHint')}</small><button type="button" className="media-project-add-media" disabled={node.locked} onClick={() => setOpen(true)}>{importLabel}</button></div>)}
    </div>
    {open && !node.locked && <MediaProjectMediaDialog sessionId={sessionId} designPath={designPath} node={node} sources={sources} imageOnly={imageOnly} initialFiles={dropped} onImport={added => { setRemovedSources(previous => { const next = new Set(previous); added.forEach(source => next.delete(source.source)); return next }); setImportedSources(previous => { const next = new Map(previous.map(source => [source.source, source])); added.forEach(source => next.set(source.source, source)); return [...next.values()] }) }} onClose={() => { setOpen(false); setDropped([]) }} />}
  </div>
}
