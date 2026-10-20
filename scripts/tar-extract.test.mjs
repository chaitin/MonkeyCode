/**
 * [INPUT]: 依赖系统 tar、临时目录与一个最小归档。
 * [OUTPUT]: 验证 extractArchive 在盘符样式路径下解压、按成员筛选，并能跳过符号链接。
 * [POS]: Win7 解包助手回归；防止改回 `tar -C <绝对路径>`，也防止符号链接重新让 Windows 解包失败。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { extractArchive, symlinkMembers } from './tar-extract.mjs'

/**
 * 造一个目标目录，名字带 `C:\...` 这种盘符样式。Linux 上反斜杠是普通字符，
 * 因此可以在任何平台复现 Windows 的失败条件：tar 会把含冒号的参数当成远程归档。
 */
function windowsishDirectory() {
  const base = mkdtempSync(join(tmpdir(), 'monkeyai-tar-'))
  const destination = join(base, 'C:\\Users\\nope')
  mkdirSync(destination, { recursive: true })
  return { base, destination }
}

function makeArchive(base) {
  const source = join(base, 'tree')
  mkdirSync(join(source, 'package/deps'), { recursive: true })
  writeFileSync(join(source, 'package/keep.txt'), 'keep')
  writeFileSync(join(source, 'package/drop.txt'), 'drop')
  writeFileSync(join(source, 'package/deps/LICENSE'), 'license')
  const archive = join(base, 'payload.tar.gz')
  execFileSync('tar', ['-czf', archive, '-C', base, 'tree'])
  return archive
}

test('目标路径带盘符样式时仍能解压', () => {
  const { base, destination } = windowsishDirectory()
  const archive = makeArchive(base)
  extractArchive(archive, destination)
  assert.equal(readFileSync(join(destination, 'tree/package/keep.txt'), 'utf8'), 'keep')
})

test('只解出指定的成员', () => {
  const { base, destination } = windowsishDirectory()
  const archive = makeArchive(base)
  extractArchive(archive, destination, { members: ['tree/package/deps/LICENSE'] })
  assert.ok(existsSync(join(destination, 'tree/package/deps/LICENSE')))
  assert.equal(existsSync(join(destination, 'tree/package/keep.txt')), false)
})

test('跳过符号链接（Windows runner 没有建链接的权限）', t => {
  const { base, destination } = windowsishDirectory()
  const source = join(base, 'linked')
  mkdirSync(join(source, 'pkg/brew'), { recursive: true })
  writeFileSync(join(source, 'pkg/brew/formula.rb'), 'ruby')
  try {
    symlinkSync('pkg/brew', join(source, 'HomebrewFormula'))
  } catch {
    return t.skip('当前用户/平台不允许创建符号链接，无法构造夹具')
  }
  const archive = join(base, 'linked.tar.gz')
  execFileSync('tar', ['-czf', archive, '-C', base, 'linked'])

  assert.deepEqual(symlinkMembers(archive), ['linked/HomebrewFormula'])
  extractArchive(archive, destination, { skipSymlinks: true })
  assert.equal(existsSync(join(destination, 'linked/HomebrewFormula')), false)
  assert.equal(readFileSync(join(destination, 'linked/pkg/brew/formula.rb'), 'utf8'), 'ruby')

  // 不跳过时链接照常解开：默认行为不能被改动影响
  const other = windowsishDirectory()
  extractArchive(archive, other.destination)
  assert.equal(readFileSync(join(other.destination, 'linked/HomebrewFormula/formula.rb'), 'utf8'), 'ruby')
})
