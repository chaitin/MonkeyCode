/**
 * [INPUT]: 依赖 AGC Connect API（OAuth 令牌、Upload Management、Publishing）与本地 App Pack 文件。
 * [OUTPUT]: 提供 appGalleryConfiguration 与 uploadAppPackage：取上传地址、PUT 文件、绑定应用文件信息。
 * [POS]: 鸿蒙产物进入应用市场服务端的唯一入口；不构建、不签名、不改写本地包。
 * [PROTOCOL]: 变更时检查 scripts/guidelines.md 与 mobile/docs/OTA.md。
 */
import { createReadStream, statSync } from 'node:fs'
import { createHash } from 'node:crypto'
import http from 'node:http'
import https from 'node:https'
import { basename } from 'node:path'
import { formatBytes } from './progress.mjs'

/**
 * Connect API 的固定入口。测试通过参数覆盖，不从环境变量取：
 * 换域名等同于让脚本把 client_secret 交给别的主机。
 */
const DEFAULT_BASE = 'https://connect-api.cloud.huawei.com'
/** 上传地址有效期约 5 分钟，取地址与开始上传之间不能插入长任务。 */
const TOKEN_TIMEOUT_MS = 30_000
const UPLOAD_TIMEOUT_MS = 30 * 60_000
/** 响应只用来读 ret/urlInfo，超过这个长度说明拿到的不是 API 响应。 */
const RESPONSE_LIMIT = 1024 * 1024
/** AGC 的 App Pack 上限是 4 GB，本地预检按这个值挡住明显不对的文件。 */
const APP_PACK_LIMIT = 4 * 1024 ** 3
/** App Pack 在 app-file-info 里的类型；APK 是 1、RPK 是 2。 */
const FILE_TYPE_APP = 5

/**
 * 配置只从环境变量取，不接受命令行参数：client_secret 进 shell 历史比进日志更糟。
 * appId 是应用 ID 数字串，不是包名。
 */
export function appGalleryConfiguration(environment = process.env) {
  const clientId = environment.AGC_CLIENT_ID?.trim()
  const clientSecret = environment.AGC_CLIENT_SECRET?.trim()
  const appId = environment.AGC_APP_ID?.trim()
  for (const [key, value] of [['AGC_CLIENT_ID', clientId], ['AGC_CLIENT_SECRET', clientSecret], ['AGC_APP_ID', appId]]) {
    if (!value) throw new Error(`上传到应用市场需要 ${key}`)
  }
  if (!/^\d{1,32}$/.test(appId)) throw new Error('AGC_APP_ID 必须是应用 ID（数字串），不是包名')
  return { clientId, clientSecret, appId }
}

function clientOf(url) {
  const target = new URL(url)
  return { target, client: target.protocol === 'https:' ? https : http }
}

/**
 * 把网络失败归成一句可操作的话：超时、解析不了、证书问题要分开说，
 * 否则「请求失败」在现场毫无信息量。错误对象里的地址与凭据都不外泄。
 */
function networkReason(error) {
  const code = error?.code
  if (error?.name === 'Error' && /超时/.test(error.message)) return '请求超时'
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') return '域名解析失败，请检查 DNS 或代理'
  if (code === 'ECONNREFUSED') return '连接被拒绝'
  if (code === 'ETIMEDOUT' || code === 'UND_ERR_CONNECT_TIMEOUT') return '连接超时'
  if (code === 'CERT_HAS_EXPIRED' || String(code).startsWith('ERR_TLS') || String(code).includes('CERT')) return 'TLS 证书校验失败'
  if (code === 'ECONNRESET') return '连接被重置'
  return '请检查网络与代理'
}

/**
 * JSON 请求。错误信息只带状态码与 ret.code：
 * 响应正文与请求正文都可能含凭据，一律不进日志。
 */
