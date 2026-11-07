/**
 * [INPUT]: 依赖 DevEco SDK 的 hap-sign-tool.jar、AGC 证书与 Profile（环境变量给路径或 base64）、
 *          密钥库 p12 及其密码，以及 hvigor 产出的未签名 HAP 与 .app 模板。
 * [OUTPUT]: 已签名的 HAP 与已签名的 .app；unsigned 模式下只产出未签名的 HAP。
 * [POS]: 鸿蒙发行包的签名层；HAP 与 .app 必须各自签名，缺任一层 AGC 上传会报 991「非法软件包」。
 * [PROTOCOL]: 变更时更新此头部，然后检查 harmony/docs/guidelines.md
 */
import { execFileSync } from 'node:child_process'
import { chmodSync, copyFileSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { basename as fileBasename, dirname, join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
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

/** 校验实际包内契约，拒绝旧版本混用、debug 包和不同 API 的 HAP。 */
export function inspectHaps(haps) {
  if (!haps.length) throw new Error('至少提供一个 HAP')
  const rows = haps.map(hap => JSON.parse(execFileSync('unzip', ['-p', hap, 'module.json'], { encoding: 'utf8', maxBuffer: 1 << 20 })))
  const names = new Set()
  for (const row of rows) {
    if (names.has(row.module.name)) throw new Error('HAP 模块名重复')
    names.add(row.module.name)
    for (const key of ['bundleName', 'bundleType', 'versionCode', 'versionName', 'debug', 'minAPIVersion', 'targetAPIVersion', 'buildVersion', 'multiAppMode']) {
      if (!isDeepStrictEqual(row.app[key], rows[0].app[key])) throw new Error(`HAP 的 ${key} 不一致`)
    }
    if (row.app.debug !== false || row.app.buildMode !== 'release') throw new Error('只允许合入 release HAP')
    if (row.app.minAPIVersion !== 60000020 || row.app.targetAPIVersion !== 260000026) throw new Error('双端 HAP 必须使用 minAPI 20 / targetAPI 26')
  }
  return rows
}

/** 官方多工程组包会重建 pack.info，不手工修改已签 HAP。 */
export function packMultiApp({ haps, output, environment = process.env }) {
  inspectHaps(haps)
  const tool = join(dirname(signToolPath(environment)), 'app_packing_tool.jar')
  execFileSync('java', ['-jar', tool, '--mode', 'multiApp', '--hap-list', haps.join(','), '--out-path', output, '--force', 'true'], { stdio: 'inherit' })
  if (!existsSync(output)) throw new Error('官方工具未产出 App Pack')
}

/** 先由官方工具统一 pack.info，再签内层 HAP 并原样装回模板，最后签外层。 */
export function signOhosBundle({ haps, outDir, basename, unsigned = false, workDir, environment = process.env }) {
  if (haps.length < 1 || haps.length > 2) throw new Error('提供一到两个 HAP；默认收集当前已构建端')
  const rows = inspectHaps(haps)
  mkdirSync(outDir, { recursive: true })
  const staging = workDir ?? join(outDir, '.bundle-staging')
  mkdirSync(staging, { recursive: true })
  try {
    const inputs = haps.map((input, i) => {
      // App Pack 的条目名必须匹配 pack.info 的 packages.name，不能用对外下载文件名。
      const info = JSON.parse(execFileSync('unzip', ['-p', input, 'pack.info'], { encoding: 'utf8', maxBuffer: 1 << 20 }))
      const packages = info.packages.filter(p => p.deviceType?.some(type => rows[i].module.deviceTypes.includes(type)))
      if (packages.length !== 1 || !/^[\w.-]+$/.test(packages[0].name)) throw new Error('无法唯一确定 HAP 的 pack.info 包名')
      const output = join(staging, `${packages[0].name}.hap`)
      copyFileSync(input, output)
      // multiApp 会把「整个 App 的」pack.info 写回每个 HAP，dist 里的 -unsigned.hap
      // 因此带着多模块清单。再拿它当输入就会二次叠加（2 → 4 个模块），AGC 解析失败。
      // 这里把 staging 副本还原成「只描述自己」的 pack.info，输入来源就不重要了。
      execFileSync('python3', ['-c', NORMALIZE_PACK_INFO_SCRIPT, output, rows[i].module.name])
      return output
    })
    if (new Set(inputs).size !== inputs.length) throw new Error('HAP 的 pack.info 包名重复')
    const template = join(staging, 'template.app')
    packMultiApp({ haps: inputs, output: template, environment })
    // multiApp 会重写 HAP 的 pack.info，不能对已经签名的 HAP 再执行该步骤。
    execFileSync('python3', ['-c', 'import sys,zipfile; z=zipfile.ZipFile(sys.argv[1]); [open(p,"wb").write(z.read(p.rsplit("/",1)[-1])) for p in sys.argv[2:]]', template, ...inputs])
    // multiApp 会把「整个 App 的」pack.info 写回每个 HAP。hvigor 自己产出的模板不是
    // 这样：.app 顶层是全局清单，内层 HAP 只描述自己。带着全局清单去签名时，
    // hap-sign-tool 会重打包 HAP，把 ets/*.abc 与 libs/*.so 一起压成 DEFLATED，
    // AGC 的「abc 文件压缩检测」因此不通过。签名前恢复成 hvigor 的形状。
    inputs.forEach((input, i) =>
      execFileSync('python3', ['-c', NORMALIZE_PACK_INFO_SCRIPT, input, rows[i].module.name]))
    const tool = unsigned ? undefined : signToolPath(environment)
    const material = unsigned ? undefined : materialize(staging, environment)
    const signed = inputs.map((input, i) => {
      const output = join(outDir, `${basename}-${rows[i].module.name}${unsigned ? '-unsigned' : ''}.hap`)
      if (unsigned) copyFileSync(input, output)
      else {
        signApp({ tool, material, input, output, alias: environment.OHOS_KEY_ALIAS || 'monkeyai', isHap: true })
        verifyApp({ tool, input: output, outDir: staging, prefix: rows[i].module.name })
        // 签名工具一旦重打包就会压缩 abc/so，AGC 的准入检测会直接判不通过。
        // 在这里拦下来，比上传后被拒省一轮排查。
        execFileSync('python3', ['-c', CHECK_STORED_SCRIPT, output], { stdio: 'inherit' })
      }
      return output
    })
    const app = join(outDir, `${basename}${unsigned ? '-unsigned' : ''}.app`)
    const staged = unsigned ? app : join(staging, 'bundle.app')
    const replacements = Object.fromEntries(inputs.map((input, i) => [fileBasename(input), signed[i]]))
    execFileSync('python3', ['-c', MULTI_PACK_SCRIPT, template, staged, JSON.stringify(replacements)], { stdio: 'inherit' })
    if (!unsigned) {
      signApp({ tool, material, input: staged, output: app, alias: environment.OHOS_KEY_ALIAS || 'monkeyai', isHap: false })
      verifyApp({ tool, input: app, outDir: staging, prefix: 'bundle' })
    }
    return { hap: signed[0], haps: signed, app }
  } finally {
    rmSync(staging, { recursive: true, force: true })
  }
}

/**
 * 签名后自检：`.abc` 与 `.so` 必须保持 STORED。
 *
 * 鸿蒙要求 ArkTS 字节码与动态库在包内不压缩（AGC 的「abc 文件压缩检测」会拒收）。
 * hap-sign-tool 正常是追加签名块，但输入结构不符合预期时会重打包并全部压缩，
 * 这里把那种情况直接变成构建失败，避免打出一个上传必被拒的包。
 */
const CHECK_STORED_SCRIPT = String.raw`
import sys, zipfile
with zipfile.ZipFile(sys.argv[1]) as z:
    bad = [n for n in z.namelist()
           if (n.endswith('.abc') or n.endswith('.so')) and z.getinfo(n).compress_type != 0]
if bad:
    sys.exit('签名后这些条目被压缩了（AGC 准入检测会判不通过）：' + ', '.join(sorted(bad)[:5]))
`

const MULTI_PACK_SCRIPT = String.raw`
import json, sys, zipfile
template, output, mapping = sys.argv[1:]
replacements = json.loads(mapping)
with zipfile.ZipFile(template) as source, zipfile.ZipFile(output, 'w', zipfile.ZIP_DEFLATED) as target:
    expected = {n for n in source.namelist() if n.endswith('.hap')}
    if expected != set(replacements):
        sys.exit('HAP 与官方模板条目不一致')
    for name in source.namelist():
        if name in replacements:
            target.write(replacements[name], arcname=name)
        else:
            target.writestr(name, source.read(name))
`

/**
 * 把一个 HAP 的 pack.info 收缩到「只描述自己」。
 *
 * multiApp 会把整个 App 的清单写回每个 HAP，因此 dist 里那份 `-unsigned.hap`
 * 的 pack.info 已经是多模块的。把它再当输入跑一次 multiApp，模块条目就会翻倍
 * （electron, entry → electron, entry, electron, entry），AGC 上传报
 * 996「软件包解析失败」。这里按模块名过滤，保证无论输入来自 hvigor 还是 dist，
 * 进入 multiApp 的每个 HAP 都只描述自己。
 *
 * 过滤结果不是恰好一项时保持原样，交给 multiApp 自己的校验报错，不吞掉异常结构。
 */
const NORMALIZE_PACK_INFO_SCRIPT = String.raw`
import json, os, sys, zipfile
hap, module_name = sys.argv[1], sys.argv[2]
with zipfile.ZipFile(hap) as source:
    names = source.namelist()
    if 'pack.info' not in names:
        sys.exit(0)
    info = json.loads(source.read('pack.info'))
    packages = [p for p in info.get('packages', []) if str(p.get('name', '')).split('-')[0] == module_name]
    modules = [m for m in info.get('summary', {}).get('modules', [])
               if m.get('distro', {}).get('moduleName') == module_name]
    if len(packages) != 1 or len(modules) != 1:
        sys.exit(0)
    if len(info.get('packages', [])) == 1 and len(info['summary']['modules']) == 1:
        sys.exit(0)
    info['packages'] = packages
    info['summary']['modules'] = modules
    payload = json.dumps(info, ensure_ascii=False, separators=(',', ':')).encode('utf-8')
    tmp = hap + '.packinfo'
    # 保留原有压缩方式：.abc/.so 在包里必须是 STORED，重写 zip 时用默认的
    # DEFLATED 会把它们压掉，AGC 准入检测直接判不通过。
    with zipfile.ZipFile(tmp, 'w') as target:
        for name in names:
            source_info = source.getinfo(name)
            target.writestr(source_info, payload if name == 'pack.info' else source.read(name))
os.replace(tmp, hap)
`

if (isMain(import.meta.url)) {
  console.error('这个模块只由 package-ohos.mjs 调用，不单独运行')
  process.exit(1)
}
