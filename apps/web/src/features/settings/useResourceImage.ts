/**
 * [INPUT]: 依赖当前账号、调用方观察到的图片路径与返回实际路径的取图函数。
 * [OUTPUT]: 提供 useResourceImage；按账号和版本合并读取，返回图片地址与解码失败回退入口。
 * [POS]: 资源头像与知识库图标共用的有界缓存；路径变化隔离在途结果，错版和失败不缓存。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useState } from 'react'
import type { ResourceImage } from '@monkeyai/protocol'
import { useAuth } from '@/entities/account/store'

// ---- 最近使用的图片；runtime 另有账号级内存与磁盘缓存 ----
const MAX_CACHED = 64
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

export function useResourceImage(path: string | undefined, catalogPath: string | undefined, load: () => Promise<ResourceImage>) {
  const accountKey = useAuth(s => [s.account?.user.id, s.account?.server?.url].join('\n'))
  const key = path ? accountKey + '\n' + path + '\n' + (catalogPath ?? '') : ''
  const [image, setImage] = useState<{ key: string; src: string } | null>(null)
  useEffect(() => {
    if (!key || !path) return
    let active = true
    cachedImage(key, path, load).then(result => { if (active) setImage({ key, src: result.dataUrl }) }, () => { if (active) setImage(null) })
    return () => { active = false }
  }, [key, path, load])
  return {
    src: key && image?.key === key ? image.src : undefined,
    onError: () => { cache.delete(key); setImage(null) },
  }
}
