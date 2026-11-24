/**
 * [INPUT]: 动图或视频 Blob，以及偏好里的 wallpaper 引用。
 * [OUTPUT]: 静图按保存方向共享临时显示副本；IndexedDB 中的本机副本和可复用的 blob URL；删除时先清库，再等两帧后释放 URL。
 * [POS]: 自定义动态壁纸的字节仓库；偏好 JSON 只存引用，不存媒体本身。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useState } from 'react'
import { parseWallpaperRef, wallpaperRef, type CustomBackground, type WallpaperKind } from '@monkeyai/host-bridge'

import { acquireTurnedImage } from './wallpaper-rotation'

const DB_NAME = 'monkeyai-wallpaper'
const STORE = 'media'
const urls = new Map<string, string>()
const pending = new Map<string, Promise<string | null>>()

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1)
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(STORE)) request.result.createObjectStore(STORE)
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error ?? new Error('saveFailed'))
  })
}

export async function saveWallpaper(kind: WallpaperKind, blob: Blob): Promise<string> {
  const id = crypto.randomUUID()
  const db = await openDb()
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE, 'readwrite')
      tx.objectStore(STORE).put(blob, id)
      tx.oncomplete = () => resolve()
      tx.onerror = () => reject(tx.error ?? new Error('saveFailed'))
    })
  } finally {
    db.close()
  }
  return wallpaperRef(kind, id)
}

export function loadWallpaper(ref: string): Promise<string | null> {
  const parsed = parseWallpaperRef(ref)
  if (!parsed) return Promise.resolve(null)
  const cached = urls.get(parsed.id)
  if (cached) return Promise.resolve(cached)
  let job = pending.get(parsed.id)
  if (!job) {
    job = openDb().then(db => new Promise<string | null>((resolve, reject) => {
      const tx = db.transaction(STORE, 'readonly')
      const request = tx.objectStore(STORE).get(parsed.id)
      request.onsuccess = () => {
        db.close()
        pending.delete(parsed.id)
        const blob = request.result
        if (!(blob instanceof Blob)) {
          resolve(null)
          return
        }
        const url = URL.createObjectURL(blob)
        urls.set(parsed.id, url)
        resolve(url)
      }
      request.onerror = () => {
        db.close()
        pending.delete(parsed.id)
        reject(request.error ?? new Error('saveFailed'))
      }
    })).catch(error => {
      pending.delete(parsed.id)
      throw error
    })
    pending.set(parsed.id, job)
  }
  return job
}

export async function deleteWallpaper(ref: string): Promise<void> {
  const parsed = parseWallpaperRef(ref)
  if (!parsed) return
  pending.delete(parsed.id)
  const url = urls.get(parsed.id)
  urls.delete(parsed.id)
  const db = await openDb()
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE, 'readwrite')
      tx.objectStore(STORE).delete(parsed.id)
      tx.oncomplete = () => resolve()
      tx.onerror = () => reject(tx.error ?? new Error('saveFailed'))
    })
  } finally {
    db.close()
  }
  if (!url) return
  // 偏好已经切走，等当前帧卸下旧元素后再释放，避免卸下前闪一下破图。
  requestAnimationFrame(() => requestAnimationFrame(() => URL.revokeObjectURL(url)))
}

export function useWallpaperSource(image: string | null | undefined, rotation: CustomBackground['rotation'] = 0): { url: string | null; kind: 'static' | WallpaperKind; missing: boolean } {
  const parsed = image ? parseWallpaperRef(image) : null
  const [turned, setTurned] = useState<{ image: string; rotation: number; url: string } | null>(null)
  useEffect(() => {
    if (!image || parsed || !rotation) { setTurned(null); return }
    let active = true
    const lease = acquireTurnedImage(image, rotation)
    void lease.url.then(url => { if (active) setTurned({ image, rotation, url }) }, () => { if (active) setTurned({ image, rotation, url: image }) })
    return () => { active = false; lease.release() }
  }, [image, rotation, parsed?.id])
  const [motionUrl, setMotionUrl] = useState<string | null>(null)
  const [missing, setMissing] = useState(false)
  useEffect(() => {
    if (!image || !parsed) {
      setMotionUrl(null)
      setMissing(false)
      return
    }
    let cancelled = false
    setMotionUrl(null)
    setMissing(false)
    void loadWallpaper(image).then(next => {
      if (cancelled) return
      setMotionUrl(next)
      setMissing(!next)
    }).catch(() => {
      if (!cancelled) setMissing(true)
    })
    return () => { cancelled = true }
  }, [image, parsed?.id, parsed?.kind])
  if (!parsed) {
    const turnedUrl = turned && turned.image === image && turned.rotation === rotation ? turned.url : null
    return { url: rotation ? turnedUrl : image ?? null, kind: 'static', missing: false }
  }
  return { url: motionUrl, kind: parsed.kind, missing }
}
