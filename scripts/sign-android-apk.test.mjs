/**
 * [INPUT]: scripts/sign-android-apk.mjs 的纯函数与 stdin 行为；不要求 Android SDK 或真实密钥库。
 * [OUTPUT]: 密码来源优先级、stdin 读取、build-tools 选择与 verify 输出解析的回归门禁。
 * [POS]: 本地重签脚本的单元测试；纳入 test:package，真正的签名由手动跑脚本验证。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { Readable } from 'node:stream'

import {
  parseArgs,
  parseSigner,
  passwordFromEnvironment,
  pickBuildTools,
  projectMinSdk,
  projectVersion,
  readPassword,
  toolsIn,
} from './sign-android-apk.mjs'

test('密码只认一个来源：ANDROID_KEYSTORE_PASSWORD 优先，ANDROID_KEY_PASSWORD 兼容', () => {
  assert.equal(passwordFromEnvironment({ ANDROID_KEYSTORE_PASSWORD: 'only' }), 'only')
  assert.equal(passwordFromEnvironment({ ANDROID_KEY_PASSWORD: 'legacy' }), 'legacy')
  assert.equal(passwordFromEnvironment({ ANDROID_KEYSTORE_PASSWORD: 'same', ANDROID_KEY_PASSWORD: 'same' }), 'same')
  // 两个都设但不同：静默挑一个只会让失败出现在 apksigner 里，指不到配置
  assert.throws(
    () => passwordFromEnvironment({ ANDROID_KEYSTORE_PASSWORD: 'a', ANDROID_KEY_PASSWORD: 'b' }),
    /不一致/,
  )
  // 未设置或空白都算没有，交给 stdin
  assert.equal(passwordFromEnvironment({}), null)
  assert.equal(passwordFromEnvironment({ ANDROID_KEYSTORE_PASSWORD: '  ' }), null)
})

test('stdin 管道读第一行，去掉 CRLF；空输入报缺密码', async () => {
  assert.equal(await readPassword({ stdin: Readable.from(['pw-from-pipe\nsecond\n']), stderr: { write() {} } }), 'pw-from-pipe')
  assert.equal(await readPassword({ stdin: Readable.from(['crlf\r\n']), stderr: { write() {} } }), 'crlf')
  await assert.rejects(readPassword({ stdin: Readable.from([]), stderr: { write() {} } }), /缺少密码/)
  await assert.rejects(readPassword({ stdin: Readable.from(['\n']), stderr: { write() {} } }), /缺少密码/)
})

test('alias 缺失或未知时给出可操作提示，verify 输出缺签名者直接失败', () => {
  assert.deepEqual(parseSigner('Signer #1 certificate DN: CN=A, O=B\nSigner #1 certificate SHA-256 digest: abc123\n'), { dn: 'CN=A, O=B', sha256: 'abc123' })
  assert.throws(() => parseSigner('Verified using v2 scheme'), /找不到签名者/)
  // DN 里带逗号与空格时要完整保留
  assert.equal(parseSigner('Signer #1 certificate DN: CN=MonkeyAI, OU=Release, O=Chaitin, C=CN\nSigner #1 certificate SHA-256 digest: 00ff\n').dn, 'CN=MonkeyAI, OU=Release, O=Chaitin, C=CN')
})

test('build-tools 按数字段比较版本，缺工具时拒绝', () => {
  const root = mkdtempSync(join(tmpdir(), 'sign-android-'))
  try {
    const buildTools = join(root, 'build-tools')
    for (const version of ['9.0.0', '36.1.0', '36.0.0']) {
      mkdirSync(join(buildTools, version), { recursive: true })
      for (const name of ['zipalign', 'apksigner']) writeFileSync(join(buildTools, version, name), '')
    }
    assert.equal(pickBuildTools(root, 'linux').zipalign, join(buildTools, '36.1.0', 'zipalign'))
    // 目录名不是版本号的不参与排序
    mkdirSync(join(buildTools, 'latest'), { recursive: true })
    assert.equal(pickBuildTools(root, 'linux').apksigner, join(buildTools, '36.1.0', 'apksigner'))
    // 缺 apksigner 的目录不能默默放行
    rmSync(join(buildTools, '36.1.0', 'apksigner'))
    assert.throws(() => toolsIn(join(buildTools, '36.1.0'), 'linux'), /apksigner 不存在/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
  assert.throws(() => pickBuildTools(join(tmpdir(), 'sign-android-missing')), /build-tools 目录不存在/)
})

test('参数解析拒绝未知选项与缺值', () => {
  assert.deepEqual(parseArgs(['--keystore', 'a.jks', '--build-tools', '/sdk/36.0.0']), { keystore: 'a.jks', buildTools: '/sdk/36.0.0' })
  assert.deepEqual(parseArgs(['--help']), { help: true })
  assert.throws(() => parseArgs(['--nope']), /未知参数/)
  assert.throws(() => parseArgs(['--keystore']), /缺少取值/)
})

test('版本与 minSdk 取仓库内的真值，不写第二份', () => {
  const version = projectVersion()
  assert.match(version, /^\d+\.\d+\.\d+$/)
  assert.equal(projectMinSdk(), 24)
})
