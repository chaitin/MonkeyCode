/**
 * [INPUT]: 已构建的 Android release APK、正式密钥库（默认 signature/android_keystore/monkeyai-release.jks）、SDK build-tools，以及 store/key 共用的单个密码（环境变量优先，缺了从 stdin 读）。
 * [OUTPUT]: 重新 zipalign 并用正式证书签名的 APK，打印 apksigner verify 的证书 DN 与 SHA-256 指纹。
 * [POS]: 本地重签入口：Gradle 默认 release 签的是 debug keystore，正式分发前用本脚本换成正式证书；CI 走 -Pandroid.injected.signing.*，不依赖本脚本。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { isMain } from './is-main.mjs'

const project = fileURLToPath(new URL('..', import.meta.url))
export const DEFAULT_APK = 'mobile/android/app/build/outputs/apk/release/app-release.apk'
export const DEFAULT_KEYSTORE = 'signature/android_keystore/monkeyai-release.jks'
export const DEFAULT_ARCH = 'arm64'

/** 密码交给 apksigner 时用的变量名；不沿用外部变量，stdin 读到的密码也走这条路而不是 argv */
const PASSWORD_ENV = 'ANDROID_SIGNING_PASSWORD'

function usage() {
  return `用法：node scripts/sign-android-apk.mjs [选项]

用 signature/android_keystore 里的正式证书重签已构建的 release APK。

选项：
  --input <apk>        待签名 APK（默认 ${DEFAULT_APK}）
  --keystore <file>    正式密钥库（默认 ${DEFAULT_KEYSTORE}）
  --alias <name>       key alias（默认取环境变量 ANDROID_KEY_ALIAS）
  --out <apk>          输出路径（默认 mobile/dist/updates/android/${DEFAULT_ARCH}/MonkeyAI-<版本>-android-${DEFAULT_ARCH}.apk）
  --arch <arm64|x64>   产物目录与默认文件名用的架构（默认 ${DEFAULT_ARCH}）
  --build-tools <dir>  指定 build-tools 目录（默认在 ANDROID_HOME 下取最高版本）

store 与 key 是同一个密码，按顺序取：
  1. 环境变量 ANDROID_KEYSTORE_PASSWORD（兼容 ANDROID_KEY_PASSWORD，两者不同则报错）
  2. 没有环境变量时从 stdin 读一行，终端下不回显
密码不进命令行参数：交给 apksigner 的是 env: 引用。

签名前先构建未带正式签名的 release APK：
  cd mobile/android
  JAVA_HOME=<jdk17> ANDROID_HOME=<sdk> APP_BUILD_MODE=prod APP_VERSION=<版本> \\
    ./gradlew assembleRelease --no-daemon -PreactNativeArchitectures=arm64-v8a
`
}

export function parseArgs(argv) {
  const options = {}
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--help' || arg === '-h') return { help: true }
    const key = arg.startsWith('--') ? arg.slice(2) : null
    if (!key) throw new Error(`未知参数：${arg}`)
    if (key === 'build-tools' || key === 'input' || key === 'keystore' || key === 'alias' || key === 'out' || key === 'arch') {
      const value = argv[++i]
      if (!value) throw new Error(`--${key} 缺少取值`)
      options[key === 'build-tools' ? 'buildTools' : key] = value
    } else {
      throw new Error(`未知参数：${arg}`)
    }
  }
  return options
}

/** 版本号取统一版本源，与 mobile-artifacts 的归档名保持一致 */
export function projectVersion(root = project) {
  return JSON.parse(readFileSync(join(root, 'apps/desktop/package.json'), 'utf8')).version
}

/**
 * minSdk 从 Gradle 的 ext 块读，签名时显式传给 apksigner。
 * 不传的话 apksigner 会去解析 AndroidManifest.xml 里的二进制资源；正式 APK 能解析，
 * 但这一步没必要，显式给值也让签名过程只依赖 build.gradle 这一处。
 */
