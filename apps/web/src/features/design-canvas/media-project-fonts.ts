/**
 * [INPUT]: 依赖工程字体描述、随版本固定的字体目录、FontFace 与 IndexedDB。
 * [OUTPUT]: 提供字体分组、预加载、自定义字体导入与恢复；字体失败携带可翻译的原因。
 * [POS]: 文字检查器、舞台和导出器共用字体家族名与加载规则。界面切换语言时沿用同一字体。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { MediaProjectTextStyle } from '@monkeyai/protocol'
import { MEDIA_PROJECT_VENDOR } from './media-project-vendor'

// 原版 KO 字体目录；内置字体由同版本 vendor/fonts/fonts.css 提供。
export const MEDIA_PROJECT_FONT_GROUPS = {
  popular: ['Inter', 'Poppins', 'Montserrat', 'Roboto', 'Open Sans', 'Lato', 'Outfit', 'DM Sans'],
  display: ['Bebas Neue', 'Anton', 'Oswald', 'Teko', 'Staatliches', 'Alfa Slab One', 'Archivo Black', 'Black Ops One', 'Titan One', 'Righteous', 'Concert One', 'Fredoka One', 'Bungee'],
  serif: ['Playfair Display', 'Cinzel', 'Lora', 'Merriweather', 'DM Serif Display', 'Abril Fatface', 'Roboto Slab', 'Zilla Slab'],
  modern: ['Lexend', 'Quicksand', 'Nunito', 'Rubik', 'Work Sans', 'Raleway', 'Ubuntu', 'Space Grotesk', 'Comfortaa'],
  handwriting: ['Pacifico', 'Lobster', 'Dancing Script', 'Great Vibes', 'Caveat', 'Sacramento', 'Satisfy', 'Yellowtail', 'Rock Salt', 'Permanent Marker'],
  decorative: ['Bangers', 'Creepster', 'Press Start 2P'],
  monospace: ['Roboto Mono', 'Space Mono'],
  system: ['Arial', 'Helvetica', 'Times New Roman', 'Georgia', 'Verdana'],
}
type FontFailure = 'format' | 'unsupported' | 'nameTooLong' | 'invalid' | 'catalogFailed' | 'loadFailed'

export class MediaProjectFontError extends Error {
  readonly reason: FontFailure

  constructor(reason: FontFailure, cause?: unknown) {
    super('Media project font: ' + reason, { cause })
    this.reason = reason
  }
}

export function mediaProjectFontIssue(error: unknown, fallback: 'loadFailed' | 'uploadFailed' = 'loadFailed') {
  return error instanceof MediaProjectFontError ? error.reason : fallback
}

export const MEDIA_PROJECT_FONT_ACCEPT = '.ttf,.otf,.woff,.woff2'
export const MEDIA_PROJECT_FONTS_CHANGED = 'monkeyai:media-project-fonts-changed'
const builtin = new Set(Object.values(MEDIA_PROJECT_FONT_GROUPS).flat())
const custom: string[] = []
let stylesheet: Promise<void> | undefined
let restoring: Promise<void> | undefined

export const mediaProjectCustomFonts = () => [...custom]
export const mediaProjectFontDescriptor = (style: MediaProjectTextStyle) => `${style.fontStyle === 'italic' ? 'italic ' : ''}${style.fontWeight} ${style.fontSize}px ${style.fontFamily}`
const notify = () => window.dispatchEvent(new window.CustomEvent(MEDIA_PROJECT_FONTS_CHANGED))

export function loadMediaProjectFontCatalog(): Promise<void> {
  if (typeof document === 'undefined' || !document.fonts || typeof FontFace === 'undefined') return Promise.resolve()
  return stylesheet ??= new Promise<void>((resolve, reject) => {
    const link = document.createElement('link')
    link.rel = 'stylesheet'
    link.href = `${MEDIA_PROJECT_VENDOR}/fonts/fonts.css`
    const timer = window.setTimeout(() => failed(), 30_000)
    const clean = () => { clearTimeout(timer); link.onload = null; link.onerror = null }
    const failed = () => { clean(); link.remove(); reject(new MediaProjectFontError('catalogFailed')) }
    link.onload = () => { clean(); resolve() }
    link.onerror = failed
    document.head.appendChild(link)
  }).catch(error => { stylesheet = undefined; throw error })
}

function database(): Promise<IDBDatabase | undefined> {
  return new Promise<IDBDatabase | undefined>(resolve => {
    if (typeof indexedDB === 'undefined') { resolve(undefined); return }
    const request = indexedDB.open('monkeyai-media-project-fonts', 1)
    request.onerror = () => resolve(undefined)
    request.onsuccess = () => resolve(request.result)
    request.onupgradeneeded = () => request.result.createObjectStore('fonts', { keyPath: 'family' })
  }).catch(() => undefined)
}

export function restoreMediaProjectFonts(): Promise<void> {
  if (typeof FontFace === 'undefined' || typeof document === 'undefined') return Promise.resolve()
  return restoring ??= (async () => {
    const db = await database()
    if (!db) return
    try {
      const entries = await new Promise<{ family: string; data: ArrayBuffer }[]>(resolve => {
        const request = db.transaction('fonts', 'readonly').objectStore('fonts').getAll()
        request.onsuccess = () => resolve(request.result)
        request.onerror = () => resolve([])
      })
      for (const { family, data } of entries) if (!custom.includes(family)) {
        try { const face = await new FontFace(family, data).load(); document.fonts.add(face); custom.push(family) } catch { /* 一份损坏字体不阻断其他字体及工程。 */ }
      }
      if (entries.length) notify()
    } finally { db.close() }
  })().catch(() => {})
}

