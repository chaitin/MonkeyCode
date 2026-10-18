/**
 * [INPUT]: 依赖公网 npm registry（npm pack）与 sharp 已安装的版本。
 * [OUTPUT]: 把 @img/sharp-wasm32 及其依赖 @emnapi/runtime、tslib 装进 .cache/ohos-sharp-wasm/node_modules/。
 * [POS]: 鸿蒙的 sharp 走官方 WebAssembly 构建；这三个包不在 sharp 的 optionalDependencies 里，
 *        也不是本仓库的直接依赖，无法由 pnpm install 带进来，只能在构建期单独拉。
 *        装到 .cache 而不是 node_modules，避让 pnpm 的目录管理与打包核对规则。
 * [PROTOCOL]: 变更时更新此头部，然后检查 harmony/docs/guidelines.md
 */
import { execFileSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { isMain } from './is-main.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')

/**
 * 为什么不用 package.json 的 devDependency：`pnpm install` 之后 @img/sharp-wasm32 会出现在
 * 全局的 node_modules/.pnpm 里，而 scripts/package-native.mjs 会把 @img 下所有带 `sharp-` 前缀、
 * 又不是当前平台原生产物的目录判为「混入其它平台的原生模块」，桌面端四个平台的打包会全部失败。
 * 所以只在鸿蒙构建时装，并且只装进 apps/desktop/node_modules（不进 lockfile）。

 * 版本必须与 sharp 主包一致：wasm 产物是同版本 sharp 的绑定层，版本错配拿不到对应的 N-API 契约。
 */
/**
 * 版本全部固定，不按 semver 范围浮动：@img/sharp-wasm32 与 @emnapi/runtime、tslib 是
 * 运行时相互调用的组合，真机上验证过的就是这一组。@emnapi/runtime 声明 `^1.11.3`、
 * tslib 声明 `^2`，浮动版本可能在无人察觉时换掉 wasm 的 N-API 桥接实现。
 */
const DEPENDENCIES = [
  { name: '@img/sharp-wasm32', scoped: true },
  { name: '@emnapi/runtime', scoped: true, version: '1.11.3' },
  { name: 'tslib', scoped: false, version: '2.8.1' },
]

/**
 * wasm 版 sharp 的版本，从已安装的 sharp 读，避免手抄版本号。
 * 不写死路径：pnpm 会把 sharp 装进 .pnpm/<pkg>@<ver>_<hash>/，之后再加 patch 或改依赖都会变；
 * 但 apps/desktop/node_modules 下的软链名稳定，而 sharp 的 exports 没有暴露 package.json，
 * require.resolve('sharp/package.json') 会报 ERR_PACKAGE_PATH_NOT_EXPORTED。
 */
export function sharpVersion(project) {
  const file = join(project, 'apps/desktop/node_modules/sharp/package.json')
  if (!existsSync(file)) throw new Error(`找不到 ${file}：先执行 pnpm install`)
  return JSON.parse(readFileSync(file, 'utf8')).version
}

/**
 * 目标目录：.cache/ohos-sharp-wasm/node_modules/<name>。
 *
 * 不能装进 apps/desktop/node_modules：那是 pnpm 管的目录，随后任何一个 pnpm 命令
 * （build 会触发依赖状态检查、必要时重跑 install）都会把它清掉；
 * 而 package-native.mjs 还会把 @img 下带 `sharp-` 前缀的非本平台目录判为「混入其它平台」。
 * 放 .cache 后由 harmony-hap-dep-seed.mjs 直接复制进 HAP，两条路径互不干扰。
 */
export function installPath(project, name) {
  return join(project, '.cache/ohos-sharp-wasm/node_modules', name)
}

function packAndExtract(project, spec, cacheRoot) {
  mkdirSync(cacheRoot, { recursive: true })
  // npm pack 会按 spec 解析出确切版本，输出 tgz 文件名
  const output = execFileSync('npm', ['pack', spec, '--silent'], {
    cwd: cacheRoot, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'],
  }).trim().split('\n').pop()
  const archive = join(cacheRoot, output)
  if (!existsSync(archive)) throw new Error(`npm pack ${spec} 没有产出 tgz（输出：${output}）`)

  const unpacked = join(cacheRoot, `x-${output.replace(/\.tgz$/, '')}`)
  rmSync(unpacked, { recursive: true, force: true })
  mkdirSync(unpacked, { recursive: true })
  execFileSync('tar', ['xzf', archive, '-C', unpacked], { stdio: 'inherit' })
  const pkg = join(unpacked, 'package')
  if (!existsSync(pkg)) throw new Error(`${archive} 里没有 package/ 目录`)
  return pkg
}

function isInstalled(project, name, version) {
  const dir = installPath(project, name)
  const manifest = join(dir, 'package.json')
  if (!existsSync(manifest)) return false
  try {
    return JSON.parse(readFileSync(manifest, 'utf8')).version === version
  } catch {
    return false
  }
}

export function fetchSharpWasm(project, { cacheRoot = join(project, '.cache/sharp-wasm-tarballs') } = {}) {
  const version = sharpVersion(project)
  console.log(`sharp ${version}：准备 WebAssembly 依赖`)

  for (const { name, version: pinned } of DEPENDENCIES) {
    const resolved = pinned ?? version
    if (isInstalled(project, name, resolved)) {
      console.log(`  ${name}@${resolved} 已就位，跳过`)
      continue
    }
    const spec = `${name}@${resolved}`
    console.log(`  拉取 ${spec}`)
    const packed = packAndExtract(project, spec, cacheRoot)
    const target = installPath(project, name)
    rmSync(target, { recursive: true, force: true })
    mkdirSync(dirname(target), { recursive: true })
    cpSync(packed, target, { recursive: true })
    const installed = JSON.parse(readFileSync(join(target, 'package.json'), 'utf8')).version
    console.log(`    → ${target} (${installed})`)
  }

  // 三个包各自依赖对方，装完确认整条链在
  for (const { name } of DEPENDENCIES) {
    if (!existsSync(join(installPath(project, name), 'package.json'))) {
      throw new Error(`${name} 没有装成功`)
    }
  }
  // 真正的入口文件：只有这三个都在，sharp 的 wasm 分支才加载得起来
  const entry = join(installPath(project, '@img/sharp-wasm32'), 'lib')
  const wasm = existsSync(entry) ? readdirSync(entry).filter(name => name.endsWith('.wasm')) : []
  if (wasm.length === 0) throw new Error(`@img/sharp-wasm32/lib 下没有 .wasm 文件：${entry}`)
  console.log(`  wasm 模块：${wasm.join(', ')}`)
  return installPath(project, '@img/sharp-wasm32')
}

if (isMain(import.meta.url)) fetchSharpWasm(root)
