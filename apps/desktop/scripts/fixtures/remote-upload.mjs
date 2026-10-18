/**
 * [INPUT]: 从 stdin 读取 Go 集成测试提供的临时文件和已授权 HTTP 入口。
 * [OUTPUT]: 使用真实 Desktop 快照与发送器传输附件，输出字节数与摘要。
 * [POS]: Go 接收端与 TypeScript 原生发送器的互通夹具；仅测试网络适配器改写回环地址。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import { pathToFileURL } from 'node:url'
import { UploadSelections } from '../../src/main/upload-selections.ts'
import { UploadTransfer } from '../../src/main/upload-transfer.ts'

let input = ''
for await (const chunk of process.stdin) input += chunk
const config = JSON.parse(input)
const selections = new UploadSelections(config.profile)
const [file] = await selections.remember(config.target, [{ name: config.name, uri: pathToFileURL(config.file).href }], () => {})
const prefix = `/api/v1/endpoints/${config.target.machineId}/proxy/`
let chunks = 0
const sender = new UploadTransfer({
  target: config.target, selections, assertCurrent: () => {},
  endpoint: async () => ({ httpBase: 'https://control.test' + prefix, token: 'test-connection-ticket', target: { ...config.target, transport: 'relay', name: 'Win' } }),
  fetch: async (address, options) => {
    const url = new URL(address)
    assert.equal(url.origin, 'https://control.test')
    assert.equal(url.pathname, prefix + 'uploads/' + config.uploadId)
    chunks++
    return fetch(config.server + '/uploads/' + config.uploadId, options)
  },
})
try {
  const source = await sender.prepare(file.uri)
  await sender.send({ sourceId: source.sourceId, sessionId: config.sessionId, uploadId: config.uploadId, offset: 0 })
  process.stdout.write(JSON.stringify({ size: source.size, sha256: source.sha256, chunks, uri: file.uri }))
} finally { await sender.close() }
