/**
 * [INPUT]: 依赖 node:test、assert 与 BrowserDownloads，注入 Chrome API 替身。
 * [OUTPUT]: 验证下载权限、grant 归属、撤权取消和重启回收。
 * [POS]: 下载执行器的单元测试；验证只查询和取消本扩展记录的下载。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { BrowserDownloads } from '../src/downloads.ts'

function fixture() {
  const items = new Map<number, chrome.downloads.DownloadItem>(), searched: number[] = [], cancelled: number[] = []
  const storage: Record<string, unknown> = {}
  let permitted = true, sequence = 0, waiting: Promise<void> | undefined, entered: (() => void) | undefined
  const api = {
    permissions: { contains: async () => permitted },
    storage: { session: { get: async () => structuredClone(storage), set: async (value: Record<string, unknown>) => { Object.assign(storage, structuredClone(value)) } } },
    downloads: {
      onChanged: { addListener: () => {} },
      download: async ({ url, filename }: { url: string; filename?: string }) => {
        const id = ++sequence
        items.set(id, { id, url, finalUrl: url, filename: '/downloads/' + (filename ?? 'report.csv'), state: 'in_progress', bytesReceived: 5, totalBytes: 100, danger: 'safe', exists: true } as chrome.downloads.DownloadItem)
        entered?.(); await waiting
        return id
      },
      search: async (query: { id: number }) => {
        assert.deepEqual(Object.keys(query), ['id'], 'never enumerate unrelated browser downloads')
        searched.push(query.id)
        return items.has(query.id) ? [{ ...items.get(query.id)! }] : []
      },
      cancel: async (id: number) => { cancelled.push(id); const item = items.get(id); if (item) item.state = 'interrupted' },
    },
  } as unknown as NonNullable<ConstructorParameters<typeof BrowserDownloads>[1]>
  const downloads = new BrowserDownloads(() => {}, api)
  const start = (grantId = 'grant', signal?: AbortSignal) => downloads.start(grantId, 'https://example.com/report', 'report.csv', signal)
  return { api, downloads, items, searched, cancelled, storage, start, setPermission: (value: boolean) => { permitted = value }, deferStart: () => {
    let release!: () => void
    waiting = new Promise<void>(resolve => { release = resolve })
    const started = new Promise<void>(resolve => { entered = resolve })
    return { started, release }
  } }
}

test('downloads require the optional permission and an active, uncancelled grant', async () => {
  const f = fixture()
  f.setPermission(false)
  await assert.rejects(f.start(), /download_permission_required/)
  f.setPermission(true)
  const abort = new AbortController(); abort.abort()
  await assert.rejects(f.start('grant', abort.signal), /cancelled/)
  await f.downloads.revoke('grant')
  await assert.rejects(f.start(), /cancelled/)
  assert.equal(f.items.size, 0)
})

test('download queries and cancellation stay within the owning grant', async () => {
  const f = fixture(), first = await f.start(), second = await f.start('second')
  assert.deepEqual((await f.downloads.list('grant')).map(item => item.id), [first.id])
  await assert.rejects(f.downloads.cancel('second', first.id), /download_not_owned/)
  await f.downloads.cancel('second', second.id)
  assert.deepEqual(f.cancelled, [2])
  assert.equal((await f.downloads.list('grant'))[0].state, 'in_progress')
})

test('only completed safe downloads expose a local path, and redirected downloads are stopped', async () => {
  const f = fixture()
  await f.start()
  const item = f.items.get(1)!
  assert.equal((await f.downloads.list('grant'))[0].path, undefined)
  item.state = 'complete'; item.danger = 'file'
  assert.equal((await f.downloads.list('grant'))[0].path, undefined)
  item.danger = 'safe'
  assert.equal((await f.downloads.list('grant'))[0].path, item.filename)
  item.state = 'in_progress'; item.finalUrl = 'file:///etc/passwd'
  const blocked = (await f.downloads.list('grant'))[0]
  assert.equal(blocked.error, 'download_origin_not_granted')
  assert.equal(blocked.path, undefined)
  assert.deepEqual(f.cancelled, [1])
})

test('revocation cancels pending downloads and keeps completed files', async () => {
  const f = fixture()
  await f.start(); await f.start()
  f.items.get(1)!.state = 'complete'
  await f.downloads.revoke('grant')
  assert.deepEqual(f.cancelled, [2])
  assert.equal(f.items.get(1)!.exists, true)
  await assert.rejects(f.downloads.list('grant'), /tab_not_granted/)
  assert.deepEqual(f.storage.browserDownloads, [])
})

test('a download whose ID arrives after revocation is also cancelled', async () => {
  const f = fixture(), delayed = f.deferStart()
  const pending = f.start(), failure = assert.rejects(pending, /cancelled/)
  await delayed.started
  await f.downloads.revoke('grant')
  delayed.release(); await failure
  assert.deepEqual(f.cancelled, [1])
  assert.deepEqual(f.storage.browserDownloads, [])
})

test('worker restart cancels only its journaled unfinished downloads and never restores page authority', async () => {
  const f = fixture()
  await f.start(); await f.start()
  f.items.get(1)!.state = 'complete'
  f.items.set(999, { id: 999, state: 'in_progress' } as chrome.downloads.DownloadItem)
  const restored = new BrowserDownloads(() => {}, f.api)
  assert.deepEqual(await restored.list('grant'), [])
  assert.deepEqual(f.cancelled, [2])
  assert.equal(f.items.get(999)!.state, 'in_progress')
  assert.ok(!f.searched.includes(999))
  assert.deepEqual(f.storage.browserDownloads, [])
})

test('revocation cleanup is retried when the optional download permission returns', async () => {
  const f = fixture()
  await f.start()
  f.setPermission(false)
  await f.downloads.revoke('grant')
  assert.deepEqual(f.cancelled, [])
  f.setPermission(true)
  await f.downloads.list('another-grant')
  assert.deepEqual(f.cancelled, [1])
  assert.deepEqual(f.storage.browserDownloads, [])
})
