/**
 * [INPUT]: 依赖宿主抓图、用户资料、账号所属服务器及品牌实体的 Logo。
 * [OUTPUT]: 导出 AccountAvatar；用户头像优先，缺失、加载中或失败时回退所属服务器品牌，再回退内置 Logo。
 * [POS]: 账号头像唯一入口；用户头像按地址缓存，品牌沿用服务器缓存；列表显式传服务器，省略时跟随当前账号。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useState, type ComponentProps } from 'react'
import type { AuthUser, ServerConfig } from '@monkeyai/host-bridge'
import { BrandLogo } from '@/entities/branding/BrandLogo'
import { useBranding } from '@/entities/branding/useBranding'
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

/** 个人头像经宿主读取；回退图片复用品牌组件，不单独维护一套默认素材。 */
export function AccountAvatar({ user, server, ...props }: { user?: AuthUser | null; server?: ServerConfig | null } & Omit<ComponentProps<'img'>, 'src' | 'alt'>) {
  const url = user?.avatarUrl?.trim() ?? ''
  const [image, setImage] = useState<{ url: string; src: string } | null>(() => (url && ready.has(url) ? { url, src: ready.get(url)! } : null))
  useEffect(() => {
    if (!url) return
    let active = true
    loadAvatar(url).then(src => { if (active) setImage({ url, src }) }, () => { if (active) setImage(null) })
    return () => { active = false }
  }, [url])
  const src = url && image?.url === url ? image.src : undefined
  const branding = useBranding(src ? null : server)
  if (!src) return <BrandLogo {...props} branding={branding} alt="" draggable={false} />
  // 个人图片解码失败时清除缓存，再挂载会重试；品牌图片的回退交给 BrandLogo。
  return <img {...props} key={url} src={src} alt="" draggable={false} onError={(event) => { ready.delete(url); images.delete(url); setImage(null); props.onError?.(event) }} />
}
