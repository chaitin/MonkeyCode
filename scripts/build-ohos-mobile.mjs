/**
 * [INPUT]: 独立 mobile 依赖、上游桌面版本与统一 versionCode 推导。
 * [OUTPUT]: prod + release 的手机 HAP；不读取或处理签名材料。
 * [POS]: 手机端鸿蒙构建入口；Metro 与原生 release 同时生效。
 * [PROTOCOL]: 变更时检查 mobile/guidelines.md。
 */
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, rmSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { versionCodeOf } from './version-format.mjs'
import { buildEnvironment } from './package-config.mjs'
import { isMain } from './is-main.mjs'

export function buildOhosMobile(project, { environment = process.env, run = execFileSync } = {}) {
  const { version } = JSON.parse(readFileSync(join(project, 'apps/desktop/package.json'), 'utf8'))
  const cwd = join(project, 'mobile')
  const hap = join(cwd, 'harmony/entry/build/default/outputs/default/entry-default-unsigned.hap')
  rmSync(join(cwd, 'harmony/entry/build/default/outputs'), { recursive: true, force: true })
  run(process.execPath, ['scripts/build.mjs', '--mode', 'prod', '--version', version, '--version-code', String(versionCodeOf(version))], {
    cwd, stdio: 'inherit', env: buildEnvironment(environment),
  })
  if (!existsSync(hap)) throw new Error('手机端构建没有产出本次未签名 HAP')
  const bytecode = run('unzip', ['-p', hap, 'resources/rawfile/hermes_bundle.hbc'], { maxBuffer: 32 << 20, stdio: ['ignore', 'pipe', 'pipe'] })
  if (!Buffer.from(bytecode).subarray(0, 8).equals(Buffer.from('c61fbc03c103191f', 'hex'))) throw new Error('手机 HAP 缺少有效的离线 Hermes bundle')
  return { hap, version }
}

if (isMain(import.meta.url)) buildOhosMobile(resolve(dirname(fileURLToPath(import.meta.url)), '..'))
