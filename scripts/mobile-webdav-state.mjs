/**
 * [INPUT]: 显式 WebDAV 配置与发布状态；不读取本机凭据文件，不改 CI tag 候选。
 * [OUTPUT]: WebDAV 单份发布状态的限大小读取和 ETag 条件写入；不访问 OSS。
 * [POS]: 移动发布器的完整历史、平台状态和人工日志存储。
 */
import http from 'node:http'
import https from 'node:https'
import { createHash } from 'node:crypto'
import { webdavConfiguration } from './artifact-webdav.mjs'

const LIMIT = 32 * 1024 ** 2

/** 不跟随重定向；错误不包含地址、凭据、响应正文或底层异常消息。 */
export function publicationRequest(url, { method = 'GET', authorization, insecure = false, headers = {}, body, limit = LIMIT } = {}) {
  return new Promise((resolve, reject) => {
    const request = (url.startsWith('https:') ? https : http).request(url, {
      method, ...(url.startsWith('https:') ? { rejectUnauthorized: !insecure } : {}),
      headers: { 'Cache-Control': 'no-cache', ...headers, ...(authorization ? { authorization } : {}), ...(body ? { 'Content-Length': body.length } : {}) },
    }, response => {
      const chunks = []
      let size = 0
      response.on('data', chunk => {
        size += chunk.length
        if (size > limit) { response.destroy(); reject(new Error('WebDAV 发布状态超过大小限制')); return }
        chunks.push(chunk)
      })
      response.on('error', () => reject(new Error('WebDAV 发布状态响应中断')))
      response.on('end', () => resolve({ status: response.statusCode, etag: response.headers.etag, bytes: Buffer.concat(chunks) }))
    })
    request.setTimeout(120000, () => request.destroy(new Error('timeout')))
    request.on('error', () => reject(new Error('WebDAV 发布状态请求失败，请检查连接与 TLS')))
    request.end(body)
  })
}

export function createWebdavPublicationStore(environment = process.env, request = publicationRequest) {
  const config = webdavConfiguration(environment)
  let publicBase
  try { publicBase = new URL(environment.OTA_PUBLIC_BASE_URL) } catch { throw new Error('公开下载根配置无效') }
  if (publicBase.protocol !== 'https:' || publicBase.username || publicBase.password || publicBase.search || publicBase.hash) throw new Error('公开下载根配置无效')
  publicBase.pathname = publicBase.pathname.replace(/\/+$/, '') + '/'
  const scope = createHash('sha256').update(publicBase.href).digest('hex')
  const directory = new URL('.mobile-release-state/', config.base).href
  const url = new URL(`${scope}.json`, directory).href
  const send = async (address, options) => {
    try { return await request(address, { authorization: config.authorization, insecure: config.insecure, ...options }) }
    catch { throw new Error('WebDAV 发布状态请求失败，请检查连接、TLS 与大小限制') }
  }
  const read = async () => {
    const result = await send(url, { method: 'GET' })
    if (result.status === 404) return null
    if (result.status !== 200) throw new Error(`WebDAV 发布状态读取失败：HTTP ${result.status}`)
    if (typeof result.etag !== 'string' || !/^"[^"\r\n]+"$/.test(result.etag)) throw new Error('WebDAV 发布状态缺少强 ETag，无法安全更新')
    if (result.bytes.length > LIMIT) throw new Error('WebDAV 发布状态超过大小限制')
    let state
    try { state = JSON.parse(result.bytes.toString('utf8')) } catch { throw new Error('WebDAV 发布状态不是有效 JSON') }
    if (state?.publicBase !== publicBase.href) throw new Error('WebDAV 发布状态与公开目录不一致')
    return { state, etag: result.etag }
  }
  return {
    async load() { return read() },
    async save(state, etag) {
      const bytes = Buffer.from(JSON.stringify({ ...state, publicBase: publicBase.href }, null, 2) + '\n')
      if (bytes.length > LIMIT) throw new Error('WebDAV 发布状态超过大小限制')
      const collection = await send(directory, { method: 'MKCOL' })
      if (!([200, 201, 204, 405].includes(collection.status))) throw new Error(`WebDAV 发布状态目录创建失败：HTTP ${collection.status}`)
      const result = await send(url, { method: 'PUT', body: bytes, headers: {
        'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store',
        ...(etag ? { 'If-Match': etag } : { 'If-None-Match': '*' }),
      } })
      if (![200, 201, 204].includes(result.status)) throw new Error(`WebDAV 发布状态写入失败：HTTP ${result.status}；冲突后请重新执行命令`)
      const saved = await read()
      if (!saved || !saved.state || JSON.stringify(saved.state) !== JSON.stringify(JSON.parse(bytes.toString('utf8')))) throw new Error('WebDAV 发布状态读回校验失败，不更新 OSS 快照')
    },
  }
}
