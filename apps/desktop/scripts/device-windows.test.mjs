/**
 * [INPUT]: 依赖窗口设备绑定实现与独立账号、设备样例。
 * [OUTPUT]: 验证固定目标、旧服务端兼容和账号切换后的连接结果隔离。
 * [POS]: 主进程设备权限边界测试；不依赖真实 Electron 窗口。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DeviceWindows } from '../src/main/device-windows.ts'

const account = {
  accountId: '22222222-2222-4222-8222-222222222222', userId: '22222222-2222-4222-8222-222222222222',
  serverUrl: 'https://example.test', machineId: '33333333-3333-4333-8333-333333333333', machineName: 'Mac',
  serverId: '11111111-1111-4111-8111-111111111111',
}
const target = { serverId: account.serverId, userId: account.userId, machineId: '44444444-4444-4444-8444-444444444444', name: 'Win', transport: 'relay' }

test('windows bind independent targets and cannot be silently retargeted', () => {
  const windows = new DeviceWindows(), mac = {}, win = {}
  const local = windows.capture(mac, account)
  const remote = windows.bind(win, account, target)
  assert.equal(local.target.machineId, account.machineId)
  assert.equal(windows.capture(win, account), remote)
  assert.throws(() => windows.bind(mac, account, target), /device_target_changed/)
  assert.throws(() => windows.bind(win, account, { ...target, machineId: account.machineId }), /device_target_changed/)
  assert.throws(() => windows.bind(win, account, { ...target, transport: 'local' }), /device_target_changed/)
  assert.equal(windows.bind(win, account, { ...target, name: 'renamed' }), remote)
  assert.throws(() => windows.assertCurrent(mac, remote, account), /device_target_changed/)
})

test('account changes reject old results, including switching away and back', () => {
  const windows = new DeviceWindows(), owner = {}
  const old = windows.capture(owner, account)
  windows.invalidate()
  windows.invalidate()
  assert.throws(() => windows.assertCurrent(owner, old, account), /device_target_changed/)
  const current = windows.capture(owner, account)
  assert.notEqual(current, old)
  windows.assertCurrent(owner, current, account)
  for (const changed of [null, { ...account, accountId: 'other' }, { ...account, userId: target.machineId }, { ...account, serverUrl: 'https://another.test' }, { ...account, machineId: target.machineId }]) {
    assert.throws(() => windows.assertCurrent(owner, current, changed), /device_target_changed/)
  }
})

test('invalidated remote windows never fall back to a local connection', () => {
  const windows = new DeviceWindows(), owner = {}
  const remote = windows.bind(owner, account, target)
  windows.invalidate()
  assert.throws(() => windows.capture(owner, account), /device_target_changed/)
  assert.throws(() => windows.bind(owner, account, target), /device_target_changed/)
  windows.release(owner)
  assert.throws(() => windows.assertCurrent(owner, remote, account), /device_target_changed/)
})

test('old servers have a local scope without a fabricated server identity', () => {
  const windows = new DeviceWindows(), owner = {}
  const { serverId: _, ...legacy } = account
  const local = windows.capture(owner, legacy)
  assert.equal(local.target, null)
  assert.equal(windows.capture(owner, legacy), local)
  assert.throws(() => windows.bind({}, legacy, target), /device_target_changed/)
  assert.throws(() => windows.bind({}, account, { ...target, userId: account.machineId }), /device_target_changed/)
  assert.throws(() => windows.bind({}, account, { ...target, serverId: account.machineId }), /device_target_changed/)
  assert.throws(() => windows.bind({}, account, { ...target, role: 'capability' }), /invalid_device_target/)
})

test('binding snapshots cannot be mutated by their callers', () => {
  const windows = new DeviceWindows(), owner = {}
  const input = { ...account }, selected = { ...target }
  const binding = windows.bind(owner, input, selected)
  selected.machineId = account.machineId
  input.serverUrl = 'https://another.test'
  assert.equal(binding.target.machineId, target.machineId)
  assert.equal(binding.account.serverUrl, account.serverUrl)
  assert.throws(() => { binding.target.machineId = account.machineId }, TypeError)
  windows.assertCurrent(owner, binding, account)
})
