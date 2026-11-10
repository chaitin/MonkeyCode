/**
 * [INPUT]: 依赖发行预检、临时版本目录、临时 git 仓库和真实 workflow 配置。
 * [OUTPUT]: 验证发行门禁、必填 runtime 公钥、凭据隔离、归档选择、工具链与缓存，以及 Linux smoke 的 sandbox 作用域。
 * [POS]: tag 发行的契约回归；配置错误必须早于构建失败。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import { generateKeyPairSync } from 'node:crypto'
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
const runtimePublicKey = generateKeyPairSync('ed25519').publicKey.export({ type: 'spki', format: 'pem' })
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
    const environment = { MONKEYAI_UPDATE_BASE_URL: updateRoot, MONKEYAI_RUNTIME_PUBLIC_KEY: runtimePublicKey, ...(os === 'mac' ? { CSC_LINK: 'fixture-certificate' } : {}), ...(os === 'win' ? { WIN_SIGN_SERVER: 'https://sign.example.test', WIN_SIGN_TOKEN: 'fixture-token' } : {}) }
    const original = structuredClone(environment)
    assert.equal(validateReleaseEnvironment(environment, target), `${updateRoot}/${os}/${arch}/`)
    assert.deepEqual(await verifyReleasePreflight(root, 'v' + version, ['--' + os, '--' + arch], environment, { git: cleanGit }), { version, os, arch })
    assert.deepEqual(environment, original)
    for (const value of [undefined, '', '   ', 'http://updates.example.test', 'https://user:secret@example.test']) {
      await assert.rejects(verifyReleasePreflight(root, 'v' + version, ['--' + os, '--' + arch], { ...environment, MONKEYAI_UPDATE_BASE_URL: value }, { git: cleanGit }), /MONKEYAI_UPDATE_BASE_URL/)
    }
    for (const value of [undefined, '', '   ', 'invalid-key']) {
      await assert.rejects(verifyReleasePreflight(root, 'v' + version, ['--' + os, '--' + arch, '--unsigned'], { ...environment, MONKEYAI_RUNTIME_PUBLIC_KEY: value }, { git: cleanGit }), /MONKEYAI_RUNTIME_PUBLIC_KEY/)
    }
    assert.deepEqual(readdirSync(root).sort(), ['apps', 'release-notes'])
  })
}

test('formal release preflight rejects missing Mac signing, missing Windows signing platform, and local-only packaging modes', async t => {
  const root = fixture(t)
  const environment = { MONKEYAI_UPDATE_BASE_URL: updateRoot, MONKEYAI_RUNTIME_PUBLIC_KEY: runtimePublicKey }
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
  const environment = { MONKEYAI_UPDATE_BASE_URL: updateRoot, MONKEYAI_RUNTIME_PUBLIC_KEY: runtimePublicKey }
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
  for (const file of ['release-preflight.mjs', 'verify-release.mjs', 'version-format.mjs', 'package-config.mjs', 'win-sign.mjs', 'notarization.mjs', 'release-gate.mjs', 'is-main.mjs', 'runtime-installer-config.mjs', 'runtime-release.mjs']) {
    copyFileSync(new URL('./' + file, import.meta.url), join(scripts, file))
  }
  // tag 流水线 checkout 出来的样子：干净、HEAD 打着 tag、origin/main 包含它
  git(root, ['init', '-q', '-b', 'main'])
  git(root, ['add', '.'])
  git(root, ['commit', '-qm', `chore: 准备 ${version} 发布`])
  git(root, ['tag', 'v' + version])
  git(root, ['update-ref', 'refs/remotes/origin/main', 'HEAD'])
  const env = { ...process.env, MONKEYAI_UPDATE_BASE_URL: updateRoot, MONKEYAI_RUNTIME_PUBLIC_KEY: runtimePublicKey }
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
  const missingKey = spawnSync(process.execPath, command, { cwd: root, env: { ...env, MONKEYAI_RUNTIME_PUBLIC_KEY: '' }, encoding: 'utf8' })
  assert.equal(missingKey.status, 1)
  assert.match(missingKey.stderr, /MONKEYAI_RUNTIME_PUBLIC_KEY/)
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
  assert.deepEqual(Object.keys(preflight.env).filter(key => key.endsWith('UPDATE_BASE_URL')), ['MONKEYAI_UPDATE_BASE_URL'])
  assert.ok(preflight.run.includes('"$GITHUB_REF_NAME"'))
  assert.ok(preflight.run.includes('${{ matrix.target }}'))
  assert.ok(build.run.includes('${{ matrix.target }}'))
  assert.equal(install.env, undefined, 'installation does not receive signing credentials')
  assert.equal(workflow.env.MONKEYAI_RUNTIME_PUBLIC_KEY, '${{ vars.MONKEYAI_RUNTIME_PUBLIC_KEY }}')
  const ohos = workflow.jobs.ohos
  const ohosCheck = ohos.steps.find(step => step.name === 'Check runtime installer configuration')
  assert.ok(ohosCheck?.run.includes('runtimeInstallerConfig(process.env, { required:true })'))
  assert.ok(ohos.steps.indexOf(ohosCheck) < ohos.steps.findIndex(step => step.name === 'Install'))
  assert.equal(ohos.env.MONKEYAI_UPDATE_BASE_URL, '${{ secrets.MONKEYAI_UPDATE_BASE_URL || vars.MONKEYAI_UPDATE_BASE_URL }}')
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
  assert.equal(build.env.WIN_SIGN_SERVER, "${{ steps.signing.outputs.unsigned != 'true' && matrix.platform == 'win' && secrets.WIN_SIGN_SERVER || '' }}")
  assert.equal(build.env.WIN_SIGN_TOKEN, "${{ steps.signing.outputs.unsigned != 'true' && matrix.platform == 'win' && secrets.WIN_SIGN_TOKEN || '' }}")
  assert.ok(!readFileSync(new URL('../.github/workflows/desktop.yml', import.meta.url), 'utf8').includes('WIN_CSC'), 'Windows 不再用证书文件签名')
})

test('未签名预检仅豁免签名公证，保留版本、来源与更新地址门禁', async t => {
  const root = fixture(t)
  const environment = { MONKEYAI_UPDATE_BASE_URL: updateRoot, MONKEYAI_RUNTIME_PUBLIC_KEY: runtimePublicKey, APPLE_API_KEY_P8: 'invalid', WIN_SIGN_SERVER: 'invalid' }
  for (const os of ['mac', 'win', 'linux']) {
    const args = ['--' + os, '--x64', '--unsigned']
    assert.deepEqual(await verifyReleasePreflight(root, 'v' + version, args, environment, { git: cleanGit }), { version, os, arch: 'x64' })
    await assert.rejects(verifyReleasePreflight(root, 'v26.910.5', args, environment, { git: cleanGit }), /版本.*不一致/)
    await assert.rejects(verifyReleasePreflight(root, 'v' + version, args, { ...environment, MONKEYAI_UPDATE_BASE_URL: '' }, { git: cleanGit }), /MONKEYAI_UPDATE_BASE_URL/)
    for (const mode of ['--dir', '--no-update']) await assert.rejects(verifyReleasePreflight(root, 'v' + version, [...args, mode], environment, { git: cleanGit }), /tag 发行不接受/)
    await assert.rejects(verifyReleasePreflight(root, 'v' + version, args, { ...environment, MONKEYAI_OHMYAGENT_SRC: '/tmp/engine' }, { git: cleanGit }), /MONKEYAI_OHMYAGENT_SRC/)
    const dirty = (project, command) => command[0] === 'status' ? ' M tracked' : cleanGit(project, command)
    await assert.rejects(verifyReleasePreflight(root, 'v' + version, args, environment, { git: dirty }), /未提交/)
    const higher = (project, command) => command[0] === 'tag' && command[1] === '--list' ? 'v26.911.1' : cleanGit(project, command)
    await assert.rejects(verifyReleasePreflight(root, 'v' + version, args, environment, { git: higher }), /更高的版本/)
    const outsideMain = (project, command) => {
      if (command[0] === 'merge-base') throw new Error('outside main')
      return cleanGit(project, command)
    }
    await assert.rejects(verifyReleasePreflight(root, 'v' + version, args, environment, { git: outsideMain }), /origin\/main/)
  }
})

test('签名模式由凭据探测决定，matrix 只强制 macOS 未签名，双架构使用 ARM64 runner', () => {
  const workflow = load(readFileSync(new URL('../.github/workflows/desktop.yml', import.meta.url), 'utf8'))
  const job = workflow.jobs.build
  assert.equal(job.strategy.matrix.include.length, 5)
  for (const target of job.strategy.matrix.include) {
    // 没有目标强制未签名：是否签名一律由 signing-mode.mjs 按凭据判定
    assert.equal(target.unsigned, false, `${target.artifact} 不该强制 unsigned`)
    if (target.platform === 'mac') assert.deepEqual(target.os, ['self-hosted', 'macOS', 'ARM64'])
  }
  const steps = job.steps
  assert.equal(steps.find(step => step.id === 'signing').if, "matrix.flavor != 'win7'", 'Win7 保留严格签名，不参与缺凭据时的自动降级')
  const preflight = steps.find(step => step.run?.includes('scripts/release-preflight.mjs'))
  const build = steps.find(step => step.run?.includes('scripts/package-ci.mjs'))
  // 签名模式先由 signing-mode.mjs 判定并写进 output，后续步骤一律读它，不再直接看 matrix.unsigned
  const signing = steps.find(step => step.id === 'signing')
  assert.ok(signing, '需要一个先判定签名模式的步骤')
  assert.ok(signing.run.includes('scripts/signing-mode.mjs'))
  assert.equal(steps.indexOf(signing) < steps.indexOf(preflight), true, '判定要早于预检')
  assert.ok(!signing.run.includes('--unsigned'), '判定步骤不自己加参数，只产出 output')
  for (const step of [preflight, build]) assert.ok(step.run.includes("${{ steps.signing.outputs.unsigned == 'true' && '--unsigned' || '' }}"))
  const rust = steps.find(step => step.name === 'Install the pinned Rust toolchain')
  assert.ok(rust.run.includes('rustup target add x86_64-apple-darwin --toolchain "$channel"'))
  const electron = steps.find(step => step.name === 'Prepare x64 Electron smoke runtime')
  const node = steps.find(step => step.name === 'Use x64 Node for mac-x64 smoke')
  assert.equal(electron.if, "matrix.artifact == 'mac-x64'")
  assert.equal(node.if, electron.if)
  assert.equal(node.with.architecture, 'x64')
  assert.ok(electron.run.includes("arch: 'x64'"))
  assert.ok(electron.run.includes('ELECTRON_OVERRIDE_DIST_PATH='))
  assert.ok(electron.run.includes('ELECTRON_RUN_AS_NODE'))
  assert.ok(steps.indexOf(build) < steps.indexOf(electron))
  assert.ok(steps.indexOf(electron) < steps.indexOf(node))
  for (const name of ['Verify Electron resource runtime', 'Verify blank-window recovery']) {
    const smoke = steps.find(step => step.name === name)
    assert.ok(steps.indexOf(node) < steps.indexOf(smoke))
    // 有 GUI 时照常验证并让失败暴露；只有探测到没有 GUI 才放行这一次失败。
    assert.equal(smoke['continue-on-error'], "${{ steps.desktop-session.outputs.available != 'true' }}")
    assert.equal(smoke.if, "matrix.flavor != 'win7'", '现代平台仍执行原 smoke，Win7 使用独立入口')
  }
  const credentials = Object.entries(build.env).filter(([key]) => /^(CSC_|WIN_SIGN_|APPLE_)/.test(key))
  assert.equal(credentials.length, 13)
  for (const [key, expression] of credentials) {
    assert.match(expression, /^\$\{\{ \(?steps\.signing\.outputs\.unsigned != 'true' &&/, key)
    assert.ok(expression.indexOf("steps.signing.outputs.unsigned != 'true'") < expression.search(/secrets\.|vars\./), key)
  }
  assert.equal(steps.find(step => step.name === 'Verify Windows code signatures').if, "${{ steps.signing.outputs.unsigned != 'true' && matrix.platform == 'win' }}")
  assert.equal(steps.find(step => step.uses?.startsWith('actions/upload-artifact@')).with.name, "monkeyai-${{ matrix.artifact }}${{ steps.signing.outputs.unsigned == 'true' && '-unsigned' || '' }}")
})

test('daily CI runs the packaging tests on Windows too, uses the pinned Go, and scans dependencies for known vulnerabilities', () => {
  const ci = load(readFileSync(new URL('../.github/workflows/ci.yml', import.meta.url), 'utf8'))
  const runs = job => job.steps.map(step => step.run ?? '')
  assert.ok(runs(ci.jobs.windows).includes('pnpm test:package'), 'Windows 不跑 test:package，tag 流水线的 Windows 任务就会在本地绿、CI 红')
  assert.ok(runs(ci.jobs.quality).includes('pnpm test:package'))
  // Go 由镜像或 runner 的 toolcache 提供，具体装在哪不再由测试约束；
  // 这里只守住「版本来源是 go.mod 的 toolchain 行」这一条。
  const scan = runs(ci.jobs.integration).join('\n')
  assert.ok(scan.includes('govulncheck'), '日常 CI 要扫 Go 的已知漏洞')
  assert.ok(scan.includes('cargo audit'), '日常 CI 要扫 Rust 依赖的已知漏洞')
  const pinned = parseGoToolchain(readFileSync(new URL('../apps/runtime/go.mod', import.meta.url), 'utf8'))
  assert.match(pinned, /^go\d+\.\d+\.\d+$/)
})

test('desktop 仅 Linux job 容器的两项 smoke 显式关闭测试 sandbox', () => {
  const job = load(readFileSync(new URL('../.github/workflows/desktop.yml', import.meta.url), 'utf8')).jobs.build
  assert.ok(job.container.image.includes("matrix.platform == 'linux'"))
  assert.equal(job.container.options, '--init', '无需增加 SYS_ADMIN 或 privileged 权限')
  assert.equal(job.env?.MONKEYAI_TEST_NO_SANDBOX, undefined)
  assert.ok(!job.steps.some(step => step.name === 'Prepare Linux Electron sandbox'))
  const commands = new Map([
    ['Verify Electron resource runtime', 'smoke:resources'],
    ['Verify blank-window recovery', 'smoke:payload'],
  ])
  for (const step of job.steps) {
    assert.equal(step.env?.MONKEYAI_TEST_NO_SANDBOX, undefined, '开关不能泄漏到整个步骤或打包环境')
    const command = commands.get(step.name)
    if (command) {
      assert.equal(step.run.trim(), `node scripts/desktop-session.mjs --require
          if [[ "\${{ matrix.platform }}" == "linux" ]]; then
            MONKEYAI_TEST_NO_SANDBOX=1 xvfb-run -a pnpm --filter @monkeyai/desktop ${command}
          else
            pnpm --filter @monkeyai/desktop ${command}
          fi`.replace(/^ {10}/gm, ''))
    } else {
      assert.ok(!step.run?.includes('MONKEYAI_TEST_NO_SANDBOX'), step.name)
    }
  }
})

test('desktop 在两项 Electron 冒烟上按 GUI 会话决定是否放行失败', () => {
  const steps = load(readFileSync(new URL('../.github/workflows/desktop.yml', import.meta.url), 'utf8')).jobs.build.steps
  const detection = steps.find(step => step.id === 'desktop-session')
  assert.ok(detection, '需要一个探测桌面会话的步骤')
  assert.equal(detection.run, 'node scripts/desktop-session.mjs')
  assert.equal(detection['continue-on-error'], undefined, '探测步骤自身不能放行失败')
  const smokes = steps.filter(step => ['Verify Electron resource runtime', 'Verify blank-window recovery'].includes(step.name))
  assert.equal(smokes.length, 2)
  for (const smoke of smokes) {
    assert.equal(smoke['continue-on-error'], "${{ steps.desktop-session.outputs.available != 'true' }}", `${smoke.name} 只在无 GUI 时放行`)
    assert.ok(smoke.run.startsWith('node scripts/desktop-session.mjs --require\n'), `${smoke.name} 无 GUI 时要以 rc=1 明确失败`)
    assert.ok(smoke.run.includes('pnpm --filter @monkeyai/desktop smoke:'), `${smoke.name} 保留真实冒烟命令`)
    assert.ok(steps.indexOf(detection) < steps.indexOf(smoke), '探测必须先于冒烟')
  }
  assert.ok(!detection.run.includes('--no-sandbox'))
})

test('desktop 在 WebDAV 与 GitHub artifact 之间二选一，URL 凭据只进上传步骤', () => {
  const job = load(readFileSync(new URL('../.github/workflows/desktop.yml', import.meta.url), 'utf8')).jobs.build
  const steps = job.steps
  const webdav = steps.find(step => step.run?.includes('scripts/artifact-webdav.mjs'))
  const github = steps.find(step => step.uses?.startsWith('actions/upload-artifact@'))
  assert.ok(webdav && github, '两条上传路径都要在')
  assert.equal(webdav.id, 'upload-webdav')
  assert.equal(webdav.if, undefined, '脚本判断 Secret 是否配置，不能在 if 中直接引用 Secret')
  assert.equal(github.if, "${{ steps.upload-webdav.outputs.configured == 'false' }}")
  assert.equal(webdav.run, "node scripts/artifact-webdav.mjs --os ${{ matrix.platform }} --arch ${{ matrix.arch }} ${{ matrix.flavor == 'win7' && '--win7' || '' }}")
  assert.deepEqual(webdav.env, {
    ARTIFACTS_WEBDAV: '${{ secrets.ARTIFACTS_WEBDAV || vars.ARTIFACTS_WEBDAV }}',
    // 默认跳过证书校验（内网 WebDAV 常用自签证书）；显式设成 0 才恢复校验
    ARTIFACTS_WEBDAV_INSECURE: "${{ secrets.ARTIFACTS_WEBDAV_INSECURE || vars.ARTIFACTS_WEBDAV_INSECURE || '1' }}",
    // tag 发行统一落在 release/<tag>/<平台>/<架构>/，与 build.yml 的 tag 分支同一目录
    ARTIFACTS_WEBDAV_PREFIX: 'release',
    ARTIFACTS_WEBDAV_VERSION_DIR: '${{ github.ref_name }}',
  })
  assert.ok(steps.indexOf(webdav) < steps.indexOf(github))
  assert.equal(webdav['continue-on-error'], undefined, '上传失败必须阻断构建')
  assert.equal(steps.some(step => /artifact-oss|aliyun-cli/.test(step.run ?? '')), false)
  assert.equal(job.env?.ARTIFACTS_WEBDAV, undefined, '构建步骤不应获得上传凭据')
  assert.equal(job.env?.ARTIFACTS_WEBDAV_INSECURE, undefined, 'TLS 开关只用于上传步骤')
  for (const step of steps) {
    if (step !== webdav) {
      assert.equal(step.env?.ARTIFACTS_WEBDAV, undefined, `${step.name ?? step.uses} 不该拿到 WebDAV URL`)
      assert.equal(step.env?.ARTIFACTS_WEBDAV_INSECURE, undefined, `${step.name ?? step.uses} 不该拿到 WebDAV TLS 开关`)
    }
  }

  // 矩阵要给出脚本需要的 arch，且与 artifact 名一致
  for (const target of job.strategy.matrix.include) {
    assert.ok(['x64', 'arm64'].includes(target.arch), `${target.artifact} 缺少 arch`)
    assert.ok(target.artifact.endsWith(`-${target.arch}`), `${target.artifact} 与 arch ${target.arch} 不一致`)
  }
})

test('job 级 env 不引用 runner / steps / job 上下文，否则整个 workflow 被判无效', () => {
  // GitHub 只在 job 级 env 放开 github/needs/strategy/matrix/vars/secrets/inputs；
  // 引用 runner 之类会得到 "Invalid workflow file"，而且整个 workflow 一个 job 都不会跑。
  const contexts = /(\b(?:runner|steps|job|env)\.)/
  for (const name of ['ci.yml', 'desktop.yml', 'ci-image.yml']) {
    const workflow = load(readFileSync(new URL(`../.github/workflows/${name}`, import.meta.url), 'utf8'))
    for (const [jobId, job] of Object.entries(workflow.jobs ?? {})) {
      for (const [key, value] of Object.entries(job.env ?? {})) {
        assert.doesNotMatch(String(value), contexts, `${name} 的 ${jobId}.env.${key} 引用了 job 级 env 不允许的上下文`)
      }
    }
  }
})
