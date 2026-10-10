/**
 * [INPUT]: 依赖发行校验器、临时版本文件和发布说明。
 * [OUTPUT]: 验证 tag、桌面版本与非空日志的一致性。
 * [POS]: 发布输入回归；校验过程不改写版本文件。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { verifyRelease } from './verify-release.mjs'

test('release tags must match committed versions and a nonempty release note without rewriting the package', t => {
  const root = mkdtempSync(join(tmpdir(), 'monkeyai-release-tag-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  mkdirSync(join(root, 'apps/desktop'), { recursive: true })
  mkdirSync(join(root, 'release-notes'))
  const pkg = join(root, 'apps/desktop/package.json')
  const notes = join(root, 'release-notes/26.910.4.md')
  writeFileSync(pkg, '{"version":"26.910.4"}\n')
  const original = readFileSync(pkg, 'utf8')
  assert.throws(() => verifyRelease(root, 'v26.910.3'), /不一致/)
  assert.throws(() => verifyRelease(root, 'v26.910.4'), /更新日志/)
  writeFileSync(notes, '  \n')
  assert.throws(() => verifyRelease(root, 'v26.910.4'), /不能为空/)
  writeFileSync(notes, '### 修复\n\n- 修复登录取消。\n')
  assert.equal(verifyRelease(root, 'v26.910.4'), '26.910.4')
  for (const tag of ['main', '26.910.4', 'v01.101.1', 'v26.910.0', 'v26.910.04', 'v26.910.4/extra']) assert.throws(() => verifyRelease(root, tag), /发布 tag 必须/)
  for (const tag of ['v26.231.4', 'v26.229.4', 'v26.910.65536', 'v26.1301.1']) assert.throws(() => verifyRelease(root, tag), /日期或构建序号/)
  assert.equal(readFileSync(pkg, 'utf8'), original)
})
