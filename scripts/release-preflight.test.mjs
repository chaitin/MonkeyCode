/**
 * [INPUT]: 依赖发行预检、临时版本目录和真实 workflow 配置。
 * [OUTPUT]: 验证四平台前置条件、安装依赖前运行及 Secret 映射。
 * [POS]: tag 发行的契约回归；配置错误必须早于构建失败。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { copyFileSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { verifyReleasePreflight } from './release-preflight.mjs'
import { validateReleaseEnvironment } from './package-config.mjs'

const version = '26.910.4'
const updateRoot = 'https://updates.example.test/releases'
const require = createRequire(new URL('../apps/desktop/package.json', import.meta.url))
const { load } = require('js-yaml')

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'monkeyai-release-preflight-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  mkdirSync(join(root, 'apps/desktop'), { recursive: true })
  mkdirSync(join(root, 'release-notes'))
  writeFileSync(join(root, 'apps/desktop/package.json'), JSON.stringify({ version }))
  writeFileSync(join(root, 'release-notes', version + '.md'), '修复发行配置。\n')
  return root
}

for (const [os, arch] of [['mac', 'arm64'], ['mac', 'x64'], ['win', 'x64'], ['linux', 'x64']]) {
  test(`${os}-${arch} verifies release inputs before building`, async t => {
    const root = fixture(t)
    const target = { os, arch }
    const environment = { MONKEYAI_UPDATE_BASE_URL: updateRoot, ...(os === 'mac' ? { CSC_LINK: 'fixture-certificate' } : {}) }
    const original = structuredClone(environment)
    assert.equal(validateReleaseEnvironment(environment, target), `${updateRoot}/${os}/${arch}/`)
    assert.deepEqual(await verifyReleasePreflight(root, 'v' + version, ['--' + os, '--' + arch], environment), { version, os, arch })
    assert.deepEqual(environment, original)
    for (const value of [undefined, '', '   ', 'http://updates.example.test', 'https://user:secret@example.test']) {
      await assert.rejects(verifyReleasePreflight(root, 'v' + version, ['--' + os, '--' + arch], { ...environment, MONKEYAI_UPDATE_BASE_URL: value }), /MONKEYAI_UPDATE_BASE_URL/)
    }
    assert.deepEqual(readdirSync(root).sort(), ['apps', 'release-notes'])
  })
}

test('formal release preflight rejects missing Mac signing and local-only packaging modes', async t => {
  const root = fixture(t)
  const environment = { MONKEYAI_UPDATE_BASE_URL: updateRoot }
  await assert.rejects(verifyReleasePreflight(root, 'v' + version, ['--mac', '--arm64'], environment), /MAC_CSC_LINK/)
  for (const mode of ['--dir', '--no-update']) {
    await assert.rejects(verifyReleasePreflight(root, 'v' + version, ['--linux', '--x64', mode], environment), /tag 发行不接受/)
  }
  await assert.rejects(verifyReleasePreflight(root, 'v26.910.5', ['--linux', '--x64'], environment), /版本.*不一致/)
})

test('preflight runs without node_modules and never prints the configured update address', t => {
  const root = fixture(t)
  const scripts = join(root, 'scripts')
  mkdirSync(scripts)
  for (const file of ['release-preflight.mjs', 'verify-release.mjs', 'version-format.mjs', 'package-config.mjs', 'notarization.mjs']) {
    copyFileSync(new URL('./' + file, import.meta.url), join(scripts, file))
  }
  const env = { ...process.env, MONKEYAI_UPDATE_BASE_URL: updateRoot }
  for (const name of ['CSC_LINK', 'APPLE_API_KEY_P8', 'APPLE_API_KEY_ID', 'APPLE_API_ISSUER', 'APPLE_ID', 'APPLE_APP_SPECIFIC_PASSWORD', 'APPLE_TEAM_ID']) env[name] = ''
  const command = [join(scripts, 'release-preflight.mjs'), 'v' + version, '--linux', '--x64']
  const valid = spawnSync(process.execPath, command, { cwd: root, env, encoding: 'utf8' })
  assert.ifError(valid.error)
  assert.equal(valid.status, 0, valid.stderr)
  assert.match(valid.stdout, /发布配置校验通过/)
  assert.ok(!(valid.stdout + valid.stderr).includes(updateRoot))
  const missing = spawnSync(process.execPath, command, { cwd: root, env: { ...env, MONKEYAI_UPDATE_BASE_URL: '' }, encoding: 'utf8' })
  assert.equal(missing.status, 1)
  assert.match(missing.stderr, /MONKEYAI_UPDATE_BASE_URL/)
})

test('tag preflight and packaging share Secret-first configuration before dependency installation', () => {
  const workflow = load(readFileSync(new URL('../.github/workflows/desktop.yml', import.meta.url), 'utf8'))
  const steps = workflow.jobs.build.steps
  const preflight = steps.find(step => step.run?.includes('scripts/release-preflight.mjs'))
  const build = steps.find(step => step.run?.includes('scripts/package-ci.mjs'))
  const install = steps.find(step => step.run === 'pnpm install --frozen-lockfile')
  assert.ok(preflight && build && install)
  assert.ok(steps.indexOf(preflight) < steps.indexOf(install))
  assert.equal(preflight.env, build.env, 'one YAML environment mapping serves preflight and packaging')
  assert.equal(preflight.env.MONKEYAI_UPDATE_BASE_URL, '${{ secrets.MONKEYAI_UPDATE_BASE_URL || vars.MONKEYAI_UPDATE_BASE_URL }}')
  assert.ok(preflight.run.includes('"$GITHUB_REF_NAME"'))
  assert.ok(preflight.run.includes('${{ matrix.target }}'))
  assert.ok(build.run.includes('${{ matrix.target }}'))
  assert.equal(install.env, undefined, 'installation does not receive signing credentials')
  const packageJson = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
  assert.ok(packageJson.scripts['test:package'].includes('scripts/release-preflight.test.mjs'))
  assert.ok(packageJson.scripts['test:package'].includes('scripts/package-ci.test.mjs'))
  for (const file of ['ci.yml', 'desktop.yml']) {
    const yaml = load(readFileSync(new URL('../.github/workflows/' + file, import.meta.url), 'utf8'))
    assert.ok(Object.values(yaml.jobs).some(job => job.steps.some(step => step.run === 'pnpm test:package')))
  }
})
