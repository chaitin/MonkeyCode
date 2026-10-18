/**
 * [INPUT]: 依赖 DevEco SDK 的 hap-sign-tool.jar、AGC 证书与 Profile（环境变量给路径或 base64）、
 *          密钥库 p12 及其密码，以及 hvigor 产出的未签名 HAP 与 .app 模板。
 * [OUTPUT]: 已签名的 HAP 与已签名的 .app；unsigned 模式下只产出未签名的 HAP。
 * [POS]: 鸿蒙发行包的签名层；HAP 与 .app 必须各自签名，缺任一层 AGC 上传会报 991「非法软件包」。
 * [PROTOCOL]: 变更时更新此头部，然后检查 harmony/docs/guidelines.md
 */
import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { isMain } from './is-main.mjs'
import { ohosNativeDir } from './toolchains.mjs'

/** 与 build-profile.json5 的 compatibleSdkVersion 6.0.0(20) 对应；改一处必须改另一处 */
export const COMPATIBLE_VERSION = '20'

/**
 * 两种提供方式，路径优先：
 *   - `*_PATH`：本地已有的实体文件（开发机上直接指到 signature/ 里）
 *   - `*_BASE64`：CI 的 Secret，没有文件系统可以挂载
 * 密码只有环境变量一种来源，不进文件。
 */
const SOURCES = {
  cert: { path: 'OHOS_CERT_PATH', base64: 'OHOS_CERT_BASE64' },
  profile: { path: 'OHOS_PROFILE_PATH', base64: 'OHOS_PROFILE_BASE64' },
  keystore: { path: 'OHOS_KEYSTORE_PATH', base64: 'OHOS_KEYSTORE_BASE64' },
}
const SECRETS = {
  keyPwd: 'OHOS_KEY_PWD',
  storePwd: 'OHOS_STORE_PWD',
}

export function signToolPath(environment = process.env) {
  const tool = join(ohosNativeDir(environment), '..', 'toolchains', 'lib', 'hap-sign-tool.jar')
  if (!existsSync(tool)) throw new Error(`找不到 ${tool}：DEVECO_HOME 指向的 SDK 不完整`)
  return tool
}

/**
 * 准备三份签名材料，返回它们的路径。
 * 有 `*_PATH` 就用实体文件（不复制，避免把密钥多留一份在 .cache 里）；
 * 只有 base64 时才落到 workDir。调用方负责在结束时清理 workDir。
 */
function materialize(workDir, environment) {
  mkdirSync(workDir, { recursive: true })
  const resolve = (kind, filename) => {
    const { path: pathEnv, base64: base64Env } = SOURCES[kind]
    const given = environment[pathEnv]?.trim()
    if (given) {
      if (!existsSync(given)) throw new Error(`${pathEnv} 指向的文件不存在：${given}`)
      return given
    }
    const encoded = environment[base64Env]?.trim()
    if (!encoded) throw new Error(`未设置 ${pathEnv} 或 ${base64Env}`)
    const file = join(workDir, filename)
    writeFileSync(file, Buffer.from(encoded, 'base64'))
    if (filename.endsWith('.p12')) chmodSync(file, 0o600)
    return file
  }
  const keyPwd = environment[SECRETS.keyPwd]
  const storePwd = environment[SECRETS.storePwd]
  if (!keyPwd || !storePwd) throw new Error(`未设置 ${SECRETS.keyPwd} 与 ${SECRETS.storePwd}`)
  return {
    cert: resolve('cert', 'release.cer'),
    profile: resolve('profile', 'release.p7b'),
    keystore: resolve('keystore', 'release.p12'),
    keyPwd,
    storePwd,
  }
}

/** 签名材料是否齐备（决定走签名还是 unsigned），返回缺失项；空数组表示就绪 */
export function missingSigningMaterial(environment = process.env, { requirePaths = false } = {}) {
  const missing = []
  for (const { path: pathEnv, base64: base64Env } of Object.values(SOURCES)) {
    const given = environment[pathEnv]?.trim()
    if (given) {
      if (!existsSync(given)) missing.push(`${pathEnv} 指向的文件不存在`)
      continue
    }
    if (requirePaths || !environment[base64Env]?.trim()) missing.push(pathEnv)
  }
  for (const envName of Object.values(SECRETS)) {
    if (!environment[envName]) missing.push(envName)
  }
  return missing
}

/**
 * sign-app 对 HAP 与 .app 是同一套参数，只是 -inFile 不同。
 * .app 不需要 -compatibleVersion（那是 HAP 才有的概念）。
 *
 * 密码走命令行参数（hap-sign-tool 只提供「命令行」与「交互式 stdin」两种模式，
 * 后者在 CI 里不可自动化）。同一台机器上的其它进程可以从 `ps` 看到它们，
 * 所以这些 Secret 只能注入到这一步的容器里，且容器要跑在专用 runner 上。
 */
