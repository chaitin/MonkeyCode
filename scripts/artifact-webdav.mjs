/**
 * [INPUT]: 依赖 package-config 的宿主路径与目标、产物版本、WebDAV 环境变量及 Node HTTP/HTTPS、文件流。
 * [OUTPUT]: 校验 WebDAV URL，递归建目录并流式上传产物；支持校验 GET 成功响应的字节流，输出 configured 供 CI 选择归档位置；可把 OEM profile 原样归档到 <前缀>/.oem-profile/。
 * [POS]: 桌面、鸿蒙与 Android 的 WebDAV 上传入口；tag 发行落在 release/<tag>/<平台>/<架构>，PR/main 落在 builds/ 前缀下，平台派发的 OEM 构建另留 profile 原件；Win7/mobile 来源独立，凭据仅用于 Basic Auth 且不写日志。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { appendFileSync, createReadStream, existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import http from 'node:http'
import https from 'node:https'
import { basename, dirname, join, resolve } from 'node:path'
import { pipeline } from 'node:stream'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { isMain } from './is-main.mjs'
import { artifactPlatform, desktopDirectory } from './package-config.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const wait = ms => new Promise(resolve => setTimeout(resolve, ms))

export function webdavConfigured(environment = process.env) {
  return Boolean(environment.ARTIFACTS_WEBDAV?.trim())
}

/** 分支名里的 `/`、`.` 等不能直接当目录：压成一段合法 slug。 */
export function artifactSlug(refName) {
  const slug = String(refName ?? '').trim().replace(/[^a-zA-Z0-9_-]+/g, '-').replace(/^-+|-+$/g, '')
  return slug || 'unknown'
}

/**
 * 没显式给 ARTIFACTS_WEBDAV_PREFIX 时按触发方式推导前缀。
 *
 * tag 是发行包，落 `release/`；main 落 `builds/main/`；其余（含手动
 * workflow_dispatch 指定某个 PR 分支）落 `builds/manual/<分支 slug>/`。
 * 手动跑 PR 分支时必须与 main 分开，否则一次手动构建会覆盖 main 的产物。
 */
export function defaultArtifactPrefix(environment = process.env) {
  if (environment.GITHUB_REF_TYPE === 'tag') return 'release'
  if (environment.GITHUB_REF_NAME === 'main') return 'builds/main'
  return `builds/manual/${artifactSlug(environment.GITHUB_REF_NAME)}`
}

/** URL 中的 userinfo 解码后转换为 Basic Auth；原始 URL 不能用于日志、错误或命令行。 */
export function webdavConfiguration(environment = process.env) {
  const value = environment.ARTIFACTS_WEBDAV?.trim()
  if (!value) throw new Error('未设置 ARTIFACTS_WEBDAV')
  let url, username, password
  try {
    url = new URL(value)
    username = decodeURIComponent(url.username)
    password = decodeURIComponent(url.password)
  } catch {
    throw new Error('ARTIFACTS_WEBDAV 不是合法 URL，凭据中的特殊字符须做 URL 编码')
  }
  if (!['http:', 'https:'].includes(url.protocol) || !url.hostname || url.search || url.hash) {
    throw new Error('ARTIFACTS_WEBDAV 必须是无查询参数和片段的 http(s) WebDAV 目录 URL')
  }
  if (username.includes(':') || (!username && password)) throw new Error('WebDAV Basic Auth 用户名不能为空或包含冒号')
  url.username = ''
  url.password = ''
  url.pathname = url.pathname.replace(/\/+$/, '') + '/'
  return {
    base: url.href,
    authorization: username ? `Basic ${Buffer.from(`${username}:${password}`).toString('base64')}` : undefined,
    insecure: environment.ARTIFACTS_WEBDAV_INSECURE?.trim() === '1',
  }
}

