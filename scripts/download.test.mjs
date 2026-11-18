/**
 * [INPUT]: 依赖 downloadFile 与本地临时目录、可控请求替身。
 * [OUTPUT]: 验证断点续传、超时保留半成品、摘要不符丢弃重来与失败信息逐次列出。
 * [POS]: 下载层回归；不发真实网络请求。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { downloadFile } from './download.mjs'

const sha256 = data => createHash('sha256').update(data).digest('hex')
const PAYLOAD = Buffer.from('a'.repeat(64) + 'b'.repeat(64))

function scratch(t) {
  const directory = mkdtempSync(join(tmpdir(), 'monkeyai-download-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  return directory
}

/** 模拟支持 Range 的服务器；chunks 决定分几次吐完。 */
function rangedRequest(chunks = [PAYLOAD]) {
  const calls = []
  const request = async (url, options = {}) => {
    calls.push({ url: String(url), headers: options.headers ?? {} })
    const range = String(options.headers?.Range ?? '')
    const start = range.startsWith('bytes=') ? Number(range.slice(6).replace(/-$/, '')) : 0
    const body = PAYLOAD.subarray(start)
    const slice = chunks.slice(start, start + body.length)
    return {
      ok: true,
      status: start > 0 ? 206 : 200,
      body: ReadableStream.from([...slice.length ? slice : [body]]),
    }
  }
  return { request, calls }
}

test('一次下完就改名，不留半成品', async t => {
  const directory = scratch(t), target = join(directory, 'archive.zip')
  const { request, calls } = rangedRequest()
  await downloadFile('https://example.test/a.zip', target, { sha256: sha256(PAYLOAD), request })
  assert.equal(readFileSync(target, 'utf8'), PAYLOAD.toString())
  assert.equal(existsSync(target + '.part'), false)
  assert.equal(calls.length, 1)
})

test('上次超时留下的半成品会被续传，而不是从头重下', async t => {
  const directory = scratch(t), target = join(directory, 'archive.zip')
  const half = PAYLOAD.subarray(0, 64)
  // 上一次运行超时后留下的部分文件。
  writeFileSync(target + '.part', half)
  let seenRange = ''
  const request = async (url, options = {}) => {
    seenRange = String(options.headers?.Range ?? '')
    return { ok: true, status: 206, body: ReadableStream.from([PAYLOAD.subarray(half.length)]) }
  }
  await downloadFile('https://example.test/a.zip', target, { sha256: sha256(PAYLOAD), request })
  assert.equal(seenRange, `bytes=${half.length}-`)
  assert.equal(readFileSync(target, 'utf8'), PAYLOAD.toString())
  assert.equal(existsSync(target + '.part'), false)
})

test('摘要不符丢掉半成品，下次从头下', async t => {
  const directory = scratch(t), target = join(directory, 'archive.zip')
  const request = async () => ({ ok: true, status: 200, body: ReadableStream.from([PAYLOAD]) })
  await assert.rejects(
    downloadFile('https://example.test/a.zip', target, { sha256: '0'.repeat(64), request, attempts: 1 }),
    /摘要不符/,
  )
  assert.equal(existsSync(target + '.part'), false, '坏数据不能留着被续传')
  assert.equal(existsSync(target), false)
})

test('服务器不认 Range 时从头写，不会拼出坏文件', async t => {
  const directory = scratch(t), target = join(directory, 'archive.zip')
  writeFileSync(target + '.part', 'stale')
  const request = async () => ({ ok: true, status: 200, body: ReadableStream.from([PAYLOAD]) })
  await downloadFile('https://example.test/a.zip', target, { request })
  assert.equal(readFileSync(target, 'utf8'), PAYLOAD.toString())
})

test('全部尝试失败时逐次列出原因，目标文件不出现', async t => {
  const directory = scratch(t), target = join(directory, 'archive.zip')
  let attempt = 0
  const request = async () => {
    attempt++
    throw new Error(`connect timeout #${attempt}`)
  }
  await assert.rejects(
    downloadFile('https://example.test/a.zip', target, { request, attempts: 3, label: 'Go SDK' }),
    /Go SDK 下载失败：[\s\S]*第 1\/3 次：connect timeout #1[\s\S]*第 3\/3 次：connect timeout #3/,
  )
  assert.equal(existsSync(target), false)
})
