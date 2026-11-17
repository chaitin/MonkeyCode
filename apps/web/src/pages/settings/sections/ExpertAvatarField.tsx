/**
 * [INPUT]: 依赖专家头像草稿、ResourceAvatar 的已有图片与共用头像字段。
 * [OUTPUT]: 提供 ExpertAvatarField，选择和更换头像；已有头像移除为 null，新选图撤销为 undefined。
 * [POS]: 专家表单的头像语义适配；文件准备和异步隔离由 ResourceAvatarField 承担。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { ExpertAvatarFallback } from '@/features/settings/ExpertAvatarFallback'
import { ResourceAvatar } from '@/features/settings/ResourceAvatar'
import { ResourceAvatarField } from '../ResourceAvatarField'

export function ExpertAvatarField({ id, path, value, onChange, onBusy }: {
  id: string | null; path?: string; value: string | null | undefined
  onChange: (value: string | null | undefined) => void; onBusy: (busy: boolean) => void
}) {
  const hasAvatar = value === undefined ? Boolean(path) : Boolean(value)
  const fallback = <ExpertAvatarFallback id={id ?? 'new-expert'} className="size-full rounded-[inherit]" />
  const preview = value ? <img src={value} alt="" className="size-full rounded-[inherit] object-contain" />
    : value === undefined && id && path ? <ResourceAvatar kind="expert" id={id} path={path} fallback={fallback} className="size-full rounded-[inherit] object-contain" /> : fallback
  return <ResourceAvatarField preview={preview} hasImage={hasAvatar} translationKey="settings.experts.avatar" onPick={onChange}
    onClear={hasAvatar ? () => onChange(path ? null : undefined) : undefined} onBusy={onBusy} />
}
