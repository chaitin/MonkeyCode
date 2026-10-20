/**
 * [INPUT]: 从 stdin 读取 Go 签发的文件链接、设备代理、轮换票据、另一连接票据与临时位置。
 * [OUTPUT]: 经设备代理预览并保存，验证另一连接不能复用原文件 grant，输出内容供 Go 核对。
 * [POS]: 文件中转到原生消费的互通夹具；测试进程只信任显式提供的测试 CA。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { readFile } from 'node:fs/promises'
import assert from 'node:assert/strict'
import { RemoteFiles } from '../../src/main/remote-files.ts'

let text = ''
for await (const chunk of process.stdin) text += chunk
const input = JSON.parse(text)
const endpoint = { target: { ...input.target, transport: 'relay', name: 'Win' }, token: input.ticket, httpBase: input.httpBase, filesOrigin: input.origin }
const files = new RemoteFiles({
  target: input.target, assertCurrent: () => {},
  endpoint: async () => endpoint,
  fetch: (url, options) => {
    assert.ok(url.startsWith(input.httpBase + 'files/'))
    assert.equal(new Headers(options.headers).get('Authorization'), `Bearer ${input.ticket}`)
    return fetch(url, options)
  },
})
try {
  const other = new RemoteFiles({ target: input.target, assertCurrent: () => {}, endpoint: async () => ({ ...endpoint, token: input.otherTicket }), fetch })
  try { await assert.rejects(other.preview(input.preview), { message: 'file_access_denied' }) }
  finally { await other.close() }
  const preview = await files.preview(input.preview)
  const id = files.choose(input.download.fileRef, input.destination)
  await files.save(id, input.download)
  const saved = await readFile(input.destination, 'utf8')
  const descriptor = await files.describe(input.download)
  await files.stage(input.download, input.destination + '.preview', descriptor.fingerprint)
  const staged = await readFile(input.destination + '.preview', 'utf8')
  const resource = await files.asset(input.preview, 'text/plain; charset=utf-8', new Request('https://preview.invalid/asset'), new AbortController().signal)
  const asset = await resource.text()
  process.stdout.write(JSON.stringify({ preview, saved, staged, asset, fingerprint: descriptor.fingerprint }))
} finally { await files.close() }
