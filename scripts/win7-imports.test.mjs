/**
 * [INPUT]: 依赖 PE 解析器与已知 Win8+ 静态导入清单。
 * [OUTPUT]: 验证win7-imports的校验失败与边界行为。
 * [POS]: 固定工具链与输入边界回归；使用隔离夹具。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { inspectPe } from './pe-file.mjs'
import { inspectWin7Imports } from './win7-imports.mjs'

test('the current embedded ripgrep is rejected despite its Win7-compatible PE version fields', () => {
  const data = gunzipSync(readFileSync(new URL('../vendor/ohmyagent/internal/ripgrep/assets/rg_windows_amd64.gz', import.meta.url)))
  const pe = inspectPe(data)
  assert.deepEqual(pe.osVersion, [6, 0])
  assert.throws(() => inspectWin7Imports(data, 'ripgrep'), /WaitOnAddress.*ProcessPrng/)
})

test('the Windows WinPTY addon has no imports from the post-Win7 regression list', () => {
  const require = createRequire(new URL('../apps/desktop-win7/package.json', import.meta.url))
  const file = join(dirname(require.resolve('node-pty/package.json')), 'prebuilds/win32-x64/pty.node')
  assert.doesNotThrow(() => inspectWin7Imports(readFileSync(file), 'WinPTY'))
})
