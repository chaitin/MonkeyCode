/**
 * [INPUT]: 依赖 node-pty 锁文件、PE 解析与隔离缓存。
 * [OUTPUT]: 验证原生模块篡改不能通过摘要门禁。
 * [POS]: Win7 原生依赖边界；不改写工作区 node_modules。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { inspectWin7Native } from './native-win7.mjs'

test('native staging cannot accept a modified addon under an expected filename', t => {
  const directory = mkdtempSync(join(tmpdir(), 'monkeyai-native-lock-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  writeFileSync(join(directory, 'pty.node'), 'substituted addon')
  assert.throws(() => inspectWin7Native(directory), /checksum mismatch: pty.node/)
})