export async function prepareMediaProjectFont(style: MediaProjectTextStyle, text?: string): Promise<void> {
  if (typeof document === 'undefined' || !document.fonts) return
  await restoreMediaProjectFonts()
  if (typeof FontFace !== 'undefined' && builtin.has(style.fontFamily) && !MEDIA_PROJECT_FONT_GROUPS.system.includes(style.fontFamily) && !custom.includes(style.fontFamily)) await loadMediaProjectFontCatalog()
  try { await document.fonts.load(mediaProjectFontDescriptor(style), text) }
  catch (error) { throw new MediaProjectFontError('loadFailed', error) }
}

export async function uploadMediaProjectFont(file: File): Promise<{ fontFamily: string; persisted: boolean }> {
  if (!/\.(ttf|otf|woff2?)$/i.test(file.name)) throw new MediaProjectFontError('format')
  if (typeof FontFace === 'undefined' || !document.fonts) throw new MediaProjectFontError('unsupported')
  await restoreMediaProjectFonts()
  const base = file.name.replace(/\.[^/.]+$/, '').trim() || 'Custom Font'
  let fontFamily = base, suffix = 2
  while (custom.includes(fontFamily) || builtin.has(fontFamily)) fontFamily = `${base} ${suffix++}`
  if (fontFamily.length > 100) throw new MediaProjectFontError('nameTooLong')
  const data = await file.arrayBuffer()
  let face: FontFace
  try { face = await new FontFace(fontFamily, data).load() } catch { throw new MediaProjectFontError('invalid') }
  document.fonts.add(face)
  custom.push(fontFamily)
  notify()
  const db = await database()
  let persisted = false
  if (db) try {
    persisted = await new Promise<boolean>(resolve => {
      const transaction = db.transaction('fonts', 'readwrite')
      transaction.objectStore('fonts').put({ family: fontFamily, data, uploadedAt: Date.now() })
      transaction.oncomplete = () => resolve(true)
      transaction.onerror = transaction.onabort = () => resolve(false)
    })
  } catch { persisted = false } finally { db.close() }
  return { fontFamily, persisted }
}
