/**
 * [INPUT]: 依赖打过补丁的 Undici 5、本机 HTTP 服务与 gzip 夹具。
 * [OUTPUT]: 验证最多五层解压，超限时在响应头阶段拒绝。
 * [POS]: Node 16 Fetch 补丁回归；不让失败连接污染后续请求。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { gzipSync } from 'node:zlib'
import { Agent, fetch } from 'undici'

test('Fetch 接受有限 gzip 链，超限在读取响应体前拒绝', async t => {
  const agent = new Agent()
  const server = createServer((req, res) => {
    const layers = Number(req.url.slice(1))
    res.writeHead(200, { 'content-encoding': Array(layers).fill('gzip').join(', ') })
    if (layers > 5) { res.flushHeaders(); return }
    let bytes = Buffer.from('OK')
    for (let i = 0; i < layers; i++) bytes = gzipSync(bytes)
    res.end(bytes)
  })
  t.after(async () => { await agent.destroy(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve)) })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const base = `http://127.0.0.1:${server.address().port}`
  for (const layers of [1, 5]) assert.equal(await (await fetch(`${base}/${layers}`, { dispatcher: agent })).text(), 'OK')
  for (const layers of [6, 7]) await assert.rejects(fetch(`${base}/${layers}`, { dispatcher: agent, signal: AbortSignal.timeout(2000) }), error => {
    assert.match(error.cause?.message, /too many content-encodings/)
    return true
  })
  assert.equal(await (await fetch(`${base}/1`, { dispatcher: agent })).text(), 'OK')
})
