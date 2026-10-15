/**
 * [INPUT]: 依赖 artifact-oss 模块与临时产物目录。
 * [OUTPUT]: 验证配置开关、必填项校验、目标路径、环境映射、上传命令与产物缺失拦截。
 * [POS]: OSS 上传回归；上传路径或参数写错会把产物传到错地方，或让未签名包混进分发通道。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { artifactSourceProblems, artifactSources, ossCommands, ossConfigured, ossDestination, ossEnvironment, ossProblems, uploadArtifacts } from './artifact-oss.mjs'

const ENDPOINT = 'oss-cn-hangzhou.aliyuncs.com'
const configured = { ARTIFACT_OSS_ENDPOINT: ENDPOINT, ARTIFACT_OSS_BUCKET: 'monkeyai-releases', ARTIFACT_OSS_ACCESS_KEY: 'ak', ARTIFACT_OSS_SECRET_KEY: 'sk' }

function fixture(t, target = { os: 'mac', arch: 'arm64' }) {
  const root = mkdtempSync(join(tmpdir(), 'monkeyai-artifact-oss-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  mkdirSync(join(root, 'apps/desktop'), { recursive: true })
  writeFileSync(join(root, 'apps/desktop/package.json'), JSON.stringify({ version: '26.1016.2' }))
  const sources = artifactSources(root, target)
  mkdirSync(sources.updates, { recursive: true })
  writeFileSync(join(sources.updates, `MonkeyAI-26.1016.2-mac-arm64-unsigned.dmg`), 'dmg')
  writeFileSync(join(sources.updates, 'latest-mac.yml'), 'version: 26.1016.2\n')
  writeFileSync(sources.checksums, 'deadbeef  MonkeyAI-26.1016.2-mac-arm64-unsigned.dmg\n')
  return { root, target, sources }
}

test('endpoint 是唯一开关：没配就走原有的 GitHub artifact 路径', () => {
  assert.equal(ossConfigured({}), false)
  assert.equal(ossConfigured({ ARTIFACT_OSS_ENDPOINT: '' }), false)
  assert.equal(ossConfigured({ ARTIFACT_OSS_ENDPOINT: '   ' }), false, '空白等同于没配')
  assert.equal(ossConfigured({ ARTIFACT_OSS_ENDPOINT: ENDPOINT }), true)
  // 其余配置齐全但没 endpoint 时也不该走 OSS
  assert.equal(ossConfigured({ ...configured, ARTIFACT_OSS_ENDPOINT: '' }), false)
})

test('配了 endpoint 就得配齐 bucket 与凭据，endpoint 只收纯域名', () => {
  assert.deepEqual(ossProblems({}), ['未设置 ARTIFACT_OSS_ENDPOINT'])
  assert.deepEqual(ossProblems({ ARTIFACT_OSS_ENDPOINT: ENDPOINT }), [
    '配置了 ARTIFACT_OSS_ENDPOINT 就必须同时配置 ARTIFACT_OSS_BUCKET',
    '配置了 ARTIFACT_OSS_ENDPOINT 就必须同时配置 ARTIFACT_OSS_ACCESS_KEY',
    '配置了 ARTIFACT_OSS_ENDPOINT 就必须同时配置 ARTIFACT_OSS_SECRET_KEY',
  ])
  assert.deepEqual(ossProblems(configured), [])
  for (const bad of ['https://oss-cn-hangzhou.aliyuncs.com', 'oss-cn-hangzhou.aliyuncs.com/bucket', 'oss cn hangzhou', 'oss-cn-hangzhou_aliyuncs.com'])
    assert.match(ossProblems({ ...configured, ARTIFACT_OSS_ENDPOINT: bad })[0], /要写成域名/, bad)
})

test('目标路径带版本号隔离，产物不会覆盖上一次发布', () => {
  assert.equal(ossDestination('26.1016.2', { os: 'mac', arch: 'arm64' }, 'monkeyai-releases'), 'oss://monkeyai-releases/26.1016.2/mac/arm64/')
  assert.equal(ossDestination('26.1016.2', { os: 'win', arch: 'x64' }, 'monkeyai-releases'), 'oss://monkeyai-releases/26.1016.2/win/x64/')
})

test('basepath 插在 bucket 与版本之间，两端斜杠都归一化', () => {
  const target = { os: 'linux', arch: 'x64' }
  assert.equal(ossDestination('26.1016.2', target, 'monkeyai-releases', 'releases'), 'oss://monkeyai-releases/releases/26.1016.2/linux/x64/')
  assert.equal(ossDestination('26.1016.2', target, 'monkeyai-releases', 'team/nightly'), 'oss://monkeyai-releases/team/nightly/26.1016.2/linux/x64/')
  for (const messy of ['/releases', 'releases/', '/releases/', '//releases//']) {
    assert.equal(ossDestination('26.1016.2', target, 'monkeyai-releases', messy), 'oss://monkeyai-releases/releases/26.1016.2/linux/x64/', messy)
  }
  assert.equal(ossDestination('26.1016.2', target, 'monkeyai-releases', ''), 'oss://monkeyai-releases/26.1016.2/linux/x64/', '不设 basepath 时直接落在 bucket 根下')
})

test('凭据映射到 aliyun CLI 认的变量，并忽略本机 profile', () => {
  const env = ossEnvironment({ ...configured, PATH: '/usr/bin', HOME: '/home/runner' })
  assert.equal(env.ALIBABA_CLOUD_ACCESS_KEY_ID, 'ak')
  assert.equal(env.ALIBABA_CLOUD_ACCESS_KEY_SECRET, 'sk')
  assert.equal(env.ALIBABA_CLOUD_IGNORE_PROFILE, 'TRUE', 'runner 上的已有 profile 不能顶替注入的凭据')
  assert.equal(env.PATH, '/usr/bin')
  assert.equal(env.HOME, '/home/runner')
})

test('上传命令：更新目录递归传，校验清单单独传，都带 -f 与 -e', () => {
  const commands = ossCommands({
    endpoint: ENDPOINT,
    destination: 'oss://monkeyai-releases/26.1016.2/mac/arm64/',
    sources: { updates: '/dist/updates/mac/arm64', checksums: '/dist/SHA256SUMS-mac-arm64.txt' },
  })
  assert.deepEqual(commands[0].args, ['oss', 'cp', '/dist/updates/mac/arm64/', 'oss://monkeyai-releases/26.1016.2/mac/arm64/', '-r', '-f', '-e', ENDPOINT])
  assert.deepEqual(commands[1].args, ['oss', 'cp', '/dist/SHA256SUMS-mac-arm64.txt', 'oss://monkeyai-releases/26.1016.2/mac/arm64/SHA256SUMS-mac-arm64.txt', '-f', '-e', ENDPOINT])
})

test('产物缺失或为空时拒绝上传，不传半个目录', t => {
  const { root, target, sources } = fixture(t)
  assert.deepEqual(artifactSourceProblems(sources), [])
  const empty = { ...sources, updates: join(root, 'missing') }
  assert.match(artifactSourceProblems(empty).join(), /更新目录不存在/)
  rmSync(sources.checksums)
  assert.match(artifactSourceProblems(sources).join(), /校验清单不存在/)
  writeFileSync(sources.checksums, '')
  assert.match(artifactSourceProblems(sources).join(), /校验清单是空的/)
})

test('uploadArtifacts 按版本路径调用 aliyun，并把凭据交给子进程', t => {
  const { root, target } = fixture(t)
  const calls = []
  const result = uploadArtifacts(root, target, { environment: { ...configured, PATH: '/usr/bin' }, run: (args, env) => calls.push({ args, env }) })
  assert.equal(result.destination, 'oss://monkeyai-releases/26.1016.2/mac/arm64/')
  assert.equal(calls.length, 2)
  assert.ok(calls[0].args.includes('oss://monkeyai-releases/26.1016.2/mac/arm64/'))
  assert.ok(calls[0].args.includes('-r'))
  assert.equal(calls[0].env.ALIBABA_CLOUD_ACCESS_KEY_ID, 'ak')
  assert.equal(calls[0].env.ALIBABA_CLOUD_IGNORE_PROFILE, 'TRUE')
})

test('配置不全或产物缺失时 uploadArtifacts 直接失败，不发出任何请求', t => {
  const { root, target } = fixture(t)
  const run = () => assert.fail('不该调用 aliyun')
  assert.throws(() => uploadArtifacts(root, target, { environment: { ARTIFACT_OSS_ENDPOINT: ENDPOINT }, run }), /OSS 上传配置不完整/)
  assert.throws(() => uploadArtifacts(root, target, { environment: {}, run }), /未设置 ARTIFACT_OSS_ENDPOINT/)
  rmSync(artifactSources(root, target).updates, { recursive: true, force: true })
  assert.throws(() => uploadArtifacts(root, target, { environment: configured, run }), /没有可上传的产物/)
})

test('uploadArtifacts 支持 basepath，未设置时落在 bucket 根下', t => {
  const { root, target } = fixture(t)
  const calls = []
  const run = (args, env) => calls.push({ args, env })
  const withBase = uploadArtifacts(root, target, { environment: { ...configured, ARTIFACT_OSS_BASE_PATH: '/nightly/' }, run })
  assert.equal(withBase.destination, 'oss://monkeyai-releases/nightly/26.1016.2/mac/arm64/')
  assert.ok(calls[0].args.includes('oss://monkeyai-releases/nightly/26.1016.2/mac/arm64/'))

  calls.length = 0
  const withoutBase = uploadArtifacts(root, target, { environment: { ...configured, ARTIFACT_OSS_BASE_PATH: '' }, run })
  assert.equal(withoutBase.destination, 'oss://monkeyai-releases/26.1016.2/mac/arm64/')
})
