/**
 * [INPUT]: 显式 WebDAV 配置、限长请求；不读取本机凭据文件。
 * [OUTPUT]: 单个 WebDAV 请求：PROPFIND / GET / PUT，限大小、不跟随重定向。
 * [POS]: 移动发布器的 WebDAV 传输层；发布状态本身存在各 tag 目录里，不在这里。
 */
import http from 'node:http'
import https from 'node:https'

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
      // contentType 供调用方区分「文件不存在」与「内容损坏」：有的部署把缺失路径回落到 SPA 首页
      // （200 + text/html），不能当成 404，也不能当成格式错误的发布状态。
      response.on('end', () => resolve({ status: response.statusCode, etag: response.headers.etag, contentType: response.headers['content-type'], bytes: Buffer.concat(chunks) }))
    })
    request.setTimeout(120000, () => request.destroy(new Error('timeout')))
    request.on('error', () => reject(new Error('WebDAV 发布状态请求失败，请检查连接与 TLS')))
    request.end(body)
  })
}
