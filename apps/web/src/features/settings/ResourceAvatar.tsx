/**
 * [INPUT]: 依赖原始透明 PNG 内置助理头像、设置仓库的资源取图入口与当前账号。
 * [OUTPUT]: 导出 ResourceAvatar，显示专家头像或连接器图标；通用助理与设计专家使用内置头像，设计专家侧栏、输入框和选择列表使用小图，取不到时显示占位。
 * [POS]: 服务端资源图片的展示组件；按账号和路径缓存 data URL，路径变化（?v= 摘要）就重新读取。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useState, type ReactNode } from 'react'
import type { ResourceImageKind } from '@monkeyai/protocol'
import { useAuth } from '@/entities/account/store'
import { useSettings } from '@/features/settings/store'
import generalAssistantAvatar from './assets/general-assistant.png'
import designExpertAvatar from './assets/monkeyai-design.png'
import smallDesignExpertAvatar from './assets/monkeyai-design-small.png'

// 设置列表一屏约 30 行；data URL 不小，界面只留最近用到的一批，runtime 那边还有一层缓存
const MAX_CACHED = 64
/** 账号 + 路径 → data URL；失败不缓存，下次挂载再试 */
const cache = new Map<string, Promise<string>>()

function cachedImage(key: string, load: () => Promise<string>): Promise<string> {
  const hit = cache.get(key)
  if (hit) return hit
  const task = load()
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
  const [image, setImage] = useState<{ key: string; src: string } | null>(null)
  const designAvatar = variant === 'compact' ? smallDesignExpertAvatar : designExpertAvatar
  const builtin = kind === 'expert' ? (id === '' ? generalAssistantAvatar : id === 'monkeyai-design' ? designAvatar : undefined) : undefined
  const [failedBuiltin, setFailedBuiltin] = useState<string>()
  const key = !builtin && path ? accountKey + '\n' + path : ''
  useEffect(() => {
    if (!key) return
    let active = true
    cachedImage(key, () => load(kind, id)).then(src => { if (active) setImage({ key, src }) }, () => { if (active) setImage(null) })
    return () => { active = false }
  }, [key, kind, id, load])
  if (builtin) return failedBuiltin === builtin ? fallback : <img key={builtin} src={builtin} alt="" draggable={false} className={className} onError={() => setFailedBuiltin(builtin)} />
  if (!key || image?.key !== key) return fallback
  return <img src={image.src} alt="" draggable={false} className={className} onError={() => setImage(null)} />
}
