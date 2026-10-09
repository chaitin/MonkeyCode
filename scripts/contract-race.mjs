/**
 * [INPUT]: 依赖 Go race 构建、契约测试与设计能力集成测试。
 * [OUTPUT]: 执行真实运行时场景，发现竞争报告或测试失败时返回非零状态。
 * [POS]: 跨进程并发验收入口；通过环境变量替换测试运行时，不修改默认二进制。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
// 用 -race 编一个 Go 运行时，让起真运行时的测试对着它跑：契约场景（假引擎）、真引擎场景（引擎编好了才跑）、设计能力的集成测试。
// 运行时把竞争报告写到临时目录（GORACE=log_path，契约启动器会把 GORACE 传给它）；有报告就打出来并失败。
// 单元测试管不到跨请求的竞争（取消与恢复、状态写入与引擎调用交错），这里用真实的请求交错把它们跑出来。
//
//   node scripts/contract-race.mjs            契约场景 + 设计能力
//   node scripts/contract-race.mjs --engine   另加 engine/ 下的真引擎场景
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const work = mkdtempSync(join(tmpdir(), 'monkeyai-race-'))
const bin = join(work, process.platform === 'win32' ? 'monkeyai-runtime.exe' : 'monkeyai-runtime')
const reports = join(work, 'reports')
mkdirSync(reports)

execFileSync('go', ['-C', join(root, 'apps/runtime'), 'build', '-race', '-o', bin, './cmd/monkeyai-runtime'], { stdio: 'inherit' })

const env = { ...process.env, MONKEYAI_RUNTIME_BIN: bin, GORACE: `log_path=${join(reports, 'race')}` }
const suites = [
  ['contract', ['--filter', '@monkeyai/contract', 'test']],
  ['design-provider', ['--filter', '@monkeyai/design-provider', 'test']],
]
if (process.argv.includes('--engine')) suites.push(['contract:engine', ['--filter', '@monkeyai/contract', 'test:engine']])

let failed = false
for (const [name, args] of suites) {
  console.log(`\n[race] ${name}`)
  const result = spawnSync('pnpm', args, { cwd: root, env, stdio: 'inherit', shell: process.platform === 'win32' })
  if (result.status !== 0) {
    console.error(`[race] ${name} failed (exit ${result.status})`)
    failed = true
  }
}

const found = existsSync(reports) ? readdirSync(reports) : []
for (const file of found) process.stderr.write(readFileSync(join(reports, file), 'utf8'))
rmSync(work, { recursive: true, force: true })
if (found.length) {
  console.error(`\n[race] ${found.length} runtime process(es) reported data races`)
  process.exit(1)
}
if (failed) process.exit(1)
console.log('\n[race] no data races reported')
