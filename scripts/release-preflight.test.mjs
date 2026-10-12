/**
 * [INPUT]: 依赖发行预检、临时版本目录、临时 git 仓库和真实 workflow 配置。
 * [OUTPUT]: 验证四平台前置条件、发行门禁、安装依赖前运行、Secret 映射与工作流的固定工具链和缓存设置。
 * [POS]: tag 发行的契约回归；配置错误必须早于构建失败。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { copyFileSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { execFileSync, spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { verifyReleasePreflight } from './release-preflight.mjs'
import { validateReleaseEnvironment } from './package-config.mjs'
import { parseGoToolchain } from './toolchains.mjs'

const version = '26.910.4'
const updateRoot = 'https://updates.example.test/releases'
const require = createRequire(new URL('../apps/desktop/package.json', import.meta.url))
const { load } = require('js-yaml')
const git = (cwd, args) => execFileSync('git', ['-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=', '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', '-C', cwd, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()

/** 已打 tag 的干净提交，像 tag 流水线 checkout 出来的那样 */
const cleanGit = (_project, args) => {
  if (args[0] === 'status') return ''
  if (args[0] === 'tag' && args[1] === '--points-at') return 'v' + version
  if (args[0] === 'tag') return `v${version}\nv26.910.3`
  return ''
}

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
    const environment = { MONKEYAI_UPDATE_BASE_URL: updateRoot, ...(os === 'mac' ? { CSC_LINK: 'fixture-certificate' } : {}), ...(os === 'win' ? { WIN_SIGN_SERVER: 'https://sign.example.test', WIN_SIGN_TOKEN: 'fixture-token' } : {}) }
    const original = structuredClone(environment)
    assert.equal(validateReleaseEnvironment(environment, target), `${updateRoot}/${os}/${arch}/`)
    assert.deepEqual(await verifyReleasePreflight(root, 'v' + version, ['--' + os, '--' + arch], environment, { git: cleanGit }), { version, os, arch })
    assert.deepEqual(environment, original)
    for (const value of [undefined, '', '   ', 'http://updates.example.test', 'https://user:secret@example.test']) {
      await assert.rejects(verifyReleasePreflight(root, 'v' + version, ['--' + os, '--' + arch], { ...environment, MONKEYAI_UPDATE_BASE_URL: value }, { git: cleanGit }), /MONKEYAI_UPDATE_BASE_URL/)
    }
    assert.deepEqual(readdirSync(root).sort(), ['apps', 'release-notes'])
  })
}

test('formal release preflight rejects missing Mac signing, missing Windows signing platform, and local-only packaging modes', async t => {
  const root = fixture(t)
  const environment = { MONKEYAI_UPDATE_BASE_URL: updateRoot }
  await assert.rejects(verifyReleasePreflight(root, 'v' + version, ['--mac', '--arm64'], environment, { git: cleanGit }), /MAC_CSC_LINK/)
  // Windows 发行包必须经签名平台签名；只配一半是配置错误而不是"不签"
  await assert.rejects(verifyReleasePreflight(root, 'v' + version, ['--win', '--x64'], environment, { git: cleanGit }), /WIN_SIGN_SERVER 与 WIN_SIGN_TOKEN/)
  await assert.rejects(verifyReleasePreflight(root, 'v' + version, ['--win', '--x64'], { ...environment, WIN_SIGN_SERVER: 'https://sign.example.test' }, { git: cleanGit }), /同时配置/)
  await assert.rejects(verifyReleasePreflight(root, 'v' + version, ['--win', '--x64'], { ...environment, WIN_SIGN_SERVER: 'sign.example.test', WIN_SIGN_TOKEN: 'fixture-token' }, { git: cleanGit }), /http/)
  for (const mode of ['--dir', '--no-update']) {
    await assert.rejects(verifyReleasePreflight(root, 'v' + version, ['--linux', '--x64', mode], environment, { git: cleanGit }), /tag 发行不接受/)
  }
  await assert.rejects(verifyReleasePreflight(root, 'v26.910.5', ['--linux', '--x64'], environment, { git: cleanGit }), /版本.*不一致/)
})

