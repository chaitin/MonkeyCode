/**
 * [INPUT]: 接收 runtime CLI 参数、stdin 消息与 FAKE_RUNTIME_SCENARIO 场景选择。
 * [OUTPUT]: 输出登录或退出事件，并在测试目录记录保存握手与退出参数。
 * [POS]: runtime-cli.test.mjs 的进程替身；模拟异常退出、超时与凭据保存失败。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { createInterface } from 'node:readline'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const [command, ...rest] = process.argv.slice(2)
const flags = {}
for (let i = 0; i < rest.length; i++) {
  if (rest[i].startsWith('--')) flags[rest[i].slice(2)] = rest[i + 1]?.startsWith('--') || rest[i + 1] === undefined ? true : rest[++i]
}
const scenario = process.env.FAKE_RUNTIME_SCENARIO ?? 'login'
const emit = event => process.stdout.write(JSON.stringify(event) + '\n')
const user = { id: 'fixture-user', name: 'Fixture', email: 'fixture@example.invalid' }
const lines = []
const reader = createInterface({ input: process.stdin })
const nextLine = () => new Promise(resolve => reader.once('line', line => { lines.push(line); resolve(line) }))
let closed = false
reader.on('close', () => { closed = true })

if (command === 'logout') {
  const init = JSON.parse(await nextLine())
  if (scenario === 'logout-fail') process.exit(1)
  // 卡住不退：宿主到点要强杀
  if (scenario === 'logout-hang') await new Promise(() => {})
  mkdirSync(flags['profile-dir'], { recursive: true })
  writeFileSync(join(flags['profile-dir'], 'logout.json'), JSON.stringify({ dataKey: init.dataKey, server: flags.server ?? null, args: rest }))
  emit({ event: 'done' })
  process.exit(0)
}

if (scenario === 'login-exit') process.exit(1)
await nextLine()
if (scenario === 'login-garbage') process.stdout.write('not json\n{"event":"unknown"}\n')
emit({ event: 'authorize', url: scenario === 'login-bad-url' ? 'file:///etc/passwd' : `${flags.server}/oauth/authorize?state=fixture&redirect_uri=http%3A%2F%2F127.0.0.1%3A1%2Foauth%2Fcallback` })
if (scenario.startsWith('login-error:')) {
  emit({ event: 'error', reason: scenario.slice('login-error:'.length) })
  process.exit(1)
}
const cancelled = () => { emit({ event: 'error', reason: 'cancelled' }); process.exit(1) }
if (scenario === 'login-hang') {
  // 一直等回调；宿主关 stdin 就取消
  reader.on('close', cancelled)
  await new Promise(() => {})
}
if (scenario === 'login-ignore-close') {
  // 坏掉的运行时：宿主关了 stdin 也不走，只能被强杀
  await new Promise(() => {})
}
emit({ event: 'user', user: scenario === 'login-bad-user' ? { name: 'no id' } : user })
const save = await Promise.race([nextLine(), new Promise(resolve => reader.once('close', () => resolve(null)))])
if (save === null || closed) cancelled()
const target = JSON.parse(save)
if (target.type !== 'save') { emit({ event: 'error', reason: 'invalid_save' }); process.exit(2) }
if (scenario === 'login-save-fail') { emit({ event: 'error', reason: 'credentials_write_failed' }); process.exit(1) }
if (scenario === 'login-slow-done') await new Promise(resolve => setTimeout(resolve, 300))
mkdirSync(target.profileDir, { recursive: true })
writeFileSync(join(target.profileDir, 'credentials.enc.json'), JSON.stringify({ saved: true, dataKey: target.dataKey, lines, args: rest }))
emit({ event: 'done', user })
process.exit(0)