function signApp({ tool, material, input, output, alias, isHap }) {
  const args = [
    '-jar', tool, 'sign-app',
    '-mode', 'localSign',
    '-keyAlias', alias,
    '-keyPwd', String(material.keyPwd),
    '-appCertFile', material.cert,
    '-profileFile', material.profile,
    '-inFile', input,
    '-signAlg', 'SHA256withECDSA',
    '-keystoreFile', material.keystore,
    '-keystorePwd', String(material.storePwd),
    '-outFile', output,
    '-signCode', '1',
  ]
  if (isHap) args.push('-compatibleVersion', COMPATIBLE_VERSION)
  execFileSync('java', args, { stdio: 'inherit' })
}

function verifyApp({ tool, input, outDir, prefix }) {
  execFileSync('java', [
    '-jar', tool, 'verify-app',
    '-inFile', input,
    '-outCertChain', join(outDir, `${prefix}-certchain.cer`),
    '-outProfile', join(outDir, `${prefix}-profile.p7b`),
  ], { stdio: 'inherit' })
}

/**
 * 把已签名的 HAP 装进 hvigor 生成的 .app 模板，保留 pack.info 与 pac.json。
 * 模板由 `hvigorw assembleApp` 产出，里面是一个未签名的 HAP —— 直接换掉它就得到了
 * 「内层已签名、外层待签名」的中间态。
 */
export function packApp({ template, signedHap, output }) {
  execFileSync('python3', ['-c', PACK_SCRIPT, template, signedHap, output], { stdio: 'inherit' })
}

const PACK_SCRIPT = String.raw`
import os, sys, zipfile
template, signed_hap, out = sys.argv[1:4]
with zipfile.ZipFile(template) as source:
    names = source.namelist()
    haps = [n for n in names if n.endswith('.hap')]
    if len(haps) != 1:
        sys.exit(f'模板里应当恰好有一个 hap，实际 {len(haps)} 个')
    others = {n: source.read(n) for n in names if not n.endswith('.hap')}
with zipfile.ZipFile(out, 'w', zipfile.ZIP_DEFLATED, compresslevel=6) as target:
    for name in names:
        if name.endswith('.hap'):
            target.write(signed_hap, arcname=name)
        else:
            target.writestr(name, others[name])
print(f'  .app 已组装：{os.path.getsize(out) / 1024 / 1024:.1f} MB')
`

/**
 * @param {object} options
 * @param {string} options.hap               未签名 HAP
 * @param {string} [options.appTemplate]    未签名 .app 模板（hvigor assembleApp 的产物）
 * @param {string} options.outDir           产物目录
 * @param {string} options.basename         产物名（不含扩展名）
 * @param {string} options.alias            密钥别名
 * @param {boolean} options.unsigned        跳过签名，只改名输出未签名 HAP
 * @param {string} options.workDir          证书落地目录（构建结束后清理）
 */
export function signOhosArtifacts(options) {
  const { hap, appTemplate, outDir, basename, alias = 'monkeyai', unsigned = false, workDir, environment = process.env } = options
  mkdirSync(outDir, { recursive: true })

  if (unsigned) {
    const out = join(outDir, `${basename}-unsigned.hap`)
    execFileSync('cp', [hap, out])
    console.log(`  未签名模式：${out}（不能对外分发）`)
    return { hap: out, app: undefined }
  }

  const tool = signToolPath(environment)
  try {
    // 证书在 try 内落地：写到一半失败（比如缺 Profile）时 finally 也能把已解出的密钥清掉
    const material = materialize(workDir, environment)
    const signedHap = join(outDir, `${basename}.hap`)
    console.log('  签名 HAP')
    signApp({ tool, material, input: hap, output: signedHap, alias, isHap: true })
    verifyApp({ tool, input: signedHap, outDir, prefix: `${basename}-hap` })

    if (!appTemplate) {
      console.log('  没有 .app 模板，跳过分发包')
      return { hap: signedHap, app: undefined }
    }
    if (!existsSync(appTemplate)) throw new Error(`找不到 .app 模板 ${appTemplate}：先运行 hvigorw assembleApp`)

    // 分两层签名：内层 HAP 已签，外层 .app 容器也必须签，
    // 否则 AGC 会报 991「非法软件包」（官方提示里说的「拆包再手动打包」就是这种情况）。
    const staged = join(outDir, `.staged-${basename}.app`)
    const signedApp = join(outDir, `${basename}.app`)
    console.log('  组装 .app')
    packApp({ template: appTemplate, signedHap, output: staged })
    console.log('  签名 .app')
    signApp({ tool, material, input: staged, output: signedApp, alias, isHap: false })
    verifyApp({ tool, input: signedApp, outDir, prefix: `${basename}-app` })
    rmSync(staged, { force: true })
    return { hap: signedHap, app: signedApp }
  } finally {
    rmSync(workDir, { recursive: true, force: true })
  }
}

if (isMain(import.meta.url)) {
  console.error('这个模块只由 package-ohos.mjs 调用，不单独运行')
  process.exit(1)
}