test('the preflight runs the release gate: a tag that is not the highest, or a dirty checkout, stops the build', async t => {
  const root = fixture(t)
  const environment = { MONKEYAI_UPDATE_BASE_URL: updateRoot }
  const higher = (_project, args) => (args[0] === 'tag' && args[1] === '--list' ? `v${version}\nv26.911.1` : cleanGit(_project, args))
  await assert.rejects(verifyReleasePreflight(root, 'v' + version, ['--linux', '--x64'], environment, { git: higher }), /更高的版本 tag：v26\.911\.1/)
  const dirty = (_project, args) => (args[0] === 'status' ? '?? apps/desktop/resources/bin/mac-arm64/office-preview-server' : cleanGit(_project, args))
  await assert.rejects(verifyReleasePreflight(root, 'v' + version, ['--linux', '--x64'], environment, { git: dirty }), /未提交的改动或未跟踪的文件/)
  await assert.rejects(verifyReleasePreflight(root, 'v' + version, ['--linux', '--x64'], { ...environment, MONKEYAI_OHMYAGENT_SRC: '/tmp/engine' }, { git: cleanGit }), /MONKEYAI_OHMYAGENT_SRC/)
})

test('preflight runs without node_modules on a tagged checkout and never prints the configured update address', t => {
  const root = fixture(t)
  const scripts = join(root, 'scripts')
  mkdirSync(scripts)
  for (const file of ['release-preflight.mjs', 'verify-release.mjs', 'version-format.mjs', 'package-config.mjs', 'win-sign.mjs', 'notarization.mjs', 'release-gate.mjs', 'is-main.mjs']) {
    copyFileSync(new URL('./' + file, import.meta.url), join(scripts, file))
  }
  // tag 流水线 checkout 出来的样子：干净、HEAD 打着 tag、origin/main 包含它
  git(root, ['init', '-q', '-b', 'main'])
  git(root, ['add', '.'])
  git(root, ['commit', '-qm', `chore: 准备 ${version} 发布`])
  git(root, ['tag', 'v' + version])
  git(root, ['update-ref', 'refs/remotes/origin/main', 'HEAD'])
  const env = { ...process.env, MONKEYAI_UPDATE_BASE_URL: updateRoot }
  for (const name of ['CSC_LINK', 'APPLE_API_KEY_P8', 'APPLE_API_KEY_ID', 'APPLE_API_ISSUER', 'APPLE_ID', 'APPLE_APP_SPECIFIC_PASSWORD', 'APPLE_TEAM_ID', 'MONKEYAI_OHMYAGENT_SRC']) env[name] = ''
  const command = [join(scripts, 'release-preflight.mjs'), 'v' + version, '--linux', '--x64']
  const valid = spawnSync(process.execPath, command, { cwd: root, env, encoding: 'utf8' })
  assert.ifError(valid.error)
  assert.equal(valid.status, 0, valid.stderr)
  assert.match(valid.stdout, /发布配置校验通过/)
  assert.ok(!(valid.stdout + valid.stderr).includes(updateRoot))
  const missing = spawnSync(process.execPath, command, { cwd: root, env: { ...env, MONKEYAI_UPDATE_BASE_URL: '' }, encoding: 'utf8' })
  assert.equal(missing.status, 1)
  assert.match(missing.stderr, /MONKEYAI_UPDATE_BASE_URL/)
  writeFileSync(join(root, 'stray.bin'), 'left over from another branch')
  const untracked = spawnSync(process.execPath, command, { cwd: root, env, encoding: 'utf8' })
  assert.equal(untracked.status, 1)
  assert.match(untracked.stderr, /未跟踪的文件.*stray\.bin/)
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
  for (const file of ['release-preflight.test.mjs', 'package-ci.test.mjs', 'release-gate.test.mjs', 'package-manifest.test.mjs', 'toolchains.test.mjs', 'build-info.test.mjs', 'release.test.mjs']) {
    assert.ok(packageJson.scripts['test:package'].includes('scripts/' + file), `test:package 缺少 ${file}`)
  }
})

