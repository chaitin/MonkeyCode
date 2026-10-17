/**
 * [INPUT]: 依赖文件系统与归一化的协议记录。
 * [OUTPUT]: 提供金样比对与显式更新。
 * [POS]: 契约期望值的持久化边界。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

// 金样：归一化后的协议往来与磁盘记录，存成 goldens/<名字>.json。比较按 JSON 语义（对象键的顺序不算），
// 所以别的语言的内核按自己的字段顺序输出也能对上。UPDATE_GOLDENS=1 时改写金样；没有金样时直接失败，不悄悄生成。

export const GOLDENS_DIR = fileURLToPath(new URL('../goldens/', import.meta.url))

export function expectGolden(name: string, actual: unknown): void {
  const file = join(GOLDENS_DIR, name + '.json')
  const text = JSON.stringify(actual, null, 2) + '\n'
  if (process.env.UPDATE_GOLDENS === '1') {
    mkdirSync(dirname(file), { recursive: true })
    if (!existsSync(file) || readFileSync(file, 'utf8') !== text) writeFileSync(file, text)
    return
  }
  assert.ok(existsSync(file), `missing golden ${name}.json; run with UPDATE_GOLDENS=1 to create it`)
  assert.deepStrictEqual(JSON.parse(text), JSON.parse(readFileSync(file, 'utf8')), `golden ${name}.json`)
}
