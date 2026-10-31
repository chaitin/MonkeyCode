/**
 * [INPUT]: 依赖登录地址的纯函数解析模块。
 * [OUTPUT]: 验证地址校验、清空输入、首次默认地址与历史地址优先。
 * [POS]: 登录地址契约回归；不发送请求或读取账号文件。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'

// 服务器输入的校验只在 servers.ts 实现一次，登录页和设置里的添加账号共用；这里直接测纯函数。
const require = createRequire(import.meta.url)
const ts = require('typescript')
const code = ts.transpileModule(readFileSync(new URL('../src/features/auth/servers.ts', import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText
const module: any = {}
new Function('require', 'exports', code)(() => { throw new Error('servers.ts 不该有运行时依赖') }, module)
const { draftFrom, resolveServer } = module

test('服务器按当前输入地址规范化', () => {
  assert.deepEqual(resolveServer('ai.acme.com'), {
    server: { kind: 'private', url: 'https://ai.acme.com' }, invalid: false, insecure: false,
  })
  assert.deepEqual(resolveServer('  https://ai.acme.com/base/  ').server, { kind: 'private', url: 'https://ai.acme.com/base' })
})

test('没填不算错，填错才标红；http 地址提示明文风险但仍可提交', () => {
  assert.deepEqual(resolveServer('   '), { server: null, invalid: false, insecure: false })
  assert.deepEqual(resolveServer('not a url'), { server: null, invalid: true, insecure: false })
  const insecure = resolveServer('http://10.0.0.5:8080')
  assert.deepEqual(insecure.server, { kind: 'private', url: 'http://10.0.0.5:8080' })
  assert.equal(insecure.insecure, true)
  assert.equal(insecure.invalid, false)
})

test('无历史记录时预填默认地址，历史账号无论类型都优先回填', () => {
  assert.equal(draftFrom(null), 'https://demo.work.baizhi.cloud')
  assert.equal(draftFrom(undefined), 'https://demo.work.baizhi.cloud')
  assert.equal(draftFrom({ kind: 'official', url: 'https://monkeyai.chaitin.cn' }), 'https://monkeyai.chaitin.cn')
  assert.equal(draftFrom({ kind: 'private', url: 'https://ai.acme.com' }), 'https://ai.acme.com')
})