function requestJson(url, { method = 'GET', headers = {}, body, timeout = TOKEN_TIMEOUT_MS } = {}) {
  return new Promise((resolve, reject) => {
    const { target, client } = clientOf(url)
    const payload = body === undefined ? null : Buffer.from(body)
    const request = client.request(target, {
      method,
      headers: { ...headers, ...(payload ? { 'Content-Type': 'application/json; charset=UTF-8', 'Content-Length': String(payload.length) } : {}) },
    }, response => {
      const chunks = []
      let size = 0
      let aborted = false
      response.on('data', chunk => {
        size += chunk.length
        if (size > RESPONSE_LIMIT) {
          aborted = true
          response.destroy()
          reject(new Error('AGC 响应超过大小限制'))
          return
        }
        chunks.push(chunk)
      })
      response.on('end', () => {
        if (aborted) return
        let value
        try { value = JSON.parse(Buffer.concat(chunks).toString('utf8')) } catch { reject(new Error(`AGC 响应不是 JSON（HTTP ${response.statusCode}）`)); return }
        resolve({ status: response.statusCode, body: value })
      })
    })
    request.setTimeout(timeout, () => request.destroy(new Error('AGC 请求超时')))
    request.on('error', error => reject(new Error(`AGC 请求失败：${networkReason(error)}`)))
    if (payload) request.write(payload)
    request.end()
  })
}

/**
 * 文件摘要：AGC 会用这个值做完整性校验，必须与上传内容一致。
 * 与上传分成两次读盘，250 MB 的包多读一遍约一秒，换来的是失败时能立刻指出是哪一步。
 */
async function fileSha256(file) {
  const hash = createHash('sha256')
  await new Promise((resolve, reject) => {
    const stream = createReadStream(file)
    stream.on('data', chunk => hash.update(chunk))
    stream.on('end', resolve)
    stream.on('error', reject)
  })
  return hash.digest('hex')
}

/**
 * AGC 的错误文本要保留，否则「鉴权失败」和「应用范围不对」无法区分。
 * 服务端的 msg 可能很长，截断到 200 字符；请求里的凭据不在响应里。
 */
function failureText(response, fallback) {
  const code = response?.body?.ret?.code
  const message = typeof response?.body?.ret?.msg === 'string' ? response.body.ret.msg.trim().slice(0, 200) : ''
  const detail = [code === undefined ? '' : `ret.code=${code}`, message].filter(Boolean).join(' ')
  return `${fallback}${detail ? `（${detail}）` : `（HTTP ${response?.status ?? '无响应'}）`}`
}

async function accessToken({ config, baseUrl, request }) {
  const response = await request(`${baseUrl}/api/oauth2/v1/token`, {
    method: 'POST',
    body: JSON.stringify({ grant_type: 'client_credentials', client_id: config.clientId, client_secret: config.clientSecret }),
  })
  const token = response.body?.access_token
  // 令牌接口出错时仍回 HTTP 200，错误只体现在 ret.code 上：两者都要看。
  if (typeof token !== 'string' || !token) {
    throw new Error(failureText(response, 'AGC 鉴权失败：请检查 AGC_CLIENT_ID / AGC_CLIENT_SECRET，以及 API 客户端是否具备「上传软件包」权限'))
  }
  return token
}

/** 第一步：换一个有效期约五分钟的上传地址与配套请求头。 */
async function uploadTarget({ config, token, fileName, contentLength, sha256, baseUrl, request }) {
  const query = new URLSearchParams({ appId: config.appId, fileName, contentLength: String(contentLength), sha256 })
  const response = await request(`${baseUrl}/api/publish/v2/upload-url/for-obs?${query}`, {
    headers: { Authorization: `Bearer ${token}`, client_id: config.clientId },
  })
  const code = response.body?.ret?.code
  const info = response.body?.urlInfo
  if (response.status !== 200 || code !== 0 || typeof info?.url !== 'string' || !info.url) {
    throw new Error(failureText(response, 'AGC 获取上传地址失败：请确认 AGC_APP_ID 是该应用 ID，且 API 客户端有权访问这个应用'))
  }
  const method = String(info.method ?? 'PUT').toUpperCase()
  if (method !== 'PUT') throw new Error(`AGC 返回了不支持的上传方法 ${method}`)
  return { url: info.url, headers: info.headers && typeof info.headers === 'object' ? info.headers : {} }
}

/**
 * 第二步：把文件 PUT 到华为文件服务器。
 *
 * 只带第一步返回的请求头 —— 它们就是对象存储的签名，混入 Authorization 会让签名校验失败；
 * 目标主机也不是 connect-api，不能把平台令牌发过去。
 */
