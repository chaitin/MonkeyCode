/**
 * [INPUT]: 依赖签名模式判定模块与临时 GITHUB_OUTPUT 文件。
 * [OUTPUT]: 验证凭据缺失、配置齐全与强制未签名三种输入下的判定结果与命令入口输出。
 * [POS]: 发行签名降级回归；避免配置漏一半时出包到签名阶段才失败。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { resolveSigningMode } from './signing-mode.mjs'

const script = fileURLToPath(new URL('./signing-mode.mjs', import.meta.url))

function run(platform, forced, environment) {
  const output = join(mkdtempSync(join(tmpdir(), 'monkeyai-signing-mode-')), 'output')
  const result = spawnSync(process.execPath, [script, platform, String(forced), `${platform}-x64`], {
    encoding: 'utf8',
    env: { ...environment, GITHUB_OUTPUT: output },
  })
  assert.equal(result.status, 0, result.stderr)
  return { stdout: result.stdout.trim(), output: readFileSync(output, 'utf8').trim() }
}

test('缺凭据就让该平台降级为未签名，配置齐全才走签名', () => {
  assert.deepEqual(resolveSigningMode({ platform: 'win', environment: {} }), { unsigned: true, reason: '未配置 WIN_SIGN_SERVER 与 WIN_SIGN_TOKEN' })
  assert.equal(resolveSigningMode({ platform: 'win', environment: { WIN_SIGN_SERVER: 'https://sign.example' } }).unsigned, true, '只配一半仍降级')
  assert.equal(resolveSigningMode({ platform: 'win', environment: { WIN_SIGN_SERVER: 'https://sign.example', WIN_SIGN_TOKEN: 'token' } }).unsigned, false)
  assert.deepEqual(resolveSigningMode({ platform: 'mac', environment: {} }), { unsigned: true, reason: '未配置 CSC_LINK' })
  assert.equal(resolveSigningMode({ platform: 'mac', environment: { CSC_LINK: '/tmp/cert.p12' } }).unsigned, false)
  assert.equal(resolveSigningMode({ platform: 'mac', environment: { CSC_LINK: '   ' } }).unsigned, true, '空白凭据等同于未配置')
  assert.equal(resolveSigningMode({ platform: 'linux', environment: {} }).unsigned, false, 'Linux 不需要签名凭据')
  assert.equal(resolveSigningMode({ platform: 'win', forced: true, environment: { WIN_SIGN_SERVER: 'https://sign.example', WIN_SIGN_TOKEN: 'token' } }).unsigned, true, 'matrix 强制未签名优先于凭据')
})

test('命令入口写出 unsigned 并提示原因，未降级时不写告警', () => {
  const downgraded = run('win', false, {})
  assert.equal(downgraded.output, 'unsigned=true')
  assert.match(downgraded.stdout, /^::warning::win-x64：未配置 WIN_SIGN_SERVER 与 WIN_SIGN_TOKEN/)

  const signed = run('mac', false, { CSC_LINK: '/tmp/cert.p12' })
  assert.equal(signed.output, 'unsigned=false')
  assert.doesNotMatch(signed.stdout, /::warning::/)
})
