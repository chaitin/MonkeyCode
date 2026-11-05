/**
 * [INPUT]: 依赖内置头像、设置仓库的目录和带实际路径的取图响应、当前账号。
 * [OUTPUT]: 导出 ResourceAvatar，显示专家头像或连接器图标；通用助理与设计专家使用内置头像，设计专家侧栏、输入框和选择列表使用小图，取不到时显示占位。
 * [POS]: 按账号与版本缓存图片；目录变化隔离在途结果，错版拒绝缓存，旧 runtime 无路径响应只展示。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useState, type ReactNode } from 'react'
import type { ResourceImage, ResourceImageKind } from '@monkeyai/protocol'
import { useAuth } from '@/entities/account/store'
import { useSettings } from '@/features/settings/store'
import generalAssistantAvatar from './assets/general-assistant.png'
import designExpertAvatar from './assets/monkeyai-design.png'
import smallDesignExpertAvatar from './assets/monkeyai-design-small.png'

// 设置列表一屏约 30 行；data URL 不小，界面只留最近用到的一批，runtime 那边还有一层缓存
const MAX_CACHED = 64
/** 目录观察路径隔离在途读取；只有实际路径匹配的成功结果保留缓存。 */
const cache = new Map<string, Promise<ResourceImage>>()

function cachedImage(key: string, path: string, load: () => Promise<ResourceImage>): Promise<ResourceImage> {
  const hit = cache.get(key)
  if (hit) return hit
  const task = load().then(result => {
    if (result.path !== path) {
      if (cache.get(key) === task) cache.delete(key)
      if (result.path !== undefined) throw new Error('resource_image_version_mismatch')
    }
    return result
  })
  cache.set(key, task)
  if (cache.size > MAX_CACHED) cache.delete(cache.keys().next().value!)
  task.catch(() => { if (cache.get(key) === task) cache.delete(key) })
  return task
}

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
  const accountKey = useAuth(s => [s.account?.user.id, s.account?.server?.url].join('\n'))
  const load = useSettings(s => s.getResourceImage)
  const catalogPath = useSettings(s => kind === 'expert'
    ? s.config?.server?.experts?.find(item => item.id === id)?.avatar_path
    : s.config?.server?.connectors?.find(item => item.id === id)?.icon_path)
  const [image, setImage] = useState<{ key: string; src: string } | null>(null)
  const designAvatar = variant === 'compact' ? smallDesignExpertAvatar : designExpertAvatar
  const builtin = kind === 'expert' ? (id === '' ? generalAssistantAvatar : id === 'monkeyai-design' ? designAvatar : undefined) : undefined
  const [failedBuiltin, setFailedBuiltin] = useState<string>()
  const key = !builtin && path ? accountKey + '\n' + path + '\n' + (catalogPath ?? '') : ''
  useEffect(() => {
    if (!key || !path) return
    let active = true
    cachedImage(key, path, () => load(kind, id)).then(result => { if (active) setImage({ key, src: result.dataUrl }) }, () => { if (active) setImage(null) })
    return () => { active = false }
  }, [key, kind, id, path, load])
  if (builtin) return failedBuiltin === builtin ? fallback : <img key={builtin} src={builtin} alt="" draggable={false} className={className} onError={() => setFailedBuiltin(builtin)} />
  if (!key || image?.key !== key) return fallback
  return <img src={image.src} alt="" draggable={false} className={className} onError={() => setImage(null)} />
}
