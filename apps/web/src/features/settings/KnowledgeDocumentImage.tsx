/**
 * [INPUT]: 依赖知识库账号客户端、正文图片路径、查询生命周期、宿主图片保存与共享缩放查看器。
 * [OUTPUT]: 提供知识库 Markdown 图片能力，按当前库读取、展示和重试，支持点击放大与保存原图。
 * [POS]: 账号图片到共享 Markdown 的适配；不读取工作区，不请求外站，不改写文档地址。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useCallback, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { HugeiconsIcon } from '@hugeicons/react'
import { Download04Icon, Image01Icon } from '@hugeicons/core-free-icons'
import { Button } from '@monkeyai/ui/components/button'
import { Dialog } from '@monkeyai/ui/components/dialog'
import type { ResourceImage } from '@monkeyai/protocol'
import type { KnowledgeClient } from '@/services/knowledge-bases'
import { host } from '@/services/host'
import type { MarkdownImages } from '@/shared/markdown/MarkdownImage'
import { notifyError } from '@/shared/notify-error'
import { ZoomViewer } from '@/shared/ui/ZoomViewer'
import { useKnowledgeQuery } from './useKnowledgeQuery'

const ASSET_PATH = /^\/api\/kb\/([^/]+)\/assets\/([a-f0-9]{64}\.(?:png|jpg|gif|webp))$/

export function useKnowledgeImages(client: KnowledgeClient, kbId: string): MarkdownImages {
  return useMemo(() => ({
    render(path, alt) {
      const match = ASSET_PATH.exec(path)
      if (!match || match[1] !== kbId) return null
      return <KnowledgeDocumentImage client={client} kbId={kbId} name={match[2]} alt={alt} />
    },
  }), [client, kbId])
}

function KnowledgeDocumentImage({ client, kbId, name, alt }: { client: KnowledgeClient; kbId: string; name: string; alt: string }) {
  const { t } = useTranslation()
  const load = useCallback(() => client.asset(kbId, name), [client, kbId, name])
  const image = useKnowledgeQuery(load)
  const [failed, setFailed] = useState<ResourceImage | null>(null)
  const [opened, setOpened] = useState<ResourceImage | null>(null)
  const [saving, setSaving] = useState(false)
  const [size, setSize] = useState({ width: 1, height: 1 })
  const data = image.data
  const save = async () => {
    if (!data || saving) return
    setSaving(true)
    try {
      const result = await host.saveImage(data.dataUrl, name)
      if (result.saved) toast.success(result.path ? t('image.saved', { path: result.path }) : t('image.savedPlain'))
    } catch (error) {
      notifyError(error, t('image.saveFailed'))
    } finally { setSaving(false) }
  }
  if (!data || data === failed) return <button type="button" className="inline-flex max-w-full items-center gap-2 text-sm text-muted-foreground" disabled={image.loading} onClick={image.refresh}>
    <HugeiconsIcon icon={Image01Icon} size={14} aria-hidden="true" />
    <span>{alt} · {image.loading ? t('settings.common.loading') : `${t('image.unavailable')} · ${t('settings.resources.retry')}`}</span>
  </button>
  return <>
    <button type="button" className="inline-block max-w-full cursor-zoom-in align-top" aria-label={`${t('image.open')}: ${alt}`} onClick={() => setOpened(data)}>
      <img className="block h-auto max-w-full rounded-md" src={data.dataUrl} alt={alt} loading="lazy" onError={() => setFailed(data)} onLoad={event => setSize({ width: event.currentTarget.naturalWidth || 1, height: event.currentTarget.naturalHeight || 1 })} />
    </button>
    <Dialog open={opened === data} onOpenChange={open => setOpened(open ? data : null)}>
      {opened === data && <ZoomViewer title={alt} {...size} actions={
        <Button type="button" variant="ghost" size="icon-sm" aria-label={t('image.save')} title={t('image.save')} disabled={saving} aria-busy={saving} onClick={() => void save()}><HugeiconsIcon icon={Download04Icon} /></Button>
      }><img src={data.dataUrl} alt={alt} draggable={false} /></ZoomViewer>}
    </Dialog>
  </>
}
