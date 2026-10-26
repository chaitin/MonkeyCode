/**
 * [INPUT]: 依赖真实 Electron、Go runtime、esbuild 与独立测试 CA。
 * [OUTPUT]: 验证服务器 HTTPS/WSS 的 CA 兼容及默认/浏览器/更新 session 的隔离。
 * [POS]: 原生网络回归；Go overlay 仅替换测试二进制内的 CA，不改产品证书。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { createRequire } from 'node:module'
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawn, execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { caFixture } from '../../../scripts/fixtures/tls.mjs'
import { electronBinary, electronEnvironment, electronSmokeArguments } from './electron-environment.mjs'

const { build } = createRequire(new URL('../../browser-extension/package.json', import.meta.url))('esbuild')
const directory = mkdtempSync(join(tmpdir(), 'monkeyai-server-certificates-'))
const legacy = process.argv.includes('--legacy')
try {
  const source = fileURLToPath(new URL('../../runtime/internal/serverhttp/certificates.go', import.meta.url))
  const replacement = join(directory, 'certificates.go')
  writeFileSync(replacement, readFileSync(source, 'utf8').replace('_ "embed"', '').replace('//go:embed ca.crt\nvar bundledCA string', `var bundledCA = ${JSON.stringify(caFixture.ca)}`))
  const overlay = join(directory, 'overlay.json')
  writeFileSync(overlay, JSON.stringify({ Replace: { [source]: replacement } }))
  const runtime = join(directory, process.platform === 'win32' ? 'monkeyai-runtime.exe' : 'monkeyai-runtime')
  await promisify(execFile)('go', ['build', '-overlay', overlay, '-o', runtime, './cmd/monkeyai-runtime'], { cwd: fileURLToPath(new URL('../../runtime/', import.meta.url)), timeout: 180_000 })
  const entry = join(directory, 'main.cjs')
  const shim = join(directory, 'legacy.ts')
  if (legacy) writeFileSync(shim, `import ${JSON.stringify(fileURLToPath(new URL('../../desktop-win7/src/compat/install.ts', import.meta.url)))}; export { platform as modernPlatform } from ${JSON.stringify(fileURLToPath(new URL('../../desktop-win7/src/adapters/platform.ts', import.meta.url)))};`)
  await build({ entryPoints: [fileURLToPath(new URL('./fixtures/server-certificates.ts', import.meta.url))], outfile: entry, platform: 'node', format: 'cjs', bundle: true, external: ['electron'], ...(legacy ? { plugins: [{ name: 'legacy-platform', setup(build) { build.onResolve({ filter: /\/platform\/modern$/ }, () => ({ path: shim })) } }] } : {}) })
  const binary = legacy ? createRequire(new URL('../../desktop-win7/package.json', import.meta.url))('electron') : electronBinary()
  const child = spawn(binary, [...electronSmokeArguments(entry), directory], { env: { ...electronEnvironment(), MONKEYAI_RUNTIME_BIN: runtime }, stdio: 'inherit' })
  const timer = setTimeout(() => child.kill('SIGKILL'), 45_000)
  try { process.exitCode = (await new Promise((resolve, reject) => { child.on('error', reject); child.on('exit', resolve) })) ?? 1 }
  finally { clearTimeout(timer) }
} finally { rmSync(directory, { recursive: true, force: true }) }
