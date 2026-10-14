import { useState } from 'react'
import type { MediaProjectCanvasNode } from '@monkeyai/protocol'
import { mediaProjectSourceLabel, projectSourceAccepted, type MediaProjectSource } from './media-project-sources'
import { MediaProjectIcon, MediaProjectThumbnail } from './MediaProjectVisuals'
import { MediaProjectMediaDialog } from './MediaProjectMediaDialog'

export function MediaProjectSourcePicker({ sessionId, designPath, node, sources, kindFilter, onAdd }: {
  sessionId: string
  designPath: string
  node: MediaProjectCanvasNode
  sources: MediaProjectSource[]
  kindFilter?: 'audio'
  onAdd(source: MediaProjectSource): void
}) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [removedSources, setRemovedSources] = useState(() => new Set<string>())
  const assets = new Map<string, MediaProjectSource>(sources.map(source => [source.source, source]))
  for (const track of node.tracks) for (const clip of track.clips) {
    if (clip.kind !== 'text' && !assets.has(clip.source)) assets.set(clip.source, { id: `project:${clip.source}`, kind: clip.kind, source: clip.source, title: clip.title || mediaProjectSourceLabel(clip.kind), durationMs: clip.durationMs, ...(clip.sourceStartMs === undefined ? {} : { sourceStartMs: clip.sourceStartMs, sourceEndMs: clip.sourceEndMs }) })
  }
  const visible = [...assets.values()].filter(source => !removedSources.has(source.source) && (!kindFilter || source.kind === kindFilter) && source.title.toLowerCase().includes(query.trim().toLowerCase()))
  return <div className="media-project-source-browser" role="region" aria-label="工程素材">
    <button type="button" className="media-project-add-media" onClick={() => setOpen(true)}><MediaProjectIcon name="plus" size={14} />添加媒体</button>
    <label className="media-project-source-search"><MediaProjectIcon name="search" size={14} /><input aria-label="搜索素材" placeholder="搜索工程素材" value={query} onChange={event => setQuery(event.target.value)} /></label>
    <div className="media-project-source-list">
      {visible.map(source => <div className="media-project-source-card" key={source.source}><div className="media-project-source-cover"><MediaProjectThumbnail sessionId={sessionId} path={`${designPath}/${source.source}`} kind={source.kind} /><div className="media-project-source-actions"><button type="button" aria-label={`添加 ${source.title} 到时间线`} data-tooltip={projectSourceAccepted(node.projectKind, source) ? '添加到时间线' : '音频工程只能添加音频'} disabled={!projectSourceAccepted(node.projectKind, source)} onClick={() => onAdd(source)}><MediaProjectIcon name="plus" size={17} /></button><button type="button" className="media-project-source-remove" aria-label={`从素材库移除 ${source.title}`} data-tooltip="从素材库移除" onClick={() => setRemovedSources(previous => new Set(previous).add(source.source))}><MediaProjectIcon name="delete" size={15} /></button></div><small>{(source.durationMs / 1000).toFixed(1)} 秒</small></div><strong title={source.title}>{source.title}</strong><span className="media-project-source-kind">{mediaProjectSourceLabel(source.kind)}</span></div>)}
      {visible.length === 0 && <p>{query ? '没有找到匹配的素材' : '点击「添加媒体」，从画布、资源文件或本地选择素材。'}</p>}
    </div>
    <div className="media-project-library-hint"><MediaProjectIcon name="plus" size={13} />悬浮素材，选择添加或移除</div>
    {open && <MediaProjectMediaDialog sessionId={sessionId} designPath={designPath} node={node} sources={sources} kindFilter={kindFilter} onImport={added => { setRemovedSources(previous => { const next = new Set(previous); added.forEach(source => next.delete(source.source)); return next }); added.forEach(onAdd) }} onClose={() => setOpen(false)} />}
  </div>
}
