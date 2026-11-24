/**
 * [INPUT]: 依赖工作区列表、设计导入命令、文件通道和工程轨道约束。
 * [OUTPUT]: 提供素材选择、时长读取、分块上传与批量导入。
 * [POS]: 工程素材入口；读取远程素材复用鉴权代理，取消或读取结束释放代理。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import type { MediaProjectCanvasNode, WorkspaceDirectory } from '@monkeyai/protocol'
import { MONKEYAI_METHODS as M } from '@monkeyai/protocol/methods'
import { connect } from '@/services/acp'
import { clientFiles } from '@/services/acp/files'
import { requireDesignTool } from '@/services/design/availability'
import { designCall } from '@/services/design'
import { MEDIA_PROJECT_IMAGE_CLIP_MS, MEDIA_PROJECT_MAX_TRACKS, type MediaProjectSource } from './media-project-sources'
import { projectFileKind, isSvgFile, projectLocalFileMime, readProjectFileDataUrl, readProjectFileDuration } from './media-project-files'
import { withCanvasMediaFile } from './media-project-canvas-export'
import { SlidingTrack } from '@monkeyai/ui/components/sliding-indicator'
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

const filters = [{ id: 'all', label: '全部' }, { id: 'video', label: '视频' }, { id: 'image', label: '图片' }, { id: 'svg', label: '图形' }, { id: 'audio', label: '音频' }] as const
type Filter = typeof filters[number]['id']
/** 图形只支持 SVG，所以按扩展名判定，而不是另立一个片段类型；只用于底部的已选构成。 */
const matchesFilter = (item: MediaCandidate, filter: Filter) => filter === 'all' || (filter === 'svg' ? isSvgFile(item.title) : item.kind === filter)
const formatDuration = (ms: number) => `${Math.floor(ms / 60_000).toString().padStart(2, '0')}:${Math.floor(ms % 60_000 / 1000).toString().padStart(2, '0')}`

