/**
 * [INPUT]: 依赖 @electron/asar、归档路径助手与临时目录。
 * [OUTPUT]: 验证 archivePath 的分隔符转换，以及深层路径在正确分隔符下能读回。
 * [POS]: asar 读取回归；Windows 上正斜杠深层路径会查不到，这里用 win32 语义锁住转换。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { archivePath } from './asar-path.mjs'

const require = createRequire(new URL('../apps/desktop/package.json', import.meta.url))
const asar = require('@electron/asar')

test('archivePath 只把 win32 的正斜杠换成反斜杠', () => {
  assert.equal(archivePath('node_modules/a/b/package.json', 'linux'), 'node_modules/a/b/package.json')
  assert.equal(archivePath('node_modules/a/b/package.json', 'darwin'), 'node_modules/a/b/package.json')
  assert.equal(archivePath('node_modules/@scope/pkg/package.json', 'win32'), 'node_modules\\@scope\\pkg\\package.json')
  assert.equal(archivePath('package.json', 'win32'), 'package.json')
})

test('两层以上的路径只有在分隔符与 asar 一致时才读得到', async t => {
  const base = mkdtempSync(join(tmpdir(), 'monkeyai-asar-path-'))
  t.after(() => rmSync(base, { recursive: true, force: true }))
  const source = join(base, 'app')
  mkdirSync(join(source, 'node_modules/@scope/pkg'), { recursive: true })
  writeFileSync(join(source, 'node_modules/@scope/pkg/package.json'), '{"name":"@scope/pkg","version":"1.0.0"}')
  writeFileSync(join(source, 'package.json'), '{"name":"probe"}')
  const archive = join(base, 'app.asar')
  await asar.createPackage(source, archive)

  // 一层路径两种写法都能查（dirname 之后是单个键）
  assert.equal(JSON.parse(asar.extractFile(archive, archivePath('package.json'))).name, 'probe')
  // 深层路径必须按当前平台的分隔符拼，这正是 Windows 上失败的那一处
  const deep = 'node_modules/@scope/pkg/package.json'
  assert.equal(JSON.parse(asar.extractFile(archive, archivePath(deep))).version, '1.0.0')
  // 反过来就查不到：这正是 Windows 上正斜杠路径的处境（path.sep 与路径写法相反）
  assert.throws(() => asar.extractFile(archive, process.platform === 'win32' ? deep : deep.replaceAll('/', '\\')), /was not found in this archive/)
  // listPackage 用 path.join 拼路径：Windows 上分隔符不同，且会把 @scope/pkg 目录重复列一次，
  // 这是 asar 自身的行为。这里只核对节点集合，不锁定它的平台差异。
  assert.deepEqual([...new Set(asar.listPackage(archive).map(name => name.replaceAll('\\', '/')))].sort(), [
    '/node_modules',
    '/node_modules/@scope',
    '/node_modules/@scope/pkg',
    '/node_modules/@scope/pkg/package.json',
    '/package.json',
  ])
  assert.equal(readFileSync(join(source, 'package.json'), 'utf8'), '{"name":"probe"}')
})
