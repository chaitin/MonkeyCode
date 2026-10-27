/**
 * [INPUT]: 真实本机 MCP 传输、请求独立取消信号和可控的渲染替身。
 * [OUTPUT]: 验证排队移除、总超时、断连和服务关闭后的并发槽位回收。
 * [POS]: 截图服务异常恢复回归；不启动 Electron。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { AsyncLocalStorage } from 'node:async_hooks'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { renderCapability } from '../src/main/capabilities/render.ts'

for (const mode of ['queue-timeout', 'request-timeout', 'disconnect', 'shutdown']) {
  test('render service recovers after ' + mode, { timeout: 5_000 }, async t => {
    const timeout = globalThis.setTimeout
    t.mock.method(globalThis, 'setTimeout', (run, delay, ...args) => timeout(run,
      mode === 'queue-timeout' && delay === 20_000 ? 30 : mode === 'request-timeout' && delay === 50_000 ? 30 : delay, ...args))
    const queued = Promise.withResolvers(), removed = Promise.withResolvers(), released = Promise.withResolvers()
    const logs = [], renders = [], aborted = [], finish = [], backends = []
    const ids = [1, 2, 3, 4].map(n => '00000000-0000-4000-8000-00000000000' + n)
    const service = renderCapability({
      version: 'test', accountId: () => 'account',
      log: line => {
        const event = JSON.parse(line.slice('[preview-trace] '.length)); logs.push(event)
        if (event.stage === 'queue-wait' && event.status === 'start') queued.resolve()
        if (event.stage === 'queue-wait' && event.status === 'error') removed.resolve()
        if (event.stage === 'slot' && event.status === 'released' && event.request_id === ids[0]) released.resolve()
      },
      render: async (_owner, _scope, _path, _html, _width, _height, id, signal, backend) => {
        renders.push(id); backends.push(backend)
        if (renders.length > 2) return 'data:image/png;base64,AA=='
        return new Promise((resolve, reject) => {
          const cancel = () => { aborted.push(id); reject(signal.reason) }
          signal.addEventListener('abort', cancel, { once: true })
          finish.push(() => { signal.removeEventListener('abort', cancel); resolve('data:image/png;base64,AA==') })
        })
      },
    })
    await service.start()
    t.after(() => service.close())
    const server = service.manifest().provides.mcp[0]
    const signals = new AsyncLocalStorage()
    const client = new Client({ name: 'timeout-test', version: '1' })
    await client.connect(new StreamableHTTPClientTransport(new URL(server.url), {
      requestInit: { headers: server.headers },
      fetch: (url, init) => {
        const signal = signals.getStore()
        return fetch(url, signal ? { ...init, signal: init?.signal ? AbortSignal.any([signal, init.signal]) : signal } : init)
      },
    }))
    t.after(() => client.close())
    const controllers = ids.map(() => new AbortController())
    const call = n => signals.run(controllers[n].signal, () => client.callTool({ name: 'render_html', arguments: {
      ...(n === 3 ? { backend: 'browser' } : {}), request_id: ids[n], session_id: 'session', path: 'page.html', html: '<p>preview</p>', width: 320, height: 240,
    } }, undefined, { signal: controllers[n].signal }))
    const calls = [call(0), call(1)]
    if (mode !== 'request-timeout') calls.push(call(2))
    const settled = Promise.allSettled(calls)
    if (mode === 'request-timeout') {
      assert.ok((await settled).every(result => result.status === 'rejected' && /canvas_preview_timeout/.test(String(result.reason))))
      assert.equal(aborted.length, 2)
      await call(3)
    } else {
      await queued.promise
      if (mode === 'queue-timeout') {
        await assert.rejects(calls[2], /canvas_preview_queue_timeout/)
        finish.forEach(done => done())
        await settled
        assert.ok(!renders.includes(ids[2]), 'expired queue item must never render')
        await call(3)
      } else if (mode === 'disconnect') {
        controllers[2].abort()
        await removed.promise
        controllers[0].abort()
        await released.promise
        finish[1]()
        await settled
        assert.ok(!renders.includes(ids[2]), 'cancelled queue item must never render')
        assert.ok(aborted.includes(ids[0]))
        await call(3)
      } else {
        await service.close()
        assert.ok((await settled).every(result => result.status === 'rejected'))
        assert.equal(aborted.length, 2)
        assert.ok(!renders.includes(ids[2]))
      }
    }
    if (mode !== 'shutdown') assert.equal(backends.at(-1), 'browser', '恢复请求的通道选择透传到宿主')
    assert.ok(logs.filter(event => event.stage === 'slot').every(event => event.active <= 2))
    assert.ok(logs.some(event => event.stage === 'slot' && event.status === 'released' && event.active === 0))
  })
}
