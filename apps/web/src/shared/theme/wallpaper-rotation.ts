/**
 * [INPUT]: 已校验的本机静图和顺时针直角旋转角度。
 * [OUTPUT]: 供壁纸、浮层与查看器共享的临时位图 URL；不重新压缩或写回原图。
 * [POS]: 静态壁纸展示层，仅为非零方向生成副本。
 */
import type { CustomBackground } from '@monkeyai/host-bridge'

type Turn = Exclude<CustomBackground['rotation'], 0 | undefined>
const active = new Map<string, { users: number; url: Promise<string> }>()

async function turn(image: string, angle: Turn): Promise<string> {
  const source = new Image()
  source.src = image
  await source.decode()
  const { naturalWidth: w, naturalHeight: h } = source
  if (!w || !h || w * h > 40_000_000) throw new Error('invalidImage')
  const canvas = document.createElement('canvas')
  canvas.width = angle === 180 ? w : h
  canvas.height = angle === 180 ? h : w
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('invalidImage')
  ctx.translate(canvas.width / 2, canvas.height / 2)
  ctx.rotate(angle * Math.PI / 180)
  ctx.drawImage(source, -w / 2, -h / 2)
  const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/png'))
  if (!blob) throw new Error('invalidImage')
  return URL.createObjectURL(blob)
}

export function acquireTurnedImage(image: string, angle: Turn) {
  const key = angle + ':' + image
  const entry = active.get(key) ?? { users: 0, url: turn(image, angle) }
  active.set(key, entry)
  entry.users++
  return { url: entry.url, release() {
    if (--entry.users) return
    // 让保存按钮把已生成的 URL 交给同一次更新中挂载的预览与壁纸。
    requestAnimationFrame(() => {
      if (entry.users || active.get(key) !== entry) return
      active.delete(key)
      void entry.url.then(url => URL.revokeObjectURL(url), () => {})
    })
  } }
}