export function projectMinSdk(root = project) {
  const gradle = readFileSync(join(root, 'mobile/android/build.gradle'), 'utf8')
  return Number(/minSdkVersion\s*=\s*(\d+)/.exec(gradle)?.[1] ?? 24)
}

/** 平台无关的 SDK 工具名：Windows 上分别是 .bat / .exe */
function toolName(name, platform = process.platform, ext = platform === 'win32' ? '.exe' : '') {
  return name + ext
}

/** 校验一个 build-tools 目录里 zipalign 与 apksigner 都在 */
export function toolsIn(directory, platform = process.platform) {
  const tools = {
    zipalign: join(directory, toolName('zipalign', platform)),
    apksigner: join(directory, toolName('apksigner', platform, platform === 'win32' ? '.bat' : '')),
  }
  for (const [name, file] of Object.entries(tools)) {
    if (!existsSync(file)) throw new Error(`${name} 不存在：${file}`)
  }
  return tools
}

/** 取最高版本号的 build-tools；版本号按数字段比较，避免 36.0.0 排在 36.1.0 前面 */
export function pickBuildTools(sdkRoot, platform = process.platform) {
  const dir = join(sdkRoot, 'build-tools')
  if (!existsSync(dir)) throw new Error(`build-tools 目录不存在：${dir}`)
  const versions = readdirSync(dir)
    .filter(name => /^\d+(?:\.\d+)*$/.test(name))
    .sort((a, b) => {
      const left = a.split('.').map(Number)
      const right = b.split('.').map(Number)
      for (let i = 0; i < Math.max(left.length, right.length); i++) {
        const diff = (left[i] ?? 0) - (right[i] ?? 0)
        if (diff !== 0) return diff
      }
      return 0
    })
  const version = versions.at(-1)
  if (!version) throw new Error(`build-tools 下没有版本目录：${dir}`)
  return toolsIn(join(dir, version), platform)
}

/**
 * store 与 key 是同一个密码，所以两个变量都当同一来源。
 * 同时存在且不同就直接拒绝：静默挑一个会让签名失败在 apksigner 里，错误信息指不到配置问题。
 */
export function passwordFromEnvironment(environment = process.env) {
  const store = environment.ANDROID_KEYSTORE_PASSWORD?.trim()
  const key = environment.ANDROID_KEY_PASSWORD?.trim()
  if (store && key && store !== key) {
    throw new Error('ANDROID_KEYSTORE_PASSWORD 与 ANDROID_KEY_PASSWORD 不一致：本项目 store 与 key 用同一个密码，只设 ANDROID_KEYSTORE_PASSWORD 即可')
  }
  return store || key || null
}

/**
 * 从 stdin 读密码：TTY 下隐藏回显，管道下读第一行。
 *
 * 只写 stderr，避免污染 stdout 上给脚本消费的签名结果。
 */
export async function readPassword({ stdin = process.stdin, stderr = process.stderr } = {}) {
  const label = '密钥库密码（store 与 key 同一个，输入不回显）：'
  if (!stdin.isTTY) {
    // 管道：不提示，直接读第一行；没有输入时按缺密码处理，不挂起
    let buffer = ''
    stdin.setEncoding('utf8')
    for await (const chunk of stdin) {
      buffer += chunk
      const end = buffer.indexOf('\n')
      if (end !== -1) {
        buffer = buffer.slice(0, end)
        stdin.destroy?.()
        break
      }
    }
    const value = buffer.replace(/\r$/, '')
    if (!value) throw new Error('缺少密码：stdin 没有读到内容，请设置 ANDROID_KEYSTORE_PASSWORD 或通过管道传入')
    return value
  }

  // 先进 raw mode 再提示：否则提示一出现就按键，Ctrl+C 会被终端驱动当成 SIGINT 抢先杀掉进程
  const wasRaw = stdin.isRaw
  stdin.setRawMode(true)
  stderr.write(label)
  stdin.resume()
  stdin.setEncoding('utf8')
  let value = ''
  try {
    for await (const chunk of stdin) {
      for (const char of chunk) {
        if (char === '\r' || char === '\n') {
          stderr.write('\n')
          if (!value) throw new Error('缺少密码：没有输入内容')
          return value
        }
        // raw mode 下 Ctrl+C 不再产生 SIGINT，要自己当成取消
        if (char === '\u0003') throw new Error('已取消')
        if (char === '\u007f' || char === '\b') {
          if (value) value = value.slice(0, -1)
          continue
        }
        if (char >= ' ') value += char
      }
    }
    throw new Error('缺少密码：stdin 在读到密码前就结束了')
  } finally {
    stdin.setRawMode(Boolean(wasRaw))
    stdin.pause()
  }
}

