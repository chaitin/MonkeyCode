/**
 * [INPUT]: 依赖窗口语言、工作区列表、设计导入命令、文件通道和轨道约束。
 * [OUTPUT]: 提供素材选择、时长读取、分块上传与批量导入。
 * [POS]: 工程素材入口；读取远程素材复用鉴权代理，取消或读取结束释放代理。
 * 媒体文件超限时按窗口语言显示对应的导入或导出上限。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useTranslation } from 'react-i18next'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { MediaProjectCanvasNode, WorkspaceDirectory } from '@monkeyai/protocol'
import { MONKEYAI_METHODS as M } from '@monkeyai/protocol/methods'
import { connect } from '@/services/acp'
import { clientFiles } from '@/services/acp/files'
import { requireDesignTool } from '@/services/design/availability'
import { designCall } from '@/services/design'
import { MEDIA_PROJECT_IMAGE_CLIP_MS, MEDIA_PROJECT_MAX_TRACKS, type MediaProjectSource } from './media-project-sources'
import { useMediaProjectTimecode } from './MediaProjectPlayback'
import { MediaExportError } from '@/shared/media-export-error'
import { MediaProjectFileError, projectFileKind, isSvgFile, projectLocalFileMime, readProjectFileDataUrl, readProjectFileDuration } from './media-project-files'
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

const assetKinds = ['video', 'image', 'svg', 'audio'] as const
const localFileLimit = 20

interface ImportIssue { key: string; name?: string; detail?: string; values?: MediaExportError['values'] }

function fileIssue(cause: unknown, name: string, fallback: 'readError' | 'importError'): ImportIssue {
  if (cause instanceof MediaExportError) return { name, key: cause.key, values: cause.values }
  if (cause instanceof MediaProjectFileError) return { name, key: 'mediaTimeline.pick.' + cause.reason }
  return { name, key: 'mediaTimeline.pick.' + fallback, detail: cause instanceof Error ? cause.message : undefined }
}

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
  const { t, i18n } = useTranslation()
  const { stamp } = useMediaProjectTimecode()
  const megabytes = useMemo(() => new Intl.NumberFormat(i18n.language, { style: 'unit', unit: 'megabyte', minimumFractionDigits: 1, maximumFractionDigits: 1 }), [i18n.language])
  const [view, setView] = useState<'grid' | 'list'>('grid')
  const [onlyAvailable, setOnlyAvailable] = useState(false)
  const [selected, setSelected] = useState(() => new Map<string, MediaCandidate>())
  /** 记录原始像素数，切换语言时只重新格式化副标题。 */
  const [sizes, setSizes] = useState(() => new Map<string, { width: number; height: number }>())
  const [localItems, setLocalItems] = useState<MediaCandidate[]>([])
  const [directory, setDirectory] = useState('')
  const [offset, setOffset] = useState(0)
  const [listing, setListing] = useState<WorkspaceDirectory>()
  const [loading, setLoading] = useState(false)
  const [errors, setErrors] = useState<ImportIssue[]>([])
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
    setLoading(true); setErrors([])
    if (offset === 0) setListing(undefined)
    void connect().then(agent => agent.request<WorkspaceDirectory>(M.workspaceList.name, { sessionId, path: directory, offset })).then(value => {
      if (active) setListing(previous => offset === 0 ? value : { ...value, entries: [...(previous?.entries ?? []), ...value.entries] })
    }).catch(() => { if (active) setErrors([{ key: 'mediaTimeline.pick.listFailed' }]) }).finally(() => { if (active) setLoading(false) })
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
  const rememberSize = (id: string, width: number, height: number) => setSizes(previous => { const old = previous.get(id); return old?.width === width && old.height === height ? previous : new Map(previous).set(id, { width, height }) })
  /** 副标题拼真实属性：图片给像素尺寸，音视频给时长，本地文件再补文件大小。 */
  const describe = (item: MediaCandidate) => {
    const parts: string[] = []
    const size = sizes.get(item.id)
    if (size) parts.push(size.width.toLocaleString(i18n.language, { useGrouping: false }) + '×' + size.height.toLocaleString(i18n.language, { useGrouping: false }))
    // 图片是静帧：进时间轴的默认长度不是素材自身的时长，不当素材属性展示。
    if (item.kind !== 'image' && item.source?.durationMs !== undefined) parts.push(stamp(item.source.durationMs))
    if (item.file) parts.push(megabytes.format(item.file.size / 1_000_000))
    return parts.join(' · ') || t(item.source ? 'mediaTimeline.pick.canvasSource' : item.file ? 'mediaTimeline.pick.localSource' : 'mediaTimeline.pick.workSource')
  }
  const toggle = (item: MediaCandidate) => setSelected(previous => { const next = new Map(previous); if (next.has(item.id)) next.delete(item.id); else next.set(item.id, item); return next })
  const pickLocal = useCallback((files: File[]) => {
    if (files.length > localFileLimit) { setErrors([{ key: 'mediaTimeline.pick.tooMany' }]); return }
    const added: MediaCandidate[] = [], issues: ImportIssue[] = []
    for (const file of files) {
      try {
        projectLocalFileMime(file)
        const kind = projectFileKind(file.name)!
        if (imageOnly && kind !== 'image') { issues.push({ key: 'mediaTimeline.pick.onlyImages', name: file.name }); continue }
        if (node.projectKind === 'audio' && kind !== 'audio') { issues.push({ key: 'mediaTimeline.assets.audioOnly', name: file.name }); continue }
        const id = `local:${file.name}:${file.size}:${file.lastModified}`
        if (localItems.some(item => item.id === id) || added.some(item => item.id === id)) continue
        const previewUrl = URL.createObjectURL(file)
        urls.current.push(previewUrl)
        added.push({ id, title: file.name, kind, file, previewUrl })
      } catch (cause) { issues.push(fileIssue(cause, file.name, 'readError')) }
    }
    setLocalItems(previous => [...previous, ...added])
    setSelected(previous => new Map([...previous, ...added.map(item => [item.id, item] as const)]))
    setErrors(issues)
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
    if (node.tracks.length + needed.size > MEDIA_PROJECT_MAX_TRACKS) { setErrors([{ key: 'mediaTimeline.pick.tracksFull' }]); return }
    const abort = new AbortController()
    controller.current = abort
    setErrors([]); setProgress({ done: 0, total: items.length, title: '' })
    const imported: MediaProjectSource[] = [], completed: string[] = [], issues: ImportIssue[] = []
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
        } catch (cause) { if (!abort.signal.aborted) issues.push(fileIssue(cause, item.title, 'importError')) }
      }
      if (abort.signal.aborted) return
      if (imported.length) onImport(imported)
      if (!issues.length) onClose()
      else { setSelected(previous => { const next = new Map(previous); completed.forEach(id => next.delete(id)); return next }); setErrors(issues) }
    } finally { controller.current = undefined; if (!abort.signal.aborted) setProgress(undefined) }
  }
  return <div className="media-project-media-backdrop" onPointerDown={event => { event.stopPropagation(); if (event.target === event.currentTarget) close() }} onWheel={event => event.stopPropagation()} onDoubleClick={event => event.stopPropagation()}>
    <section ref={dialog} tabIndex={-1} className="media-project-media-dialog" role="dialog" aria-modal="true" aria-label={t('mediaTimeline.pick.dialog')} onKeyDown={event => {
      event.stopPropagation()
      if (event.key === 'Escape') { event.preventDefault(); close() }
      if (event.key === 'Tab') {
        const controls = [...event.currentTarget.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled):not([hidden])')]
        const first = controls[0], last = controls.at(-1)
        if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus() }
        else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus() }
      }
    }}>
      <header className="media-project-media-header"><SlidingTrack className="media-project-view-switch" role="group" aria-label={t('mediaTimeline.assets.views')}><button type="button" aria-label={t('mediaTimeline.assets.grid')} title={t('mediaTimeline.assets.grid')} aria-pressed={view === 'grid'} onClick={() => setView('grid')}><MediaProjectIcon name="grid" size={15} /></button><button type="button" aria-label={t('mediaTimeline.assets.list')} title={t('mediaTimeline.assets.list')} aria-pressed={view === 'list'} onClick={() => setView('list')}><MediaProjectIcon name="list" size={15} /></button></SlidingTrack><button type="button" className="media-project-media-available" aria-label={t('mediaTimeline.pick.available')} aria-pressed={onlyAvailable} onClick={() => setOnlyAvailable(value => !value)}><span className="media-project-media-available-check">{onlyAvailable && <MediaProjectIcon name="check" size={12} />}</span>{t('mediaTimeline.pick.available')}</button><button type="button" className="media-project-icon-button" aria-label={t('mediaTimeline.pick.close')} onClick={close}><MediaProjectIcon name="close" size={15} /></button></header>
      <div className="media-project-media-content">{directory && <div className="media-project-media-breadcrumb"><button type="button" aria-label={t('mediaTimeline.pick.parent')} disabled={!!progress} onClick={() => openDirectory(directory.includes('/') ? directory.slice(0, directory.lastIndexOf('/')) : '')}><MediaProjectIcon name="back" size={13} /></button><span dir="ltr" title={directory}>{directory}</span></div>}
        <div className={`media-project-media-grid is-${view}`} aria-busy={loading || !!progress}>
          <button type="button" className="media-project-media-upload" disabled={!!progress} onClick={() => upload.current?.click()}><MediaProjectIcon name="export" size={24} /><strong>{t('mediaTimeline.pick.upload')}</strong></button>
          {folders.map(entry => <button type="button" className="media-project-media-card" key={entry.path} disabled={!!progress} onClick={() => openDirectory(entry.path)}><span className="media-project-media-cover"><MediaProjectThumbnail sessionId={sessionId} kind="folder" /></span><span className="media-project-media-meta"><strong>{t('mediaTimeline.pick.folder')} · <bdi>{entry.name}</bdi></strong><small>{t('mediaTimeline.pick.openFolder')}</small></span></button>)}
          {visible.map(item => <button type="button" role="checkbox" aria-checked={selected.has(item.id)} aria-label={t('mediaTimeline.pick.select', { name: item.title })} className={`media-project-media-card${selected.has(item.id) ? ' is-selected' : ''}`} key={item.id} disabled={!!progress || !accepted(item)} title={accepted(item) ? item.title : t('mediaTimeline.assets.audioOnly')} onClick={() => toggle(item)}><span className="media-project-media-cover"><MediaProjectThumbnail sessionId={sessionId} path={item.path} previewUrl={item.previewUrl} kind={item.kind} onSize={(width, height) => rememberSize(item.id, width, height)} /><span className="media-project-media-check">{selected.has(item.id) && <MediaProjectIcon name="check" size={11} />}</span></span><span className="media-project-media-meta"><strong dir="auto">{item.title}</strong><small><bdi>{describe(item)}</bdi></small></span></button>)}
          {loading && <p className="media-project-media-message" role="status">{t('mediaTimeline.pick.loading')}</p>}
          {!loading && visible.length === 0 && folders.length === 0 && <p className="media-project-media-message">{t('mediaTimeline.pick.empty')}</p>}
          {listing?.nextOffset != null && <button type="button" className="media-project-media-load-more" disabled={loading || !!progress} onClick={() => setOffset(listing.nextOffset!)}>{t('mediaTimeline.pick.more')}</button>}
        </div>
      </div>
      {
        errors.length > 0 && <div className="media-project-media-error" role="alert">{errors.map((issue, index) =>
          <div key={index}>{issue.name && <><bdi>{issue.name}</bdi>{' · '}</>}{t(issue.key, issue.values ?? { limit: localFileLimit })}
            {issue.detail && <details><summary>{t('errors.details')}</summary><bdi>{issue.detail}</bdi></details>}
          </div>)}</div>
      }
      <footer className="media-project-media-footer"><div><strong>{t('mediaTimeline.pick.selected', { total: selected.size })}</strong><small>{assetKinds.filter(kind => !imageOnly || kind === 'image' || kind === 'svg').map(kind => {
        const count = [...selected.values()].filter(item => (item.kind === 'image' && (isSvgFile(item.source?.source ?? item.title) || isSvgFile(item.title)) ? 'svg' : item.kind) === kind).length
        const key = kind === 'svg' ? 'mediaTimeline.assets.graphic' : kind === 'audio' ? 'canvasItem.audio' : `canvasResults.${kind}`
        return t(key) + ' ' + count.toLocaleString(i18n.language)
      }).join(' · ')}</small></div>{progress && <span role="status" className="media-project-media-progress">{t('mediaTimeline.pick.progress', { index: progress.done + 1, total: progress.total })} · <bdi>{progress.title}</bdi></span>}<button type="button" onClick={close}>{t(progress ? 'mediaTimeline.pick.cancelImport' : 'common.cancel')}</button><button type="button" className="media-project-media-confirm" disabled={!selected.size || !!progress} onClick={() => void confirm()}>{t(progress ? 'mediaTimeline.pick.importing' : 'mediaTimeline.pick.importSelection')}</button></footer>
      <input ref={upload} hidden type="file" multiple accept={imageOnly ? '.png,.jpg,.jpeg,.webp,.gif,.svg' : node.projectKind === 'audio' ? '.mp3,.wav,.m4a' : '.png,.jpg,.jpeg,.webp,.gif,.svg,.mp4,.webm,.mp3,.wav,.m4a'} aria-label={t('mediaTimeline.pick.localFiles')} onChange={event => { pickLocal(Array.from(event.target.files ?? [])); event.target.value = '' }} />
    </section>
  </div>
}