/** 版本目录默认取包版本；tag 发行传入 v tag 名，使安装包统一落在 release/<tag>/<平台>/<架构>/。 */
export function webdavDestination(version, target, base, prefix = '', versionDirectory = version) {
  if (!/^\d+\.\d+\.\d+$/.test(version) || !['mac', 'win', 'linux', 'ohos', 'android', 'ios'].includes(target.os) || !['x64', 'arm64'].includes(target.arch)) {
    throw new Error('WebDAV 目标版本、平台或架构无效')
  }
  if (target.flavor && (target.flavor !== 'win7' || target.os !== 'win' || target.arch !== 'x64')) throw new Error('Win7 WebDAV 产物只支持 Windows x64')
  if (!/^v?\d+\.\d+\.\d+$/.test(versionDirectory)) throw new Error('WebDAV 版本目录无效')
  if (prefix && prefix.split('/').some(segment => !/^[a-zA-Z0-9_-]+$/.test(segment))) throw new Error('WebDAV 目录前缀无效')
  return new URL(`${prefix ? prefix + '/' : ''}${versionDirectory}/${artifactPlatform(target)}/${target.arch}/`, base).href
}

/** 手机端（Android / iOS）产物在 mobile/dist，桌面端在各自的 dist。 */
const MOBILE_ARTIFACT_OS = new Set(['android', 'ios'])

export function artifactSources(project, target) {
  const output = join(MOBILE_ARTIFACT_OS.has(target.os) ? join(project, 'mobile') : desktopDirectory(project, target), 'dist')
  return { updates: join(output, 'updates', artifactPlatform(target), target.arch), checksums: join(output, `SHA256SUMS-${artifactPlatform(target)}-${target.arch}.txt`) }
}

/** 完整检查本地产物后才发请求；拒绝符号链接，防止上传目录外的文件。 */
export function artifactFiles(sources) {
  if (!existsSync(sources.updates) || !statSync(sources.updates).isDirectory()) throw new Error('更新目录不存在或不是目录')
  if (!existsSync(sources.checksums) || !statSync(sources.checksums).isFile() || !statSync(sources.checksums).size) throw new Error('校验清单不存在或为空')
  const files = []
  const walk = (directory, segments = []) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name)
      const relative = [...segments, entry.name]
      if (entry.isDirectory()) walk(path, relative)
      else if (entry.isFile()) files.push({ path, relative })
      else throw new Error('产物目录含符号链接或非普通文件')
    }
  }
  walk(sources.updates)
  if (!files.length) throw new Error('更新目录没有可上传的文件')
  files.push({ path: sources.checksums, relative: [basename(sources.checksums)] })
  // 安装包、blockmap 和校验清单先到位，最后写更新索引。
  return files.sort((a, b) => Number(/\.ya?ml$/i.test(a.path)) - Number(/\.ya?ml$/i.test(b.path)))
}

/** 上传时流式读取文件。GET 返回 200 时可用 verifyResponse 校验响应流；请求不跟随重定向。 */
export function webdavRequest(url, { method, authorization, file, headers = {}, insecure = false, timeout = 180_000, verifyResponse }) {
  return new Promise((resolve, reject) => {
    const req = (url.startsWith('https:') ? https : http).request(url, {
      method,
      ...(url.startsWith('https:') ? { rejectUnauthorized: !insecure } : {}),
      headers: {
        ...headers,
        ...(authorization ? { authorization } : {}),
        ...(file ? { 'content-length': statSync(file).size, 'content-type': 'application/octet-stream' } : { 'content-length': 0 }),
      },
    }, async response => {
      response.on('error', () => reject(new Error('WebDAV 响应中断')))
      if (verifyResponse && response.statusCode === 200) {
        try {
          await verifyResponse(response)
          resolve(200)
        } catch (error) {
          reject(error)
          response.destroy()
        }
        return
      }
      response.on('end', () => resolve(response.statusCode ?? 0))
      response.resume()
    })
    req.setTimeout(timeout, () => req.destroy(new Error('WebDAV 请求超时')))
    req.on('error', () => reject(new Error('WebDAV 网络请求失败，请检查连接、TLS 证书与服务端状态')))
    if (file) pipeline(createReadStream(file), req, error => { if (error) req.destroy(error) })
    else req.end()
  })
}

