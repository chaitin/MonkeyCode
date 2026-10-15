/**
 * [INPUT]: 依赖固定 Win7 Go SDK、runtime 源码、版本与 PE 校验。
 * [OUTPUT]: 构建 monkeyai-runtime.exe 并记录工具链、未签名负载摘要及 PE 版本。
 * [POS]: Win7 Go runtime 构建入口；产物与现代版隔离，不改写源码。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { prepareWin7Go, fileHash } from './win7-toolchain.mjs'
import { inspectWin7Imports } from './win7-imports.mjs'
import { peUnsignedPayload } from './pe-file.mjs'
import { isMain } from './is-main.mjs'

export const sha256 = data => createHash('sha256').update(data).digest('hex')

export function inspectWin7Go(data, label) {
  const pe = inspectWin7Imports(data, label)
  if (pe.machine !== 0x8664 || [pe.osVersion, pe.subsystemVersion].some(([major, minor]) => major > 6 || major === 6 && minor > 1)) throw new Error(`${label} has an incompatible PE target`)
  const rootedDeletionUsed = data.includes(Buffer.from('os.(*Root).RemoveAll')) || data.includes(Buffer.from('os.rootRemoveAll'))
  const rootedDeletionLinked = data.includes(Buffer.from('root_removeall_win7_windows.go'))
  if (rootedDeletionUsed && !rootedDeletionLinked) throw new Error(`${label} uses os.Root.RemoveAll without the locked Win7 fix`)
  return { machine: pe.machine, osVersion: pe.osVersion, subsystemVersion: pe.subsystemVersion, rootedDeletionUsed, rootedDeletionLinked, imports: pe.imports }
}

export async function buildWin7Runtime(project = resolve(dirname(fileURLToPath(import.meta.url)), '..')) {
  const modern = JSON.parse(readFileSync(join(project, 'apps/desktop/package.json'), 'utf8'))
  const legacy = JSON.parse(readFileSync(join(project, 'apps/desktop-win7/package.json'), 'utf8'))
  if (modern.version !== legacy.version) throw new Error('Modern and Win7 application versions must match')
  const output = join(project, 'apps/desktop-win7/resources/bin/win-x64/monkeyai-runtime.exe')
  const records = join(project, 'apps/desktop-win7/resources/build')
  mkdirSync(dirname(output), { recursive: true })
  mkdirSync(records, { recursive: true })
  const toolchain = await prepareWin7Go()
  try {
    execFileSync(toolchain.go, ['build', '-trimpath', '-buildvcs=false', '-mod=readonly', '-ldflags', `-s -w -X github.com/chaitin/MonkeyAI/runtime/internal/app.Version=${legacy.version}`, '-o', output, './cmd/monkeyai-runtime'], {
      cwd: join(project, 'apps/runtime'), env: toolchain.env, stdio: 'inherit',
    })
    const bytes = readFileSync(output)
    const record = { schema: 1, flavor: 'win7', program: 'monkeyai-runtime', version: legacy.version, sha256: await fileHash(output), payloadSha256: sha256(peUnsignedPayload(bytes)), bytes: bytes.length, pe: inspectWin7Go(bytes, 'monkeyai-runtime'), toolchain: toolchain.provenance }
    writeFileSync(join(records, 'runtime-build.json'), JSON.stringify(record, null, 2) + '\n')
    console.log(`Win7 runtime ${legacy.version}: ${bytes.length} bytes, SHA256 ${record.sha256}`)
    return output
  } finally { toolchain.dispose() }
}

if (isMain(import.meta.url)) await buildWin7Runtime()
