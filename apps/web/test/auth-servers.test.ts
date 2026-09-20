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
const { draftFrom, resolveServer, OFFICIAL_SERVER } = module

test('官方服务器固定地址，私有化按输入规范化', () => {
  assert.deepEqual(resolveServer({ kind: 'official', url: '随便填的' }), { server: OFFICIAL_SERVER, invalid: false, insecure: false })
  assert.deepEqual(resolveServer({ kind: 'private', url: 'ai.acme.com' }), {
    server: { kind: 'private', url: 'https://ai.acme.com' }, invalid: false, insecure: false,
  })
  assert.deepEqual(resolveServer({ kind: 'private', url: '  https://ai.acme.com/base/  ' }).server, { kind: 'private', url: 'https://ai.acme.com/base' })
})

test('没填不算错，填错才标红；http 地址提示明文风险但仍可提交', () => {
  assert.deepEqual(resolveServer({ kind: 'private', url: '   ' }), { server: null, invalid: false, insecure: false })
  assert.deepEqual(resolveServer({ kind: 'private', url: 'not a url' }), { server: null, invalid: true, insecure: false })
  const insecure = resolveServer({ kind: 'private', url: 'http://10.0.0.5:8080' })
  assert.deepEqual(insecure.server, { kind: 'private', url: 'http://10.0.0.5:8080' })
  assert.equal(insecure.insecure, true)
  assert.equal(insecure.invalid, false)
})

test('草稿从上次的服务器回填，官方不带地址', () => {
  assert.deepEqual(draftFrom(null), { kind: 'official', url: '' })
  assert.deepEqual(draftFrom(OFFICIAL_SERVER), { kind: 'official', url: '' })
  assert.deepEqual(draftFrom({ kind: 'private', url: 'https://ai.acme.com' }), { kind: 'private', url: 'https://ai.acme.com' })
})
