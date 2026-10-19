/**
 * [INPUT]: 依赖 PE 产物字节与边界校验。
 * [OUTPUT]: 验证pe-file的校验失败与边界行为，以及从版本资源读出文件版本。
 * [POS]: 二进制边界回归；只读真实 PE 夹具。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { inspectPe, peFileVersion, peUnsignedPayload } from './pe-file.mjs'

const require = createRequire(new URL('../apps/desktop-win7/package.json', import.meta.url))
const pty = join(dirname(require.resolve('node-pty/package.json')), 'prebuilds/win32-x64/pty.node')
// 现代桌面的 node-pty 带着微软签发的 ConPTY，版本资源齐全
const conpty = join(dirname(createRequire(new URL('../apps/desktop/package.json', import.meta.url)).resolve('node-pty/package.json')), 'prebuilds/win32-x64/conpty/OpenConsole.exe')

test('PE inspection reads the actual Windows addon without loading it', () => {
  const result = inspectPe(readFileSync(pty))
  assert.equal(result.machine, 0x8664)
  assert.equal(result.bits, 64)
  assert.ok(Number.isInteger(result.napi) && result.napi > 0)
  assert.ok(result.imports.some(value => value.library.toLowerCase() === 'winpty.dll'))
  assert.ok(result.exports.napi_register_module_v1)
})

test('truncated files and invalid RVA tables are rejected rather than treated as compatible', () => {
  const original = readFileSync(pty)
  assert.throws(() => inspectPe(original.subarray(0, 30)), /Not a PE/)
  const badHeader = Buffer.from(original)
  badHeader.writeUInt32LE(0xffffffff, 60)
  assert.throws(() => inspectPe(badHeader), /bounds/)
  const badDirectory = Buffer.from(original)
  const optional = badDirectory.readUInt32LE(60) + 24
  badDirectory.writeUInt32LE(0xffffffff, optional + 108)
  assert.throws(() => inspectPe(badDirectory), /directory table/)
})

test('signing normalization preserves executable data and rejects certificates overlapping code', () => {
  const data = readFileSync(pty), pe = inspectPe(data)
  assert.equal(data.length % 8, 0)
  const signed = Buffer.concat([data, Buffer.alloc(16, 0xa5)])
  signed.writeUInt32LE(1234, pe.checksumOffset)
  signed.writeUInt32LE(data.length, pe.securityDirectoryOffset)
  signed.writeUInt32LE(16, pe.securityDirectoryOffset + 4)
  assert.deepEqual(peUnsignedPayload(signed), peUnsignedPayload(data))
  signed[pe.sections.find(section => section.executable).raw + 30] ^= 1
  assert.notDeepEqual(peUnsignedPayload(signed), peUnsignedPayload(data))
  signed.writeUInt32LE(pe.sections.find(section => section.executable).raw, pe.securityDirectoryOffset)
  assert.throws(() => peUnsignedPayload(signed), /certificate bounds/)
})


test('文件版本按资源目录逐级读出；没有版本资源时返回 null，版本资源残缺时报错', () => {
  const data = readFileSync(conpty)
  const version = peFileVersion(data)
  assert.equal(version.parts.length, 4)
  assert.ok(version.parts.every(part => Number.isInteger(part) && part >= 0 && part <= 0xffff))
  assert.equal(version.ms, version.parts[0] * 0x10000 + version.parts[1])
  assert.equal(version.ls, version.parts[2] * 0x10000 + version.parts[3])
  assert.equal(peFileVersion(readFileSync(pty)), null, 'pty.node 没有版本资源')
  // 把 VS_FIXEDFILEINFO 的签名改坏：不能把别的字节当成版本
  const broken = Buffer.from(data)
  const signature = Buffer.alloc(4)
  signature.writeUInt32LE(0xfeef04bd)
  const at = broken.indexOf(signature, broken.indexOf(Buffer.from('VS_VERSION_INFO', 'utf16le')))
  broken[at] ^= 0xff
  assert.throws(() => peFileVersion(broken), /version resource/)
  assert.throws(() => peFileVersion(data.subarray(0, 30)), /Not a PE/)
})
