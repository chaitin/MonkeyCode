// [INPUT]: 依赖原子写入函数和临时目录。
// [OUTPUT]: 验证失败保留原内容、清理临时文件和重试；批量缓存替换不调用 fsync，画布仍同步文件。
// [POS]: 设计进程共享持久化原语的故障回归。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { atomicReplace, atomicWrite } from './atomic-file.ts'

for (const write of [atomicReplace, atomicWrite])
test(`${write.name}: failed replacement preserves existing data and leaves no temporary files`, t => {
  const root = mkdtempSync(join(tmpdir(), 'design-atomic-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const target = join(root, 'context.json')
  mkdirSync(target)
  writeFileSync(join(target, 'keep'), 'original')
  assert.throws(() => write(target, '{"new":true}'))
  assert.equal(readFileSync(join(target, 'keep'), 'utf8'), 'original')
  assert.deepEqual(readdirSync(root), ['context.json'])
  rmSync(target, { recursive: true })
  write(target, '{"new":true}')
  assert.deepEqual(JSON.parse(readFileSync(target, 'utf8')), { new: true })
})

test('rebuildable cache replacement never calls fsync', t => {
  const root = mkdtempSync(join(tmpdir(), 'design-cache-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  let calls = 0
  const mock = t.mock.method(fs, 'fsyncSync', () => { calls++ })
  syncBuiltinESMExports()
  try {
    for (let i = 0; i < 100; i++) atomicReplace(join(root, 'cache.json'), JSON.stringify({ i }))
    assert.equal(calls, 0, 'resource cache files must not add a sync per file')
    atomicWrite(join(root, 'canvas.json'), '{}')
    assert.ok(calls >= 1, 'canvas writes retain their file sync')
  } finally {
    mock.mock.restore()
    syncBuiltinESMExports()
  }
})
