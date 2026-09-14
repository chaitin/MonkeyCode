import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { LocalConfig } from '../store/local-config.ts'

// stdio 模式没有系统密钥库：加密文件只能用 MONKEYAI_DATA_KEY 解开。缺少它时不能拿一把随机密钥启动，
// 否则保存过的本机 MCP 再也解不开；要在启动时就说清楚缺什么。

test('a stdio runtime refuses to start without MONKEYAI_DATA_KEY when the profile already holds encrypted data', async (t) => {
  const profile = mkdtempSync(join(tmpdir(), 'monkeyai-stdio-key-'))
  t.after(() => rmSync(profile, { recursive: true, force: true }))
  new LocalConfig(profile, Buffer.alloc(32, 6)).setMcp([{ name: 'cli', transport: 'stdio', command: 'tool', env: { TOKEN: 'secret' } }])
  const env: NodeJS.ProcessEnv = { ...process.env, MONKEYAI_OHMYAGENT_BIN: process.execPath }
  delete env.MONKEYAI_DATA_KEY
  const proc = spawn(process.execPath, [fileURLToPath(new URL('../index.ts', import.meta.url)), '--stdio', '--profile-dir', profile], { env, stdio: ['pipe', 'pipe', 'pipe'] })
  let output = ''
  proc.stdout.on('data', (chunk) => { output += String(chunk) })
  proc.stderr.on('data', (chunk) => { output += String(chunk) })
  const code = await new Promise<number | null>((resolve) => proc.once('exit', resolve))
  assert.equal(code, 1)
  assert.match(output, /MONKEYAI_DATA_KEY is not set/)
  assert.match(output, /local\.enc\.json/)
  assert.equal(output.includes('secret'), false)
})
