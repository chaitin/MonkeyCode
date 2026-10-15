/**
 * [INPUT]: 依赖兼容 preload、File 原型 getter 替身与共享桥接注入点。
 * [OUTPUT]: 验证页面伪造的 File.path 不会进入主进程。
 * [POS]: 旧版文件路径边界回归；同时核对固定能力范围传入桥接。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'

const require = createRequire(import.meta.url)
const ts = require('typescript')
const compile = file => ts.transpileModule(readFileSync(new URL(file, import.meta.url), 'utf8'), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText

test('路径来自原型 getter，不信任页面自定义的 path 属性', () => {
  const paths = new WeakMap()
  class NativeFile { get path() { if (!paths.has(this)) throw new TypeError('not a File'); return paths.get(this) } }
  const features = { design: false, browserControl: false, chromeImport: false, officePreview: true }
  let getPath
  new Function('require', 'exports', 'File', compile('../src/preload.ts'))(name => {
    if (name === '../features' || name === './features') return { features }
    if (name.endsWith('/bridge')) return { exposeHostApi(read, value) { getPath = read; assert.equal(value, features) } }
    throw new Error('Unexpected import: ' + name)
  }, {}, NativeFile)
  const local = new NativeFile()
  paths.set(local, 'C:\\fixture\\photo.png')
  Object.defineProperty(local, 'path', { value: 'C:\\private\\secret.txt' })
  assert.equal(getPath(local), 'C:\\fixture\\photo.png')
  const memory = new NativeFile(); paths.set(memory, '')
  assert.equal(getPath(memory), '')
  assert.throws(() => getPath({ path: 'C:\\private\\secret.txt' }), TypeError)
})
