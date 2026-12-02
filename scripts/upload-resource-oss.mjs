import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import { basename } from 'node:path'
import https from 'node:https'
import { isMain } from './is-main.mjs'

/**
 * 证书校验默认开启；内网签发服务常用自签证书，此时只跳过 TLS 校验，不修改全局 NODE_TLS_REJECT_UNAUTHORIZED。
 * 返回的 fetch 只用于签名接口（ARTIFACTS_OSSURL_API）；OSS 直传和平台回传仍走系统校验。
 */
export function requestFetch(insecure) {
  if (!insecure) return fetch
  return async (url, init = {}) => {
    const target = new URL(url)
    if (target.protocol !== 'https:') return fetch(url, init)
    const body = init.body
    if (body !== undefined && typeof body !== 'string') throw new Error('ARTIFACTS_WEBDAV_INSECURE 只用于 JSON 签名请求')
    const headers = new Headers(init.headers)
    if (typeof body === 'string' && !headers.has('content-length')) headers.set('content-length', String(Buffer.byteLength(body)))
    const headerObject = Object.fromEntries(headers.entries())
    return new Promise((resolve, reject) => {
      const request = https.request(target, {
        method: init.method || 'GET', headers: headerObject, rejectUnauthorized: false, signal: init.signal,
      }, response => {
        const chunks = []
        response.on('data', chunk => chunks.push(chunk))
        response.on('end', () => {
          resolve(new Response(Buffer.concat(chunks), {
            status: response.statusCode || 0,
            headers: Object.fromEntries(Object.entries(response.headers).filter(([, value]) => typeof value === 'string')),
          }))
        })
        response.on('error', reject)
      })
      request.on('error', reject)
      if (body === undefined) request.end()
      else request.end(body)
    })
  }
}

/**
 * 向签发接口申请签名链接。写链接用于直传，读链接用于回传下载地址；
 * 两者的响应结构相同，只有 method 不同。
 */
async function sign(request, api, authorization, payload, method) {
  const signed = await request(api, {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(30_000),
    headers: { 'Content-Type': 'application/json', Authorization: authorization },
    body: JSON.stringify(payload),
  }).catch(() => { throw new Error('请求 OSS 签发接口失败，请检查连通性与证书') })
  if (signed.status !== 200) {
    await signed.body?.cancel()
    throw new Error('OSS 签发接口返回 HTTP ' + signed.status)
  }
  // 错误响应、JSON 解析异常和 fetch 异常都可能带有签名链接，不透传原文。
  try {
    const result = await signed.json()
    const dest = new URL(result.url)
    if (result.method !== method || !Number.isInteger(result.ttl) || result.ttl < 1 || result.ttl > payload.ttl ||
        dest.protocol !== 'https:' || dest.username || dest.password || dest.hash) throw new Error()
    return { url: result.url, ttl: result.ttl }
  } catch { throw new Error('OSS 签发响应无效，需要 HTTPS url、' + method + ' method 和有效 ttl') }
}

/** 回传地址由平台在派发时注入，必须是带 ticket 的无凭据 HTTPS 地址。 */
function callbackTarget(raw) {
  if (!raw) return ''
  let url
  try { url = new URL(raw) } catch { throw new Error('OEM_CALLBACK_URL 不是有效地址') }
  if (url.protocol !== 'https:' || url.username || url.password || !url.searchParams.get('ticket')) {
    throw new Error('OEM_CALLBACK_URL 必须是无凭据的 HTTPS 地址并带 ticket')
  }
  return url
}

export async function uploadResourceZip(file, endpoint, profile, request = fetch, callback = '', insecure = false) {
  if (!endpoint) throw new Error('未配置 ARTIFACTS_OSSURL_API')
  let api, account, key
  try {
    api = new URL(endpoint)
    account = decodeURIComponent(api.username)
    key = decodeURIComponent(api.password)
  } catch { throw new Error('ARTIFACTS_OSSURL_API 格式无效') }
  if (api.protocol !== 'https:' || api.search || api.hash || !account || account.includes(':') || !key) {
    throw new Error('ARTIFACTS_OSSURL_API 必须是带服务账号和密钥的完整 HTTPS 接口地址')
  }
  api.username = api.password = ''
  if (!file || !file.endsWith('.zip')) throw new Error('RESOURCE_ZIP 未指向资源包 ZIP')
  const info = await stat(file)
  if (!info.isFile() || !info.size) throw new Error('资源包 ZIP 不是非空文件')
  const path = basename(file)
  const authorization = 'Basic ' + Buffer.from(account + ':' + key).toString('base64')
  const target = profile ? 'release-cust' : 'release-default'
  const signRequest = insecure && request === fetch ? requestFetch(true) : request
  const { url } = await sign(signRequest, api, authorization, { perm: 'write', target, ttl: 600, path }, 'PUT')
  const body = createReadStream(file)
  try {
    const uploaded = await request(url, {
      method: 'PUT', redirect: 'error', headers: { 'Content-Length': String(info.size) },
      body, duplex: 'half', signal: AbortSignal.timeout(60 * 60_000),
    }).catch(() => { throw new Error('直传 OSS 失败，请检查网络或重新签发链接') })
    await uploaded.body?.cancel()
    if (!uploaded.ok) throw new Error('OSS PUT 返回 HTTP ' + uploaded.status)
  } finally { body.destroy() }
  if (!callback) return path
  // 平台只负责展示下载按钮，链接的有效期由这里签发的 ttl 决定。
  const link = await sign(signRequest, api, authorization, { perm: 'read', target, ttl: 14 * 24 * 3600, path }, 'GET')
  const posted = await request(callbackTarget(callback), {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(30_000),
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ url: link.url, expiresAt: Math.floor(Date.now() / 1000) + link.ttl }),
  }).catch(() => { throw new Error('回传下载地址失败，请检查平台连通性') })
  await posted.body?.cancel()
  if (!posted.ok) throw new Error('平台拒绝回传下载地址：HTTP ' + posted.status)
  return path
}

if (isMain(import.meta.url)) {
  try {
    const insecure = process.env.ARTIFACTS_WEBDAV_INSECURE?.trim() === '1'
    const path = await uploadResourceZip(process.env.RESOURCE_ZIP, process.env.ARTIFACTS_OSSURL_API, process.env.MONKEYAI_OEM_PROFILE, fetch, process.env.OEM_CALLBACK_URL, insecure)
    console.log('资源包已直传 OSS：' + path + (process.env.OEM_CALLBACK_URL ? '，下载地址已回传平台' : ''))
  } catch (error) { console.error(error.message); process.exitCode = 1 }
}
