/**
 * [INPUT]: 依赖真实图片状态订阅器、可控通知和查询响应。
 * [OUTPUT]: 验证连接代次、实例/revision 排序和旧服务回退。
 * [POS]: 设计图片状态投影的竞态回归，不启动宿主或提交模型。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { createSourceLoader } from './helpers/load-source.ts'
import type { DesignFeatures, ImageProcessingStatus } from '@monkeyai/protocol'
import type { DesignListeners } from '../src/services/design/index.ts'
import type { ImageFeaturesView } from '../src/services/design/image-features.ts'

const tick = () => new Promise<void>(resolve => setImmediate(resolve))
const status = (instanceId: string, revision: number, state: 'checking' | 'available' = 'available'): ImageProcessingStatus => ({ executor: 'design_image', instanceId, revision, state })
function fixture() {
  const loader = createSourceLoader({ './index': {} })
  const { watchImageFeatures } = loader.load(loader.source('services/design/image-features.ts')) as typeof import('../src/services/design/image-features.ts')
  const pending: Array<{ resolve(value: { features?: DesignFeatures }): void; reject(error: unknown): void }> = []
  let listeners: DesignListeners = {}
  const views: ImageFeaturesView[] = []
  const close = watchImageFeatures(view => views.push(view), {
    read: () => new Promise((resolve, reject) => pending.push({ resolve, reject })),
    listen: value => { listeners = value; return () => {} },
  })
  return { pending, views, listeners, close, current: () => views.at(-1) }
}

test('new notifications beat late queries; revisions and retired instances never move backwards', async () => {
  const f = fixture()
  f.listeners.featuresChanged?.({ imageProcessing: status('new', 3) })
  f.pending[0].resolve({ features: { imageProcessing: status('old', 9) } })
  await tick()
  assert.equal(f.current()?.status?.instanceId, 'new')
  f.listeners.featuresChanged?.({ imageProcessing: status('new', 2, 'checking') })
  assert.equal(f.current()?.status?.revision, 3)
  f.listeners.featuresChanged?.({ imageProcessing: status('newer', 1) })
  f.listeners.featuresChanged?.({ imageProcessing: status('new', 4) })
  assert.equal(f.current()?.status?.instanceId, 'newer')
  f.close()
})

test('reconnection clears state and rejects responses from the previous connection', async () => {
  const f = fixture()
  f.listeners.featuresChanged?.({ imageProcessing: status('old', 1) })
  f.listeners.resync?.()
  assert.deepEqual(f.current(), { checking: true })
  f.pending[0].resolve({ features: { imageProcessing: status('old', 5) } })
  await tick(); assert.deepEqual(f.current(), { checking: true })
  f.pending[1].resolve({ features: { imageProcessing: status('new', 0) } })
  await tick(); assert.equal(f.current()?.status?.instanceId, 'new')
  f.close()
  const count = f.views.length
  f.listeners.featuresChanged?.({ imageProcessing: status('late', 2) })
  assert.equal(f.views.length, count)
})

test('old services remain unknown and desktop executor state cannot disable design images', async () => {
  const f = fixture()
  f.listeners.featuresChanged?.({ imageProcessing: { ...status('desktop', 3), executor: 'desktop_image' } })
  f.pending[0].reject(new Error('unknown tool'))
  await tick()
  assert.deepEqual(f.current(), { status: undefined, checking: false })
  f.close()
})
