/**
 * [INPUT]: 依赖设计功能查询和通知；capabilities 丢弃旧客户端通知，不读取本机 CPU。
 * [OUTPUT]: 订阅当前连接的图片状态，忽略旧连接、旧实例和迟到查询。
 * [POS]: 设计状态的界面投影；订阅先于查询，旧服务缺少接口时保持未知。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { isImageProcessingStatus, type DesignFeatures, type ImageProcessingStatus } from '@monkeyai/protocol'
import { designCall, onDesignNotification, type DesignListeners } from './index'

export interface ImageFeaturesView { status?: ImageProcessingStatus; checking: boolean }

export function watchImageFeatures(publish: (view: ImageFeaturesView) => void, deps: {
  read(): Promise<{ features?: DesignFeatures }>
  listen(listeners: DesignListeners): () => void
} = { read: () => designCall('design_features', {}), listen: onDesignNotification }): () => void {
  let epoch = 0, disposed = false
  let current: ImageProcessingStatus | undefined
  const retired = new Set<string>()
  const accept = (value: unknown, query = false) => {
    if (!isImageProcessingStatus(value) || value.executor !== 'design_image' || retired.has(value.instanceId)) return
    if (current?.instanceId === value.instanceId && current.revision > value.revision) return
    if (current && current.instanceId !== value.instanceId) {
      if (query) return // 查询开始后收到了新实例通知，旧响应不能倒灌。
      retired.add(current.instanceId)
    }
    current = value
    publish({ status: value, checking: value.state === 'checking' })
  }
  const refresh = () => {
    const generation = ++epoch
    current = undefined
    retired.clear()
    publish({ checking: true })
    void deps.read().then(result => {
      if (disposed || generation !== epoch) return
      accept(result.features?.imageProcessing, true)
      publish({ status: current, checking: current?.state === 'checking' })
    }, () => {
      if (!disposed && generation === epoch) publish({ status: current, checking: current?.state === 'checking' })
    })
  }
  const unsubscribe = deps.listen({
    featuresChanged: value => { if (!disposed) accept(value?.imageProcessing) },
    resync: () => { if (!disposed) refresh() },
  })
  refresh()
  return () => { disposed = true; epoch++; unsubscribe() }
}
