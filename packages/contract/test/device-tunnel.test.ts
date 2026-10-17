/**
 * [INPUT]: 依赖 Go 中转子进程、Node Ed25519 和共享握手 Schema。
 * [OUTPUT]: 验证签名向量、消息边界、真实 WSS 身份绑定及 items 平铺设备目录。
 * [POS]: TypeScript 与 Go 的握手互通验证，不依赖 TypeScript yamux 实现。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createPrivateKey, createPublicKey, randomBytes, randomUUID, sign, verify } from 'node:crypto'
import { readFileSync } from 'node:fs'
import Ajv from 'ajv'
import WebSocket from 'ws'
import { DEVICE_HELLO_SCHEMA, DEVICE_CHALLENGE_SCHEMA, DEVICE_PROOF_SCHEMA, parseDeviceHello, parseDeviceChallenge, parseDeviceProof, deviceProofInput, type DeviceHello, type DeviceChallenge } from '@monkeyai/protocol'
import { startRelayFixture } from '../src/relay-fixture.ts'

interface Vector { hello: DeviceHello; challenge: DeviceChallenge; input: string; signature: string; public_key: string }
const vectors = JSON.parse(readFileSync(new URL('../vectors/device-proof.json', import.meta.url), 'utf8')) as Vector[]
const privateKey = (seed: Uint8Array) => createPrivateKey({ key: Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), Buffer.from(seed)]), type: 'pkcs8', format: 'der' })
const publicKey = (encoded: string) => createPublicKey({ key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), Buffer.from(encoded, 'base64url')]), type: 'spki', format: 'der' })

test('published handshake schemas and independent Ed25519 vectors match the client encoding', () => {
  const ajv = new Ajv({ strict: true, allErrors: true })
  const helloSchema = ajv.compile(DEVICE_HELLO_SCHEMA), challengeSchema = ajv.compile(DEVICE_CHALLENGE_SCHEMA), proofSchema = ajv.compile(DEVICE_PROOF_SCHEMA)
  for (const vector of vectors) {
    assert.equal(helloSchema(vector.hello), true, JSON.stringify(helloSchema.errors))
    assert.equal(challengeSchema(vector.challenge), true, JSON.stringify(challengeSchema.errors))
    const input = deviceProofInput(vector.hello, vector.challenge)
    assert.equal(Buffer.from(input).toString('base64url'), vector.input)
    assert.equal(verify(null, input, publicKey(vector.public_key), Buffer.from(vector.signature, 'base64url')), true)
    const proof = { type: 'proof', challenge_id: vector.challenge.challenge_id, signature: vector.signature }
    assert.equal(proofSchema(proof), true)
    parseDeviceProof(proof)
  }
  const hello = vectors[0]!.hello, challenge = vectors[0]!.challenge
  for (const bad of [{ ...hello, role: 'capability' }, { ...hello, channel_kind: 'data' }, { ...hello, lease_epoch: 1 }, { ...hello, tunnel_version: 2 }, { ...hello, execution_public_key: 'x'.repeat(43) }, { ...hello, restore_revoked: null }]) {
    assert.equal(helloSchema(bad), false)
    assert.throws(() => parseDeviceHello(bad), /invalid_tunnel_message/)
  }
  for (const bad of [{ ...challenge, ttl_ms: 0 }, { ...challenge, ttl_ms: 60_001 }, { ...challenge, nonce: '' }, { ...challenge, registration_version: Number.MAX_SAFE_INTEGER + 1 }]) {
    assert.equal(challengeSchema(bad), false)
    assert.throws(() => parseDeviceChallenge(bad), /invalid_tunnel_message/)
  }
  assert.throws(() => parseDeviceChallenge({ ...challenge, server_time: '2026-02-30T00:00:00Z' }), /invalid_tunnel_message/)
})

test('changing any signed identity or purpose changes the proof input', () => {
  const vector = vectors[0]!, h = vector.hello, c = vector.challenge
  for (const hello of [
    { ...h, machine_id: randomUUID() }, { ...h, boot_id: randomUUID() }, { ...h, display_name: 'renamed' }, { ...h, platform: 'linux' }, { ...h, arch: 'arm64' },
    { ...h, deployment_mode: 'standalone' as const }, { ...h, restore_revoked: true }, { ...h, intent: 'bind_identity' as const },
    { ...h, channel_kind: 'data' as const, intent: 'attach' as const, lease_epoch: 7 },
    { ...h, protocols: { ...h.protocols, acp: [2] } }, { ...h, protocols: { ...h.protocols, runtime_api: [2] } },
  ]) assert.equal(verify(null, deviceProofInput(hello, c), publicKey(vector.public_key), Buffer.from(vector.signature, 'base64url')), false)
  for (const patch of [{ server_id: randomUUID() }, { owner_user_id: randomUUID() }, { grant_id: randomUUID() }, { challenge_id: randomUUID() }, { nonce: randomBytes(32).toString('base64url') }, { ttl_ms: 1000 }, { registration_version: 9 }, { server_time: '2026-10-14T00:00:00Z' }]) {
    assert.equal(verify(null, deviceProofInput(h, { ...c, ...patch }), publicKey(vector.public_key), Buffer.from(vector.signature, 'base64url')), false)
  }
})

test('protocol declarations require bounded version lists and parsed arrays are independent', () => {
  const validate = new Ajv({ strict: true }).compile(DEVICE_HELLO_SCHEMA)
  const hello = vectors[0]!.hello
  for (const protocols of [undefined, null, {}, { acp: [1] }, { acp: [1], runtime_api: [1], other: [1] },
    ...[[], [0], [-1], [1.5], ['1'], [1, 1], [65536], [1, 2, 3, 4, 5, 6, 7, 8, 9]].map(acp => ({ acp, runtime_api: [1] })),
  ]) {
    const bad = { ...hello, protocols }
    assert.equal(validate(bad), false)
    assert.throws(() => parseDeviceHello(bad), /invalid_tunnel_message/)
  }
  // 普通 JSON Schema 不表达数组升序，语义解析器补充该检查。
  assert.throws(() => parseDeviceHello({ ...hello, protocols: { acp: [2, 1], runtime_api: [1] } }), /invalid_tunnel_message/)
  const valid = { ...hello, protocols: { acp: [1, 65535], runtime_api: [1] } }
  assert.equal(validate(valid), true)
  const parsed = parseDeviceHello(valid)
  parsed.protocols.acp[0] = 2
  assert.deepEqual(valid.protocols.acp, [1, 65535])
})

test('TypeScript starts the Go fixture and binds a device through real TLS and signed WSS messages', { timeout: 90_000 }, async t => {
  const owner = randomUUID(), grant = randomUUID(), token = randomBytes(32).toString('base64url')
  const fixture = await startRelayFixture([{ user_id: owner, grant_id: grant, token, scopes: ['device:bind', 'device:publish', 'device:connect', 'device:manage', 'session:read'] }])
  t.after(() => fixture.close())
  const key = privateKey(randomBytes(32))
  const encodedPublic = createPublicKey(key).export({ type: 'spki', format: 'der' }).subarray(-32).toString('base64url')
  const hello: DeviceHello = { ...vectors[0]!.hello, machine_id: randomUUID(), boot_id: randomUUID(), execution_public_key: encodedPublic, intent: 'bind_identity' }
  const ws = new WebSocket(fixture.url.replace('https:', 'wss:') + '/api/v1/endpoint-bridge?channel_kind=control&tunnel_version=1', { ca: fixture.certificate, headers: { Authorization: 'Bearer ' + token } })
  t.after(() => ws.terminate())
  const messages: unknown[] = []
  let waiter: ((value: unknown) => void) | undefined
  ws.on('message', data => { const value: unknown = JSON.parse(data.toString()); if (waiter) { const resolve = waiter; waiter = undefined; resolve(value) } else messages.push(value) })
  const next = () => messages.length ? Promise.resolve(messages.shift()) : new Promise<unknown>(resolve => { waiter = resolve })
  await new Promise<void>((resolve, reject) => { ws.once('open', resolve); ws.once('error', reject) })
  ws.send(JSON.stringify(hello))
  const challenge = parseDeviceChallenge(await next())
  assert.equal(challenge.server_id, fixture.serverId)
  assert.equal(challenge.owner_user_id, owner)
  assert.equal(challenge.grant_id, grant)
  ws.send(JSON.stringify({ type: 'proof', challenge_id: challenge.challenge_id, signature: sign(null, deviceProofInput(hello, challenge), key).toString('base64url') }))
  const ready = await next() as { type: string; machine_id: string; registration_version: number; bound: boolean; lease_epoch?: number; public_addresses?: unknown }
  assert.equal(ready.type, 'ready'); assert.equal(ready.machine_id, hello.machine_id); assert.equal(ready.bound, true)
  assert.equal(ready.lease_epoch, undefined); assert.equal(ready.public_addresses, undefined)
  ws.send(JSON.stringify({ type: 'ready_ack', registration_version: ready.registration_version }))
  const list = await fixture.request('GET', '/api/v1/endpoints', token)
  assert.equal(list.status, 200)
  const directory = list.body as { items: { machine_id: string; status: string; remote_access_state: string }[]; total: number; page: number; page_size: number; version: number }
  assert.equal(directory.total, 1); assert.equal(directory.page, 1); assert.equal(directory.page_size, 100); assert.equal(directory.version, 1)
  const devices = directory.items
  assert.equal(devices.length, 1); assert.equal(devices[0]?.status, 'offline'); assert.equal(devices[0]?.remote_access_state, 'disabled')
  assert.equal((await fixture.request('POST', `/api/v1/endpoints/${hello.machine_id}/connections`, token, {})).status, 503)
  await fixture.control({ action: 'authorization_unavailable' })
  assert.equal((await fixture.request('GET', '/api/v1/endpoints', token)).status, 503)
})
