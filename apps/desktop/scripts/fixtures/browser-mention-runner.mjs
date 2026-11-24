import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { _electron } from 'playwright-core'
import { electronBinary, electronEnvironment } from '../electron-environment.mjs'

export async function startMentionPeer(build, directory, url) {
  const entry = join(directory, 'mention-peer.cjs')
  await build({ entryPoints: [fileURLToPath(new URL('./browser-mention-peer.ts', import.meta.url))], outfile: entry, platform: 'node', format: 'cjs', target: 'node22', bundle: true, external: ['electron'] })
  const app = await _electron.launch({ executablePath: electronBinary(), env: electronEnvironment(), args: [entry, join(directory, 'electron-profile'), url] })
  try {
    const tools = await app.evaluate(async () => (await globalThis.mentionPeer).tools)
    return Object.assign(new EventEmitter(), { connectionId: 'builtin-browser', tools, close: () => app.close(),
      list: scope => app.evaluate(async (_, scope) => (await globalThis.mentionPeer).list(scope), scope),
      request: (scope, request) => app.evaluate(async (_, [scope, request]) => (await globalThis.mentionPeer).request(scope, request), [scope, request]),
    })
  } catch (error) { await app.close(); throw error }
}
export async function verifyLiveMentions({ service, scope, tool, until, bridge, open, url }) {
  await open(url + 'orders/123'); await open(url + 'orders/456')
  const rows = await until(async () => {
    const rows = (await service.mentionCandidates(scope)).filter(t => t.kind === 'tab' && t.title === '订单详情')
    return rows.length === 3 && rows
  }, '三个真实订单标签页进入候选')
  const inner = rows.find(r => r.builtin), first = rows.find(r => !r.builtin && r.detail.endsWith('/123')), second = rows.find(r => !r.builtin && r.detail.endsWith('/456'))
  const read = async (row, error) => (await tool('browser_read', { tabId: row.reference }, undefined, error)).structuredContent
  const text = async row => (await read(row)).data.text.trim()
  assert.deepEqual(await Promise.all([inner, first, second].map(text)), ['订单数量：12', '订单数量：48', '订单数量：71'])
  await bridge.stop()
  await read(first, 'browser_mention_unavailable')
  assert.equal(await text(inner), '订单数量：12')
  console.log('真实内置浏览器：12；Chrome 扩展：订单 123 为 48、订单 456 为 71；外部连接断开后原引用失效，内置页仍为 12。')
}
