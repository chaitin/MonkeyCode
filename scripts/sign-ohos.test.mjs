/**
 * [INPUT]: 依赖临时目录里构造的 p7b 与签名材料布局。
 * [OUTPUT]: 验证 Profile 白名单解析、release 只用上架 Profile、targeted 只用 Targeted-Release Profile。
 * [POS]: 本地签名入口回归；不读写真实 signature/，也不接触密码与设备。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { discoverMaterial, parseUdid, profileDevices } from './sign-ohos.mjs'

/** 造一个最小 p7b：载荷是明文 JSON，前后各带一段非 JSON 字节 */
function profile(path, payload) {
  const head = Buffer.from('3082010a06092a864886f70d0107', 'hex')
  const tail = Buffer.from('deadbeef', 'hex')
  writeFileSync(path, Buffer.concat([head, Buffer.from(JSON.stringify(payload)), tail]))
}

const udid = '735FAE1473156BF0C9C9F5FAA82CC229DF71E24F5F6719F22205D16497645176'

function project(withTargeted) {
  const root = mkdtempSync(join(tmpdir(), 'sign-ohos-'))
  mkdirSync(join(root, 'signature/release'), { recursive: true })
  mkdirSync(join(root, 'signature/debug'), { recursive: true })
  writeFileSync(join(root, 'signature/release/MonkeyAI_Release.cer'), 'cert')
  writeFileSync(join(root, 'signature/monkeyai.p12'), 'p12')
  profile(join(root, 'signature/release/MonkeyAI-Release-Priv2Release.p7b'), {
    'version-name': '2.0.0', 'app-distribution-type': 'app_gallery',
    'bundle-info': { 'bundle-name': 'com.chaitin.monkeyai' },
  })
  if (withTargeted) {
    profile(join(root, 'signature/release/MonkeyAI-Release-Targeted-Priv2Release.p7b'), {
      'version-name': '2.0.0', 'app-distribution-type': 'internaltesting',
      'bundle-info': { 'bundle-name': 'com.chaitin.monkeyai' },
      'debug-info': { 'device-id-type': 'udid', 'device-ids': [udid] },
    })
  }
  return root
}

test('profileDevices 读出设备白名单与分发类型', () => {
  const root = project(true)
  try {
    const target = join(root, 'signature/release/MonkeyAI-Release-Targeted-Priv2Release.p7b')
    assert.deepEqual(profileDevices(target).udids, [udid])
    assert.equal(profileDevices(target).distribution, 'internaltesting')
    const plain = join(root, 'signature/release/MonkeyAI-Release-Priv2Release.p7b')
    assert.deepEqual(profileDevices(plain).udids, [])
    assert.equal(profileDevices(plain).distribution, 'app_gallery')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('解析不了的 Profile 不阻断签名，按无白名单处理', () => {
  const root = project(false)
  try {
    const broken = join(root, 'signature/release/broken.p7b')
    writeFileSync(broken, 'not a profile')
    assert.deepEqual(profileDevices(broken), { udids: [], distribution: undefined })
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('release 模式使用上架 Profile，不挑 Targeted', () => {
  const root = project(true)
  try {
    const material = discoverMaterial('release', root)
    assert.match(material.profile, /Priv2Release/)
    assert.doesNotMatch(material.profile, /Targeted/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('targeted 模式使用 Targeted-Release Profile', () => {
  const root = project(true)
  try {
    const material = discoverMaterial('targeted', root)
    assert.match(material.profile, /Targeted/)
    assert.match(material.cert, /MonkeyAI_Release\.cer/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('targeted 模式找不到 Targeted-Release Profile 时报错', () => {
  const root = project(false)
  try {
    assert.throws(() => discoverMaterial('targeted', root), /Targeted-Release Profile/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('只有上架 Profile 时照常选中它', () => {
  const root = project(false)
  try {
    const material = discoverMaterial('release', root)
    assert.match(material.profile, /Priv2Release/)
    assert.doesNotMatch(material.profile, /Targeted/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('parseUdid 从 bm 输出里取出 UDID 并统一大写', () => {
  const real = 'udid of current device is :\n735fae1473156bf0c9c9f5faa82cc229df71e24f5f6719f22205d16497645176\n'
  assert.equal(parseUdid(real), udid)
  assert.equal(parseUdid('no udid here'), undefined)
  assert.equal(parseUdid(undefined), undefined)
})

test('连接序列号不能当 UDID 用', () => {
  // hdc list targets 给的是这个；拿它去比白名单永远不匹配
  const serial = '73P0225C16000869'
  assert.equal(parseUdid(serial), undefined)
  assert.notEqual(serial, udid)
})
