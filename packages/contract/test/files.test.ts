import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expectGolden } from '../src/golden.ts'
import { client, http, newSession, scenario, transcript } from '../src/harness.ts'

// /files 签名地址（docs/RUNTIME-ARCHITECTURE.md 第 3 节）：工作区文件的限时地址、发布的 HTML 页面、各种越界与伪造。
// 地址里的签名与到期时间由实现决定，金样只看能不能取到、取到什么、拒绝时的状态码。

test('signed links serve workspace files and published pages, and nothing outside them', { timeout: 60_000 }, async (t) => {
  const { rt, n } = await scenario(t)
  mkdirSync(join(rt.workspace, 'assets'), { recursive: true })
  writeFileSync(join(rt.workspace, 'assets', 'logo.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>')
  writeFileSync(join(rt.workspace, 'notes.txt'), '工作区里的文字')
  writeFileSync(join(rt.root, 'outside.txt'), 'outside')
  const wire = await client(rt)
  const sessionId = await newSession(wire, rt)
  const from = wire.frames.length
  const link = async (path: string, ttl?: number) => (await wire.call('_monkeyai/workspace/link', { sessionId, path, ...(ttl ? { ttl } : {}) }))
  const svg = await link('assets/logo.svg')
  const text = await link('notes.txt')
  await link('../outside.txt')
  await link('missing.txt')
  await link('notes.txt', 60 * 60_000 * 48)
  const page = await wire.call('_monkeyai/workspace/publish', { sessionId, path: 'preview/index.html', content: '<!doctype html><img src="../assets/logo.svg">' })
  await wire.call('_monkeyai/workspace/link', { sessionId: '00000000-0000-4000-8000-000000000000', path: 'notes.txt' })

  const urlOf = (outcome: unknown) => (outcome as { result: { url: string } }).result.url
  const fetched: Record<string, unknown> = {}
  const show = async (name: string, url: string, method = 'GET') => {
    const response = await http(url, { method })
    fetched[name] = {
      status: response.status,
      ...(response.status === 200 ? { type: response.headers['content-type'], body: method === 'HEAD' ? '' : response.body } : {}),
      ...(response.headers['content-security-policy'] ? { csp: response.headers['content-security-policy'] } : {}),
    }
  }
  await show('svg', urlOf(svg))
  // 签名地址也支持普通文本预览，保留内容和 UTF-8 类型。
  await show('text file', urlOf(text))
  await show('svg by HEAD', urlOf(svg), 'HEAD')
  await show('svg by POST', urlOf(svg), 'POST')
  await show('page', urlOf(page))
  const pageUrl = new URL(urlOf(page))
  await show('asset next to the page', new URL('../assets/logo.svg', pageUrl).href)
  const tampered = new URL(urlOf(text))
  const grant = tampered.pathname.split('/')[2]!
  // 越界的写法各实现解析路径的方式不同，拒绝时的状态码不入契约，只要求拒绝
  const refused = async (name: string, url: string) => { fetched[name] = { refused: (await http(url)).status >= 400 } }
  writeFileSync(join(rt.root, 'outside.svg'), '<svg/>')
  await refused('encoded dot-dot escaping the workspace', `${rt.endpoint.httpBase}/files/${grant}/%2E%2E/outside.svg`)
  await refused('encoded slash escaping the workspace', `${rt.endpoint.httpBase}/files/${grant}/..%2Foutside.svg`)
  await refused('absolute path', `${rt.endpoint.httpBase}/files/${grant}/${encodeURIComponent(join(rt.root, 'outside.svg'))}`)
  tampered.pathname = tampered.pathname.replace(grant, grant.slice(0, -1) + (grant.endsWith('a') ? 'b' : 'a'))
  await show('tampered signature', tampered.href)
  assert.equal(new URL(urlOf(text)).host, new URL(rt.endpoint.httpBase).host)

  // 链接里的授权段是不透明的：只要求同一会话签出、能用、能拒绝伪造
  const opaque = (value: unknown) => JSON.parse(JSON.stringify(value).replace(/\/files\/[^/"]+\//g, '/files/<grant>/'))
  expectGolden('files', { wire: opaque(transcript(wire, n, from)), fetched })
})
