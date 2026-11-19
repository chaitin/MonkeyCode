/**
 * [INPUT]: 依赖本机 ACP、完整文件引用、远程文件协调器和宿主图片读取。
 * [OUTPUT]: 提供图片来源与有容量上限的预览缓存。附件共享结果，文档可按本次读取单独缓存。
 * [POS]: 图片预览的数据入口；统一来源键并限制内存缓存容量。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { deviceFileKey, type DeviceFileRef, type SessionFilePreview } from '@monkeyai/protocol'
import { connect } from '@/services/acp'
import { clientFiles } from '@/services/acp/files'
import { host } from '@/services/host'

// 已发送和排队的附件来自执行设备；本机走 workspace/read，远程通过签名链接读取字节。
// 发送前的附件在工作区外，由宿主读取；回复里的远程图片由宿主在用户点击后抓取。结果按来源缓存在内存里，不进 sessions store，容量有上限。

export type ImageSource =
  | { kind: 'workspace'; sessionId: string; path: string; fileRef?: DeviceFileRef }
  | { kind: 'host'; uri: string }
  | { kind: 'remote'; url: string }

export type ImagePreview = { kind: 'image'; url: string } | { kind: 'unavailable'; reason: string }

const MAX_ENTRIES = 48
type CachedPreview = { pending: Promise<ImagePreview>; preview?: ImagePreview }
export type ImagePreviewCache = Map<string, CachedPreview>
const sharedCache: ImagePreviewCache = new Map()

export const imageSourceKey = (source: ImageSource): string => {
  const key = source.kind === 'workspace' ? JSON.stringify(['workspace', source.sessionId, source.path, source.fileRef ? deviceFileKey(source.fileRef) : null]) : source.kind === 'host' ? `host:${source.uri}` : `remote:${source.url}`
  return clientFiles.scopeKey() ? JSON.stringify([clientFiles.scopeKey(), key]) : key
}

async function fetchPreview(source: ImageSource): Promise<ImagePreview> {
  if (source.kind === 'host' || source.kind === 'remote') {
    const result = source.kind === 'host' ? await host.previewAttachment(source.uri) : await host.fetchRemoteImage(source.url)
    return result.kind === 'image' ? { kind: 'image', url: result.dataUrl } : { kind: 'unavailable', reason: result.reason }
  }
  const agent = await connect()
  const result = await clientFiles.preview(agent, { sessionId: source.sessionId, path: source.path, fileRef: source.fileRef }) as SessionFilePreview | undefined
  if (result?.kind === 'image' && result.imageUrl) return { kind: 'image', url: result.imageUrl }
  return { kind: 'unavailable', reason: result?.kind === 'unavailable' && result.reason ? result.reason : 'unsupported' }
}

/** 只读已完成的结果，不触发读取；来源与设备隔离规则和异步缓存相同。 */
export function cachedImagePreview(source: ImageSource, cache = sharedCache): ImagePreview | undefined {
  return cache.get(imageSourceKey(source))?.preview
}

/** 同一来源复用请求和结果；调用抛错不缓存，达到上限时淘汰最久未用的项。 */
export function loadImagePreview(source: ImageSource, refresh = false, cache = sharedCache): Promise<ImagePreview> {
  const key = imageSourceKey(source)
  if (refresh && cache.get(key)?.preview) cache.delete(key)
  const cached = cache.get(key)
  if (cached) {
    cache.delete(key)
    cache.set(key, cached)
    return cached.pending
  }
  const entry: CachedPreview = {
    pending: fetchPreview(source).then(preview => {
      entry.preview = preview
      return preview
    }).catch((error: unknown) => {
      if (cache.get(key) === entry) cache.delete(key)
      throw error
    }),
  }
  cache.set(key, entry)
  while (cache.size > MAX_ENTRIES) {
    const oldest = cache.keys().next().value
    if (oldest === undefined) break
    cache.delete(oldest)
  }
  return entry.pending
}

/** 账号切换或测试之间清空 */
export function resetImagePreviews(): void {
  sharedCache.clear()
}