/** 从 verify 输出里取签名者 DN 与证书 SHA-256；取不到就当作失败，不给「看起来签了」的假象 */
export function parseSigner(output) {
  const dn = /Signer #1 certificate DN: (.+)/.exec(output)?.[1]?.trim()
  const sha256 = /Signer #1 certificate SHA-256 digest: ([0-9a-f]+)/.exec(output)?.[1]
  if (!dn || !sha256) throw new Error('apksigner verify 输出里找不到签名者信息')
  return { dn, sha256 }
}

function run(file, args, { environment = process.env, quiet = false } = {}) {
  const result = spawnSync(file, args, { encoding: 'utf8', env: environment, stdio: ['ignore', 'pipe', 'pipe'] })
  if (result.error) throw new Error(`${file} 执行失败：${result.error.message}`)
  if (result.status !== 0) {
    const detail = (result.stderr || result.stdout || '').trim()
    throw new Error(`${file} 退出码 ${result.status}${detail ? `：\n${detail}` : ''}`)
  }
  if (!quiet && result.stdout.trim()) process.stdout.write(result.stdout)
  return result.stdout
}

/**
 * apksigner 的密码/别名错误是 Java 堆栈，看不出该改什么。
 * 只在能确认原因时改写成一句可操作的话；其余原样抛，不猜。
 */
const SIGNING_HINTS = [
  {
    match: /UnrecoverableKeyException|BadPaddingException|password was incorrect|Keystore was tampered/i,
    hint: capability => `密钥库密码不正确，或 key alias 不对（store 与 key 用同一个密码；alias 用 keytool -list -keystore ${capability.keystore} 查）`,
  },
  {
    match: /No key with alias|alias .* does not exist|key alias .* not found|entry .* does not contain a key/i,
    hint: capability => `密钥库中没有 alias「${capability.alias}」，用 keytool -list -keystore ${capability.keystore} 查看`,
  },
]

function explainSigningFailure(error, capability) {
  const text = error instanceof Error ? error.message : String(error)
  const match = SIGNING_HINTS.find(entry => entry.match.test(text))
  return match ? new Error(match.hint(capability)) : error
}

/**
 * 重签一个已构建的 APK。
 *
 * 顺序不能反：zipalign 会剥掉已有 v2/v3 签名块，先对齐再签才能同时保留对齐与签名；
 * 反过来签完再对齐会把签名块拆掉，产物看着是 APK，实际校验不过。
 */
