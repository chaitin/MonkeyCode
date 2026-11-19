/**
 * [INPUT]: 依赖 OHOS SDK 的 clang/sysroot、harmony/native 下的 C 源码、
 *          vectorizer 的上游 git 仓库与 Rust 1.96.0 工具链。
 * [OUTPUT]: 把 deviceinfo.node、fileshare.node 与 vectorizer.node 编到 apps/desktop/resources/bin/ohos-arm64/。
 * [POS]: 鸿蒙原生 N-API 模块的编译入口；这三个模块没有可用的官方 OHOS 预编译产物，必须自编。
 * [PROTOCOL]: 变更时更新此头部，然后检查 harmony/docs/guidelines.md
 */
import { execFileSync } from 'node:child_process'
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { isMain } from './is-main.mjs'
import { VECTORIZER_RUST_CHANNEL, ohosNativeDir } from './toolchains.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')

/** vectorizer 的上游仓库与版本；crates 不跟踪 Cargo.lock，必须自己锁依赖 */
const VECTORIZER = {
  repo: 'https://github.com/neplextech/vectorizer.git',
  revision: 'v0.1.0',
  // 依赖树里两处会解析到互相不兼容的版本，必须钉死：
  //   - parcel_selectors 0.28.3 要求 cssparser 0.37，而 lightningcss 用 0.33
  //   - oxvg_path 约束是 ">=0.0"，会拉 0.0.9 的 oxvg_parse，与其它 oxvg 0.0.5 冲突
  pins: [
    ['parcel_selectors', '0.28.1'],
    ['oxvg_path', '0.0.5'],
  ],
  // napi-rs 3.x 默认开 dyn-symbols：运行时 dlopen/dlsym 解析 napi_* 符号。
  // 鸿蒙的 musl 有 library namespace 隔离，dlopen 找不到 libelectron.so，返回 NULL，
  // 随后解引用直接 SIGSEGV 且没有任何日志。关掉默认特性改为静态引用。
  napiPatch: 'napi = { version = "3.0.0", default-features = false, features = ["serde-json", "napi4"] }',
}

const TARGET = 'aarch64-unknown-linux-ohos'
const TARGET_ENV = 'AARCH64_UNKNOWN_LINUX_OHOS'

export function ohosBinDir(project) {
  return join(project, 'apps/desktop/resources/bin/ohos-arm64')
}

function sdk(project, environment = process.env) {
  const native = ohosNativeDir(environment)
  const out = {
    native,
    clang: join(native, 'llvm/bin/clang'),
    sysroot: join(native, 'sysroot'),
  }
  for (const file of [out.clang, join(out.sysroot, 'usr/include/node_api.h')]) {
    if (!existsSync(file)) throw new Error(`OHOS SDK 不完整，缺少 ${file}（检查 DEVECO_HOME）`)
  }
  return out
}

function run(command, args, options = {}) {
  try {
    return execFileSync(command, args, { stdio: 'inherit', ...options })
  } catch (error) {
    if (error.code === 'ENOENT') throw new Error(`找不到 ${command}：请确认工具链已安装并在 PATH 里`)
    throw error
  }
}

/**
 * 用 OHOS clang 把 harmony/native 下的纯 C 模块编成 .node。
 *
 * 三个模块都不链接 SDK 里的 .so，符号留给运行时 dlsym —— Electron 主进程未必已经
 * 加载那些库，而链接失败会让整个模块 dlopen 失败。共同点就这几行，集中在这里。
 */
function buildNativeModule(project, { name, environment = process.env }) {
  const { clang, sysroot } = sdk(project, environment)
  const source = join(project, `harmony/native/${name}.c`)
  if (!existsSync(source)) throw new Error(`找不到 ${source}`)
  const out = join(ohosBinDir(project), `${name}.node`)
  mkdirSync(dirname(out), { recursive: true })

  console.log(`building ${name} with OHOS clang → ${out}`)
  run(clang, [
    `--target=aarch64-linux-ohos`, `--sysroot=${sysroot}`,
    '-shared', '-fPIC', '-O2',
    `-DNODE_GYP_MODULE_NAME=${name}`, '-DNAPI_VERSION=8',
    `-I${sysroot}/usr/include`,
    // 未定义符号留给运行时（dlsym 走的是 libc 的符号表，不需要额外链接）
    '-Wl,--unresolved-symbols=ignore-all',
    '-o', out, source,
  ])
  chmodSync(out, 0o755)
  console.log(`  ${(statSync(out).size / 1024).toFixed(1)} KB`)
  return out
}

/**
 * fileshare：重新激活持久化的目录授权。dialog.showOpenDialog 选的目录只是临时授权，
 * C++ 层会 persistPermission，但重启后没人 activatePermission，访问就变 EACCES。
 * 与 deviceinfo 一样用 dlsym 运行时查符号，纯 C。
 */
export function buildFileShare(project, { environment = process.env } = {}) {
  return buildNativeModule(project, { name: 'fileshare', environment })
}

/**
 * deviceinfo：读 HarmonyOS 的发行版名称与增量版本号，供 Electron 主进程填报 device 字段。
 * 源码在 harmony/native/deviceinfo.c，用 dlsym 在运行时查符号，不链接 libdeviceinfo，
 * 所以不需要 sysroot 里有对应的 .so，也不会因为宿主没加载它而加载失败。
 * 纯 C。
 */
