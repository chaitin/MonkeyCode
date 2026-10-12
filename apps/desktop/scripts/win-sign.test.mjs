import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const sign = require('./win-sign.cjs')
const { version } = require('../package.json')

const fakeModule = calls => async () => ({
  signingPlatform: env => (env.WIN_SIGN_SERVER ? { server: env.WIN_SIGN_SERVER, token: 'secret', desc: env.WIN_SIGN_DESC ?? '', blob: 'false' } : null),
  signFileWithPlatform: async (file, platform, options) => { calls.push({ file, server: platform.server, desc: options.desc }); return { id: '1' } },
})

test('without a signing platform the hook skips and says so; with one it signs each file once with a descriptive label', async () => {
  const calls = []
  const load = fakeModule(calls)
  const logs = []
  const log = line => logs.push(line)
  const task = { path: 'C:/dist/MonkeyAI.exe', name: 'MonkeyAI', hash: 'sha256', isNest: false }
  assert.equal(await sign(task, {}, { load, env: {}, log }), false)
  assert.deepEqual(calls, [])
  assert.ok(logs[0].includes('跳过签名'))
  const env = { WIN_SIGN_SERVER: 'https://sign.example.test' }
  assert.equal(await sign(task, {}, { load, env, log }), true)
  assert.equal(await sign({ ...task, isNest: true }, {}, { load, env, log }), true, '第二种哈希算法不再上传')
  assert.deepEqual(calls, [{ file: 'C:/dist/MonkeyAI.exe', server: 'https://sign.example.test', desc: `MonkeyAI ${version} MonkeyAI.exe` }])
  await sign({ path: '/out/resources/bin/ohmyagent.exe', name: 'MonkeyAI', isNest: false }, {}, { load, env: { ...env, WIN_SIGN_DESC: 'MonkeyAI' }, log })
  assert.equal(calls.at(-1).desc, 'MonkeyAI', '显式配置的 desc 优先')
  assert.equal(sign.sign, sign)
  assert.equal(sign.default, sign)
})

test('the hook is what electron-builder.yml registers, reaches the real implementation, and lets signing failures fail the build', async () => {
  const yaml = readFileSync(new URL('../electron-builder.yml', import.meta.url), 'utf8')
  assert.match(yaml, /^\s+sign: scripts\/win-sign\.cjs$/m)
  const real = await import('../../../scripts/win-sign.mjs')
  assert.equal(typeof real.signFileWithPlatform, 'function')
  assert.equal(typeof real.signingPlatform, 'function')
  const load = async () => ({ signingPlatform: () => ({ server: 'https://sign.example.test', token: 'secret', desc: '', blob: 'false' }), signFileWithPlatform: async () => { throw new Error('平台拒绝') } })
  await assert.rejects(sign({ path: 'x.exe', name: 'MonkeyAI' }, {}, { load, env: {}, log: () => {} }), /平台拒绝/)
})
