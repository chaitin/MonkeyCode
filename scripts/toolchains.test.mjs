/**
 * [INPUT]: 依赖 go.mod、rust-toolchain.toml 与 go version 的输出格式。
 * [OUTPUT]: 验证 Go 模块与二进制版本、日常 CI 在离线测试和扫描前准备工具链，以及 Runtime 发行编译器的安装。
 * [POS]: 工具链固定回归；版本漂移或漏改其中一处在这里失败。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { ensureRustToolchain } from './office-preview-server.mjs'
import { GO_MODULES, RUST_TOOLCHAIN_FILE, goBinaryVersion, goEnvironment, goToolchainProblems, parseGoBinaryVersion, parseGoToolchain, parseRustChannel, pinnedGoToolchain, pinnedRustChannel } from './toolchains.mjs'

const project = fileURLToPath(new URL('..', import.meta.url))

test('every Go module pins the same toolchain and the Rust crate pins an exact channel', () => {
  const versions = GO_MODULES.map(module => parseGoToolchain(readFileSync(new URL('../' + module, import.meta.url), 'utf8')))
  assert.match(versions[0], /^go\d+\.\d+\.\d+$/)
  assert.deepEqual(new Set(versions).size, 1, `各 go.mod 的 toolchain 行必须一致：${versions.join(' / ')}`)
  assert.equal(pinnedGoToolchain(project), versions[0])
  assert.equal(goEnvironment(project, { PATH: '/bin' }).GOTOOLCHAIN, versions[0])
  assert.equal(goEnvironment(project, { PATH: '/bin' }).PATH, '/bin')
  assert.match(pinnedRustChannel(project), /^\d+\.\d+\.\d+$/, `${RUST_TOOLCHAIN_FILE} 必须固定到具体版本，不能是 stable`)
})

test('CI 在离线打包测试和漏洞扫描前准备并导出锁定的 Go 工具链', { skip: process.platform === 'win32' }, t => {
  const { load } = createRequire(new URL('../apps/desktop/package.json', import.meta.url))('js-yaml')
  const { quality, integration } = load(readFileSync(new URL('../.github/workflows/ci.yml', import.meta.url), 'utf8')).jobs
  const prepare = quality.steps.findIndex(step => step.name === 'Prepare pinned Go toolchain')
  assert.ok(prepare >= 0 && prepare < quality.steps.findIndex(step => step.run === 'pnpm test:package'))
  const steps = integration.steps
  const index = steps.findIndex(step => step.name === 'Prepare pinned Go toolchain')
  assert.ok(index >= 0, 'integration 缺少工具链准备步骤')
  assert.equal(steps[index].run, quality.steps[prepare].run)
  for (const name of ['Test the Go runtime', 'Test the DPAPI decryptor', 'Scan Go modules for known vulnerabilities', 'Scan the pinned engine for known vulnerabilities', 'Build the pinned engine and runtime']) {
    assert.ok(steps.findIndex(step => step.name === name) > index, name + ' 必须使用已固定的工具链')
  }
  const temporary = mkdtempSync(join(tmpdir(), 'monkeyai-ci-toolchain-'))
  t.after(() => rmSync(temporary, { recursive: true, force: true }))
  const environment = join(temporary, 'github-env')
  const recordGo = `go() { printf '%s %s\\n' "$GOTOOLCHAIN" "$*"; }`
  const child = spawnSync('sh', ['-e', '-c', recordGo + '\n' + steps[index].run], {
    cwd: project,
    encoding: 'utf8',
    env: { ...process.env, GOTOOLCHAIN: 'go1.27.1', GITHUB_ENV: environment },
  })
  assert.ifError(child.error)
  assert.equal(child.status, 0, child.stderr)
  assert.equal(child.stdout, pinnedGoToolchain(project) + ' version\n')
  assert.equal(readFileSync(environment, 'utf8'), 'GOTOOLCHAIN=' + pinnedGoToolchain(project) + '\n')
})

test('Runtime 工作流在离线许可测试前安装发行编译器', { skip: process.platform === 'win32' }, t => {
  const { load } = createRequire(new URL('../apps/desktop/package.json', import.meta.url))('js-yaml')
  const steps = load(readFileSync(new URL('../.github/workflows/ci.yml', import.meta.url), 'utf8')).jobs['runtime-test'].steps
  const read = steps.findIndex(step => step.id === 'go-toolchain')
  const install = steps.findIndex(step => step.uses?.startsWith('actions/setup-go@'))
  const check = steps.findIndex(step => step.run?.includes('scripts/runtime-licenses.test.mjs'))
  assert.ok(read >= 0 && read < install && install < check)
  assert.equal(steps[install].with['go-version'], '${{ steps.go-toolchain.outputs.version }}')
  const temporary = mkdtempSync(join(tmpdir(), 'monkeyai-runtime-toolchain-'))
  t.after(() => rmSync(temporary, { recursive: true, force: true }))
  const output = join(temporary, 'github-output')
  const child = spawnSync('sh', ['-e', '-c', steps[read].run], {
    cwd: project, encoding: 'utf8', env: { ...process.env, GITHUB_OUTPUT: output },
  })
  assert.ifError(child.error)
  assert.equal(child.status, 0, child.stderr)
  assert.equal(readFileSync(output, 'utf8'), 'version=' + pinnedGoToolchain(project).slice(2) + '\n')
})

test('installed pinned Rust is reused without network installation', () => {
  const calls = []
  assert.equal(ensureRustToolchain('1.89.0', (command, args) => { calls.push([command, args]) }), true)
  assert.deepEqual(calls, [['rustup', ['run', '1.89.0', 'rustc', '--version']]])
})

test('missing pinned Rust is installed without swallowing installation failures', () => {
  const calls = []
  assert.equal(ensureRustToolchain('1.89.0', (command, args) => {
    calls.push([command, args])
    if (args[0] === 'run') throw new Error('toolchain not installed')
  }), true)
  assert.deepEqual(calls[1], ['rustup', ['toolchain', 'install', '1.89.0', '--profile', 'minimal', '--no-self-update']])
  const unavailable = Object.assign(new Error('rustup unavailable'), { code: 'ENOENT' })
  assert.equal(ensureRustToolchain('1.89.0', () => { throw unavailable }), false)
  const network = new Error('network unavailable')
  assert.throws(() => ensureRustToolchain('1.89.0', (_command, args) => { if (args[0] === 'run') throw new Error('not installed'); throw network }), error => error === network)
})

test('toolchain files are parsed strictly', () => {
  assert.equal(parseGoToolchain('module x\n\ngo 1.24.0\n\ntoolchain go1.26.9\n'), 'go1.26.9')
  assert.equal(parseGoToolchain('module x\n\ngo 1.24.0\n'), null)
  assert.equal(parseGoToolchain('// toolchain go1.26.9\n'), null)
  assert.equal(parseRustChannel('[toolchain]\nchannel = "1.89.0"\nprofile = "minimal"\n'), '1.89.0')
  assert.equal(parseRustChannel('[toolchain]\nprofile = "minimal"\n'), null)
  assert.equal(parseGoBinaryVersion('apps/desktop/resources/bin/mac-arm64/monkeyai-runtime: go1.26.9'), 'go1.26.9')
  assert.equal(parseGoBinaryVersion('bin/ohmyagent.exe: go1.26.9\n\tpath\tgithub.com/chaitin/ohmyagent/cmd/ohmyagent\n'), 'go1.26.9')
  assert.equal(parseGoBinaryVersion('bin/x: go1.27rc1'), 'go1.27rc1')
  assert.equal(parseGoBinaryVersion('bin/x: not a Go executable'), null)
})

test('binaries built by another compiler are reported against the pinned toolchain', () => {
  const expected = pinnedGoToolchain(project)
  const run = (command, args) => {
    assert.equal(command, 'go')
    assert.deepEqual(args.slice(0, 1), ['version'])
    return `${args[1]}: ${args[1].endsWith('stale') ? 'go1.26.5' : expected}\n`
  }
  assert.equal(goBinaryVersion(project, '/bin/fresh', run), expected)
  assert.deepEqual(goToolchainProblems(project, ['/bin/fresh', '/bin/also-fresh'], run), [])
  assert.deepEqual(goToolchainProblems(project, ['/bin/fresh', '/bin/stale'], run), [`/bin/stale 由 go1.26.5 编译，固定的工具链是 ${expected}`])
  assert.throws(() => goBinaryVersion(project, '/bin/broken', () => '/bin/broken: not a Go executable'), /读不出/)
})
