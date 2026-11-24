/**
 * [INPUT]: 本地 Go 模块依赖图、锁定工具链、xterm 许可与 esbuild 输出夹具。
 * [OUTPUT]: 验证办公专家的精确本地识别、嵌套许可及设计 JS 所用 npm 包的许可归集。
 * [POS]: runtime 许可收集回归；不联网下载测试依赖。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildRuntimeLicenses, bundledNpmNotices } from './runtime-licenses.mjs'
import { goEnvironment } from './toolchains.mjs'

const project = fileURLToPath(new URL('..', import.meta.url))
const officeModule = 'github.com/chaitin/MonkeyAI/office-expert'
const thirdPartyModule = 'example.com/third-party'

function fixture(t, { name = officeModule, localPath = 'packages/office-expert', license = 'Third-party license' } = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'monkeyai-runtime-licenses-')))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const write = (path, contents) => {
    const file = join(root, path)
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, contents)
  }
  write('apps/runtime/go.mod', [
    'module example.com/runtime', '', 'go 1.26.0', '',
    'require (', '  ' + name + ' v0.0.0', '  ' + thirdPartyModule + ' v0.0.0 // indirect', ')', '',
    'replace ' + name + ' => ../../' + localPath,
    'replace ' + thirdPartyModule + ' => ../../third-party', '',
  ].join('\n'))
  write('apps/runtime/cmd/monkeyai-runtime/main.go', 'package main\nimport _ "' + name + '"\nfunc main() {}\n')
  write(localPath + '/go.mod', 'module ' + name + '\n\ngo 1.26.0\n\nrequire ' + thirdPartyModule + ' v0.0.0\n')
  write(localPath + '/bundle.go', 'package officeexpert\nimport _ "' + thirdPartyModule + '"\n')
  write('third-party/go.mod', 'module ' + thirdPartyModule + '\n\ngo 1.26.0\n')
  write('third-party/library.go', 'package library\n')
  if (license !== null) write('third-party/LICENSE', license)
  write('build/toolchains/terminal-vt.lock.json', readFileSync(join(project, 'build/toolchains/terminal-vt.lock.json')))
  write('apps/runtime/internal/terminal/vt/assets/LICENSE.xterm', readFileSync(join(project, 'apps/runtime/internal/terminal/vt/assets/LICENSE.xterm')))
  const directory = join(root, 'output')
  const build = () => buildRuntimeLicenses(root, {
    directory,
    env: goEnvironment(project, { ...process.env, GOWORK: 'off', GOPROXY: 'off' }),
  })
  return { root, write, directory, build }
}

test('仅排除本地办公专家，仍收集其传递依赖和嵌套许可', t => {
  const { root, write, directory, build } = fixture(t)
  write('third-party/nested/NOTICE', 'Nested third-party notice')
  const result = build()
  const contents = readFileSync(join(directory, result.file), 'utf8')
  assert.deepEqual(result.modules, [thirdPartyModule + '@v0.0.0'])
  assert.ok(!contents.includes(officeModule))
  assert.ok(!contents.includes(root))
  assert.match(contents, /Third-party license/)
  assert.match(contents, /nested\/NOTICE/)
  assert.match(contents, /Nested third-party notice/)
  assert.match(contents, /===== Go go/)
  assert.match(contents, /===== xterm\.js /)
  assert.equal(result.sha256, createHash('sha256').update(contents).digest('hex'))
})

for (const [label, options, missing] of [
  ['办公专家的传递依赖缺许可仍拒绝', { license: null }, thirdPartyModule],
  ['办公专家的传递依赖许可为空仍拒绝', { license: '' }, thirdPartyModule + '/LICENSE'],
  ['同名模块来自其他目录不能豁免', { localPath: 'external/office-expert' }, officeModule],
  ['预期目录中的其他模块不能豁免', { name: 'example.com/other' }, 'example.com/other'],
  ['同仓库的未登记模块不能豁免', { name: 'github.com/chaitin/MonkeyAI/other', localPath: 'packages/other' }, 'github.com/chaitin/MonkeyAI/other'],
]) {
  test(label, t => {
    const { build } = fixture(t, options)
    assert.throws(build, error => {
      assert.ok(error.message.includes(missing), error.message)
      assert.match(error.message, /Runtime dependency has no license|Empty runtime license/)
      return true
    })
  })
}

test('设计许可只统计进入 JS 输出的 npm 包，重复模块与探针共用同一项', t => {
  const project = mkdtempSync(join(tmpdir(), 'runtime-design-notices-'))
  t.after(() => rmSync(project, { recursive: true, force: true }))
  const relative = 'node_modules/.pnpm/sdk@1/node_modules/@example/sdk'
  const directory = join(project, relative)
  mkdirSync(directory, { recursive: true })
  writeFileSync(join(directory, 'package.json'), JSON.stringify({ name: '@example/sdk', version: '1.0.0' }))
  writeFileSync(join(directory, 'LICENSE'), 'SDK terms')
  const input = { bytesInOutput: 17 }
  const metafile = { outputs: { 'design.cjs': { inputs: {
    [relative + '/dist/main.js']: input,
    [relative + '/dist/sub.js']: input,
    'node_modules/unused/index.js': { bytesInOutput: 0 },
    'apps/design-provider/src/index.ts': input,
  } } } }
  assert.deepEqual(bundledNpmNotices(project, [metafile, metafile]), ['\n--- @example/sdk@1.0.0/LICENSE ---\nSDK terms'])
})
