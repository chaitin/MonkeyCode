/**
 * [INPUT]: 依赖版本规则、版本命令与临时工作区。
 * [OUTPUT]: 验证日期合法性、递增顺序与版本文件写入边界。
 * [POS]: 版本准备回归；无效输入不能修改已有发行版本。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { nextVersion, runVersionCommand } from './version.mjs'
import { compareVersions, isValidVersion, parseVersion } from './version-format.mjs'

const at = text => new Date(`${text}T12:00:00Z`)

test('versions follow the date, bump the daily counter, and accept explicit dates, counters and versions', () => {
  assert.equal(nextVersion({ current: '26.903.4', now: at('2026-09-04') }), '26.904.1')
  assert.equal(nextVersion({ current: '26.904.1', now: at('2026-09-04') }), '26.904.2')
  assert.equal(nextVersion({ current: '26.904.2', now: at('2026-10-04') }), '26.1004.1')
  assert.equal(nextVersion({ current: '0.1.0', now: at('2026-01-01') }), '26.101.1', 'a non-date version starts the counter at 1')
  assert.equal(nextVersion({ current: '26.904.2', argument: '2026-09-04' }), '26.904.3')
  assert.equal(nextVersion({ current: '26.904.2', argument: '2026-09-05', build: '7' }), '26.905.7')
  assert.equal(nextVersion({ current: '26.904.2', argument: 'v26.910.4' }), '26.910.4')
  assert.equal(nextVersion({ current: '26.904.2', argument: '26.910.4' }), '26.910.4')
})

test('versions stay monotonic across months and years under semver comparison', () => {
  const sequence = ['26.101.1', '26.131.9', '26.201.1', '26.930.3', '26.1001.1', '26.1231.2', '27.101.1']
  for (let i = 1; i < sequence.length; i++) assert.equal(compareVersions(sequence[i - 1], sequence[i]), -1, `${sequence[i - 1]} < ${sequence[i]}`)
  assert.equal(compareVersions('26.904.2', 'v26.904.2'), 0)
  assert.equal(compareVersions('26.904.10', '26.904.9'), 1, 'counters compare numerically, not lexically')
})

test('inputs the CI would reject are refused before anything is written', () => {
  for (const argument of ['v26.0904.1', 'v26.904.0', 'v26.904.01', 'v01.904.1', 'v26.904', '26.904.1.2']) {
    assert.throws(() => nextVersion({ current: '26.904.1', argument }), /无法识别的参数/, argument)
  }
  for (const argument of ['v26.231.1', 'v26.229.1', 'v26.1301.1', 'v26.904.65536']) {
    assert.throws(() => nextVersion({ current: '26.904.1', argument }), /版本不像日期/, argument)
  }
  for (const argument of ['2026-02-31', '2026-02-29', '2026-13-01']) {
    assert.throws(() => nextVersion({ current: '26.904.1', argument }), /无法识别的日期/, argument)
  }
  for (const build of ['0', '-1', '1.5', 'seven', '65536']) {
    assert.throws(() => nextVersion({ current: '26.904.1', argument: '2026-09-04', build }), /构建序号不合法/, build)
  }
  assert.throws(() => nextVersion({ current: '26.904.1', argument: 'v26.904.3', build: '2' }), /--build/)
  // 解析与校验的边界和 verify-release 一致
  assert.equal(parseVersion('v26.910.4').version, '26.910.4')
  assert.equal(parseVersion('26.0910.4'), null)
  assert.equal(isValidVersion(parseVersion('26.229.1')), false)
  assert.equal(isValidVersion(parseVersion('28.229.1')), true, '2028 is a leap year')
})

test('the command rewrites only the desktop package version inside the given root', t => {
  const root = mkdtempSync(join(tmpdir(), 'monkeyai-version-test-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  mkdirSync(join(root, 'apps/desktop'), { recursive: true })
  const file = join(root, 'apps/desktop/package.json')
  writeFileSync(file, JSON.stringify({ name: '@monkeyai/desktop', version: '26.904.2', buildVersion: 'stale' }, null, 2) + '\n')
  assert.equal(runVersionCommand(['--print'], root), '26.904.2')
  assert.match(runVersionCommand(['v26.910.4'], root), /26\.904\.2 -> 26\.910\.4/)
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { name: '@monkeyai/desktop', version: '26.910.4' })
  assert.match(runVersionCommand(['2026-09-10'], root), /-> 26\.910\.5/)
  assert.throws(() => runVersionCommand(['v26.231.1'], root), /版本不像日期/)
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).version, '26.910.5', 'a rejected input leaves the file alone')
})
