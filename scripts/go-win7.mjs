/**
 * [INPUT]: 依赖锁定引擎、runtime、兼容 Go SDK、WinPTY 构建标记和引擎 overlays。
 * [OUTPUT]: 构建 Win7 Go 程序、runtime 的 WinPTY 资源、模型表、许可及来源记录。
 * [POS]: 兼容 Go 构建的单一入口；同轮共用一个临时 SDK，不修改子模块。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { resolveEngineSource } from './engine-source.mjs'
import { prepareWin7Go, inspectWin7Go, sha256 } from './win7-toolchain.mjs'
import { syncEngineModels } from './engine-models.mjs'
import { peUnsignedPayload } from './pe-file.mjs'
import { prepareRipgrepOverlay } from './ripgrep-win7.mjs'
import { preparePowerShellOverlay, verifyPowerShellPayload } from './powershell-win7.mjs'
import { isMain } from './is-main.mjs'
import { prepareRuntimeWinpty } from './native-win7.mjs'
import { buildRuntimeLicenses } from './runtime-licenses.mjs'

function compile(toolchain, source, output, program, versionSymbol, version, overlay, tags = []) {
  execFileSync(toolchain.go, ['build', ...(overlay ? ['-overlay', overlay] : []), ...(tags.length ? ['-tags', tags.join(',')] : []), '-trimpath', '-buildvcs=false', '-mod=readonly', '-ldflags', `-s -w -X ${versionSymbol}=${version}`, '-o', output, `./cmd/${program}`], {
    cwd: source, env: toolchain.env, stdio: 'inherit',
  })
  const data = readFileSync(output)
  return { data, sha256: sha256(data), payloadSha256: sha256(peUnsignedPayload(data)), bytes: data.length, pe: inspectWin7Go(data, program) }
}

export async function buildWin7Go(project = fileURLToPath(new URL('../', import.meta.url))) {
  const { version } = JSON.parse(readFileSync(join(project, 'apps/desktop-win7/package.json'), 'utf8'))
  if (version !== JSON.parse(readFileSync(join(project, 'apps/desktop/package.json'), 'utf8')).version) throw new Error('Modern and Win7 application versions must match')
  const sourceOptions = { source: process.env.MONKEYAI_OHMYAGENT_SRC, revision: process.env.MONKEYAI_OHMYAGENT_REV }
  const source = resolveEngineSource(project, sourceOptions)
  const resources = join(project, 'apps/desktop-win7/resources')
  const output = join(resources, 'bin/win-x64'), records = join(resources, 'build')
  for (const directory of [output, records, join(project, '.cache')]) mkdirSync(directory, { recursive: true })
  const staging = mkdtempSync(join(project, '.cache/go-win7-'))
  let toolchain
  try {
    const ripgrep = await prepareRipgrepOverlay(source.directory, staging)
    const powershell = preparePowerShellOverlay(source.directory, staging)
    const overlay = join(staging, 'engine-overlay.json')
    writeFileSync(overlay, JSON.stringify({ Replace: { ...JSON.parse(readFileSync(ripgrep.overlay, 'utf8')).Replace, ...powershell.replacements } }))
    toolchain = await prepareWin7Go()
    console.log(`Building Win7 engine and runtime with one locked Go ${toolchain.provenance.version} SDK`)

    const { data, pe, ...engine } = compile(toolchain, source.directory, join(output, 'ohmyagent.exe'), 'ohmyagent', 'github.com/chaitin/ohmyagent/internal/buildinfo.Version', source.version, overlay)
    const embeddedOffset = data.indexOf(ripgrep.compressed)
    if (embeddedOffset < 0) throw new Error('The compatible ripgrep binary was not embedded by the Go overlay')
    const after = resolveEngineSource(project, sourceOptions)
    if (after.revision !== source.revision || after.dirty !== source.dirty) throw new Error('Engine source changed during Win7 build')
    const engineRecord = { schema: 1, flavor: 'win7', revision: source.revision, dirty: source.dirty, engineVersion: source.version, ...engine, pe: { machine: pe.machine, osVersion: pe.osVersion, subsystemVersion: pe.subsystemVersion, rootedDeletionUsed: pe.rootedDeletionUsed, rootedDeletionLinked: pe.rootedDeletionLinked, powershell: verifyPowerShellPayload(data) }, toolchain: toolchain.provenance, ripgrep: { ...ripgrep.record, embeddedOffset }, powershell: powershell.record }
    writeFileSync(join(records, 'engine-build.json'), JSON.stringify(engineRecord, null, 2) + '\n')
    const licenses = join(resources, 'licenses/ripgrep')
    mkdirSync(licenses, { recursive: true })
    for (const name of ['COPYING', 'UNLICENSE', 'LICENSE-MIT']) copyFileSync(join(ripgrep.licenseDirectory, name), join(licenses, name))
    syncEngineModels(source.directory, project, source.dirty ? source.revision + '-dirty' : source.revision)

    const runtimeTags = ['monkeyai_win7']
    const terminal = await prepareRuntimeWinpty({ output: join(output, 'winpty') })
    const runtime = compile(toolchain, join(project, 'apps/runtime'), join(output, 'monkeyai-runtime.exe'), 'monkeyai-runtime', 'github.com/chaitin/MonkeyAI/runtime/internal/app.Version', version, undefined, runtimeTags)
    const runtimeLicenses = buildRuntimeLicenses(project, { directory: output, go: toolchain.go, env: toolchain.env, tags: runtimeTags })
    const runtimeRecord = { schema: 1, flavor: 'win7', program: 'monkeyai-runtime', version, buildTags: runtimeTags, terminal, licenses: runtimeLicenses, sha256: runtime.sha256, payloadSha256: runtime.payloadSha256, bytes: runtime.bytes, pe: runtime.pe, toolchain: toolchain.provenance }
    writeFileSync(join(records, 'runtime-build.json'), JSON.stringify(runtimeRecord, null, 2) + '\n')
    console.log(`Win7 engine: ${engine.sha256}; runtime ${version}: ${runtime.sha256}`)
  } finally { toolchain?.dispose(); rmSync(staging, { recursive: true, force: true }) }
}

if (isMain(import.meta.url)) await buildWin7Go()
