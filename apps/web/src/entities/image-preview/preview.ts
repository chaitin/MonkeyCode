import type { SessionFilePreview } from '@monkeyai/protocol'
import { connect } from '@/services/acp'
import { host } from '@/services/host'

// 图片的预览数据：已发送和排队的附件在会话工作区里，经运行时的 workspace/read 读成 data URL；
// 发送前的附件在工作区外，由宿主读取；回复里的远程图片由宿主在用户点击后抓取。结果按来源缓存在内存里，不进 sessions store，容量有上限。

export type ImageSource =
  | { kind: 'workspace'; sessionId: string; path: string }
  | { kind: 'host'; uri: string }
  | { kind: 'remote'; url: string }

export type ImagePreview = { kind: 'image'; url: string } | { kind: 'unavailable'; reason: string }

const MAX_ENTRIES = 48
const cache = new Map<string, Promise<ImagePreview>>()

export const imageSourceKey = (source: ImageSource): string =>
  source.kind === 'workspace' ? `workspace:${source.sessionId}:${source.path}` : source.kind === 'host' ? `host:${source.uri}` : `remote:${source.url}`

async function fetchPreview(source: ImageSource): Promise<ImagePreview> {
  if (source.kind === 'host' || source.kind === 'remote') {
    const result = source.kind === 'host' ? await host.previewAttachment(source.uri) : await host.fetchRemoteImage(source.url)
    return result.kind === 'image' ? { kind: 'image', url: result.dataUrl } : { kind: 'unavailable', reason: result.reason }
  }
  const agent = await connect()
  const result = (await agent.request<SessionFilePreview>('_monkeyai/workspace/read', { sessionId: source.sessionId, path: source.path })) as SessionFilePreview | undefined
  if (result?.kind === 'image' && result.imageUrl) return { kind: 'image', url: result.imageUrl }
  return { kind: 'unavailable', reason: result?.kind === 'unavailable' && result.reason ? result.reason : 'unsupported' }
}

/** 同一来源只读一次；失败不缓存，下次再试。最久未用的先淘汰 */
export function loadImagePreview(source: ImageSource): Promise<ImagePreview> {
  const key = imageSourceKey(source)
  const cached = cache.get(key)
  if (cached) {
    cache.delete(key)
    cache.set(key, cached)
    return cached
  }
  const pending = fetchPreview(source).catch((error: unknown) => {
    cache.delete(key)
    throw error
  })
  cache.set(key, pending)
  while (cache.size > MAX_ENTRIES) {
    const oldest = cache.keys().next().value
    if (oldest === undefined) break
    cache.delete(oldest)
  }
  return pending
}

/** 账号切换或测试之间清空 */
export function resetImagePreviews(): void {
  cache.clear()
}
