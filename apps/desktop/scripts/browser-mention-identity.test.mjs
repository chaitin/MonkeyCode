import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { BrowserService } from '../src/main/browser/service.ts'
import { BrowserOperationStore } from '../src/main/browser/operations.ts'
import { BROWSER_PROTOCOL_VERSION, BROWSER_TOOL_NAMES } from '@monkeyai/protocol/browser'
import { browserDisplay, insertBrowserMention, mentionRows } from '../../web/src/features/sessions/browser-mentions.ts'

async function fixture(t, counts) {
  const root = mkdtempSync(join(tmpdir(), 'mention-identity-')), store = new BrowserOperationStore(root)
  const catalogs = new Map(), grants = new Map(), scope = { accountId: 'account', sessionId: 'session' }
  const bridge = Object.assign(new EventEmitter(), { welcome() {}, async request(connection, r) {
    const rows = catalogs.get(connection)
    if (r.kind === 'list') {
      if (rows.length <= 128) return { data: rows } // 同时覆盖旧扩展。
      const rest = rows.filter(row => row.tabId > (r.afterTabId ?? -1)).sort((a, b) => a.tabId - b.tabId)
      const data = rest.slice(0, 128)
      return { data, ...(rest.length > data.length && { nextTabId: data.at(-1).tabId }) }
    }
    if (r.kind === 'grant') grants.set(r.grant.id, r.grant.tabId)
    const page = rows.find(t => t.tabId === grants.get(r.grant?.id ?? r.grantId))
    return { page: page && { ...page, documentVersion: 'doc' }, data: page?.url }
  } })
  const service = new BrowserService(bridge, () => store)
  await service.start(); const endpoint = service.activateRuntime(scope.accountId)
  t.after(async () => { await service.close(); rmSync(root, { recursive: true, force: true }) })
  service.register({ sessionId: scope.sessionId, enabled: true, supportsImages: true, mode: 'auto', tools: BROWSER_TOOL_NAMES })
  counts.forEach((n, i) => {
    const connection = 'b' + i
    bridge.emit('event', connection, { kind: 'hello', browser: connection, installationId: connection, version: '1', protocol: BROWSER_PROTOCOL_VERSION, tools: BROWSER_TOOL_NAMES })
    catalogs.set(connection, Array.from({ length: n }, (_, j) => ({ tabId: j + 1, title: '订单详情', url: 'https://orders.test/order/' + (123 + j) + '?token=secret#private', active: false, windowId: 1 })))
  })
  let seq = 0
  return { catalogs, list: async () => (await service.mentionCandidates(scope)).filter(r => r.kind === 'tab'), read: async reference => {
    const response = await fetch(endpoint.endpoint, {method:'POST',headers:{Authorization:'Bearer '+endpoint.bearer, 'Content-Type':'application/json', Accept:'application/json, text/event-stream'},body:JSON.stringify({jsonrpc:'2.0',id:++seq,method:'tools/call',params:{name:'browser_read',arguments:{tabId:reference},_meta:{session_id:scope.sessionId,tool_call_id:'r'+seq}}})});return (await response.json()).result.structuredContent
  } }
}
test('同名订单按路径可检索，选中后的标签不泄露查询串且仍可区分完全相同的网址',async t=>{
  const f=await fixture(t,[3]); f.catalogs.get('b0')[2].url=f.catalogs.get('b0')[0].url
  const rows=await f.list(), results=mentionRows([],rows,'/order/123','内置浏览器'); assert.equal(results.length,2)
  const labels=rows.map(row=>browserDisplay(insertBrowserMention('@',{start:0,end:1},row,'内置浏览器').text));assert.equal(new Set(labels).size,3);assert.ok(labels[0].includes("order/123"));assert.doesNotMatch(JSON.stringify(rows),/token=|#private/)
})
test('单一浏览器读取第三批标签页，不把 128 项当作完整列表', async t => {
  const f = await fixture(t, [301])
  const rows = await f.list()
  assert.equal(rows.length, 301)
  assert.equal((await f.read(rows[300].reference)).data, f.catalogs.get('b0')[300].url)
})
test('300 个在线标签页：多次枚举、列表换序与读取不淘汰首尾引用，关闭后不能复用旧引用',async t=>{
  const f=await fixture(t,[100,100,100]), original=await f.list(); assert.equal(original.length,300)
  const refreshed=await f.list();assert.equal(refreshed[0].reference,original[0].reference)
  for (const tabs of f.catalogs.values()) tabs.reverse()
  assert.equal((await f.read(original[0].reference)).data, f.catalogs.get('b0').at(-1).url)
  assert.equal((await f.read(original.at(-1).reference)).data,f.catalogs.get('b2')[0].url)
  const closed=f.catalogs.get('b1').pop(); await f.list(); f.catalogs.get('b1').push(closed)
  assert.equal((await f.read(original[100].reference)).error.code,'browser_mention_unavailable')
})
