/**
 * [INPUT]: 依赖指定来源的设计系统目录和现有内置目录清单。
 * [OUTPUT]: 更新设计系统摘要和完整资源包 JSON。
 * [POS]: 构建资源同步入口；来源 ID 必须与内置目录一致。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { createHash } from 'node:crypto'
import { readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(fileURLToPath(new URL('..', import.meta.url)))
const sourceArgument = process.argv[2]
if (!sourceArgument) throw new Error('Usage: node scripts/sync-design-systems.mjs /path/to/open-design/od-upstream/design-systems')
const sourceRoot = resolve(sourceArgument)
const catalogPath = join(root, 'apps/design-provider/src/catalog/design-systems.json')
const packagesPath = join(root, 'apps/design-provider/src/catalog/design-system-packages.json')
const catalog = JSON.parse(readFileSync(catalogPath, 'utf8'))
const sourceIds = readdirSync(sourceRoot).filter(name => !name.startsWith('_') && statSync(join(sourceRoot, name)).isDirectory()).sort()
const catalogIds = catalog.map(system => system.id).sort()
if (JSON.stringify(sourceIds) !== JSON.stringify(catalogIds)) throw new Error(`Design system catalog mismatch: source=${sourceIds.length}, catalog=${catalogIds.length}`)

const packages = {}
for (const system of catalog) {
  const directory = join(sourceRoot, system.id)
  const files = Object.fromEntries(['DESIGN.md', 'tokens.css', 'components.html'].map(name => [name, readFileSync(join(directory, name), 'utf8')]))
  const metadata = Object.fromEntries(Object.entries(system).filter(([key]) => key !== 'digest'))
  const digest = `sha256:${createHash('sha256').update(JSON.stringify({ metadata, files })).digest('hex')}`
  system.digest = digest
  packages[system.id] = { digest, files }
}
writeFileSync(catalogPath, JSON.stringify(catalog, null, 2) + '\n')
writeFileSync(packagesPath, JSON.stringify(packages) + '\n')
console.log(`Synced ${catalog.length} design-system packages from ${basename(sourceRoot)}`)
