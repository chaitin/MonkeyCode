/**
 * [INPUT]: 依赖内置头像、设置仓库的目录版本与账号图片响应、useResourceImage 的账号版本缓存。
 * [OUTPUT]: 导出 ResourceAvatar，显示专家头像或连接器图标；通用助理与设计专家使用内置头像，设计专家侧栏、输入框和选择列表使用小图，取不到时显示占位。
 * [POS]: 按账号与版本缓存图片；目录变化隔离在途结果，错版拒绝缓存，旧 runtime 无路径响应只展示。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useCallback, useState, type ReactNode } from 'react'
import type { ResourceImageKind } from '@monkeyai/protocol'
import { useSettings } from '@/features/settings/store'
import { useResourceImage } from './useResourceImage'
import generalAssistantAvatar from './assets/general-assistant.png'
import designExpertAvatar from './assets/monkeyai-design.png'
import smallDesignExpertAvatar from './assets/monkeyai-design-small.png'

/** 内置专家直接使用随包头像；其余图片由 runtime 带账号凭证读取，失败时显示 fallback。 */
export function ResourceAvatar({ kind, id, path, fallback, className, variant }: {
  kind: ResourceImageKind
  /** 服务端目录里的资源 id */
  id: string
  /** 目录给的图片路径；没有表示这个资源没有头像或图标 */
  path?: string
  fallback: ReactNode
  className?: string
  /** 侧栏、输入框和选择列表的设计专家使用小图，其余入口保持默认头像。 */
  variant?: 'compact'
}) {
  const load = useSettings(s => s.getResourceImage)
  const catalogPath = useSettings(s => kind === 'expert'
    ? s.config?.server?.experts?.find(item => item.id === id)?.avatar_path
    : s.config?.server?.connectors?.find(item => item.id === id)?.icon_path)
  const designAvatar = variant === 'compact' ? smallDesignExpertAvatar : designExpertAvatar
  const builtin = kind === 'expert' ? (id === '' ? generalAssistantAvatar : id === 'monkeyai-design' ? designAvatar : undefined) : undefined
  const [failedBuiltin, setFailedBuiltin] = useState<string>()
  const loadImage = useCallback(() => load(kind, id, path), [load, kind, id, path])
  const image = useResourceImage(builtin ? undefined : path, catalogPath, loadImage)
  if (builtin) return failedBuiltin === builtin ? fallback : <img key={builtin} src={builtin} alt="" draggable={false} className={className} onError={() => setFailedBuiltin(builtin)} />
  if (!image.src) return fallback
  return <img src={image.src} alt="" draggable={false} className={className} onError={image.onError} />
}
