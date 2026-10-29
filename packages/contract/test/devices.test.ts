/**
 * [INPUT]: 依赖共享设备向量、协议解析器、JSON Schema 和独立 Ajv 校验。
 * [OUTPUT]: 验证目标身份、别名 UTF-8 字节预算、跨设备文件路径及缓存键隔离。
 * [POS]: 客户端与 Go 使用同一输入样例的设备边界契约测试。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import Ajv from 'ajv'
import { DEVICE_IDENTITY_SCHEMA, DEVICE_TARGET_SCHEMA, DEVICE_FILE_REF_SCHEMA, parseDeviceIdentity, parseDeviceTarget, parseDeviceFileRef, isDeviceAlias, deviceKey, deviceFileKey, sameDevice, runtimeAcpTarget, runtimeCapabilityUrl } from '@monkeyai/protocol'

interface Sample { name: string; kind: 'identity' | 'target' | 'file'; input: unknown; valid: boolean }
const samples = JSON.parse(readFileSync(new URL('../vectors/devices.json', import.meta.url), 'utf8')) as Sample[]
const parsers = { identity: parseDeviceIdentity, target: parseDeviceTarget, file: parseDeviceFileRef }
const ajv = new Ajv({ allErrors: true, strict: true })
const schemas = { identity: ajv.compile(DEVICE_IDENTITY_SCHEMA), target: ajv.compile(DEVICE_TARGET_SCHEMA), file: ajv.compile(DEVICE_FILE_REF_SCHEMA) }

test('device aliases use the server UTF-8 byte budget and reject control characters', () => {
  for (const alias of ['工作电脑', '中'.repeat(42) + 'ab', 'a'.repeat(128), '😀'.repeat(32)]) assert.equal(isDeviceAlias(alias), true)
  for (const alias of [null, {}, '', ' \t', '中'.repeat(43), 'a'.repeat(129), 'a\n', 'a\x7f', 'a\u0085', 'a\ud800']) assert.equal(isDeviceAlias(alias), false)
})

test('device parsers and published schemas agree on the shared vectors', () => {
  for (const sample of samples) {
    let valid = true
    try { parsers[sample.kind](sample.input) } catch { valid = false }
    assert.equal(valid, sample.valid, 'parser: ' + sample.name)
    assert.equal(schemas[sample.kind](sample.input), sample.valid, 'schema: ' + sample.name + ' ' + JSON.stringify(schemas[sample.kind].errors))
  }
})

const identity = { serverId: '11111111-1111-4111-8111-111111111111', userId: '22222222-2222-4222-8222-222222222222', machineId: 'abcdefab-abcd-4abc-8abc-abcdefabcdef' }

test('device and file keys isolate every identity component and survive display or transport changes', () => {
  const ref = { ...identity, sessionId: 'old-session', path: '报告/100% ready #1.html' }
  const key = deviceFileKey(ref)
  for (const field of ['serverId', 'userId', 'machineId'] as const) {
    const other = { ...ref, [field]: '33333333-3333-4333-8333-333333333333' }
    assert.notEqual(deviceFileKey(other), key, field)
    assert.equal(sameDevice(other, ref), false, field)
  }
  assert.notEqual(deviceFileKey({ ...ref, sessionId: 'another-session' }), key)
  assert.notEqual(deviceFileKey({ ...ref, path: 'another.html' }), key)
  const local = parseDeviceTarget({ ...identity, transport: 'local', name: '我的电脑' })
  const relay = parseDeviceTarget({ ...identity, machineId: identity.machineId.toUpperCase(), transport: 'relay', name: '改过名字' })
  assert.equal(deviceKey(local), deviceKey(relay))
  assert.equal(deviceFileKey({ ...ref, machineId: identity.machineId.toUpperCase() }), key)
  assert.deepEqual(parseDeviceFileRef(ref), ref, 'literal %, spaces and # are filenames, not URL syntax')
})

test('existing ACP and MCP builders preserve a device proxy prefix and keep credentials out of URLs', () => {
  const endpoint = { httpBase: `https://relay.example/deployment/api/v1/endpoints/${identity.machineId}/proxy/`, token: 'test-ticket' }
  const acp = runtimeAcpTarget(endpoint)
  assert.equal(acp.url, endpoint.httpBase.replace('https:', 'wss:') + 'acp')
  assert.deepEqual(acp.protocols, ['monkeyai.v1', 'monkeyai.token.test-ticket'])
  assert.equal(runtimeCapabilityUrl(endpoint, 'design'), endpoint.httpBase + 'cap/design/mcp')
  assert.equal(new URL(acp.url).search, '')
})