export function buildDeviceInfo(project, { environment = process.env } = {}) {
  return buildNativeModule(project, { name: 'deviceinfo', environment })
}

/**
 * netdns：读鸿蒙当前默认网络的 DNS 服务器地址。
 *
 * 系统真正生效的 DNS 在 netmanager 里，而 /etc/resolv.conf 是系统分区的旧文件、应用改不了；
 * 纯 Go 子进程（runtime、ohmyagent）只认那个文件，于是内网域名解析不了。
 * 这里把真实地址取出来交给它们。需要 ohos.permission.GET_NETWORK_INFO。
 */
export function buildNetDns(project, { environment = process.env } = {}) {
  return buildNativeModule(project, { name: 'netdns', environment })
}

/** vectorizer 源码缓存：clone 一次，之后只切 tag，避免每次构建都拉整个仓库 */
function vectorizerSource(cacheRoot) {
  const dir = join(cacheRoot, 'vectorizer-src')
  if (!existsSync(join(dir, '.git'))) {
    mkdirSync(cacheRoot, { recursive: true })
    console.log(`cloning ${VECTORIZER.repo}`)
    run('git', ['clone', '--quiet', VECTORIZER.repo, dir])
  }
  try {
    run('git', ['-C', dir, 'fetch', '--quiet', '--tags', '--depth=1', 'origin', VECTORIZER.revision])
  } catch { /* 离线或已存在该 tag：checkout 会给出结论 */ }
  run('git', ['-C', dir, 'checkout', '--quiet', VECTORIZER.revision])
  return dir
}

/** 把 Cargo.toml 的 napi 依赖改成静态引用；已改过则不重复写 */
function patchNapiFeatures(dir) {
  const file = join(dir, 'Cargo.toml')
  const text = readFileSync(file, 'utf8')
  if (text.includes('default-features = false')) {
    console.log('  Cargo.toml 已是静态链接模式')
    return
  }
  const patched = text.replace(/napi\s*=\s*\{[^}]*\}/, VECTORIZER.napiPatch)
  if (patched === text) throw new Error(`${file} 里没有找到 napi 依赖声明，上游布局可能变了`)
  writeFileSync(file, patched)
  console.log('  Cargo.toml 已改为静态链接')
}

export function buildVectorizer(project, { environment = process.env, cacheRoot = join(project, '.cache') } = {}) {
  const { clang, sysroot } = sdk(project, environment)
  const dir = vectorizerSource(cacheRoot)
  patchNapiFeatures(dir)

  const cargo = ['+' + VECTORIZER_RUST_CHANNEL]
  // 依赖锁定失败不致命（上游可能已修），但版本漂移会改变产物，所以把输出留在日志里
  for (const [name, version] of VECTORIZER.pins) {
    try {
      execFileSync('cargo', [...cargo, 'update', '-p', name, '--precise', version], { cwd: dir, stdio: 'pipe' })
    } catch { /* 忽略：见上面的注释 */ }
  }

  const out = join(ohosBinDir(project), 'vectorizer.node')
  mkdirSync(dirname(out), { recursive: true })
  console.log(`building vectorizer ${VECTORIZER.revision} with Rust ${VECTORIZER_RUST_CHANNEL} → ${out}`)
  run('cargo', [...cargo, 'build', '--release', '--target', TARGET], {
    cwd: dir,
    env: {
      ...environment,
      [`CARGO_TARGET_${TARGET_ENV}_LINKER`]: clang,
      [`CARGO_TARGET_${TARGET_ENV}_RUSTFLAGS`]: [
        '-Clink-arg=--target=aarch64-linux-ohos',
        `-Clink-arg=--sysroot=${sysroot}`,
        '-Clink-arg=-Wl,--unresolved-symbols=ignore-all',
        // 没有这个参数，链接结果会出现 0x10000 对齐的 RW 段，鸿蒙加载器直接 SIGSEGV
        '-Clink-arg=-Wl,-z,max-page-size=4096',
      ].join(' '),
    },
  })

  const built = join(dir, 'target', TARGET, 'release', 'libvectrace.so')
  if (!existsSync(built)) {
    throw new Error(`cargo 没有产出 ${built}：选中的 crate 名或产物名可能变了`)
  }
  copyFileSync(built, out)
  chmodSync(out, 0o755)
  console.log(`  ${(statSync(out).size / 1024 / 1024).toFixed(2)} MB`)
  return out
}

export function buildOhosNativeModules(project, options) {
  return {
    deviceinfo: buildDeviceInfo(project, options),
    fileshare: buildFileShare(project, options),
    netdns: buildNetDns(project, options),
    vectorizer: buildVectorizer(project, options),
  }
}

if (isMain(import.meta.url)) {
  const only = process.argv[2]
  if (!only || only === 'deviceinfo') buildDeviceInfo(root)
  if (!only || only === 'fileshare') buildFileShare(root)
  if (!only || only === 'netdns') buildNetDns(root)
  if (!only || only === 'vectorizer') buildVectorizer(root)
}
