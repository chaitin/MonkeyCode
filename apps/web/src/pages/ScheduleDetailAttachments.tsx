/**
 * [INPUT]: 读取计划的附件快照或旧文件路径，按需从执行设备获取图片预览。
 * [OUTPUT]: 提供 ScheduleDetailAttachments，按文件类型展示附件及原名。
 * [POS]: 计划详情复用工作台文件图标和分类，界面语言只影响组名与计数。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { scheduleRequest, type Plan, type ScheduleAttachment } from '@/features/schedules/data'
import { FileTypeIcon } from '@/shared/FileTypeIcon'
import { fileType, type FileKind } from '@/shared/file-type'

export function ScheduleDetailAttachments({ plan }: { plan: Plan }) {
  const { t, i18n } = useTranslation()
  const count = new Intl.NumberFormat(i18n.language)
  const {id, revision} = plan
  const files: ScheduleAttachment[] = plan.attachments?.length ? plan.attachments : (plan.files ?? []).map(uri => ({uri, name:uri.replaceAll('\\','/').split('/').at(-1) || uri}))
  const [images, setImages] = useState<Record<string,string>>({})
  const needsPreviews = !!plan.attachments?.some(f => !f.preview?.image && /.(png|jpe?g|gif|webp)$/i.test(f.name))
  useEffect(() => {
    let current = true
    if (needsPreviews) void scheduleRequest<Record<string,string>>('attachmentPreviews', {id})
      .then(result => { if (current) setImages(result) }).catch(() => { /* Older runtimes still show file names and icons. */ })
    return () => { current = false }
  }, [id, revision, needsPreviews])
  if (!files.length) return null
  const groups = new Map<FileKind, ScheduleAttachment[]>()
  for (const f of files) {
    const kind = fileType(f.name).kind
    if (!groups.has(kind)) groups.set(kind, [])
    groups.get(kind)!.push(f)
  }
  return <section className="sd-attachments"><h2>{t('schedule.attachmentHeading')} <small>{count.format(files.length)}</small></h2>
    {[...groups].map(([kind, items]) => <div key={kind} className="sd-file-group">
      <h3>{t('schedule.attachmentGroup.' + kind)} <small>{count.format(items.length)}</small></h3>
      <ul tabIndex={0} aria-label={t('schedule.attachmentGroup.' + kind)}>{items.map((f, index) => {
        const image = f.preview?.image || images[f.uri]
        return <li key={f.uri + ':' + index} title={f.name}><div className="sd-file-face">
          {image?.startsWith('data:image/jpeg;base64,') ? <img alt="" loading="lazy" src={image}/> : <FileTypeIcon path={f.name} size={24} variant="attachment"/>}
        </div><bdi>{f.name}</bdi></li>
      })}</ul>
    </div>)}
  </section>
}
