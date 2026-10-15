/**
 * [INPUT]: 依赖锁定引擎、兼容 Go SDK、PowerShell 与 ripgrep overlays。
 * [OUTPUT]: 构建 Win7 引擎、模型表、许可与可复核来源记录。
 * [POS]: 独立兼容引擎构建；以 Go overlay 替换输入，不修改子模块。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { resolveEngineSource } from './engine-source.mjs'
import { prepareWin7Go, fileHash } from './win7-toolchain.mjs'
import { binaryMatchesTarget } from './package-native.mjs'
import { syncEngineModels } from './engine-models.mjs'
import { inspectWin7Go, sha256 } from './runtime-win7.mjs'
import { peUnsignedPayload } from './pe-file.mjs'
import { prepareRipgrepOverlay } from './ripgrep-win7.mjs'
import { preparePowerShellOverlay, verifyPowerShellPayload } from './powershell-win7.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const sourceOptions = { source: process.env.MONKEYAI_OHMYAGENT_SRC, revision: process.env.MONKEYAI_OHMYAGENT_REV }
const source = resolveEngineSource(root, sourceOptions)
const output = join(root, 'apps/desktop-win7/resources/bin/win-x64/ohmyagent.exe')
mkdirSync(dirname(output), { recursive: true })
mkdirSync(join(root, '.cache'), { recursive: true })
const staging = mkdtempSync(join(root, '.cache/engine-win7-'))
let toolchain
try {
  const ripgrep = await prepareRipgrepOverlay(source.directory, staging)
  const powershell = preparePowerShellOverlay(source.directory, staging)
  const overlay = join(staging, 'engine-overlay.json')
  writeFileSync(overlay, JSON.stringify({ Replace: { ...JSON.parse(readFileSync(ripgrep.overlay, 'utf8')).Replace, ...powershell.replacements } }))
  toolchain = await prepareWin7Go()
  console.log(`Building Win7 x64 engine ${source.version} with locked Go ${toolchain.provenance.version}`)
  execFileSync(toolchain.go, ['build', '-overlay', overlay, '-trimpath', '-buildvcs=false', '-mod=readonly', '-ldflags', `-s -w -X github.com/chaitin/ohmyagent/internal/buildinfo.Version=${source.version}`, '-o', output, './cmd/ohmyagent'], {
    cwd: source.directory, env: toolchain.env, stdio: 'inherit',
  })
  if (!binaryMatchesTarget(output, { os: 'win', arch: 'x64' })) throw new Error('Win7 engine architecture is invalid')
  const bytes = readFileSync(output), pe = inspectWin7Go(bytes, 'Win7 engine')
  const powershellLinkage = verifyPowerShellPayload(bytes)
  if ([pe.osVersion, pe.subsystemVersion].some(([major, minor]) => major > 6 || major === 6 && minor > 1)) throw new Error('Engine PE requires a newer Windows version')
  const embeddedOffset = bytes.indexOf(ripgrep.compressed)
  if (embeddedOffset < 0) throw new Error('The compatible ripgrep binary was not embedded by the Go overlay')
  const after = resolveEngineSource(root, sourceOptions)
  if (after.revision !== source.revision || after.dirty !== source.dirty) throw new Error('Engine source changed during Win7 build')
  const record = { schema: 1, flavor: 'win7', revision: source.revision, dirty: source.dirty, engineVersion: source.version, sha256: await fileHash(output), payloadSha256: sha256(peUnsignedPayload(bytes)), bytes: statSync(output).size, pe: { machine: pe.machine, osVersion: pe.osVersion, subsystemVersion: pe.subsystemVersion, rootedDeletionUsed: pe.rootedDeletionUsed, rootedDeletionLinked: pe.rootedDeletionLinked, powershell: powershellLinkage }, toolchain: toolchain.provenance, ripgrep: { ...ripgrep.record, embeddedOffset }, powershell: powershell.record }
  const records = join(root, 'apps/desktop-win7/resources/build')
  mkdirSync(records, { recursive: true })
  writeFileSync(join(records, 'engine-build.json'), JSON.stringify(record, null, 2) + '\n')
  const licenses = join(root, 'apps/desktop-win7/resources/licenses/ripgrep')
  mkdirSync(licenses, { recursive: true })
  for (const name of ['COPYING', 'UNLICENSE', 'LICENSE-MIT']) copyFileSync(join(ripgrep.licenseDirectory, name), join(licenses, name))
  syncEngineModels(source.directory, root, source.dirty ? source.revision + '-dirty' : source.revision)
  console.log(`Win7 engine compiled: ${record.bytes} bytes, SHA256 ${record.sha256}`)
} finally { toolchain?.dispose(); rmSync(staging, { recursive: true, force: true }) }
