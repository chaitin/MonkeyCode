import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { codePointLength, collapseWhitespace, compareCodePoints, compareNames, tailCodePoints, truncateCodePoints } from '@monkeyai/protocol/text'

// 移植约定（docs/RUNTIME-ARCHITECTURE.md 11.1）的测试向量：TS 的实现按 vectors/text.json 跑，别的语言的实现读同一份文件。

const vectors = JSON.parse(readFileSync(new URL('../vectors/text.json', import.meta.url), 'utf8')) as {
  codePointLength: [string, number][]
  truncateCodePoints: [string, number, string][]
  tailCodePoints: [string, number, string][]
  compareCodePoints: { input: string[]; sorted: string[] }
  compareNames: { input: string[]; sorted: string[] }
  collapseWhitespace: [string, string][]
}

test('lengths and truncation count code points and never split a surrogate pair', () => {
  for (const [text, length] of vectors.codePointLength) assert.equal(codePointLength(text), length, JSON.stringify(text))
  for (const [text, max, expected] of vectors.truncateCodePoints) assert.equal(truncateCodePoints(text, max), expected, `${JSON.stringify(text)} ${max}`)
  for (const [text, max, expected] of vectors.tailCodePoints) assert.equal(tailCodePoints(text, max), expected, `${JSON.stringify(text)} ${max}`)
})

test('sorting is by code point, and names fold only ASCII case', () => {
  assert.deepEqual([...vectors.compareCodePoints.input].sort(compareCodePoints), vectors.compareCodePoints.sorted)
  assert.deepEqual([...vectors.compareNames.input].sort(compareNames), vectors.compareNames.sorted)
  // 码点序与 UTF-8 字节序一致（Go 直接比较字符串就是这个顺序）
  const bytes = [...vectors.compareCodePoints.input].sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)))
  assert.deepEqual(bytes, vectors.compareCodePoints.sorted)
})

test('whitespace is the JavaScript \\s set, spelled out', () => {
  for (const [text, expected] of vectors.collapseWhitespace) assert.equal(collapseWhitespace(text), expected, JSON.stringify(text))
})
