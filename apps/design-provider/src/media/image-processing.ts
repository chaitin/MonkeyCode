/**
 * [INPUT]: 依赖宿主的一次加载结论与操作内 sharp 导入；独立 Node 调用直接验证本地依赖。
 * [OUTPUT]: 提供图片加载、状态快照及订阅；合并首次检测并缓存本进程加载失败。
 * [POS]: 设计进程唯一 sharp 加载入口；不接收桌面 worker 的运行健康状态。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { randomUUID } from 'node:crypto'
import { imageUnavailable, imageCapabilityFailure, type SharpPreflight, type ImageProcessingStatus, type ImageUnavailableReason } from '@monkeyai/protocol'

type Sharp = typeof import('sharp').default

export function createImageProcessing(options: { load?: () => Promise<Sharp>; preflight?: Promise<SharpPreflight>; log?: (line: string) => void } = {}) {
  let preflight = options.preflight ?? Promise.resolve<SharpPreflight>({ state: 'passed' })
  let log = options.log
  let status: ImageProcessingStatus = { executor: 'design_image', instanceId: randomUUID(), revision: 0, state: 'unknown' }
  let loaded: Promise<Sharp> | undefined
  const listeners = new Set<(status: ImageProcessingStatus) => void>()
  const snapshot = (): ImageProcessingStatus => ({ ...status })
  const publish = (state: 'checking' | 'available' | 'unavailable', reason?: ImageUnavailableReason) => {
    const identity = { executor: 'design_image' as const, instanceId: status.instanceId, revision: status.revision + 1 }
    status = state === 'unavailable' ? { ...identity, state, reason: reason! } : { ...identity, state }
    for (const listener of listeners) { try { listener(snapshot()) } catch { log?.('image status listener failed') } }
  }
  const requireSharp = async (): Promise<Sharp> => {
    if (status.state === 'unavailable') throw imageUnavailable('design_image', status.reason)
    if (!loaded) {
      publish('checking')
      loaded = (async () => {
        try {
          const baseline = await preflight
          if (baseline.state === 'failed') throw imageUnavailable('design_image', baseline.reason)
          const sharp = await (options.load ?? (() => import('sharp').then(module => module.default)))()
          const png = await sharp({ create: { width: 2, height: 2, channels: 4, background: '#123456' } }).png().toBuffer()
          const decoded = await sharp(png).raw().toBuffer({ resolveWithObject: true })
          if (decoded.info.width !== 2 || decoded.info.height !== 2) throw new Error('image_probe_invalid')
          publish('available')
          return sharp
        } catch (error) {
          const reason = imageCapabilityFailure(error)?.reason ?? 'load_failed'
          publish('unavailable', reason)
          log?.(`image processing unavailable reason=${reason}: ${String(error instanceof Error ? error.message : error).slice(0, 4000)}`)
          throw imageUnavailable('design_image', reason, error)
        }
      })()
    }
    // 每个调用拿到独立的错误，任务上下文不得写入共享失败缓存。
    try { return await loaded } catch (error) { throw imageUnavailable('design_image', imageCapabilityFailure(error)?.reason ?? 'load_failed', error) }
  }
  return {
    snapshot,
    require: requireSharp,
    async check(): Promise<ImageProcessingStatus> { await requireSharp().catch(() => {}); return snapshot() },
    configure(baseline: Promise<SharpPreflight>, logger?: (line: string) => void) {
      if (loaded) throw new Error('image_processing_already_initialized')
      preflight = baseline
      log = logger ?? log
    },
    subscribe(listener: (status: ImageProcessingStatus) => void): () => void { listeners.add(listener); return () => { listeners.delete(listener) } },
  }
}

export const imageProcessing = createImageProcessing()