test('the release workflow fetches history and tags for the gate, pins toolchains, and does not restore caches', () => {
  const workflow = load(readFileSync(new URL('../.github/workflows/desktop.yml', import.meta.url), 'utf8'))
  const steps = workflow.jobs.build.steps
  const checkout = steps.find(step => step.uses?.startsWith('actions/checkout@'))
  assert.equal(checkout.with['fetch-depth'], 0, '发行门禁要比对所有 tag 和 origin/main')
  assert.equal(checkout.with['fetch-tags'], true)
  const node = steps.find(step => step.uses?.startsWith('actions/setup-node@'))
  assert.equal(node.with['node-version-file'], '.nvmrc')
  const pnpm = steps.find(step => step.uses?.startsWith('pnpm/action-setup@'))
  assert.equal(pnpm.with.cache, false, '发行任务不恢复主干 CI 写入的依赖缓存')
  const go = steps.find(step => step.uses?.startsWith('actions/setup-go@'))
  assert.equal(go.with['go-version-file'], 'apps/runtime/go.mod', 'Go 版本来自 go.mod 的 toolchain 行')
  assert.equal(go.with['check-latest'], true)
  assert.equal(go.with.cache, false)
  assert.equal(go.with['cache-dependency-path'], undefined)
  const rust = steps.find(step => step.run?.includes('rustup toolchain install'))
  assert.ok(rust, '发行任务要按 rust-toolchain.toml 安装固定的 Rust')
  assert.ok(rust.run.includes('vendor/docserver/office-preview-server/rust-toolchain.toml'))
  assert.ok(steps.indexOf(rust) < steps.indexOf(steps.find(step => step.run?.includes('scripts/package-ci.mjs'))))
  const signatures = steps.find(step => step.name === 'Verify Windows code signatures')
  assert.ok(signatures.run.includes('office-preview-server.exe'), 'Windows 签名核验要覆盖全部随包程序')
  assert.ok(!signatures.run.includes('skipping'), 'Windows 发行包必须签名，核验不再有"没配证书就跳过"的分支')
  // Windows 签名走公司签名平台：令牌只进打包步骤的环境；证书文件那条路不再配置
  const build = steps.find(step => step.run?.includes('scripts/package-ci.mjs'))
  assert.equal(build.env.WIN_SIGN_SERVER, "${{ matrix.platform == 'win' && secrets.WIN_SIGN_SERVER || '' }}")
  assert.equal(build.env.WIN_SIGN_TOKEN, "${{ matrix.platform == 'win' && secrets.WIN_SIGN_TOKEN || '' }}")
  assert.ok(!readFileSync(new URL('../.github/workflows/desktop.yml', import.meta.url), 'utf8').includes('WIN_CSC'), 'Windows 不再用证书文件签名')
})

test('daily CI runs the packaging tests on Windows too, uses the pinned Go, and scans dependencies for known vulnerabilities', () => {
  const ci = load(readFileSync(new URL('../.github/workflows/ci.yml', import.meta.url), 'utf8'))
  const runs = job => job.steps.map(step => step.run ?? '')
  assert.ok(runs(ci.jobs.windows).includes('pnpm test:package'), 'Windows 不跑 test:package，tag 流水线的 Windows 任务就会在本地绿、CI 红')
  assert.ok(runs(ci.jobs.quality).includes('pnpm test:package'))
  for (const job of [ci.jobs.integration, ci.jobs.windows]) {
    const go = job.steps.find(step => step.uses?.startsWith('actions/setup-go@'))
    assert.equal(go.with['go-version-file'], 'apps/runtime/go.mod')
    assert.equal(go.with['check-latest'], true)
  }
  const scan = runs(ci.jobs.integration).join('\n')
  assert.ok(scan.includes('govulncheck'), '日常 CI 要扫 Go 的已知漏洞')
  assert.ok(scan.includes('cargo audit'), '日常 CI 要扫 Rust 依赖的已知漏洞')
  const pinned = parseGoToolchain(readFileSync(new URL('../apps/runtime/go.mod', import.meta.url), 'utf8'))
  assert.match(pinned, /^go\d+\.\d+\.\d+$/)
})
