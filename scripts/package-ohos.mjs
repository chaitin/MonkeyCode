/**
 * [INPUT]: 两端独立构建入口、统一版本与发行门禁。
 * [OUTPUT]: 两个 release HAP 与同时包含两端的 App Pack、校验和。
 * [POS]: CI 和本地发行编排；编译与签名分离。
 * [PROTOCOL]: 变更时检查 scripts/guidelines.md。
 */
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { buildOhosDesktop } from './build-ohos-desktop.mjs'
import { buildOhosMobile } from './build-ohos-mobile.mjs'
import { signOhosBundle } from './harmony-hap-sign.mjs'
import { resolveSigningMode } from './signing-mode.mjs'
import { assertReleaseGate } from './release-gate.mjs'
import { runtimeInstallerConfig } from './runtime-installer-config.mjs'
import { isMain } from './is-main.mjs'
export { applyVersion, versionCodeOf } from './build-ohos-desktop.mjs'

export function packageOhos(project, { unsigned, environment = process.env } = {}) {
  const desktop = buildOhosDesktop(project, { environment })
  const mobile = buildOhosMobile(project, { environment })
  const outDir = join(project, 'apps/desktop/dist/updates/ohos/arm64')
  rmSync(outDir, { recursive: true, force: true })
  const signing = resolveSigningMode({ platform: 'ohos', forced: unsigned === true, environment })
  const artifacts = signOhosBundle({
    haps: [desktop.hap, mobile.hap], outDir, basename: desktop.basename,
    unsigned: unsigned === true || signing.unsigned, environment,
    workDir: join(project, '.cache/ohos-signing'),
  })
  mkdirSync(outDir, { recursive: true })
  const sums = readdirSync(outDir).filter(name => /\.(hap|app)$/.test(name)).sort()
    .map(name => `${createHash('sha256').update(readFileSync(join(outDir, name))).digest('hex')}  ${name}`)
  writeFileSync(join(project, 'apps/desktop/dist/SHA256SUMS-ohos-arm64.txt'), sums.join('\n') + '\n')
  console.log('产物：')
  for (const file of [...artifacts.haps, artifacts.app]) console.log(`  ${file}`)
  return artifacts
}

if (isMain(import.meta.url)) {
  const project = resolve(dirname(fileURLToPath(import.meta.url)), '..')
  const { values } = parseArgs({ options: { unsigned: { type: 'boolean' }, 'skip-gate': { type: 'boolean' } } })
  if (!values['skip-gate']) {
    runtimeInstallerConfig(process.env, { required: true })
    assertReleaseGate(project, JSON.parse(readFileSync(join(project, 'apps/desktop/package.json'), 'utf8')).version)
  }
  packageOhos(project, { unsigned: values.unsigned })
}
