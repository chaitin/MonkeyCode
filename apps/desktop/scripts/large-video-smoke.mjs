/**
 * [INPUT]: 完整真实大视频、实际主进程文件 IPC/preload 与隔离的本机 Electron。
 * [OUTPUT]: 原生保存、取消、并发、账号/页面回收及磁盘故障证据。
 * [POS]: 大视频原生验收入口；只注入账号作用域、保存位置和明确标注的故障。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { createRequire } from 'node:module'
import { mkdtempSync, mkdirSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawn } from 'node:child_process'
import { electronEnvironment, electronSmokeArguments } from './electron-environment.mjs'
const require = createRequire(import.meta.url)
const { build } = createRequire(new URL('../../browser-extension/package.json', import.meta.url))('esbuild')
const root = fileURLToPath(new URL('../../../', import.meta.url))
const source = resolve(process.env.VIDEO_TEST_SOURCE ?? join(root, '.cache/video-risk-tests/media/.monkeyai/media/generated/bunny.mp4'))
if (statSync(source).size <= 200 * 1024 * 1024) throw new Error('必须使用完整真实大视频')
const output = join(root, '.cache/video-risk-tests/evidence'); mkdirSync(output, { recursive: true })
const directory = mkdtempSync(join(tmpdir(), 'monkeyai-large-video-native-'))
try {
  const entry = join(directory, 'main.cjs')
  await build({ entryPoints: [fileURLToPath(new URL('./fixtures/large-video.ts', import.meta.url))], outfile: entry, platform: 'node', format: 'cjs', bundle: true, external: ['electron'], plugins: [{ name: 'isolated-video-runtime', setup(builder) {
    builder.onResolve({ filter: /^\.\/runtime$|^\.\.\/platform$|^\.\/logging$|^\.\/accounts$|^node:fs\/promises$/ }, args => {
      if (args.importer.endsWith('/main/files.ts') && ['./runtime', '../platform', './logging', './accounts'].includes(args.path)) return { path: args.path, namespace: 'video-test' }
      if (args.importer.endsWith('/main/media-save.ts') && args.path === 'node:fs/promises') return { path: args.path, namespace: 'video-test' }
    })
    builder.onLoad({ filter: /.*/, namespace: 'video-test' }, args => ({ contents: args.path === './runtime' ? 'export const captureLocalRuntime = async () => globalThis.videoRuntime; export const captureRemoteRuntime = () => { throw new Error("remote_fixture_only") }'
      : args.path === '../platform' ? 'export const desktopPlatform = () => ({ fetch: (...args) => globalThis.videoFetch(...args) })'
      : args.path === './logging' ? 'export const writeLog = () => {}'
      : args.path === './accounts' ? 'const listeners = new Set(); globalThis.accountChanged = () => { for (const callback of [...listeners]) callback() }; export const addAccountChangeListener = callback => { listeners.add(callback); return () => listeners.delete(callback) }'
      : 'export { rename, rm } from "node:fs/promises"; export const open = (...args) => globalThis.videoOpen(...args);', resolveDir: root }))
  } }] })
  await build({ stdin: { contents: `import { exposeHostApi } from ${JSON.stringify(join(root, 'apps/desktop/src/preload/bridge.ts'))}; import { getPathForFile } from ${JSON.stringify(join(root, 'apps/desktop/src/platform/preload-modern.ts'))}; exposeHostApi(getPathForFile);`, resolveDir: root }, outfile: join(directory, 'preload.cjs'), platform: 'node', format: 'cjs', bundle: true, external: ['electron'] })
  const child = spawn(require('electron'), [...electronSmokeArguments(entry), directory], { env: { ...electronEnvironment(), VIDEO_TEST_SOURCE: source, VIDEO_TEST_OUTPUT: output }, stdio: 'inherit' })
  const timer = setTimeout(() => child.kill('SIGKILL'), 120_000)
  try { process.exitCode = (await new Promise((resolveDone, reject) => { child.on('error', reject); child.on('exit', resolveDone) })) ?? 1 }
  finally { clearTimeout(timer) }
} finally { rmSync(directory, { recursive: true, force: true }) }