export function signApk({
  input,
  keystore,
  alias,
  password,
  out,
  buildTools,
  minSdk = projectMinSdk(),
  environment = process.env,
  stdout = process.stdout,
}) {
  const keyAlias = alias ?? environment.ANDROID_KEY_ALIAS
  const missing = [
    !password && '密码（ANDROID_KEYSTORE_PASSWORD 或 stdin）',
    !keyAlias && 'ANDROID_KEY_ALIAS（或 --alias）',
  ].filter(Boolean)
  if (missing.length) {
    throw new Error(`缺少签名凭据：${missing.join('、')}。\n已知密码但不确定 alias 时：keytool -list -keystore ${keystore}`)
  }
  if (!existsSync(input)) throw new Error(`待签名 APK 不存在：${input}。先运行 gradlew assembleRelease。`)
  if (!existsSync(keystore)) throw new Error(`密钥库不存在：${keystore}`)

  // 密码只进子进程环境：argv 会留在进程列表和 shell 历史里
  const childEnvironment = { ...environment, [PASSWORD_ENV]: password }

  mkdirSync(resolve(out, '..'), { recursive: true })
  const aligned = `${out}.zipalign.tmp`
  const signed = `${out}.sign.tmp`
  try {
    // -p：页对齐，Android 11+ 的 mmap 需要；-f：覆盖临时文件
    run(buildTools.zipalign, ['-p', '-f', '4', input, aligned], { environment: childEnvironment, quiet: true })
    try {
      run(buildTools.apksigner, [
        'sign',
        '--ks', keystore,
        '--ks-pass', `env:${PASSWORD_ENV}`,
        '--ks-key-alias', keyAlias,
        '--key-pass', `env:${PASSWORD_ENV}`,
        '--min-sdk-version', String(minSdk),
        '--v1-signing-enabled', 'true',
        '--v2-signing-enabled', 'true',
        '--v3-signing-enabled', 'true',
        '--v4-signing-enabled', 'false',
        '--out', signed,
        aligned,
      ], { environment: childEnvironment, quiet: true })
    } catch (error) {
      throw explainSigningFailure(error, { keystore, alias: keyAlias })
    }
    const verify = run(buildTools.apksigner, ['verify', '--verbose', '--print-certs', '--min-sdk-version', String(minSdk), signed], { environment: childEnvironment, quiet: true })
    const signer = parseSigner(verify)
    // 最后一步才覆盖输出：中途失败不会留下半成品
    rmSync(out, { force: true })
    renameSync(signed, out)
    stdout.write(`已签名：${out}\n  大小：${statSync(out).size} 字节\n  签名者：${signer.dn}\n  证书 SHA-256：${signer.sha256}\n`)
    return { out, ...signer }
  } finally {
    rmSync(aligned, { force: true })
    rmSync(signed, { force: true })
  }
}

async function main(argv) {
  const options = parseArgs(argv)
  if (options.help) {
    process.stdout.write(usage())
    return 0
  }
  const sdkRoot = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT
  const buildTools = options.buildTools
    ? toolsIn(resolve(project, options.buildTools))
    : sdkRoot
      ? pickBuildTools(sdkRoot)
      : (() => { throw new Error('缺少 ANDROID_HOME / ANDROID_SDK_ROOT，无法定位 zipalign 与 apksigner（或用 --build-tools 指定）') })()
  const input = resolve(project, options.input ?? DEFAULT_APK)
  const keystore = resolve(project, options.keystore ?? DEFAULT_KEYSTORE)
  const arch = options.arch ?? DEFAULT_ARCH
  const out = resolve(project, options.out ?? join('mobile/dist/updates/android', arch, `MonkeyAI-${projectVersion()}-android-${arch}.apk`))
  // 先查完文件与 alias 再问密码：交互输入完成才发现路径写错，白输一遍
  if (!existsSync(input)) throw new Error(`待签名 APK 不存在：${input}。先运行 gradlew assembleRelease。`)
  if (!existsSync(keystore)) throw new Error(`密钥库不存在：${keystore}`)
  const alias = options.alias ?? process.env.ANDROID_KEY_ALIAS
  if (!alias) throw new Error(`缺少 key alias：设 ANDROID_KEY_ALIAS 或传 --alias。查 alias：keytool -list -keystore ${keystore}`)
  const password = passwordFromEnvironment() ?? await readPassword()
  signApk({ input, keystore, alias, password, out, buildTools })
  return 0
}

if (isMain(import.meta.url)) {
  main(process.argv.slice(2)).then(
    code => { process.exitCode = code },
    error => {
      console.error(error instanceof Error ? error.message : String(error))
      process.exitCode = 1
    },
  )
}
