/**
 * [INPUT]: 依赖 AGC Connect API（OAuth 令牌、Upload Management、Publishing）与本地 App Pack 文件。
 * [OUTPUT]: 提供 appGalleryConfiguration 与 uploadAppPackage：取上传地址、PUT 文件、绑定应用文件信息；
 *           失败时把 AGC / 对象存储的响应原文脱敏后附在错误消息里。
 * [POS]: 鸿蒙产物进入应用市场服务端的唯一入口；不构建、不签名、不改写本地包。
 * [PROTOCOL]: 变更时检查 scripts/guidelines.md 与 mobile/docs/OTA.md。
 */
import { createReadStream, existsSync, readFileSync, statSync } from 'node:fs'
import { constants, createHash, sign } from 'node:crypto'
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
/**
 * 报错时回显的响应原文上限。AGC 的错误体只有几百字节；超过这个长度说明
 * 拿到的不是它想返回的东西（代理页、登录页），截断比整段塞进错误消息更有用。
 */
const RAW_BODY_LIMIT = 4000

/**
 * 配置只从环境变量取，不接受命令行参数：client_secret 进 shell 历史比进日志更糟。
 * appId 是应用 ID 数字串，不是包名。
 *
 * 两种服务器鉴权方式二选一，服务账号优先（官方说它要替代 API 客户端）：
 *   - 服务账号：AGC_SERVICE_ACCOUNT 给凭证（JSON 文本、base64 或文件路径），要 appId
 *   - API 客户端：AGC_CLIENT_ID + AGC_CLIENT_SECRET + appId
 * 凭证里没有 appId，它来自应用本身，所以两种方式都要 AGC_APP_ID。
 */
export function appGalleryConfiguration(environment = process.env) {
  const appId = environment.AGC_APP_ID?.trim()
  if (!appId) throw new Error('上传到应用市场需要 AGC_APP_ID（应用 ID，数字串）')
  if (!/^\d{1,32}$/.test(appId)) throw new Error('AGC_APP_ID 必须是应用 ID（数字串），不是包名')
  const serviceAccount = serviceAccountCredential(environment)
  if (serviceAccount) return { appId, serviceAccount }
  const clientId = environment.AGC_CLIENT_ID?.trim()
  const clientSecret = environment.AGC_CLIENT_SECRET?.trim()
  if (!clientId || !clientSecret) {
    throw new Error('上传到应用市场需要 AGC_CLIENT_ID 与 AGC_CLIENT_SECRET（API 客户端方式），或提供 AGC_SERVICE_ACCOUNT（服务账号方式）')
  }
  return { clientId, clientSecret, appId }
}

/**
 * 服务账号凭证。三种给法都收，因为 CI 存 Secret、本地放文件、临时粘贴各有用处：
 *   - 文件路径：凭证 JSON 落在盘上
 *   - base64：CI 的 Secret 里存不下多行 JSON
 *   - JSON 文本：临时排查时直接贴
 *
 * private_key 是 PS256 签名的私钥，只用来签 JWT，不参与任何网络请求。
 */
export function serviceAccountCredential(environment = process.env) {
  const raw = environment.AGC_SERVICE_ACCOUNT?.trim()
  if (!raw) return null
  let text = raw
  if (!raw.startsWith('{')) {
    if (existsSync(raw)) text = readFileSync(raw, 'utf8')
    else {
      try {
        text = Buffer.from(raw, 'base64').toString('utf8')
      } catch {
        throw new Error('AGC_SERVICE_ACCOUNT 既不是文件、也不是 JSON 或 base64 凭证')
      }
    }
  }
  let value
  try {
    value = JSON.parse(text)
  } catch {
    throw new Error('AGC_SERVICE_ACCOUNT 不是合法 JSON：请填写服务账号凭证文件内容（含 key_id / private_key / sub_account）')
  }
  const keyId = String(value.key_id ?? '').trim()
  const subAccount = String(value.sub_account ?? '').trim()
  const privateKey = String(value.private_key ?? '').trim()
  for (const [field, fieldValue] of [['key_id', keyId], ['sub_account', subAccount], ['private_key', privateKey]]) {
    if (!fieldValue) throw new Error(`AGC_SERVICE_ACCOUNT 缺少 ${field}`)
  }
  if (!/^-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(privateKey)) throw new Error('AGC_SERVICE_ACCOUNT 的 private_key 不是 PEM 私钥')
  return { keyId, subAccount, privateKey }
}