export async function uploadArtifacts(project, target, { environment = process.env, request = webdavRequest, sleep = wait, attempts = 3, log = console.log } = {}) {
  const config = webdavConfiguration(environment)
  const version = JSON.parse(readFileSync(join(desktopDirectory(project, target), 'package.json'), 'utf8')).version
  const prefix = environment.ARTIFACTS_WEBDAV_PREFIX?.trim() || defaultArtifactPrefix(environment)
  const destination = webdavDestination(version, target, config.base, prefix, environment.ARTIFACTS_WEBDAV_VERSION_DIR?.trim() || version)
  const files = artifactFiles(artifactSources(project, target))
  return uploadWebdavFiles(config, destination, files, { request, sleep, attempts, log }).then(result => ({ ...result, version }))
}

/** 独立候选目录与 APK 分开上传，JSON 最后提交。 */
export async function uploadMobileReleaseInfo(project, { environment = process.env, ...options } = {}) {
  const config = webdavConfiguration(environment)
  const tag = environment.ARTIFACTS_WEBDAV_VERSION_DIR?.trim()
  if (environment.ARTIFACTS_WEBDAV_PREFIX !== 'release' || !/^v\d+\.\d+\.\d+$/.test(tag ?? '')) throw new Error('移动端候选元数据仅允许上传到正式 tag 的 release 目录')
  const directory = join(project, 'mobile/dist/.mobile-release-info')
  const files = ['changelog.md', 'release-entry.json'].map(name => {
    const path = join(directory, name)
    if (!existsSync(path) || !statSync(path).isFile()) throw new Error('移动端候选文件缺失')
    return { path, relative: [name] }
  })
  return uploadWebdavFiles(config, new URL(`release/${tag}/.mobile-release-info/`, config.base).href, files, options)
}

/** 平台快照安装后的 profile 原件；目录名必须与 brand.json 的 id 一致。 */
export function oemProfileFiles(project, brand) {
  if (!/^[a-z0-9][a-z0-9_-]*$/.test(brand)) throw new Error('OEM profile 标识无效')
  const directory = join(project, 'oem', brand)
  if (!existsSync(directory) || !statSync(directory).isDirectory()) throw new Error('OEM profile 目录不存在')
  const brandFile = join(directory, 'brand.json')
  if (!existsSync(brandFile) || !statSync(brandFile).isFile()) throw new Error('OEM profile 缺少 brand.json')
  const data = JSON.parse(readFileSync(brandFile, 'utf8'))
  if (data?.id !== brand) throw new Error('OEM profile 的 brand.json 与目录名不一致')
  const files = []
  const walk = (dir, segments = []) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name)
      const relative = [...segments, entry.name]
      if (entry.isDirectory()) walk(path, relative)
      else if (entry.isFile()) files.push({ path, relative })
      else throw new Error('OEM profile 含符号链接或非普通文件')
    }
  }
  walk(directory)
  // brand.json 是 profile 完整的标志，最后上传，平台可据此判断素材已全部就位。
  return files.sort((a, b) => Number(a.relative.length === 1 && a.relative[0] === 'brand.json') - Number(b.relative.length === 1 && b.relative[0] === 'brand.json'))
}

/** 把平台快照的 profile 原样留档到构建目录，文件结构与 oem/<profile>/ 一致。 */
export async function uploadOemProfile(project, brand, { environment = process.env, request = webdavRequest, sleep = wait, attempts = 3, log = console.log } = {}) {
  const config = webdavConfiguration(environment)
  const prefix = environment.ARTIFACTS_WEBDAV_PREFIX?.trim()
  if (!prefix) throw new Error('OEM profile 上传必须指定 ARTIFACTS_WEBDAV_PREFIX')
  if (prefix.split('/').some(segment => !/^[a-zA-Z0-9_-]+$/.test(segment))) throw new Error('WebDAV 目录前缀无效')
  const files = oemProfileFiles(project, brand)
  const destination = new URL(`${prefix}/.oem-profile/`, config.base).href
  return uploadWebdavFiles(config, destination, files, { request, sleep, attempts, log }).then(result => ({ ...result, brand }))
}

