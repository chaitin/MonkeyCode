import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createSourceLoader } from './helpers/load-source.ts'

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
