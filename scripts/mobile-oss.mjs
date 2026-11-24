/**
 * [INPUT]: 仅环境变量提供的阿里云 OSS 配置；SDK 使用系统 TLS 验证。
 * [OUTPUT]: 受分发根互斥锁保护的对象读写；分发文件公共读、锁私有，错误不回显凭据。
 * [POS]: 手机发布工具的阿里云适配层；不支持 S3、不扫描本机认证文件。
 * [PROTOCOL]: 发布锁依赖未启用版本控制的 bucket，见 mobile/docs/OTA.md。
 */
import OSS from 'ali-oss'
import { randomUUID } from 'node:crypto'

export function safeRelativePath(value) {
  if (typeof value !== 'string' || !value || value.split('/').some(part => !part || part === '.' || part === '..' || !/^[a-zA-Z0-9._-]+$/.test(part))) throw new Error('分发文件路径必须是根目录内的安全相对路径')
  return value
}

export function ossConfiguration(environment = process.env) {
  const required = ['OTA_OSS_ENDPOINT', 'OTA_OSS_BUCKET', 'OTA_OSS_REGION', 'OTA_OSS_ACCESS_KEY_ID', 'OTA_OSS_ACCESS_KEY_SECRET', 'OTA_PUBLIC_BASE_URL']
  for (const key of required) if (!environment[key]?.trim()) throw new Error(`缺少环境变量 ${key}`)
  let endpoint, publicBase
  try { endpoint = new URL(environment.OTA_OSS_ENDPOINT); publicBase = new URL(environment.OTA_PUBLIC_BASE_URL) } catch { throw new Error('OSS endpoint 或公开下载根不是有效 URL') }
  for (const url of [endpoint, publicBase]) if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) throw new Error('OSS 与公开下载根必须使用无凭据和查询参数的 HTTPS')
  if (endpoint.pathname !== '/') throw new Error('OSS endpoint 不包含 bucket 或 prefix 路径')
  const prefix = environment.OTA_OSS_PREFIX?.trim().replace(/^\/+|\/+$/g, '') || ''
  if (prefix) safeRelativePath(prefix)
  publicBase.pathname = publicBase.pathname.replace(/\/+$/, '') + '/'
  return {
    endpoint: endpoint.href, publicBase: publicBase.href, prefix,
    bucket: environment.OTA_OSS_BUCKET.trim(), region: environment.OTA_OSS_REGION.trim(),
    accessKeyId: environment.OTA_OSS_ACCESS_KEY_ID.trim(), accessKeySecret: environment.OTA_OSS_ACCESS_KEY_SECRET.trim(),
    stsToken: environment.OTA_OSS_SECURITY_TOKEN?.trim(),
  }
}

/** OSS 的「对象已存在」：带防覆盖头撞上已有对象时返回 409 + FileAlreadyExists。 */
function isAlreadyExists(error) {
  return (error.status === 409 || error.code === 'FileAlreadyExists' || error.code === 'FileExists') &&
    (error.code === undefined || /^(FileAlreadyExists|FileExists|Conflict)$/i.test(error.code))
}

/** 锁内容读不出到期时间时按过期处理：无法判断的锁只会永久挡住发布。 */
function lockExpiry(bytes) {
  try {
    const expiresAt = JSON.parse(bytes.toString()).expiresAt
    return Number.isFinite(expiresAt) ? expiresAt : 0
  } catch { return 0 }
}

export function createOssStore(config, client = new OSS({ ...config, secure: true, authorizationV4: true, timeout: 120000 })) {
  const key = path => (config.prefix ? config.prefix + '/' : '') + safeRelativePath(path)
  // label 让错误自带「哪个对象、什么操作」：否则只有一行 HTTP 409，分不清是锁还是 APK。
  const invoke = async (action, allowMissing = false, label) => {
    try { return await action() } catch (error) {
      if (allowMissing && error.status === 404) return null
      const wrapped = new Error(`OSS 请求失败：${label ? `${label} → ` : ''}HTTP ${Number(error.status) || '网络错误'}（${/^[a-zA-Z]+$/.test(error.code) ? error.code : '请检查配置和权限'}）`)
      wrapped.status = Number(error.status) || 0
      wrapped.code = error.code
      throw wrapped
    }
  }
  let owner = null
  const lockKey = '.mobile-publish.lock'
  const get = async path => {
    const response = await invoke(() => client.get(key(path)), true, `GET ${path}`)
    return response ? { bytes: response.content, etag: response.res.headers.etag } : null
  }
  const assertOwner = async () => {
    if (!owner || Date.now() >= owner.expiresAt) throw new Error('OSS 发布锁未持有或已过期，停止写入')
    const current = await get(lockKey)
    if (!current || JSON.parse(current.bytes.toString()).token !== owner.token) throw new Error('OSS 发布锁持有者变化，停止写入')
  }
  return {
    get,
    assertOwner,
    async put(path, contents, { immutable = false, private: privateObject = false, contentType = 'application/json; charset=utf-8', progress } = {}) {
      await assertOwner()
      await invoke(() => client.put(key(path), contents, {
        headers: {
          'Cache-Control': privateObject ? 'no-store' : immutable ? 'public, max-age=31536000, immutable' : 'no-cache',
          'Content-Type': contentType,
          'x-oss-object-acl': privateObject ? 'private' : 'public-read',
          ...(immutable ? { 'x-oss-forbid-overwrite': 'true' } : {}),
        },
        // ali-oss 的 progress 回调给 0..1 的比例，调用方自己换算成字节。
        ...(progress ? { progress } : {}),
      }), false, `PUT ${path}`)
    },
    async lock(action) {
      const versioning = await invoke(() => client.getBucketVersioning(config.bucket), false, 'GET 版本控制状态')
      if (!versioning || versioning.versionStatus) throw new Error('发布锁要求从未启用版本控制的 OSS bucket；已启用或暂停时禁止发布，避免防覆盖头失效')
      const acquire = lease => invoke(() => client.put(key(lockKey), Buffer.from(JSON.stringify(lease)), { headers: {
        'x-oss-forbid-overwrite': 'true', 'Cache-Control': 'no-store', 'x-oss-object-acl': 'private',
      } }), false, `PUT ${lockKey}`)
      const lease = { token: randomUUID(), expiresAt: Date.now() + 30 * 60 * 1000 }
      try {
        await acquire(lease)
      } catch (error) {
        if (!isAlreadyExists(error)) throw error
        /*
          锁已存在：心跳租约到期就说明上一个发布者已经不在了（进程被杀、CI 超时），
          直接接管，不然一次中断会让后续所有发布都卡在 409 上。未到期的锁必须报错，
          不能抢正在进行的发布。
        */
        const current = await get(lockKey)
        const expiresAt = current ? lockExpiry(current.bytes) : 0
        if (current && expiresAt > Date.now()) {
          throw new Error(`OSS 发布锁被占用（${Math.ceil((expiresAt - Date.now()) / 60000)} 分钟内到期），确认没有其他发布在跑后重试`)
        }
        await invoke(() => client.delete(key(lockKey)), false, `DELETE 过期锁 ${lockKey}`)
        await acquire(lease)
      }
      owner = lease
      try { return await action() } finally {
        const current = await get(lockKey)
        if (current && JSON.parse(current.bytes.toString()).token === lease.token) await invoke(() => client.delete(key(lockKey)), false, `DELETE ${lockKey}`)
        owner = null
      }
    },
  }
}