export async function uploadWebdavFiles(config, destination, files, { request = webdavRequest, sleep = wait, attempts = 3, log = console.log } = {}) {
  const send = async (url, method, file) => {
    for (let attempt = 1; ; attempt++) {
      let status
      try { status = await request(url, { method, authorization: config.authorization, file, insecure: config.insecure }) } catch {
        if (attempt >= attempts) throw new Error(`WebDAV ${method} 网络请求失败（已尝试 ${attempt} 次）`)
      }
      if (status >= 200 && status < 300 && status !== 207) return
      if (method === 'MKCOL' && status === 405) return // 已存在的集合按 WebDAV 规范返回 405
      if (status !== undefined && (attempt >= attempts || !(status === 408 || status === 429 || status >= 500))) {
        throw new Error(`WebDAV ${method} 失败：HTTP ${status}`)
      }
      log(`[artifact-webdav] ${method} 暂时失败，重试 ${attempt + 1}/${attempts}`)
      await sleep(1000 * attempt)
    }
  }
  const directories = new Set()
  const ensureDirectory = async url => {
    // 配置的 URL 是现有 WebDAV 根目录；/remote.php/dav/ 等路由前缀不是可 MKCOL 的集合。
    const directory = new URL(config.base)
    const segments = new URL(url).pathname.slice(directory.pathname.length).split('/').filter(Boolean)
    for (const segment of segments) {
      directory.pathname += segment + '/'
      if (directories.has(directory.href)) continue
      await send(directory.href, 'MKCOL')
      directories.add(directory.href)
    }
  }
  await ensureDirectory(destination)
  for (const file of files) {
    const url = new URL(file.relative.map(encodeURIComponent).join('/'), destination)
    await ensureDirectory(new URL('.', url).href)
    log(`[artifact-webdav] 上传 ${file.relative.join('/')} → ${destination}`)
    await send(url.href, 'PUT', file.path)
  }
  return { destination, count: files.length }
}

if (isMain(import.meta.url)) {
  try {
    const { values } = parseArgs({ args: process.argv.slice(2), options: { os: { type: 'string' }, arch: { type: 'string' }, win7: { type: 'boolean' }, 'mobile-release-info': { type: 'boolean' }, 'oem-profile': { type: 'string' } } })
    if (values['oem-profile']) {
      if (values.os || values.arch || values.win7 || values['mobile-release-info']) throw new Error('--oem-profile 不能与产物上传参数同时使用')
      if (!webdavConfigured()) throw new Error('未配置 ARTIFACTS_WEBDAV，无法归档 OEM profile')
      const result = await uploadOemProfile(root, values['oem-profile'])
      console.log(`[artifact-webdav] 完成：${result.count} 个文件 → ${result.destination}`)
    } else {
      if (!values.os || !values.arch) throw new Error('用法：node scripts/artifact-webdav.mjs --os <mac|win|linux|ohos|android> --arch <x64|arm64>，或 --oem-profile <品牌标识>')
      const configured = webdavConfigured()
      if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `configured=${configured}\n`)
      if (!configured) console.log('[artifact-webdav] 未配置 ARTIFACTS_WEBDAV，使用 GitHub artifact')
      else {
        if (values.win7 && (values.os !== 'win' || values.arch !== 'x64')) throw new Error('Win7 WebDAV 产物只支持 Windows x64')
        const result = await uploadArtifacts(root, { os: values.os, arch: values.arch, ...(values.win7 ? { flavor: 'win7' } : {}) })
        if (values['mobile-release-info']) {
          if (values.os !== 'android') throw new Error('候选元数据由 Android tag 构建统一上传')
          await uploadMobileReleaseInfo(root)
        }
        console.log(`[artifact-webdav] 完成：${result.count} 个文件 → ${result.destination}`)
      }
    }
  } catch (error) {
    console.error(`[artifact-webdav] ${error.message}`)
    process.exitCode = 1
  }
}
