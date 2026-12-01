import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import { basename } from 'node:path'
import { isMain } from './is-main.mjs'

export async function uploadResourceZip(file, endpoint, profile, request = fetch) {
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
  const signed = await request(api, {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(30_000),
    headers: { 'Content-Type': 'application/json', Authorization: 'Basic ' + Buffer.from(account + ':' + key).toString('base64') },
    body: JSON.stringify({ perm: 'write', target: profile ? 'release-cust' : 'release-default', ttl: 600, path }),
  }).catch(() => { throw new Error('请求 OSS 签发接口失败，请检查连通性与证书') })
  if (signed.status !== 200) {
    await signed.body?.cancel()
    throw new Error('OSS 签发接口返回 HTTP ' + signed.status)
  }
  // 错误响应、JSON 解析异常和 fetch 异常都可能带有签名链接，不透传原文。
  let url
  try {
    const result = await signed.json()
    const dest = new URL(result.url)
    if (result.method !== 'PUT' || !Number.isInteger(result.ttl) || result.ttl < 1 || result.ttl > 86400 ||
        dest.protocol !== 'https:' || dest.username || dest.password || dest.hash) throw new Error()
    url = result.url
  } catch { throw new Error('OSS 签发响应无效，需要 HTTPS url、PUT method 和有效 ttl') }
  const body = createReadStream(file)
  try {
    const uploaded = await request(url, {
      method: 'PUT', redirect: 'error', headers: { 'Content-Length': String(info.size) },
      body, duplex: 'half', signal: AbortSignal.timeout(60 * 60_000),
    }).catch(() => { throw new Error('直传 OSS 失败，请检查网络或重新签发链接') })
    await uploaded.body?.cancel()
    if (!uploaded.ok) throw new Error('OSS PUT 返回 HTTP ' + uploaded.status)
  } finally { body.destroy() }
  return path
}

if (isMain(import.meta.url)) {
  try { console.log('资源包已直传 OSS：' + await uploadResourceZip(process.env.RESOURCE_ZIP, process.env.ARTIFACTS_OSSURL_API, process.env.MONKEYAI_OEM_PROFILE)) }
  catch (error) { console.error(error.message); process.exitCode = 1 }
}