function uploadFile(file, size, { url, headers }, { onProgress, timeout = UPLOAD_TIMEOUT_MS } = {}) {
  return new Promise((resolve, reject) => {
    const { target, client } = clientOf(url)
    if (!['https:', 'http:'].includes(target.protocol)) {
      reject(new Error('AGC 返回的上传地址协议无效'))
      return
    }
    const request = client.request(target, {
      method: 'PUT',
      headers: { ...headers, 'Content-Type': 'application/octet-stream', 'Content-Length': String(size) },
    }, response => {
      response.resume()
      response.on('end', () => {
        if (response.statusCode === 200) resolve()
        else reject(new Error(`AGC 文件上传失败：HTTP ${response.statusCode}`))
      })
    })
    request.setTimeout(timeout, () => request.destroy(new Error('AGC 文件上传超时')))
    request.on('error', error => reject(error.message === 'AGC 文件上传超时' ? error : new Error('AGC 文件上传中断，请检查网络后重试')))
    let sent = 0
    const stream = createReadStream(file)
    stream.on('data', chunk => { sent += chunk.length; onProgress?.(sent) })
    stream.on('error', () => request.destroy(new Error('读取本地 App Pack 失败')))
    stream.pipe(request)
  })
}

/** 第三步：把上传好的包登记为该应用的文件，AGC 才会把它与版本关联。 */
async function bindAppFile({ config, token, fileName, fileDestUrl, baseUrl, request }) {
  const response = await request(`${baseUrl}/api/publish/v2/app-file-info?appId=${encodeURIComponent(config.appId)}`, {
    method: 'PUT',
    headers: { Authorization: `Bearer ${token}`, client_id: config.clientId },
    body: JSON.stringify({ fileType: FILE_TYPE_APP, files: [{ fileName, fileDestUrl }] }),
  })
  const code = response.body?.ret?.code
  if (response.status !== 200 || code !== 0) {
    throw new Error(failureText(response, 'AGC 更新应用文件信息失败：包已上传，可在 AppGallery Connect 控制台确认后重试'))
  }
}

/**
 * 上传一个鸿蒙 App Pack。三步都成功才算完成：只上传不登记的话，
 * 控制台里看不到这个包，后续也提交不了审核。
 *
 * 每一步都单独打一行日志：一次上传要跑几分钟，没有分步信息就无法判断它是不是卡住了。
 */
export async function uploadAppPackage(file, { config, baseUrl = DEFAULT_BASE, request = requestJson, upload = uploadFile, digest = fileSha256, onProgress, log = () => {} } = {}) {
  const name = basename(file)
  if (!/\.app$/.test(name)) throw new Error(`只支持上传鸿蒙 App Pack（.app），收到 ${name}`)
  if (/-unsigned\.app$/.test(name)) throw new Error('未签名的 App Pack 不能上传到应用市场：请用 release 签名重新出包')
  let size
  try { size = statSync(file).size } catch { throw new Error(`找不到 App Pack ${name}`) }
  if (!Number.isSafeInteger(size) || size <= 0) throw new Error(`App Pack ${name} 为空`)
  if (size > APP_PACK_LIMIT) throw new Error(`App Pack ${name} 超过 AGC 的 4 GB 上限`)

  log(`[1/4] 计算 App Pack 摘要：${name}（${formatBytes(size)}）`)
  const sha256 = await digest(file)
  log(`[2/4] 向应用市场鉴权（应用 ${config.appId}）`)
  const token = await accessToken({ config, baseUrl, request })
  log('[3/4] 获取文件上传地址')
  const target = await uploadTarget({ config, token, fileName: name, contentLength: size, sha256, baseUrl, request })
  log(`[4/4] 上传 App Pack：${name}（${formatBytes(size)}）`)
  await upload(file, size, target, { onProgress })
  log('· 文件已上传，正在登记为应用文件')
  await bindAppFile({ config, token, fileName: name, fileDestUrl: target.url, baseUrl, request })
  log('✓ 应用市场已接收该 App Pack')
  return { fileName: name, size, sha256 }
}
