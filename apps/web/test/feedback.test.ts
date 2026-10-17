/**
 * [INPUT]: 依赖反馈草稿、截图校验、幂等键与账号服务替身。
 * [OUTPUT]: 验证反馈输入、重试身份和控制端账号请求路由。
 * [POS]: 反馈功能的状态及业务接缝回归。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { FEEDBACK_IDEMPOTENCY_KEY } from '@monkeyai/protocol'
import { createSourceLoader } from './helpers/load-source.ts'
import { acceptImages, attemptKey, imageFiles } from '../src/features/feedback/images.ts'
import type { FeedbackDraft } from '../src/features/feedback/dialog-store.ts'

// store 带相对导入，经源码加载器解析；images.ts 只依赖协议包，直接导入
const storeLoader = createSourceLoader({})
const { useFeedbackDialog, isDraftEmpty } = storeLoader.load(storeLoader.source('features/feedback/dialog-store.ts')) as {
  useFeedbackDialog: { getState(): { open: boolean; requested: number; draft: FeedbackDraft; show(category?: string): void; reveal(): void; close(): void; update(patch: Partial<FeedbackDraft>): void; addImages(images: FeedbackDraft['images']): void; removeImage(index: number): void; reset(): void } }
  isDraftEmpty: (draft: FeedbackDraft) => boolean
}

const MiB = 1024 * 1024
const image = (name: string, size: number, type = 'image/png') => ({ name, size, type })

test('screenshots are screened by type, size, count and total before they reach the runtime', () => {
  assert.deepEqual(acceptImages([], [image('a.png', 10), image('b.jpg', 20, 'image/jpeg'), image('c.webp', 30, 'image/webp')]), { accepted: [image('a.png', 10), image('b.jpg', 20, 'image/jpeg'), image('c.webp', 30, 'image/webp')], issue: null })
  // 第一张不合规的停下，前面已收下的保留
  assert.deepEqual(acceptImages([], [image('a.png', 10), image('b.gif', 20, 'image/gif'), image('c.png', 30)]), { accepted: [image('a.png', 10)], issue: 'unsupported_type' })
  assert.deepEqual(acceptImages([], [image('big.png', 5 * MiB + 1)]), { accepted: [], issue: 'too_large' })
  assert.deepEqual(acceptImages([], [image('empty.png', 0)]), { accepted: [], issue: 'too_large' })
  assert.deepEqual(acceptImages([], [image('a.png', 5 * MiB)]).issue, null)
  assert.deepEqual(acceptImages([image('a.png', 1), image('b.png', 1), image('c.png', 1)], [image('d.png', 1)]), { accepted: [], issue: 'too_many' })
  assert.deepEqual(acceptImages([image('a.png', 5 * MiB), image('b.png', 5 * MiB)], [image('c.png', 5 * MiB), image('d.png', 1)]), { accepted: [image('c.png', 5 * MiB)], issue: 'too_many' })
  assert.deepEqual(acceptImages([image('a.png', 5 * MiB), image('b.png', 5 * MiB)], [image('c.png', 5 * MiB + 1)]), { accepted: [], issue: 'too_large' })
  assert.deepEqual(acceptImages([image('a.png', 5 * MiB), image('b.png', 5 * MiB - 1)], [image('c.png', 5 * MiB)]).issue, null)
  assert.deepEqual(acceptImages([image('a.png', 5 * MiB), image('b.png', 5 * MiB)], [image('c.png', 5 * MiB - 1), image('d.png', 2)]), { accepted: [image('c.png', 5 * MiB - 1)], issue: 'too_many' })
  const nearlyFull = [image('a.png', 5 * MiB), image('b.png', 5 * MiB)]
  assert.deepEqual(acceptImages(nearlyFull, [image('c.png', 5 * MiB)]).issue, null)
  assert.deepEqual(acceptImages([image('a.png', 6 * MiB - 1), image('b.png', 5 * MiB)], [image('c.png', 4 * MiB + 2)]), { accepted: [], issue: 'total_too_large' })
})

test('only images are taken from pasted or dropped files, and every attempt key is a valid idempotency key', () => {
  const files = [{ name: 'shot.png', type: 'image/png' }, { name: 'notes.txt', type: 'text/plain' }, { name: 'photo.jpg', type: 'image/jpeg' }] as unknown as File[]
  assert.deepEqual(imageFiles(files).map(file => file.name), ['shot.png', 'photo.jpg'])
  assert.deepEqual(imageFiles(null), [])
  const keys = new Set(Array.from({ length: 20 }, attemptKey))
  assert.equal(keys.size, 20)
  for (const key of keys) assert.match(key, FEEDBACK_IDEMPOTENCY_KEY)
})

test('entry points only request opening; the dialog reveals itself after capturing, and a preset category sticks', () => {
  const store = useFeedbackDialog
  assert.deepEqual([store.getState().open, store.getState().requested, store.getState().draft.category], [false, 0, 'bug'])
  store.getState().show('feature')
  assert.deepEqual([store.getState().open, store.getState().requested, store.getState().draft.category], [false, 1, 'feature'])
  store.getState().reveal()
  assert.equal(store.getState().open, true)
  store.getState().close()
  store.getState().show()
  assert.deepEqual([store.getState().open, store.getState().requested, store.getState().draft.category], [false, 2, 'feature'])
  store.getState().close()
})

test('the draft outlives closing: edits rotate the idempotency key, duplicates and overflow are dropped, reset keeps the category', () => {
  const store = useFeedbackDialog
  const shot = (name: string, dataUrl = `data:image/png;base64,${name}`) => ({ name, type: 'image/png', size: 4, dataUrl })
  const first = store.getState().draft.attempt
  store.getState().update({ content: '画布卡住', rating: 2 })
  const second = store.getState().draft.attempt
  assert.notEqual(second, first, 'a changed draft is a new submission for the server')
  store.getState().close()
  store.getState().show()
  assert.deepEqual([store.getState().draft.content, store.getState().draft.rating, store.getState().draft.attempt], ['画布卡住', 2, second])
  store.getState().addImages([shot('a.png'), shot('a-copy.png', 'data:image/png;base64,a.png')])
  assert.deepEqual(store.getState().draft.images.map(image => image.name), ['a.png'], 'the same bytes are not attached twice')
  store.getState().addImages([shot('a.png')])
  assert.equal(store.getState().draft.images.length, 1)
  store.getState().addImages([shot('b.png'), shot('c.png'), shot('d.png')])
  assert.deepEqual(store.getState().draft.images.map(image => image.name), ['a.png', 'b.png', 'c.png'], 'the limit still applies')
  store.getState().removeImage(1)
  assert.deepEqual(store.getState().draft.images.map(image => image.name), ['a.png', 'c.png'])
  assert.notEqual(store.getState().draft.attempt, second)
  store.getState().update({ category: 'other' })
  store.getState().reset()
  assert.deepEqual(store.getState().draft, { ...store.getState().draft, category: 'other', content: '', rating: null, images: [] })
  assert.equal(isDraftEmpty(store.getState().draft), true)
})

test('the feedback service sends the request through the account method table untouched', async () => {
  const calls: [string, unknown][] = []
  const loader = createSourceLoader({
    '@/services/account': { requestAccount: async (method: string, params: unknown) => { calls.push([method, params]); return { data: { id: 'f1', created_at: 'now', attachments: [], created: true }, error: null } } },
  })
  const { submitFeedback } = loader.load(loader.source('services/feedback/index.ts'))
  const input = { category: 'bug', content: 'x', rating: 4, images: ['data:image/png;base64,AAAA'], idempotencyKey: 'k1' }
  const result = await submitFeedback(input)
  assert.deepEqual(calls, [['_monkeyai/feedback/submit', input]])
  assert.equal(result.data?.created, true)
})
