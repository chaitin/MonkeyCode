import { useEffect, useRef, useState } from 'react'
import type { MediaProjectCanvasNode, WorkspaceDirectory } from '@monkeyai/protocol'
import { MONKEYAI_METHODS as M } from '@monkeyai/protocol/methods'
import { connect } from '@/services/acp'
import { designCall } from '@/services/design'
import { MEDIA_PROJECT_IMAGE_CLIP_MS, MEDIA_PROJECT_MAX_TRACKS, mediaProjectSourceLabel, type MediaProjectSource } from './media-project-sources'
import { projectFileKind, projectLocalFileMime, readProjectFileDataUrl, readProjectFileDuration } from './media-project-files'
import { MediaProjectIcon, MediaProjectThumbnail } from './MediaProjectVisuals'

interface MediaCandidate {
  id: string
  title: string
  kind: MediaProjectSource['kind']
  path?: string
  source?: MediaProjectSource
  file?: File
  previewUrl?: string
}

const filters = [{ id: 'all', label: '全部' }, { id: 'video', label: '视频' }, { id: 'image', label: '图片' }, { id: 'audio', label: '音频' }] as const
const formatDuration = (ms: number) => `${Math.floor(ms / 60_000).toString().padStart(2, '0')}:${Math.floor(ms % 60_000 / 1000).toString().padStart(2, '0')}`

