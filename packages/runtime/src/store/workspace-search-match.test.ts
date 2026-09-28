import { test } from 'node:test'
import assert from 'node:assert/strict'
import { childrenOf, indexEntry, normalizeQuery, rankEntries, scoreMatch } from './workspace-search-match.ts'

const index = (paths: [string, 'file' | 'directory'][]) => paths.map(([path, kind]) => indexEntry(path, kind))

test('queries are normalized to lowercase POSIX fragments', () => {
  assert.equal(normalizeQuery('  ./Src\\Components/  '), 'src/components/')
  assert.equal(normalizeQuery('/README.md'), 'readme.md')
  assert.equal(normalizeQuery(''), '')
})

test('substring hits beat subsequence hits, and file name hits beat directory hits', () => {
  const entries = index([
    ['src', 'directory'],
    ['src/app.ts', 'file'],
    ['docs/architecture.md', 'file'],
    ['apps/web/src/features/sessions/store.ts', 'file'],
    ['packages/runtime/src/store/sessions.ts', 'file'],
    ['scripts/release.mjs', 'file'],
  ])
  // 文件名开头命中排在目录中段命中前面；没有 o 的路径连子序列都不算
  assert.deepEqual(rankEntries(entries, 'store', 10).map((entry) => entry.path), ['apps/web/src/features/sessions/store.ts', 'packages/runtime/src/store/sessions.ts'])
  // 完整子串（sessions）排在只有子序列命中的 release 前面
  const sess = rankEntries(entries, 'sess', 10).map((entry) => entry.path)
  assert.deepEqual(sess.slice(0, 2), ['packages/runtime/src/store/sessions.ts', 'apps/web/src/features/sessions/store.ts'])
  assert.equal(sess.at(-1), 'scripts/release.mjs')
  assert.deepEqual(rankEntries(entries, 'rlms', 10).map((entry) => entry.path), ['scripts/release.mjs'])
  assert.deepEqual(rankEntries(entries, 'zzz', 10), [])
  // 目录名整个命中仍排在名字不含查询的文件前面，浅路径在深路径前面
  assert.deepEqual(rankEntries(entries, 'src', 2).map((entry) => entry.path), ['src', 'src/app.ts'])
  // 同名的文件排在目录前面
  assert.deepEqual(rankEntries(index([['lib', 'directory'], ['lib', 'file']]), 'lib', 2).map((entry) => entry.kind), ['file', 'directory'])
  assert.equal(scoreMatch(indexEntry('a', 'file'), ''), 0)
  assert.equal(rankEntries(entries, 'store', 1).length, 1)
})

test('children lists a directory level with folders first', () => {
  const entries = index([
    ['src', 'directory'],
    ['src/components', 'directory'],
    ['src/components/Button.tsx', 'file'],
    ['src/app.ts', 'file'],
    ['README.md', 'file'],
  ])
  assert.deepEqual(childrenOf(entries, '').map((entry) => entry.path), ['src', 'README.md'])
  assert.deepEqual(childrenOf(entries, 'src/').map((entry) => entry.path), ['src/components', 'src/app.ts'])
  assert.deepEqual(childrenOf(entries, 'SRC/'.toLowerCase()).map((entry) => entry.kind), ['directory', 'file'])
  assert.deepEqual(childrenOf(entries, 'missing/'), [])
})
