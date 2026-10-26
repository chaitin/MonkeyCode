/**
 * [INPUT]: 依赖官方 Electron 22、固定 Go SDK、终端源码与锁定 WinPTY。
 * [OUTPUT]: 生成模拟 Openat 与目录查询参数不兼容的 Root 探针、原生终端探针及摘要。
 * [POS]: 为 Win7/现代 Windows 验证提供工具；不修改发行包，不绕过其 fuse。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { prepareWin7Go, inspectWin7Go, sha256 } from './win7-toolchain.mjs'
import { prepareWin7Electron, electronLock } from './electron-win7.mjs'
import { prepareRuntimeWinpty } from './native-win7.mjs'
import { buildRuntimeLicenses } from './runtime-licenses.mjs'

const project = fileURLToPath(new URL('../', import.meta.url))
const output = resolve(project, '.cache/win7-acceptance')
mkdirSync(output, { recursive: true })
const sdk = await prepareWin7Go()
try {
  const file = join(output, 'root-filesystem.exe')
  const source = join(project, 'scripts/fixtures/win7-root-probe.go')
  // 仅探针模拟旧内核：目录先用新信息类型，再由系统调用层返回参数错误。
  // 这会经过真实的失败与重试分支；直接选旧类型会漏掉回退失效的问题。
  const query = 'func GetFileInformationByHandleEx(handle syscall.Handle, class uint32, info *byte, bufsize uint32) (err error) {'
  const transforms = {
    'src/internal/syscall/windows/at_windows.go': source => source + '\nfunc init() { TestOpenatFallback = true }\n',
    'src/os/dir_windows.go': source => source + '\nfunc init() { allowReadDirFileID = false }\n',
    'src/internal/syscall/windows/zsyscall_windows.go': source => {
      if (source.split(query).length !== 2) throw new Error('Directory probe syscall source layout changed')
      return source.replace(query, query + '\n\tif class == FileFullDirectoryRestartInfo || class == FileFullDirectoryInfo { return ERROR_INVALID_PARAMETER }')
    },
  }
  const replacements = {}, probeSources = {}
  for (const [path, transform] of Object.entries(transforms)) {
    const from = join(sdk.directory, path), to = join(sdk.directory, 'probe-' + basename(path))
    const contents = transform(readFileSync(from, 'utf8'))
    writeFileSync(to, contents)
    replacements[from] = to
    probeSources[path] = sha256(contents)
  }
  const overlay = join(sdk.directory, 'probe-overlay.json')
  writeFileSync(overlay, JSON.stringify({ Replace: replacements }))
  execFileSync(sdk.go, ['build', '-overlay', overlay, '-trimpath', '-buildvcs=false', '-o', file, source], { cwd: project, env: sdk.env, stdio: 'inherit' })
  const data = readFileSync(file)
  const pe = inspectWin7Go(data, 'root-filesystem probe')
  if (!pe.rootedDeletionLinked) throw new Error('The deletion probe must link handle-relative Root deletion')
  if (!pe.openatFallbackLinked) throw new Error('The resource probe must link the locked Openat fallback')
  writeFileSync(join(output, 'root-filesystem.json'), JSON.stringify({ sha256: sha256(data), sourceSha256: sha256(readFileSync(source)), openatFallbackForced: true, readDirFailureInjected: true, probeSources, toolchain: sdk.provenance, pe, execution: 'pending on Windows 7 SP1 x64' }, null, 2) + '\n')
  const terminal = join(output, 'terminal')
  rmSync(terminal, { recursive: true, force: true })
  mkdirSync(terminal, { recursive: true })
  const resources = await prepareRuntimeWinpty({ output: join(terminal, 'winpty') })
  const tests = []
  for (const [name, path] of [['pty', 'terminal/pty'], ['vt', 'terminal/vt'], ['lifecycle', 'terminal']]) {
    const file = name + '.test.exe'
    execFileSync(sdk.go, ['test', '-c', '-trimpath', '-buildvcs=false', '-mod=readonly', '-tags', 'monkeyai_win7', '-o', join(terminal, file), './internal/' + path], { cwd: join(project, 'apps/runtime'), env: sdk.env, stdio: 'inherit' })
    const data = readFileSync(join(terminal, file))
    tests.push({ file, sha256: sha256(data), pe: inspectWin7Go(data, 'terminal ' + name + ' tests') })
  }
  const licenses = buildRuntimeLicenses(project, { directory: terminal, go: sdk.go, env: sdk.env, tags: ['monkeyai_win7'] })
  writeFileSync(join(terminal, 'build.json'), JSON.stringify({ schema: 1, tests, resources, licenses, toolchain: sdk.provenance, buildTags: ['monkeyai_win7'], execution: 'pending on Windows 7 SP1 x64' }, null, 2) + '\n')
} finally { sdk.dispose() }

const load = createRequire(new URL('../apps/desktop/package.json', import.meta.url))
const electronRequire = createRequire(load.resolve('electron/package.json'))
const { extract } = electronRequire('@electron-internal/extract-zip')
const { buildSync } = createRequire(new URL('../apps/desktop-win7/package.json', import.meta.url))('esbuild')
buildSync({ entryPoints: [join(project,'scripts/pe-file.mjs')], bundle:true, platform:'node', target:'node16.17', format:'cjs', outfile:join(output,'pe-file.cjs') })
const probe = join(output, 'probe-electron')
rmSync(probe, { recursive: true, force: true })
await extract(await prepareWin7Electron(), { dir: probe })
for (const name of ['win7-acceptance.cjs', 'win7-installed-smoke.cjs', 'terminal-service-smoke.cjs', 'win7-terminal-native.cjs']) copyFileSync(join(project, 'scripts/fixtures', name), join(output, name))
copyFileSync(join(project, 'scripts/win7-acceptance.ps1'), join(output, 'win7-acceptance.ps1'))
copyFileSync(join(project, 'build/toolchains/LICENSE.go'), join(output, 'LICENSE.go'))
copyFileSync(join(project, 'docs/WIN7-ACCEPTANCE.md'), join(output, 'README.md'))
const hashes = {}
function record(directory, prefix = '') {
  for (const entry of readdirSync(directory, { withFileTypes: true }).sort((a,b) => a.name.localeCompare(b.name))) {
    const name = prefix + entry.name
    if (entry.isDirectory()) record(join(directory, entry.name), name + '/')
    else if (entry.isFile()) hashes[name] = sha256(readFileSync(join(directory, entry.name)))
    else throw new Error(`Unexpected acceptance input: ${name}`)
  }
}
record(probe, 'probe-electron/')
record(join(output, 'terminal'), 'terminal/')
for (const name of ['root-filesystem.exe','root-filesystem.json','win7-acceptance.cjs','win7-installed-smoke.cjs','terminal-service-smoke.cjs','win7-terminal-native.cjs','win7-acceptance.ps1','pe-file.cjs','LICENSE.go','README.md']) hashes[name] = sha256(readFileSync(join(output,name)))
writeFileSync(join(output, 'kit-integrity.json'), JSON.stringify({ schema: 1, electronArchiveSha256: electronLock.sha256, electronCode: electronLock.executableSections, files: hashes }, null, 2) + '\n')
console.log(`Acceptance kit: ${output}; target execution and W01-W15 remain pending`)
