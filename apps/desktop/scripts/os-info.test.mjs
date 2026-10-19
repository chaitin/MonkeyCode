/**
 * [INPUT]: 依赖 os-info 的纯解析函数与最小 Electron/日志桩。
 * [OUTPUT]: 验证鸿蒙版本串的解析与回退顺序。
 * [POS]: 平台身份的单元回归；不接触真实设备与原生模块。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const ts = require('typescript')
const compile = file => ts.transpileModule(readFileSync(new URL(file, import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText

const code = compile('../src/main/os-info.ts')

function load() {
  const module = { exports: {} }
  new Function('require', 'exports', 'module', code)(id => {
    if (id === 'electron') return { app: { getPath: () => '/tmp/userData' } }
    if (id === './logging') return { writeLog() {} }
    if (id === './runtime-bin') return { OHOS_BIN_DIR: '/nonexistent' }
    return require(id)
  }, module.exports, module)
  return module.exports
}

const { parseOhosVersion } = load()

test('鸿蒙版本取用户可见的版本号与 SP 补丁号', () => {
  // 系统设置「关于本机」显示 6.1.0.135 SP57，与这里的解析结果一致
  assert.equal(parseOhosVersion('MNT-W54 6.1.0.135(SP57ENTC302E111R1P3)', '6.1.1.125'), '6.1.0.135 SP57')
})

test('没有 SP 段时只给版本号，解析不出来时退回构建号', () => {
  assert.equal(parseOhosVersion('MNT-W54 6.1.0.135', '6.1.1.125'), '6.1.0.135')
  assert.equal(parseOhosVersion('', '6.1.1.125'), '6.1.1.125')
  assert.equal(parseOhosVersion('garbage', '6.1.1.125'), '6.1.1.125')
})
