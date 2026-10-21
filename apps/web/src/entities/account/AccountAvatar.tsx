/**
 * [INPUT]: 依赖宿主的远程图片抓取、账号用户资料类型与共享的默认头像素材。
 * [OUTPUT]: 导出 AccountAvatar：显示账号头像，服务端没给头像、还没抓到或抓不到时显示默认头像。
 * [POS]: 账号实体的头像展示；渲染进程的 CSP 不放行外站图片，头像地址交给宿主抓成 data URL 再显示，同一地址只抓一次。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useState, type ComponentProps } from 'react'
import type { AuthUser } from '@monkeyai/host-bridge'
import defaultAvatar from '@monkeyai/ui/assets/default-user-avatar.webp'
import { host } from '@/services/host'

// 头像地址来自服务端的用户资料（登录时 /me 给的 avatar_url），通常带版本参数，换了头像地址就变，所以按地址缓存。
// 抓到的 data URL 留在内存里，后续挂载同步命中不闪默认图；失败不缓存，下次挂载再试。
const images = new Map<string, Promise<string>>()
const ready = new Map<string, string>()

function loadAvatar(url: string): Promise<string> {
  const hit = images.get(url)
  if (hit) return hit
  const task = host.fetchRemoteImage(url).then(result => {
    if (result.kind !== 'image') throw new Error(result.reason)
    ready.set(url, result.dataUrl)
    return result.dataUrl
  })
  images.set(url, task)
  task.catch(() => { if (images.get(url) === task) images.delete(url) })
  return task
}

/** 有 user.avatarUrl 就经宿主抓图；抓到前和抓不到都是默认头像，所以永远有图可显示 */
export function AccountAvatar({ user, ...props }: { user?: AuthUser | null } & Omit<ComponentProps<'img'>, 'src' | 'alt'>) {
  const url = user?.avatarUrl?.trim() ?? ''
  const [image, setImage] = useState<{ url: string; src: string } | null>(() => (url && ready.has(url) ? { url, src: ready.get(url)! } : null))
  useEffect(() => {
    if (!url) return
    let active = true
    loadAvatar(url).then(src => { if (active) setImage({ url, src }) }, () => { if (active) setImage(null) })
    return () => { active = false }
  }, [url])
  const src = url && image?.url === url ? image.src : defaultAvatar
  // 抓回来的数据解不出图（极少见）：丢掉缓存退回默认头像，下次挂载再抓
  return <img {...props} src={src} alt="" draggable={false} onError={() => { ready.delete(url); images.delete(url); setImage(null) }} />
}
