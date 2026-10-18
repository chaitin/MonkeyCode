/**
 * [INPUT]: 依赖图片来源协调器、ACP 与宿主替身。
 * [OUTPUT]: 验证读取来源、缓存淘汰、失败重试和设备文件引用传递。
 * [POS]: 图片数据入口回归；相同路径不能复用另一设备的缓存。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createSourceLoader } from './helpers/load-source.ts'

test('workspace images retain the file reference and isolate equal paths from different devices', async () => {
  const requests: unknown[] = []
  const loader = createSourceLoader({
    '@/services/acp': { connect: async () => ({}) },
    '@/services/host': { host: {} },
    '@/services/acp/files': { clientFiles: { scopeKey: () => 'window', preview: async (_agent: unknown, request: unknown) => { requests.push(request); return { kind: 'image', imageUrl: 'data:image/png;base64,AAA' } } } },
  })
  const { loadImagePreview } = loader.load(loader.source('entities/image-preview/preview.ts'))
  const fileRef = { serverId: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', userId: 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', machineId: 'cccccccc-cccc-cccc-cccc-cccccccccccc', sessionId: 's', path: 'photo.png' }
  const source = { kind: 'workspace', sessionId: 's', path: 'file:///C:/work/photo.png', fileRef }
  await loadImagePreview(source)
  await loadImagePreview({ ...source, fileRef: { ...fileRef } })
  assert.deepEqual(requests, [{ sessionId: 's', path: source.path, fileRef }])
  await loadImagePreview({ ...source, fileRef: { ...fileRef, machineId: 'dddddddd-dddd-dddd-dddd-dddddddddddd' } })
  assert.equal(requests.length, 2)
})

// 图片预览数据：按来源分别走运行时的 workspace/read 或宿主；同一来源只读一次，失败不缓存，容量有上限。
test('image previews are read once per source, come from the runtime or the host by kind, and failures are not cached', async () => {
  const requests: unknown[] = []
  let hostCalls = 0
  let fail = false
  const loader = createSourceLoader({
    '@/services/acp': {
      connect: async () => ({
        request: async (method: string, params: { sessionId: string; path: string }) => {
          requests.push([method, params])
          if (fail) throw new Error('offline')
          return params.path.endsWith('.png') ? { path: params.path, kind: 'image', imageUrl: 'data:image/png;base64,AAA' } : { path: params.path, kind: 'unavailable', reason: 'too_large' }
        },
      }),
    },
    '@/services/host': {
      host: {
        previewAttachment: async (uri: string) => {
          hostCalls++
          return uri.endsWith('.png') ? { kind: 'image', dataUrl: 'data:image/png;base64,BBB' } : { kind: 'unavailable', reason: 'unsupported' }
        },
        fetchRemoteImage: async (url: string) => {
          hostCalls++
          return url.endsWith('.png') ? { kind: 'image', dataUrl: 'data:image/png;base64,CCC' } : { kind: 'unavailable', reason: 'too_large' }
        },
      },
    },
  })
  const { loadImagePreview, resetImagePreviews } = loader.load(loader.source('entities/image-preview/preview.ts'))
  resetImagePreviews()
  const workspace = { kind: 'workspace', sessionId: 's', path: '.monkeyai/uploads/a/1-shot.png' }
  assert.deepEqual(await loadImagePreview(workspace), { kind: 'image', url: 'data:image/png;base64,AAA' })
  assert.deepEqual(await loadImagePreview({ ...workspace }), { kind: 'image', url: 'data:image/png;base64,AAA' })
  assert.equal(requests.length, 1, 'the same source is read once')
  assert.deepEqual(requests[0], ['_monkeyai/workspace/read', { sessionId: 's', path: '.monkeyai/uploads/a/1-shot.png' }])
  assert.deepEqual(await loadImagePreview({ kind: 'workspace', sessionId: 's', path: 'big.jpg' }), { kind: 'unavailable', reason: 'too_large' })
  assert.deepEqual(await loadImagePreview({ kind: 'host', uri: 'file:///tmp/shot.png' }), { kind: 'image', url: 'data:image/png;base64,BBB' })
  assert.deepEqual(await loadImagePreview({ kind: 'host', uri: 'file:///tmp/notes.md' }), { kind: 'unavailable', reason: 'unsupported' })
  assert.equal(hostCalls, 2)
  assert.deepEqual(await loadImagePreview({ kind: 'remote', url: 'https://example.com/r.png' }), { kind: 'image', url: 'data:image/png;base64,CCC' })
  assert.deepEqual(await loadImagePreview({ kind: 'remote', url: 'https://example.com/r.png' }), { kind: 'image', url: 'data:image/png;base64,CCC' })
  assert.deepEqual(await loadImagePreview({ kind: 'remote', url: 'https://example.com/huge.jpg' }), { kind: 'unavailable', reason: 'too_large' })
  assert.equal(hostCalls, 4, 'remote images go through the host and are cached like the rest')
  fail = true
  await assert.rejects(loadImagePreview({ kind: 'workspace', sessionId: 's', path: 'later.png' }), /offline/)
  fail = false
  assert.deepEqual(await loadImagePreview({ kind: 'workspace', sessionId: 's', path: 'later.png' }), { kind: 'image', url: 'data:image/png;base64,AAA' }, 'a failed read is retried next time')
  for (let i = 0; i < 60; i++) await loadImagePreview({ kind: 'workspace', sessionId: 's', path: `f${i}.png` })
  const before = requests.length
  await loadImagePreview(workspace)
  assert.equal(requests.length, before + 1, 'the oldest entries are evicted and read again')
})
