import { useEffect, useRef, useState } from 'react'
import type { DragEvent } from 'react'
import type { MediaProjectCanvasNode } from '@monkeyai/protocol'
import { MEDIA_PROJECT_SOURCE_DRAG_TYPE, mediaProjectSourceLabel, projectSourceAccepted, type MediaProjectSource } from './media-project-sources'
import { isSvgFile } from './media-project-files'
import { MediaProjectAudition, MediaProjectIcon, MediaProjectThumbnail } from './MediaProjectVisuals'
import { SlidingTrack } from '@monkeyai/ui/components/sliding-indicator'
import { MediaProjectMediaDialog } from './MediaProjectMediaDialog'

/** 素材库的两种浏览方式：网格是默认的两列卡片，列表占一整行。 */
const views = [{ id: 'grid', icon: 'grid', label: '网格视图' }, { id: 'list', icon: 'list', label: '列表视图' }] as const

export function MediaProjectSourcePicker({ sessionId, designPath, node, sources, imageOnly, onAdd }: {
  sessionId: string
  designPath: string
  node: MediaProjectCanvasNode
  sources: MediaProjectSource[]
  imageOnly?: boolean
  onAdd(source: MediaProjectSource): void
}) {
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
    if (clip.kind !== 'text' && !assets.has(clip.source)) assets.set(clip.source, { id: `project:${clip.source}`, kind: clip.kind, source: clip.source, title: clip.title || mediaProjectSourceLabel(clip.kind), durationMs: clip.durationMs, ...(clip.sourceStartMs === undefined ? {} : { sourceStartMs: clip.sourceStartMs, sourceEndMs: clip.sourceEndMs }), ...(clip.kind === 'video' && clip.subtitles?.length ? { subtitles: structuredClone(clip.subtitles) } : {}), ...(clip.kind === 'video' && clip.audioTracks?.length ? { audioTracks: structuredClone(clip.audioTracks) } : {}) })
  }
  for (const source of importedSources) if (!assets.has(source.source)) assets.set(source.source, source)
  const library = [...assets.values()].filter(source => !removedSources.has(source.source) && (!imageOnly || source.kind === 'image'))
  const visible = library.filter(source => source.title.toLowerCase().includes(query.trim().toLowerCase()))
  const importLabel = imageOnly ? '导入图片' : '导入媒体'
  const dragHasFiles = (event: DragEvent<HTMLElement>) => Array.from(event.dataTransfer?.types ?? []).includes('Files')
  return <div className={`media-project-source-browser${dragging ? ' is-drop-target' : ''}`} role="region" aria-label={imageOnly ? '图片素材' : '工程素材'}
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
      <label className="media-project-source-search"><MediaProjectIcon name="search" size={14} /><input aria-label="搜索素材" placeholder={imageOnly ? '搜索图片素材' : '搜索媒体'} value={query} onChange={event => setQuery(event.target.value)} /></label>
      <SlidingTrack className="media-project-view-switch" role="group" aria-label="素材浏览方式">{views.map(item => <button type="button" key={item.id} aria-label={item.label} title={item.label} aria-pressed={view === item.id} onClick={() => setView(item.id)}><MediaProjectIcon name={item.icon} size={15} /></button>)}</SlidingTrack>
    </div>
    <div className={`media-project-source-list is-${view}`}>
      {visible.length > 0 && <button type="button" className="media-project-add-media media-project-source-import" disabled={node.locked} onClick={() => setOpen(true)}><MediaProjectIcon name="plus" size={19} /><strong>{importLabel}</strong></button>}
      {visible.map(source => {
        const playing = audition === source.source
        // 图片和图形没有可播的内容，只有音视频卡片带试听/预览键。
        const playable = source.kind === 'audio' || source.kind === 'video'
        return <div className={`media-project-source-card${playing ? ' is-playing' : ''}`} key={source.source} draggable={!node.locked && projectSourceAccepted(node.projectKind, source)} onDragStart={event => { if (node.locked || !projectSourceAccepted(node.projectKind, source)) { event.preventDefault(); return }; event.dataTransfer.effectAllowed = 'copy'; event.dataTransfer.setData(MEDIA_PROJECT_SOURCE_DRAG_TYPE, JSON.stringify(source)) }}><div className="media-project-source-cover"><MediaProjectThumbnail sessionId={sessionId} path={`${designPath}/${source.source}`} kind={source.kind} />{playable && <MediaProjectAudition sessionId={sessionId} path={`${designPath}/${source.source}`} kind={source.kind === 'audio' ? 'audio' : 'video'} title={source.title} active={playing} onToggle={() => setAudition(current => current === source.source ? undefined : source.source)} />}<div className="media-project-source-actions"><button type="button" aria-label={`添加 ${source.title} 到时间线`} data-tooltip={projectSourceAccepted(node.projectKind, source) ? '添加到时间线' : '音频工程只能添加音频'} disabled={node.locked || !projectSourceAccepted(node.projectKind, source)} onClick={() => onAdd(source)}><MediaProjectIcon name="plus" size={17} /></button><button type="button" className="media-project-source-remove" aria-label={`从素材库移除 ${source.title}`} data-tooltip="从素材库移除" onClick={() => { if (playing) setAudition(undefined); setRemovedSources(previous => new Set(previous).add(source.source)) }}><MediaProjectIcon name="delete" size={15} /></button></div>{source.kind !== 'image' && <small>{(source.durationMs / 1000).toFixed(1)} 秒</small>}</div><strong title={source.title}>{source.title}</strong><span className="media-project-source-kind">{isSvgFile(source.source) || isSvgFile(source.title) ? '图形' : mediaProjectSourceLabel(source.kind)}</span></div>
      })}
      {visible.length === 0 && (library.length
        ? <p>没有找到匹配的素材</p>
        : <div className="media-project-source-empty"><span className="media-project-source-empty-icon" aria-hidden="true"><MediaProjectIcon name="export" size={26} /></span><strong>尚未导入{imageOnly ? '图片' : '媒体'}</strong><small>{imageOnly ? '从画布选择图片，或拖拽图片到此处' : '拖拽文件到此处或点击导入'}</small><button type="button" className="media-project-add-media" disabled={node.locked} onClick={() => setOpen(true)}>{importLabel}</button></div>)}
    </div>
    {open && !node.locked && <MediaProjectMediaDialog sessionId={sessionId} designPath={designPath} node={node} sources={sources} imageOnly={imageOnly} initialFiles={dropped} onImport={added => { setRemovedSources(previous => { const next = new Set(previous); added.forEach(source => next.delete(source.source)); return next }); setImportedSources(previous => { const next = new Map(previous.map(source => [source.source, source])); added.forEach(source => next.set(source.source, source)); return [...next.values()] }) }} onClose={() => { setOpen(false); setDropped([]) }} />}
  </div>
}
