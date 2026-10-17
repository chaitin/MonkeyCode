/**
 * [INPUT]: 从 stdin 读取 Go 测试签发的文件链接、目标与临时保存位置。
 * [OUTPUT]: 用真实 Desktop 读取器预览并保存文件，输出结果供 Go 核对。
 * [POS]: 文件中转到原生消费的互通夹具；测试进程只信任显式提供的测试 CA。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { readFile } from 'node:fs/promises'
import { RemoteFiles } from '../../src/main/remote-files.ts'

let text = ''
for await (const chunk of process.stdin) text += chunk
const input = JSON.parse(text)
const files = new RemoteFiles({ target: input.target, assertCurrent: () => {}, endpoint: async () => ({ target: { ...input.target, transport: 'relay', name: 'Win' }, token: 'unused', httpBase: input.origin, filesOrigin: input.origin }), fetch })
try {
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