export function MediaProjectMediaDialog({ sessionId, designPath, node, sources, kindFilter, onImport, onClose }: {
  sessionId: string
  designPath: string
  node: MediaProjectCanvasNode
  sources: MediaProjectSource[]
  kindFilter?: 'audio'
  onImport(sources: MediaProjectSource[]): void
  onClose(): void
}) {
  const [filter, setFilter] = useState<'all' | MediaCandidate['kind']>(kindFilter ?? 'all')
  const [origin, setOrigin] = useState<'all' | 'canvas' | 'workspace'>('all')
  const [query, setQuery] = useState('')
  const [onlySelected, setOnlySelected] = useState(false)
  const [selected, setSelected] = useState(() => new Map<string, MediaCandidate>())
  const [localItems, setLocalItems] = useState<MediaCandidate[]>([])
  const [directory, setDirectory] = useState('')
  const [offset, setOffset] = useState(0)
  const [listing, setListing] = useState<WorkspaceDirectory>()
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [progress, setProgress] = useState<{ done: number; total: number; title: string }>()
  const controller = useRef<AbortController | undefined>(undefined)
  const urls = useRef<string[]>([])
  const dialog = useRef<HTMLElement>(null)
  const upload = useRef<HTMLInputElement>(null)
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null
    dialog.current?.querySelector<HTMLInputElement>('[aria-label="搜索媒体资源"]')?.focus()
    return () => { controller.current?.abort(); urls.current.forEach(url => URL.revokeObjectURL(url)); if (previous?.isConnected) previous.focus() }
  }, [])
  useEffect(() => {
    if (origin === 'canvas') { setLoading(false); setError(''); return }
    let active = true
    setLoading(true); setError('')
    if (offset === 0) setListing(undefined)
    void connect().then(agent => agent.request<WorkspaceDirectory>(M.workspaceList.name, { sessionId, path: directory, offset })).then(value => {
      if (active) setListing(previous => offset === 0 ? value : { ...value, entries: [...(previous?.entries ?? []), ...value.entries] })
    }).catch(() => { if (active) setError('读取资源文件失败，请重新打开弹窗重试') }).finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [sessionId, origin, directory, offset])
  const openDirectory = (path: string) => { setOrigin('workspace'); setDirectory(path); setOffset(0); setQuery(''); setOnlySelected(false) }
  const canvasItems: MediaCandidate[] = sources.map(source => ({ id: `canvas:${source.id}`, title: source.title, kind: source.kind, path: `${designPath}/${source.source}`, source }))
  const entries = (listing?.entries ?? []).filter(entry => entry.kind !== 'symlink' && (!entry.name.startsWith('.') || entry.name === '.monkeyai'))
  const files: MediaCandidate[] = entries.flatMap(entry => {
    const kind = entry.kind === 'file' ? projectFileKind(entry.name) : undefined
    return kind ? [{ id: `workspace:${entry.path}`, title: entry.name, kind, path: entry.path }] : []
  })
  const knownPaths = new Set(origin === 'all' ? canvasItems.map(item => item.path) : [])
  const candidates = [...(origin === 'workspace' ? [] : canvasItems), ...(origin === 'canvas' ? [] : files.filter(item => !knownPaths.has(item.path))), ...(origin === 'canvas' ? [] : localItems)]
  const matches = (name: string) => name.toLowerCase().includes(query.trim().toLowerCase())
  const visible = (onlySelected ? [...selected.values()] : candidates).filter(item => (filter === 'all' || item.kind === filter) && matches(item.title))
  const folders = origin !== 'canvas' && !onlySelected ? entries.filter(entry => entry.kind === 'directory' && matches(entry.name)) : []
  const accepted = (item: MediaCandidate) => node.projectKind === 'video' || item.kind === 'audio'
  const toggle = (item: MediaCandidate) => setSelected(previous => { const next = new Map(previous); if (next.has(item.id)) next.delete(item.id); else next.set(item.id, item); return next })
  const pickLocal = (files: File[]) => {
    if (files.length > 20) { setError('一次最多选择 20 个本地文件'); return }
    const added: MediaCandidate[] = [], errors: string[] = []
    for (const file of files) {
      try {
        projectLocalFileMime(file)
        const kind = projectFileKind(file.name)!
        if (node.projectKind === 'audio' && kind !== 'audio') throw new Error('音频工程只能添加音频')
        const id = `local:${file.name}:${file.size}:${file.lastModified}`
        if (localItems.some(item => item.id === id) || added.some(item => item.id === id)) continue
        const previewUrl = URL.createObjectURL(file)
        urls.current.push(previewUrl)
        added.push({ id, title: file.name, kind, file, previewUrl })
      } catch (cause) { errors.push(`${file.name}：${cause instanceof Error ? cause.message : '无法读取文件'}`) }
    }
    setLocalItems(previous => [...previous, ...added])
    setSelected(previous => new Map([...previous, ...added.map(item => [item.id, item] as const)]))
    setOrigin('all'); setQuery(''); setOnlySelected(false); setError(errors.join('；'))
  }
  const close = () => { controller.current?.abort(); onClose() }
  const confirm = async () => {
    if (controller.current || !selected.size) return
    const items = [...selected.values()]
    const needed = new Set(items.map(item => item.kind === 'audio' ? 'audio' : 'video').filter(kind => !node.tracks.some(track => track.kind === kind && !track.locked)))
    if (node.tracks.length + needed.size > MEDIA_PROJECT_MAX_TRACKS) { setError('轨道已满，请先删除空轨道或解锁对应轨道'); return }
    const abort = new AbortController()
    controller.current = abort
    setError(''); setProgress({ done: 0, total: items.length, title: '' })
    const imported: MediaProjectSource[] = [], completed: string[] = [], errors: string[] = []
    try {
      for (const [index, item] of items.entries()) {
        if (abort.signal.aborted) return
        setProgress({ done: index, total: items.length, title: item.title })
        try {
          if (item.source) imported.push(item.source)
          else {
            let durationMs = MEDIA_PROJECT_IMAGE_CLIP_MS
            if (item.kind !== 'image') {
              let url = item.previewUrl
              if (!url) { const agent = await connect(); url = (await agent.request<{ url: string }>(M.workspaceLink.name, { sessionId, path: item.path! })).url }
              durationMs = await readProjectFileDuration(url, item.kind, abort.signal)
            }
            const input = item.file ? { name: item.title, dataUrl: await readProjectFileDataUrl(item.file, abort.signal) } : { sourcePath: item.path }
            if (abort.signal.aborted) return
            const { source } = await designCall<{ source: string }>('canvas_import_project_source', { sessionId, nodeId: node.id, kind: item.kind, ...input })
            imported.push({ id: item.id, kind: item.kind, source, title: item.title, durationMs, ...(item.kind === 'image' ? {} : { sourceStartMs: 0, sourceEndMs: durationMs }) })
          }
          completed.push(item.id)
        } catch (cause) { if (!abort.signal.aborted) errors.push(`${item.title}：${cause instanceof Error ? cause.message : '导入失败'}`) }
      }
      if (abort.signal.aborted) return
      if (imported.length) onImport(imported)
      if (!errors.length) onClose()
      else { setSelected(previous => { const next = new Map(previous); completed.forEach(id => next.delete(id)); return next }); setError(errors.join('；')) }
    } finally { controller.current = undefined; if (!abort.signal.aborted) setProgress(undefined) }
  }
  return <div className="media-project-media-backdrop" onPointerDown={event => { event.stopPropagation(); if (event.target === event.currentTarget) close() }} onWheel={event => event.stopPropagation()} onDoubleClick={event => event.stopPropagation()}>
    <section ref={dialog} className="media-project-media-dialog" role="dialog" aria-modal="true" aria-label="添加媒体资源" onKeyDown={event => {
      event.stopPropagation()
      if (event.key === 'Escape') { event.preventDefault(); close() }
      if (event.key === 'Tab') {
        const controls = [...event.currentTarget.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled):not([hidden]), select:not(:disabled)')]
        const first = controls[0], last = controls.at(-1)
        if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus() }
        else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus() }
      }
    }}>
      <header className="media-project-media-header"><label className="media-project-media-search"><MediaProjectIcon name="search" size={14} /><input aria-label="搜索媒体资源" placeholder="搜索资源…" value={query} onChange={event => setQuery(event.target.value)} /></label><select aria-label="媒体资源来源" value={origin} disabled={!!progress} onChange={event => { setOrigin(event.target.value as typeof origin); setDirectory(''); setOffset(0) }}><option value="all">全部资源</option><option value="canvas">画布</option><option value="workspace">资源文件</option></select><label className="media-project-media-selected-only"><input type="checkbox" checked={onlySelected} onChange={event => setOnlySelected(event.target.checked)} />只显示已选</label><button type="button" className="media-project-icon-button" aria-label="关闭添加媒体资源" onClick={close}><MediaProjectIcon name="close" size={15} /></button></header>
      <div className="media-project-media-body"><aside className="media-project-media-filters" aria-label="媒体类型筛选">{filters.map(item => <button type="button" key={item.id} aria-pressed={filter === item.id} onClick={() => setFilter(item.id)}><span>{item.label}</span><small>{item.id === 'all' ? candidates.length : candidates.filter(candidate => candidate.kind === item.id).length}</small></button>)}<div className="media-project-media-sidebar-note">选择资源后<br />点击「确认」添加到工程</div></aside>
        <div className="media-project-media-content">{origin !== 'canvas' && directory && <div className="media-project-media-breadcrumb"><button type="button" aria-label="返回上级文件夹" disabled={!!progress} onClick={() => openDirectory(directory.includes('/') ? directory.slice(0, directory.lastIndexOf('/')) : '')}><MediaProjectIcon name="back" size={13} /></button><span title={directory}>{directory}</span></div>}
          <div className="media-project-media-grid" aria-busy={loading || !!progress}>
            {!onlySelected && <button type="button" className="media-project-media-upload" disabled={!!progress} onClick={() => upload.current?.click()}><MediaProjectIcon name="export" size={21} /><strong>本地上传</strong><small>视频 / 图片 / 音频</small></button>}
            {folders.map(entry => <button type="button" className="media-project-media-card" key={entry.path} disabled={!!progress} onClick={() => openDirectory(entry.path)}><span className="media-project-media-cover"><MediaProjectThumbnail sessionId={sessionId} kind="folder" /></span><strong>文件夹 · {entry.name}</strong><small>打开文件夹</small></button>)}
            {visible.map(item => <button type="button" role="checkbox" aria-checked={selected.has(item.id)} aria-label={`选择素材 ${item.title}`} className={`media-project-media-card${selected.has(item.id) ? ' is-selected' : ''}`} key={item.id} disabled={!!progress || !accepted(item)} title={accepted(item) ? item.title : '音频工程只能添加音频'} onClick={() => toggle(item)}><span className="media-project-media-cover"><MediaProjectThumbnail sessionId={sessionId} path={item.path} previewUrl={item.previewUrl} kind={item.kind} /><span className="media-project-media-check">{selected.has(item.id) && <MediaProjectIcon name="check" size={11} />}</span><span className="media-project-media-type">{mediaProjectSourceLabel(item.kind)}</span>{item.source && <small>{formatDuration(item.source.durationMs)}</small>}</span><strong>{item.title}</strong><small>{item.source ? '画布素材' : item.file ? `${(item.file.size / 1024 / 1024).toFixed(1)} MB · 本地文件` : '资源文件'}{item.source ? ` · ${formatDuration(item.source.durationMs)}` : ''}</small></button>)}
            {loading && <p className="media-project-media-message" role="status">正在读取资源文件…</p>}
            {!loading && visible.length === 0 && folders.length === 0 && <p className="media-project-media-message">{onlySelected ? '还没有选中的素材' : '没有找到匹配的媒体资源'}</p>}
            {origin !== 'canvas' && !onlySelected && listing?.nextOffset != null && <button type="button" className="media-project-media-load-more" disabled={loading || !!progress} onClick={() => setOffset(listing.nextOffset!)}>加载更多</button>}
          </div>
        </div>
      </div>
      {error && <p className="media-project-media-error" role="alert">{error}</p>}
      <footer className="media-project-media-footer"><div><strong>已选 {selected.size} 项</strong><small>{filters.slice(1).map(item => `${item.label} ${[...selected.values()].filter(candidate => candidate.kind === item.id).length}`).join(' · ')}</small></div>{progress && <span role="status" className="media-project-media-progress">正在导入 {progress.done + 1}/{progress.total} · {progress.title}</span>}<button type="button" onClick={close}>{progress ? '取消导入' : '取消'}</button><button type="button" className="media-project-media-confirm" disabled={!selected.size || !!progress} onClick={() => void confirm()}>{progress ? '正在导入…' : '确认'}</button></footer>
      <input ref={upload} hidden type="file" multiple accept={node.projectKind === 'audio' ? '.mp3,.wav,.m4a' : '.png,.jpg,.jpeg,.webp,.gif,.mp4,.webm,.mp3,.wav,.m4a'} aria-label="选择本地媒体文件" onChange={event => { pickLocal(Array.from(event.target.files ?? [])); event.target.value = '' }} />
    </section>
  </div>
}
