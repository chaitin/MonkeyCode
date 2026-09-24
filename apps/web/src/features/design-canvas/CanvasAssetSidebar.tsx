import { useEffect, useId, useState } from 'react'
import { HugeiconsIcon } from '@hugeicons/react'
import { ArrowLeft01Icon, Cancel01Icon, Folder01Icon, Image01Icon, Upload01Icon } from '@hugeicons/core-free-icons'
import type { WorkspaceDirectory } from '@monkeyai/protocol'
import { MONKEYAI_METHODS as M } from '@monkeyai/protocol/methods'
import { connect } from '@/services/acp'
import { serializeWorkspaceImageDrag, WORKSPACE_IMAGE_DRAG_TYPE } from '@/shared/workspace-image-drag'
import { loadImagePreview } from '@/entities/image-preview/preview'

export type AssetPanelMode = 'assets' | 'images'

const PLACEABLE = /\.(png|jpe?g|webp)$/i
const IMAGE_FILE = /\.(png|jpe?g|gif|webp|bmp|svg|avif|heic)$/i

function parentPath(path: string, root: string): string | null {
  if (path === root || !path.startsWith(root + '/')) return null
  const parent = path.slice(0, path.lastIndexOf('/'))
  return parent.length >= root.length ? parent : root
}

function AssetThumb({ sessionId, path }: { sessionId: string; path: string }) {
  const [url, setUrl] = useState<string>()
  useEffect(() => {
    let active = true
    void loadImagePreview({ kind: 'workspace', sessionId, path }).then(preview => {
      if (active && preview.kind === 'image') setUrl(preview.url)
    }).catch(() => {})
    return () => { active = false }
  }, [sessionId, path])
  return url
    ? <img src={url} alt="" draggable={false} />
    : <HugeiconsIcon icon={Image01Icon} size={16} strokeWidth={1.6} aria-hidden="true" />
}

export function CanvasAssetSidebar({ sessionId, designPath, mode, refreshKey, onPlace, onUpload, onClose }: {
  sessionId: string
  designPath: string
  mode: AssetPanelMode
  refreshKey: number
  onPlace(path: string, name: string): void
  onUpload(files: File[]): void
  onClose(): void
}) {
  const titleId = useId()
  const root = mode === 'images' ? `${designPath}/assets/images` : `${designPath}/assets`
  const [directory, setDirectory] = useState(root)
  const [listing, setListing] = useState<WorkspaceDirectory>()
  const [loading, setLoading] = useState(false)
  const [missing, setMissing] = useState(false)
  const back = parentPath(directory, root)

  useEffect(() => { setDirectory(root) }, [root])
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])
  useEffect(() => {
    let active = true
    setLoading(true)
    setMissing(false)
    void connect().then(agent => agent.request<WorkspaceDirectory>(M.workspaceList.name, { sessionId, path: directory }))
      .then(next => { if (active) setListing(next) })
      .catch(() => { if (active) { setListing(undefined); setMissing(true) } })
      .finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [sessionId, directory, refreshKey])

  const entries = (listing?.entries ?? []).filter(entry => {
    if (entry.kind === 'symlink') return false
    if (mode !== 'images' || entry.kind === 'directory') return true
    return IMAGE_FILE.test(entry.name)
  })

  return <aside className="design-canvas-asset-sidebar" role="dialog" aria-labelledby={titleId} onPointerDown={event => event.stopPropagation()}>
    <header>
      {back && <button type="button" aria-label="返回上级" onClick={() => setDirectory(back)}><HugeiconsIcon icon={ArrowLeft01Icon} size={14} strokeWidth={1.8} /></button>}
      <strong id={titleId}>{mode === 'images' ? '图片' : '资产'}</strong>
      <button type="button" aria-label="关闭" onClick={onClose}><HugeiconsIcon icon={Cancel01Icon} size={14} strokeWidth={1.8} /></button>
    </header>
    {mode === 'images' && <label className="design-canvas-asset-upload">
      <HugeiconsIcon icon={Upload01Icon} size={14} strokeWidth={1.7} aria-hidden="true" />
      上传图片
      <input type="file" accept="image/png,image/jpeg,image/webp" multiple onChange={event => {
        const files = Array.from(event.currentTarget.files ?? [])
        event.currentTarget.value = ''
        if (files.length) onUpload(files)
      }} />
    </label>}
    <div className="design-canvas-asset-list" aria-busy={loading}>
      {missing && !loading && <p>还没有{mode === 'images' ? '图片' : '资产'}。生成或导入后会出现在这里。</p>}
      {!missing && !loading && entries.length === 0 && <p>{mode === 'images' ? '这个目录里还没有图片。' : '这个目录是空的。'}</p>}
      <ul>
        {entries.map(entry => {
          const path = `${directory}/${entry.name}`
          const folder = entry.kind === 'directory'
          const placeable = !folder && PLACEABLE.test(entry.name)
          const image = !folder && IMAGE_FILE.test(entry.name)
          return <li key={entry.path}>
            <button
              type="button"
              disabled={!folder && !placeable}
              title={folder ? entry.name : placeable ? `添加到画布 · ${entry.name}` : '暂不支持添加到画布'}
              draggable={placeable}
              onDragStart={event => {
                if (!placeable) return
                event.dataTransfer.effectAllowed = 'copy'
                event.dataTransfer.setData(WORKSPACE_IMAGE_DRAG_TYPE, serializeWorkspaceImageDrag({ sessionId, path, name: entry.name }))
              }}
              onClick={() => folder ? setDirectory(path) : placeable && onPlace(path, entry.name)}
            >
              <span className="design-canvas-asset-thumb">
                {folder ? <HugeiconsIcon icon={Folder01Icon} size={16} strokeWidth={1.6} aria-hidden="true" /> : image ? <AssetThumb sessionId={sessionId} path={path} /> : <HugeiconsIcon icon={Image01Icon} size={16} strokeWidth={1.6} aria-hidden="true" />}
              </span>
              <span>{entry.name}</span>
            </button>
          </li>
        })}
      </ul>
    </div>
  </aside>
}
