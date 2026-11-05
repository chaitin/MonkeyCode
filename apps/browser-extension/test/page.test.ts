/**
 * [INPUT]: 依赖 node:test、assert、page 与浏览器快照契约。
 * [OUTPUT]: 验证元素引用、页面边界、暂停恢复、文档替换与截图重试的回归行为。
 * [POS]: 页面执行器的单元测试；注入 CDP 替身，验证输入前的身份与状态检查。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { BrowserPageController, type Cdp } from '../src/page.ts'
import type { BrowserSnapshot } from '@monkeyai/protocol/browser'

function fixture() {
  const calls: { method: string; params?: Record<string, unknown> }[] = []
  let url = 'https://example.com/', label = 'Submit', advertisedUrl: string | undefined
  const node = () => ({ nodeId: '1', role: { value: 'button' }, name: { value: label }, backendDOMNodeId: 8 })
  const cdp: Cdp = {
    tab: async () => ({ url: advertisedUrl ?? url, title: 'Example' }),
    send: async <T>(_tabId: number, method: string, params?: Record<string, unknown>) => {
      calls.push({ method, params })
      if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'main', url, loaderId: 'loader' } } } as T
      if (method === 'Page.createIsolatedWorld') return { executionContextId: 1 } as T
      if (method.startsWith('Accessibility.get')) return { nodes: [node()] } as T
      if (method === 'DOMSnapshot.captureSnapshot') return { strings: [], documents: [] } as T
      if (method === 'Page.captureScreenshot') return { data: 'image' } as T
      if (method === 'DOM.resolveNode') return { object: { objectId: 'object' } } as T
      if (method === 'Runtime.callFunctionOn') return { result: { value: { x: 10, y: 10, valid: true, editable: false, type: '' } } } as T
      return {} as T
    },
  }
  const grant = { id: 'grant', tabId: 1, revision: 1, expiresAt: Date.now() + 60_000 }
  const controller = new BrowserPageController(cdp, grant)
  const execute = (tool: Parameters<typeof controller.execute>[0], args: Parameters<typeof controller.execute>[1]) => controller.execute(tool, args, 1, Date.now() + 1000, new AbortController().signal)
  return { controller, calls, execute, cdp, grant, navigate: (value: string) => { url = value; controller.navigation(value) }, rename: () => { label = 'Delete all' }, documentChangedBeforeEvent: () => { advertisedUrl = url; url = 'chrome://settings' } }
}

test('an observed element can be clicked and a replaced target is rejected before input', async () => {
  const f = fixture()
  const snapshot = (await f.execute('browser_snapshot', { tabId: 'tab' })).data as BrowserSnapshot
  await f.execute('browser_click', { tabId: 'tab', snapshotId: snapshot.snapshotId, ref: snapshot.nodes[0].ref! })
  assert.equal(f.calls.filter(call => call.params?.type === 'mousePressed').length, 1)
  f.rename()
  await assert.rejects(f.execute('browser_click', { tabId: 'tab', snapshotId: snapshot.snapshotId, ref: snapshot.nodes[0].ref! }), /stale_ref/)
  assert.equal(f.calls.filter(call => call.params?.type === 'mousePressed').length, 1)
})

test('a snapshot taken before a navigation cannot be clicked afterwards', async () => {
  const f = fixture()
  const observed = (await f.execute('browser_snapshot', { tabId: 'tab' })).data as BrowserSnapshot
  f.navigate('https://example.com/new')
  await assert.rejects(f.execute('browser_click', { tabId: 'tab', snapshotId: observed.snapshotId, ref: 'e1' }), /stale_ref/)
  assert.equal(f.calls.filter(call => call.method.startsWith('Input.')).length, 0)
})

test('unknown outcomes allow observation but no input; user pause blocks both', async () => {
  const f = fixture()
  f.controller.pause(true)
  const snapshot = (await f.execute('browser_snapshot', { tabId: 'tab' })).data as BrowserSnapshot
  await assert.rejects(f.execute('browser_click', { tabId: 'tab', snapshotId: snapshot.snapshotId, ref: 'e1' }), /paused/)
  f.controller.pause()
  await assert.rejects(f.execute('browser_snapshot', { tabId: 'tab' }), /paused/)
})

test('the web is the boundary: leaving it stops all access, moving inside it does not', async () => {
  const f = fixture()
  f.navigate('https://other.example/elsewhere')
  assert.ok((await f.execute('browser_snapshot', { tabId: 'tab' })).data, 'another site is an ordinary page')
  f.navigate('chrome://settings')
  await assert.rejects(f.execute('browser_snapshot', { tabId: 'tab' }), /paused/)
})

test('the committed frame, not stale tab metadata, decides whether the page can be read', async () => {
  const f = fixture()
  f.documentChangedBeforeEvent()
  await assert.rejects(f.execute('browser_snapshot', { tabId: 'tab' }), /origin_not_granted/)
  assert.ok(!f.calls.some(call => call.method.startsWith('Accessibility.') || call.method.startsWith('Runtime.')))
})

test('a local takeover during resume stays effective after a delayed page query', async () => {
  const f = fixture()
  f.controller.pause()
  let release!: () => void, entered!: () => void
  const started = new Promise<void>(resolve => { entered = resolve })
  const send = f.cdp.send.bind(f.cdp)
  f.cdp.send = async <T>(tabId: number, method: string, params?: Record<string, unknown>, sessionId?: string) => {
    if (method === 'Page.getFrameTree') { entered(); await new Promise<void>(resolve => { release = resolve }) }
    return send<T>(tabId, method, params, sessionId)
  }
  const pending = f.controller.resume({ ...f.grant, revision: 2 })
  const failure = assert.rejects(pending, /stale_grant/)
  await started
  f.controller.pause()
  release(); await failure
  assert.equal(f.controller.state, 'paused')
})

test('screenshots do not require an element snapshot', async () => {
  const f = fixture()
  assert.deepEqual((await f.execute('browser_screenshot', { tabId: 'tab' })).image, { data: 'image', mimeType: 'image/jpeg' })
})

test('a screenshot retries a changed document without reviving old element references', async () => {
  const f = fixture(), send = f.cdp.send.bind(f.cdp)
  const observed = (await f.execute('browser_snapshot', { tabId: 'tab' })).data as BrowserSnapshot
  let captures = 0
  f.cdp.send = async <T>(tabId: number, method: string, params?: Record<string, unknown>, sessionId?: string) => {
    if (method === 'Page.captureScreenshot') {
      if (++captures === 1) f.controller.frameChanged()
      return { data: 'image-' + captures } as T
    }
    return send<T>(tabId, method, params, sessionId)
  }
  const result = await f.execute('browser_screenshot', { tabId: 'tab' })
  assert.equal(result.image?.data, 'image-2')
  assert.equal(captures, 2)
  await assert.rejects(f.execute('browser_click', { tabId: 'tab', snapshotId: observed.snapshotId, ref: 'e1' }), /stale_ref/)
  assert.equal(f.calls.filter(call => call.method.startsWith('Input.')).length, 0)
})

test('a screenshot detects a committed navigation before its event arrives', async () => {
  const f = fixture(), send = f.cdp.send.bind(f.cdp)
  let captures = 0, loaderId = 'loader'
  f.cdp.send = async <T>(tabId: number, method: string, params?: Record<string, unknown>, sessionId?: string) => {
    if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'main', url: 'https://example.com/', loaderId } } } as T
    if (method === 'Page.captureScreenshot') { captures++; loaderId = 'new-loader'; return { data: 'image-' + captures } as T }
    return send<T>(tabId, method, params, sessionId)
  }
  const result = await f.execute('browser_screenshot', { tabId: 'tab' })
  assert.equal(result.image?.data, 'image-2')
  assert.equal(result.page?.documentVersion, (await f.controller.page()).documentVersion)
  assert.equal(captures, 2)
})

test('a screenshot stops after three captures of a continuously changing page', async () => {
  const f = fixture(), send = f.cdp.send.bind(f.cdp)
  let captures = 0
  f.cdp.send = async <T>(tabId: number, method: string, params?: Record<string, unknown>, sessionId?: string) => {
    if (method === 'Page.captureScreenshot') { captures++; f.controller.frameChanged(); return { data: 'image' } as T }
    return send<T>(tabId, method, params, sessionId)
  }
  await assert.rejects(f.execute('browser_screenshot', { tabId: 'tab' }), /stale_ref/)
  assert.equal(captures, 3)
})

for (const reason of ['paused', 'cancelled', 'grant_expired', 'stale_grant', 'origin_not_granted'] as const) {
  test('screenshot retries never bypass ' + reason, async () => {
    const f = fixture(), send = f.cdp.send.bind(f.cdp), abort = new AbortController()
    let captures = 0
    f.cdp.send = async <T>(tabId: number, method: string, params?: Record<string, unknown>, sessionId?: string) => {
      if (method === 'Page.captureScreenshot') {
        captures++
        f.controller.frameChanged()
        if (reason === 'paused') f.controller.pause()
        if (reason === 'cancelled') abort.abort()
        if (reason === 'grant_expired') f.grant.expiresAt = Date.now() - 1
        if (reason === 'stale_grant') f.grant.revision++
        if (reason === 'origin_not_granted') f.documentChangedBeforeEvent()
        return { data: 'image' } as T
      }
      return send<T>(tabId, method, params, sessionId)
    }
    await assert.rejects(f.controller.execute('browser_screenshot', { tabId: 'tab' }, 1, Date.now() + 1000, abort.signal), new RegExp(reason))
    assert.equal(captures, 1)
  })
}

test('oversized screenshots fail without retrying', async () => {
  const f = fixture(), send = f.cdp.send.bind(f.cdp)
  let captures = 0
  f.cdp.send = async <T>(tabId: number, method: string, params?: Record<string, unknown>, sessionId?: string) => {
    if (method === 'Page.captureScreenshot') { captures++; return { data: 'x'.repeat(3 * 1024 * 1024) } as T }
    return send<T>(tabId, method, params, sessionId)
  }
  await assert.rejects(f.execute('browser_screenshot', { tabId: 'tab' }), /screenshot_too_large/)
  assert.equal(captures, 1)
})

test('waiting for the main document survives a document replacement without reusing an old frame handle', async () => {
  const f = fixture(), send = f.cdp.send.bind(f.cdp)
  let reads = 0
  f.cdp.send = async <T>(tabId: number, method: string, params?: Record<string, unknown>, sessionId?: string) => {
    if (method === 'Runtime.evaluate') {
      if (++reads === 1) f.controller.invalidate()
      return { result: { value: reads === 1 ? 'loading' : 'complete' } } as T
    }
    return send<T>(tabId, method, params, sessionId)
  }
  assert.deepEqual((await f.execute('browser_wait', { tabId: 'tab', condition: 'ready' })).data, { matched: true })
  assert.equal(reads, 2)
})