/** JWT 的 aud 固定为华为的 OAuth 端点；服务账号令牌不换 access_token，直接当 Bearer。 */
const SERVICE_ACCOUNT_AUD = 'https://oauth-login.cloud.huawei.com/oauth2/v3/token'
/** 官方要求 exp 比 iat 晚 3600 秒；这里留 60 秒余量给时钟漂移与传输。 */
const SERVICE_ACCOUNT_TTL_SECONDS = 3600
const SERVICE_ACCOUNT_REFRESH_MS = (SERVICE_ACCOUNT_TTL_SECONDS - 60) * 1000

const base64url = value => Buffer.from(value).toString('base64url')

/**
 * 用服务账号私钥签一个 PS256 JWT（RSASSA-PSS + SHA-256 + MGF1-SHA256，
 * salt 长度等于摘要长度，与官方 Java 示例的 SHA256withRSA/PSS 一致）。
 *
 * 三段都是 base64url，中间用点连接；这是 Connect API 的 `Authorization: Bearer` 内容本身。
 */
export function serviceAccountToken({ keyId, subAccount, privateKey }, { now = Date.now } = {}) {
  const iat = Math.floor(now() / 1000)
  const header = base64url(JSON.stringify({ alg: 'PS256', kid: keyId, typ: 'JWT' }))
  const payload = base64url(JSON.stringify({ aud: SERVICE_ACCOUNT_AUD, iss: subAccount, iat, exp: iat + SERVICE_ACCOUNT_TTL_SECONDS }))
  const signing = `${header}.${payload}`
  let signature
  try {
    signature = sign('sha256', Buffer.from(signing), {
      key: privateKey,
      padding: constants.RSA_PKCS1_PSS_PADDING,
      saltLength: constants.RSA_PSS_SALTLEN_DIGEST,
    })
  } catch (error) {
    throw new Error(`服务账号私钥无法签名 JWT：${error.message}`)
  }
  return `${signing}.${base64url(signature)}`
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
 * 回显前抹掉响应里可能出现的凭据：OAuth 令牌、Authorization 头，
 * 以及上传地址里的对象存储签名参数。请求正文（含 client_secret）从不进这里。
 */
const REDACTIONS = [
  [/("(?:access_token|refresh_token|id_token|client_secret)"\s*:\s*")[^"]*"/gi, '$1***"'],
  [/\b(Bearer)\s+[A-Za-z0-9._~+/=-]{8,}/g, '$1 ***'],
  [/\b((?:X-Amz-Signature|X-Obs-Signature|AccessKeyId|Signature)=(?:%22|["'])?)[^&"'\s]+/gi, '$1***'],
]

function redact(text) {
  return REDACTIONS.reduce((value, [pattern, replacement]) => value.replace(pattern, replacement), text)
}

/** 响应原文的脱敏摘录；空响应返回空串，调用方据此省略正文这一段 */
function rawExcerpt(response) {
  const text = typeof response?.raw === 'string' ? response.raw.trim() : ''
  if (!text) return ''
  const clipped = text.length > RAW_BODY_LIMIT ? `${text.slice(0, RAW_BODY_LIMIT)}…（原文共 ${text.length} 字符）` : text
  return redact(clipped)
}

/**
 * 响应头的白名单筛选：只保留能定位问题的几个。
 * set-cookie 与任何名字带 token/key/auth 的头一律丢掉，它们可能带着会话凭据。
 */
const INTERESTING_HEADERS = ['content-type', 'content-length', 'server', 'x-request-id', 'request-id', 'x-trace-id', 'retry-after', 'www-authenticate', 'x-cache', 'x-via']

function headerLines(response) {
  const headers = response?.headers ?? {}
  return INTERESTING_HEADERS
    .map(name => [name, headers[name]])
    .filter(([, value]) => value !== undefined && value !== '')
    .map(([name, value]) => `${name}: ${redact(String(Array.isArray(value) ? value.join(', ') : value)).slice(0, 200)}`)
}

/**
 * 请求行与请求头的可读快照，出错时附在错误消息里。
 *
 * 凭据本身不能进日志，但排查又必须看清「到底发了什么」，所以：
 * URL 完整保留（query 里只有 appId / fileName / contentLength / sha256，都不是秘密），
 * Authorization 只给出形态 —— 方案前缀、长度、是否 JWT、指纹 ——
 * 足以发现「令牌没带上」「带了但被截断」「混进换行」「用了 OBS 签名当平台令牌」这类问题。
 */
function describeUrl(target) {
  const url = `${target.protocol}//${target.host}${target.pathname}${target.search}`
  return redact(url)
}

function describeAuthorization(value) {
  if (value === undefined) return '（未发送）'
  const text = String(value)
  const scheme = /^([A-Za-z]+)\s+(.*)$/.exec(text)
  if (!scheme) return `（格式异常：无空格分隔的方案前缀，长度 ${text.length}）`
  const [, name, credential] = scheme
  const jwt = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(credential)
  const fingerprint = createHash('sha256').update(credential).digest('hex').slice(0, 8)
  const shape = jwt ? `JWT，3 段` : `非 JWT`
  return `${name} <${shape}，${credential.length} 字符，指纹 ${fingerprint}>${/\s/.test(credential) ? '（凭据内含空白字符）' : ''}`
}

/** 只列会影响判定的请求头：认证、客户端标识、正文类型与长度 */
function describeRequest(target, method, headers) {
  const lines = [`请求：${method} ${describeUrl(target)}`]
  for (const [name, value] of Object.entries(headers)) {
    if (/^authorization$/i.test(name)) lines.push(`  ${name}: ${describeAuthorization(value)}`)
    else if (/^(client_id|content-type|content-length|user-agent|x-amz-date|x-amz-content-sha256)$/i.test(name)) {
      lines.push(`  ${name}: ${redact(String(value))}`)
    }
  }
  return lines
}

/** AGC_DEBUG=1 时把每个请求的请求行与头形态打到 stderr；默认关闭，CI 日志不受影响 */
const debugEnabled = () => Boolean(process.env.AGC_DEBUG)

/**
 * 出错时附在错误消息后面的原始信息：请求行、状态行、正文（或「响应体为空」）、关键响应头。
 *
 * 空 body 是最难查的一种：AGC 自己的接口不会回空 403，多半是中间层（代理、WAF、
 * 出口 IP 被封）拦下来的，这时响应头是唯一线索，必须打出来而不是安静地省略。
 */
function rawBlock(response, label) {
  const status = response?.status
  if (status === undefined) return ''
  const bytes = typeof response?.raw === 'string' ? Buffer.byteLength(response.raw) : 0
  const body = rawExcerpt(response)
  const parts = [...(response.request ?? []), `${label}：`, `HTTP ${status}${bytes ? '' : ' · 响应体为空（0 字节）'}`]
  if (body) parts.push(body)
  parts.push(...headerLines(response))
  if (!bytes && status >= 400) parts.push('提示：AGC 接口出错会回 JSON（ret.code / ret.msg）。空响应说明这次请求没到 AGC 应用层，先查出口代理、WAF 与 IP 限制。')
  return parts.join('\n')
}

function failureText(response, fallback, label = 'AGC 原始响应') {
  const code = response?.body?.ret?.code
  const message = typeof response?.body?.ret?.msg === 'string' ? response.body.ret.msg.trim().slice(0, 200) : ''
  const detail = [code === undefined ? '' : `ret.code=${code}`, message].filter(Boolean).join(' ')
  const head = `${fallback}${detail ? `（${detail}）` : `（HTTP ${response?.status ?? '无响应'}）`}`
  return [head, rawBlock(response, label)].filter(Boolean).join('\n')
}

/**
 * JSON 请求。响应原文随返回值一起交回：出错时它要进错误消息，
 * 脱敏在 rawExcerpt 里做，请求正文一律不记。
 */
function requestJson(url, { method = 'GET', headers = {}, body, timeout = TOKEN_TIMEOUT_MS } = {}) {
  return new Promise((resolve, reject) => {
    const { target, client } = clientOf(url)
    const payload = body === undefined ? null : Buffer.from(body)
    const sentHeaders = { ...headers, ...(payload ? { 'Content-Type': 'application/json; charset=UTF-8', 'Content-Length': String(payload.length) } : {}) }
    const requestLine = describeRequest(target, method, sentHeaders)
    if (debugEnabled()) console.error(requestLine.join('\n'))
    const request = client.request(target, { method, headers: sentHeaders }, response => {
      const chunks = []
      let size = 0
      let aborted = false
      response.on('data', chunk => {
        size += chunk.length
        if (size > RESPONSE_LIMIT) {
          aborted = true
          response.destroy()
          reject(new Error(`AGC 响应超过大小限制（${size} 字节）`))
          return
        }
        chunks.push(chunk)
      })
      response.on('end', () => {
        if (aborted) return
        const raw = Buffer.concat(chunks).toString('utf8')
        const received = { status: response.statusCode, headers: response.headers, raw, request: requestLine }
        let value
        try {
          value = JSON.parse(raw)
        } catch {
          reject(new Error(failureText(received, 'AGC 响应不是 JSON')))
          return
        }
        resolve({ ...received, body: value })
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
 * 取鉴权令牌。
 *
 * 服务账号方式不换 access_token：签好的 JWT 本身就是 Bearer 令牌，一小时有效。
 * 一次 sync 里三步请求共用同一个令牌，所以按 TTL 缓存，避免重复签三次。
 */
let cachedServiceAccountToken = null

async function accessToken({ config, baseUrl, request, now = Date.now }) {
  if (config.serviceAccount) {
    const key = `${config.serviceAccount.keyId}:${config.appId}`
    const at = now()
    if (cachedServiceAccountToken?.key === key && cachedServiceAccountToken.expiresAt > at) return cachedServiceAccountToken.token
    const token = serviceAccountToken(config.serviceAccount, { now })
    cachedServiceAccountToken = { key, token, expiresAt: at + SERVICE_ACCOUNT_REFRESH_MS }
    return token
  }
  const response = await request(`${baseUrl}/api/oauth2/v1/token`, {
    method: 'POST',
    body: JSON.stringify({ grant_type: 'client_credentials', client_id: config.clientId, client_secret: config.clientSecret }),
  })
  const token = response.body?.access_token
  // 令牌接口出错时仍回 HTTP 200，错误只体现在 ret.code 上：两者都要看。
  if (typeof token !== 'string' || !token) {
    throw new Error(failureText(response, 'AGC 鉴权失败：请检查 AGC_CLIENT_ID / AGC_CLIENT_SECRET，或改用服务账号（AGC_SERVICE_ACCOUNT），并确认凭据具备「上传软件包」权限'))
  }
  return token
}

/**
 * 第一步：换一个有效期约五分钟的上传地址与配套请求头。
 *
 * client_id 头只有 API 客户端方式要带：服务账号的身份已在 JWT 的 kid/iss 里，
 * 文档里这种方式的 Header 只列了 Authorization。
 */
async function uploadTarget({ config, token, fileName, contentLength, sha256, baseUrl, request }) {
  const query = new URLSearchParams({ appId: config.appId, fileName, contentLength: String(contentLength), sha256 })
  const response = await request(`${baseUrl}/api/publish/v2/upload-url/for-obs?${query}`, {
    headers: { Authorization: `Bearer ${token}`, ...(config.clientId ? { client_id: config.clientId } : {}) },
  })
  const code = response.body?.ret?.code
  const info = response.body?.urlInfo
  if (response.status !== 200 || code !== 0 || typeof info?.url !== 'string' || !info.url) {
    throw new Error(failureText(response, 'AGC 获取上传地址失败：请确认 AGC_APP_ID 是该应用 ID，且 API 客户端有权访问这个应用'))
  }
  const method = String(info.method ?? 'PUT').toUpperCase()
  if (method !== 'PUT') throw new Error(`AGC 返回了不支持的上传方法 ${method}`)
  // objectId 是登记软件包时唯一被接受的标识；缺失就没法完成第三步。
  if (typeof info.objectId !== 'string' || !info.objectId) {
    throw new Error(failureText(response, 'AGC 上传地址响应里没有 objectId：无法登记软件包'))
  }
  return { url: info.url, objectId: info.objectId, headers: info.headers && typeof info.headers === 'object' ? info.headers : {} }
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
    const sentHeaders = { ...headers, 'Content-Type': 'application/octet-stream', 'Content-Length': String(size) }
    const requestLine = describeRequest(target, 'PUT', sentHeaders)
    if (debugEnabled()) console.error(requestLine.join('\n'))
    const request = client.request(target, { method: 'PUT', headers: sentHeaders }, response => {
      // 非 200 时对象存储会回 XML（签名不匹配、桶不存在等），这段原文是唯一的排查依据
      const chunks = []
      let received = 0
      response.on('data', chunk => {
        if (received < RAW_BODY_LIMIT) chunks.push(chunk)
        received += chunk.length
      })
      response.on('end', () => {
        if (response.statusCode === 200) {
          resolve()
          return
        }
        reject(new Error(failureText({ status: response.statusCode, headers: response.headers, raw: Buffer.concat(chunks).toString('utf8'), request: requestLine }, 'AGC 文件上传失败', '文件服务器原始响应')))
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

/**
 * 第三步：把上传好的软件包登记到应用上，AGC 才会把它与版本关联。
 *
 * 用的是「更新应用软件包信息」`PUT /api/publish/v3/app-package-info`，参数是
 * `{fileName, objectId}`：objectId 来自上传地址接口返回的 `objectId`。
 * 不能拿 urlInfo.url 当登记标识 —— 那是带 OBS 签名的下载/上传地址，
 * 传过去服务端解析不出对象，会回 `get download url failed`（204144699）。
 */
async function bindAppPackage({ config, token, fileName, objectId, baseUrl, request }) {
  const response = await request(`${baseUrl}/api/publish/v3/app-package-info?appId=${encodeURIComponent(config.appId)}`, {
    method: 'PUT',
    headers: { Authorization: `Bearer ${token}`, ...(config.clientId ? { client_id: config.clientId } : {}) },
    body: JSON.stringify({ fileName, objectId }),
  })
  const code = response.body?.ret?.code
  if (response.status !== 200 || code !== 0) {
    throw new Error(failureText(response, 'AGC 更新应用软件包信息失败：包已上传，可在 AppGallery Connect 控制台确认后重试'))
  }
  // packageId 是后续「查询软件包编译状态」的入参，打出来便于跟进。
  return { packageId: typeof response.body?.packageId === 'string' ? response.body.packageId : null }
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
  log(`[2/4] 向应用市场鉴权（应用 ${config.appId}，${config.serviceAccount ? '服务账号' : 'API 客户端'}）`)
  const token = await accessToken({ config, baseUrl, request })
  log('[3/4] 获取文件上传地址')
  const target = await uploadTarget({ config, token, fileName: name, contentLength: size, sha256, baseUrl, request })
  log(`[4/4] 上传 App Pack：${name}（${formatBytes(size)}）`)
  await upload(file, size, target, { onProgress })
  log(`· 文件已上传（objectId ${target.objectId}），正在登记为软件包`)
  const { packageId } = await bindAppPackage({ config, token, fileName: name, objectId: target.objectId, baseUrl, request })
  log(`✓ 应用市场已接收该 App Pack${packageId ? `（packageId ${packageId}）` : ''}`)
  return { fileName: name, size, sha256, ...(packageId ? { packageId } : {}) }
}
