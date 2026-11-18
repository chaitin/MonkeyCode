/**
 * [INPUT]: 依赖真实源码与隔离测试替身。
 * [OUTPUT]: 验证主进程错误字面量与共享 ErrorCode 的一致性；仅内部记录或转为图片能力错误的 worker 诊断不进入界面错误码。
 * [POS]: 客户端行为回归边界。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { ErrorCode } from '@monkeyai/protocol'

// 主进程抛给 renderer 的错误只传 message，所以 snake_case 的错误码必须来自 packages/protocol 的 ErrorCode，
// 否则前端无法翻译。这个测试扫描 main 目录里所有形如 new Error('some_code') 和校验器第二个参数的字面量，
// 防止以后再出现散落在各处的新码。只在主进程内部使用、不过 IPC 的码在下面显式列出。

const INTERNAL = new Set([
  'logging_not_ready',
  // worker 诊断仅写内部日志；图片请求由 ImageWorkerController 转成结构化能力错误。
  'native_worker_entry_invalid',
  'native_worker_message_invalid',
  'native_worker_disconnected',
])

const dir = join(fileURLToPath(new URL('.', import.meta.url)), '../src/main')
const known = new Set(Object.values(ErrorCode))

test('every snake_case error literal thrown by the main process is a shared ErrorCode', () => {
  const unknown = []
  for (const name of readdirSync(dir).filter((file) => file.endsWith('.ts') && !file.endsWith('.d.ts'))) {
    const source = readFileSync(join(dir, name), 'utf8')
    const literals = [
      ...source.matchAll(/new Error\('([a-z]+(?:_[a-z]+)+)(?::[^']*)?'\)/g),
      ...source.matchAll(/\b(?:text|flag|integer|record)\([^,()]+, '([a-z]+(?:_[a-z]+)+)'/g),
    ].map((match) => match[1])
    for (const code of literals) if (!known.has(code) && !INTERNAL.has(code)) unknown.push(`${name}: ${code}`)
  }
  assert.deepEqual(unknown, [], '这些错误码不在 packages/protocol/src/errors.ts 里')
})

test('main sources reference ErrorCode instead of duplicating known codes as strings', () => {
  const duplicated = []
  for (const name of readdirSync(dir).filter((file) => file.endsWith('.ts') && !file.endsWith('.d.ts'))) {
    const source = readFileSync(join(dir, name), 'utf8')
    for (const match of source.matchAll(/'([a-z]+(?:_[a-z]+)+)'/g)) {
      if (known.has(match[1]) && !INTERNAL.has(match[1])) duplicated.push(`${name}: '${match[1]}'`)
    }
  }
  assert.deepEqual(duplicated, [], '已有错误码请用 ErrorCode.xxx 引用')
})
