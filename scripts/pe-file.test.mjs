/**
 * [INPUT]: 依赖 PE 产物字节与边界校验。
 * [OUTPUT]: 验证pe-file的校验失败与边界行为。
 * [POS]: 二进制边界回归；只读真实 PE 夹具。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { inspectPe, peUnsignedPayload } from './pe-file.mjs'

const require = createRequire(new URL('../apps/desktop-win7/package.json', import.meta.url))
const pty = join(dirname(require.resolve('node-pty/package.json')), 'prebuilds/win32-x64/pty.node')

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
