/**
 * [INPUT]: 依赖宿主提供的服务端地址、CA 公共证书、Node 默认可信根与 Undici。
 * [OUTPUT]: 提供仅服务端同源启用产品 CA 的 fetch、云电脑代理路由与连接池回收函数。
 * [POS]: 设计网络边界；逐个目标（含重定向）分配连接池，第三方资源保留系统验证。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { X509Certificate } from 'node:crypto'
import { checkServerIdentity, getCACertificates } from 'node:tls'
import { EnvHttpProxyAgent } from 'undici'

export function createServerFetch(ca: string, serverURL?: string, useProxyEnvironment = false) {
  const authority = new X509Certificate(ca)
  if (!authority.ca) throw new Error('Invalid CA certificate')
  const server = serverURL ? new URL(serverURL) : undefined
  const origin = server?.protocol === 'https:' && !server.username && !server.password ? server.origin : undefined
  const connect = {
    ca: [...getCACertificates('default'), ca],
    rejectUnauthorized: true,
    checkServerIdentity: ((hostname, certificate) => {
      const error = checkServerIdentity(hostname, certificate)
      if (!error) return undefined
      // 内置根 pathlen 为 0；仅直接签发的叶证书可豁免名称匹配。
      // 此回调运行前 OpenSSL 已完成证书链、有效期和用途校验。
      const leaf = new X509Certificate(certificate.raw)
      return leaf.checkIssued(authority) && leaf.verify(authority.publicKey) ? undefined : error
    }) satisfies typeof checkServerIdentity,
  }
  // 云电脑由宿主配置出网代理；桌面沿用直连。产品 CA 仅校验隧道内的目标。
  const proxy = useProxyEnvironment ? {} : { httpProxy: '', httpsProxy: '' }
  const external = new EnvHttpProxyAgent(proxy)
  const product = origin ? new EnvHttpProxyAgent({ ...proxy, connect, requestTls: connect }) : undefined
  // 每一跳重新选取信任范围，包括 fetch 自动跟随的重定向。
  const dispatcher = product ? external.compose(dispatch => (options, handler) =>
    options.origin && new URL(options.origin).origin === origin
      ? product.dispatch(options, handler)
      : dispatch(options, handler)) : external
  return {
    // Node 内置的 undici-types 与独立包版本不同；运行时使用相同的 Dispatcher 接口。
    fetch: ((input, init) => globalThis.fetch(input, { ...init, dispatcher } as unknown as RequestInit)) as typeof fetch,
    close: async () => { await Promise.all([external.destroy(), product?.destroy()]) },
  }
}