export function MediaProjectMediaDialog({ sessionId, designPath, node, sources, imageOnly, initialFiles, onImport, onClose }: {
  sessionId: string
  designPath: string
  node: Pick<MediaProjectCanvasNode, 'id' | 'projectKind' | 'tracks' | 'locked'>
  sources: MediaProjectSource[]
  imageOnly?: boolean
  /** 从素材库拖进来的本地文件：打开就暂存成候选项并勾选，等用户确认。 */
  initialFiles?: File[]
  onImport(sources: MediaProjectSource[]): void
  onClose(): void
}) {
  const [view, setView] = useState<'grid' | 'list'>('grid')
  const [onlyAvailable, setOnlyAvailable] = useState(false)
  const [selected, setSelected] = useState(() => new Map<string, MediaCandidate>())
  /** 缩略图自然尺寸，按候选项 id 记下，卡片副标题用它拼「2048×2048 · 5.1 MB」。 */
  const [sizes, setSizes] = useState(() => new Map<string, string>())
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
    // 弹窗上没有搜索框了，焦点落在对话框自己身上，Tab 再从工具栏开始
    dialog.current?.focus()
    return () => { controller.current?.abort(); urls.current.forEach(url => URL.revokeObjectURL(url)); if (previous?.isConnected) previous.focus() }
  }, [])
  useEffect(() => {
    let active = true
    setLoading(true); setError('')
    if (offset === 0) setListing(undefined)
    void connect().then(agent => agent.request<WorkspaceDirectory>(M.workspaceList.name, { sessionId, path: directory, offset })).then(value => {
      if (active) setListing(previous => offset === 0 ? value : { ...value, entries: [...(previous?.entries ?? []), ...value.entries] })
    }).catch(() => { if (active) setError('读取资源文件失败，请重新打开弹窗重试') }).finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [sessionId, directory, offset])
  const openDirectory = (path: string) => { setDirectory(path); setOffset(0) }
  const canvasItems: MediaCandidate[] = sources.map(source => ({ id: `canvas:${source.id}`, title: source.title, kind: source.kind, path: `${designPath}/${source.source}`, source }))
  const entries = (listing?.entries ?? []).filter(entry => entry.kind !== 'symlink' && (!entry.name.startsWith('.') || entry.name === '.monkeyai'))
  const files: MediaCandidate[] = entries.flatMap(entry => {
    const kind = entry.kind === 'file' ? projectFileKind(entry.name) : undefined
    return kind ? [{ id: `workspace:${entry.path}`, title: entry.name, kind, path: entry.path }] : []
  })
  const knownPaths = new Set(canvasItems.map(item => item.path))
  const candidates = [...canvasItems, ...files.filter(item => !knownPaths.has(item.path)), ...localItems]
  const accepted = (item: MediaCandidate) => node.projectKind === 'video' || item.kind === 'audio'
  /** 「仅显示可用」= 只列这个工程真的收得下的素材；关掉时仍列出来，只是不可选。 */
  const visible = candidates.filter(item => (!imageOnly || item.kind === 'image') && (!onlyAvailable || accepted(item)))
  const folders = entries.filter(entry => entry.kind === 'directory')
  const rememberSize = (id: string, width: number, height: number) => setSizes(previous => { const value = `${width}×${height}`; return previous.get(id) === value ? previous : new Map(previous).set(id, value) })
  /** 副标题拼真实属性：图片给像素尺寸，音视频给时长，本地文件再补文件大小。 */
  const describe = (item: MediaCandidate) => {
    const parts: string[] = []
    const size = sizes.get(item.id)
    if (size) parts.push(size)
    // 图片是静帧：进时间轴的默认长度不是素材自身的时长，不当素材属性展示。
    if (item.kind !== 'image' && item.source?.durationMs !== undefined) parts.push(formatDuration(item.source.durationMs))
    if (item.file) parts.push(`${(item.file.size / 1024 / 1024).toFixed(1)} MB`)
    return parts.join(' · ') || (item.source ? '画布素材' : item.file ? '本地文件' : '资源文件')
  }
  const toggle = (item: MediaCandidate) => setSelected(previous => { const next = new Map(previous); if (next.has(item.id)) next.delete(item.id); else next.set(item.id, item); return next })
  const pickLocal = useCallback((files: File[]) => {
    if (files.length > 20) { setError('一次最多选择 20 个本地文件'); return }
    const added: MediaCandidate[] = [], errors: string[] = []
    for (const file of files) {
      try {
        projectLocalFileMime(file)
        const kind = projectFileKind(file.name)!
        if (imageOnly && kind !== 'image') throw new Error('图片面板只支持 PNG、JPG、WebP、GIF、SVG')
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
    setError(errors.join('；'))
  }, [imageOnly, localItems, node.projectKind])
  const staged = useRef(false)
  useEffect(() => {
    if (staged.current || !initialFiles?.length) return
    staged.current = true
    pickLocal(initialFiles)
  }, [initialFiles, pickLocal])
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
            requireDesignTool('canvas_import_project_source')
            let durationMs = MEDIA_PROJECT_IMAGE_CLIP_MS
            if (item.kind !== 'image') {
              let url = item.previewUrl
              if (!url) { const agent = await connect(); url = await clientFiles.resourceUrl(agent, { sessionId, path: item.path! }, abort.signal) }
              try { durationMs = await readProjectFileDuration(url, item.kind, abort.signal) }
              finally { if (!item.previewUrl) clientFiles.releaseResource(url) }
            }
            const commit = (input: { name: string; dataUrl: string } | { name: string; uploadId: string } | { sourcePath: string | undefined }) => designCall<{ source: string }>('canvas_import_project_source', { sessionId, nodeId: node.id, kind: item.kind, ...input })
            const { source } = item.file && item.kind !== 'image'
              ? await withCanvasMediaFile('canvas_import_project_source', sessionId, item.file, projectLocalFileMime(item.file), abort.signal, uploadId => commit({ name: item.title, uploadId }))
              : await commit(item.file ? { name: item.title, dataUrl: await readProjectFileDataUrl(item.file, abort.signal) } : { sourcePath: item.path })
            if (abort.signal.aborted) return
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
    <section ref={dialog} tabIndex={-1} className="media-project-media-dialog" role="dialog" aria-modal="true" aria-label="添加媒体资源" onKeyDown={event => {
      event.stopPropagation()
      if (event.key === 'Escape') { event.preventDefault(); close() }
      if (event.key === 'Tab') {
        const controls = [...event.currentTarget.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled):not([hidden])')]
        const first = controls[0], last = controls.at(-1)
        if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus() }
        else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus() }
      }
    }}>
      <header className="media-project-media-header"><SlidingTrack className="media-project-view-switch" role="group" aria-label="素材浏览方式"><button type="button" aria-label="网格视图" title="网格视图" aria-pressed={view === 'grid'} onClick={() => setView('grid')}><MediaProjectIcon name="grid" size={15} /></button><button type="button" aria-label="列表视图" title="列表视图" aria-pressed={view === 'list'} onClick={() => setView('list')}><MediaProjectIcon name="list" size={15} /></button></SlidingTrack><button type="button" className="media-project-media-available" aria-label="仅显示可用" aria-pressed={onlyAvailable} onClick={() => setOnlyAvailable(value => !value)}><span className="media-project-media-available-check">{onlyAvailable && <MediaProjectIcon name="check" size={12} />}</span>仅显示可用</button><button type="button" className="media-project-icon-button" aria-label="关闭添加媒体资源" onClick={close}><MediaProjectIcon name="close" size={15} /></button></header>
      <div className="media-project-media-content">{directory && <div className="media-project-media-breadcrumb"><button type="button" aria-label="返回上级文件夹" disabled={!!progress} onClick={() => openDirectory(directory.includes('/') ? directory.slice(0, directory.lastIndexOf('/')) : '')}><MediaProjectIcon name="back" size={13} /></button><span title={directory}>{directory}</span></div>}
        <div className={`media-project-media-grid is-${view}`} aria-busy={loading || !!progress}>
          <button type="button" className="media-project-media-upload" disabled={!!progress} onClick={() => upload.current?.click()}><MediaProjectIcon name="export" size={24} /><strong>本地上传</strong></button>
          {folders.map(entry => <button type="button" className="media-project-media-card" key={entry.path} disabled={!!progress} onClick={() => openDirectory(entry.path)}><span className="media-project-media-cover"><MediaProjectThumbnail sessionId={sessionId} kind="folder" /></span><span className="media-project-media-meta"><strong>文件夹 · {entry.name}</strong><small>打开文件夹</small></span></button>)}
          {visible.map(item => <button type="button" role="checkbox" aria-checked={selected.has(item.id)} aria-label={`选择素材 ${item.title}`} className={`media-project-media-card${selected.has(item.id) ? ' is-selected' : ''}`} key={item.id} disabled={!!progress || !accepted(item)} title={accepted(item) ? item.title : '音频工程只能添加音频'} onClick={() => toggle(item)}><span className="media-project-media-cover"><MediaProjectThumbnail sessionId={sessionId} path={item.path} previewUrl={item.previewUrl} kind={item.kind} onSize={(width, height) => rememberSize(item.id, width, height)} /><span className="media-project-media-check">{selected.has(item.id) && <MediaProjectIcon name="check" size={11} />}</span></span><span className="media-project-media-meta"><strong>{item.title}</strong><small>{describe(item)}</small></span></button>)}
          {loading && <p className="media-project-media-message" role="status">正在读取资源文件…</p>}
          {!loading && visible.length === 0 && folders.length === 0 && <p className="media-project-media-message">这里还没有媒体资源</p>}
          {listing?.nextOffset != null && <button type="button" className="media-project-media-load-more" disabled={loading || !!progress} onClick={() => setOffset(listing.nextOffset!)}>加载更多</button>}
        </div>
      </div>
      {error && <p className="media-project-media-error" role="alert">{error}</p>}
      <footer className="media-project-media-footer"><div><strong>已选 {selected.size} 项</strong><small>{filters.slice(1).filter(item => !imageOnly || item.id === 'image' || item.id === 'svg').map(item => `${item.label} ${[...selected.values()].filter(candidate => matchesFilter(candidate, item.id)).length}`).join(' · ')}</small></div>{progress && <span role="status" className="media-project-media-progress">正在导入 {progress.done + 1}/{progress.total} · {progress.title}</span>}<button type="button" onClick={close}>{progress ? '取消导入' : '取消'}</button><button type="button" className="media-project-media-confirm" disabled={!selected.size || !!progress} onClick={() => void confirm()}>{progress ? '正在导入…' : '确认'}</button></footer>
      <input ref={upload} hidden type="file" multiple accept={imageOnly ? '.png,.jpg,.jpeg,.webp,.gif,.svg' : node.projectKind === 'audio' ? '.mp3,.wav,.m4a' : '.png,.jpg,.jpeg,.webp,.gif,.svg,.mp4,.webm,.mp3,.wav,.m4a'} aria-label="选择本地媒体文件" onChange={event => { pickLocal(Array.from(event.target.files ?? [])); event.target.value = '' }} />
    </section>
  </div>
}
