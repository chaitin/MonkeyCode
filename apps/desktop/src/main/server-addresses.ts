/**
 * [INPUT]: 依赖 Electron 的 Chromium 解析器、node:dns 兜底、平台标识与日志。
 * [OUTPUT]: 提供 serverAddressEnv：把服务端主机名解析成 IP，包成运行时读得懂的环境变量。
 * [POS]: 鸿蒙网络适配；系统 /etc/resolv.conf 是只读旧配置，纯 Go 解析器解析不了内网域名，改由宿主解析后交付。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { promises as dns } from 'node:dns'
import { session } from 'electron'
import { writeLog } from './logging'

/** 与 runtime 的 internal/hostaddr 同一个名字；值形如 host=ip[,ip][;host=ip…]。 */
export const SERVER_ADDRESSES_ENV = 'MONKEYAI_SERVER_ADDRS'
const FRESH_MS = 60_000
const resolved = new Map<string, { at: number; addresses: string[] }>()

function onOhos(): boolean {
  // Electron 的 Platform 类型不含 'ohos'，与 runtime-env 一样按字符串比较
  return (process.platform as string) === 'ohos'
}

/** IPv4 优先：企业内网的 IPv6 常常只有地址没有路由，失败的尝试会拖慢每次连接。 */
function preferV4(addresses: string[]): string[] {
  return [...addresses.filter((address) => !address.includes(':')), ...addresses.filter((address) => address.includes(':'))]
}

/** Chromium 的解析器走系统 netmanager，是唯一在鸿蒙上可靠的一层。 */
async function viaChromium(host: string): Promise<string[]> {
  const target = session.defaultSession
  if (!target || typeof target.resolveHost !== 'function') {
    // 这一行很重要：它区分「设备解析不了」与「这个构建里没有 Chromium 解析器」。
    writeLog('warn', 'main', '[oh-dns] session.resolveHost is unavailable in this build')
    return []
  }
  const result = await target.resolveHost(host) as { endpoint?: { address?: string } } | undefined
  const address = result?.endpoint?.address
  return address ? [address] : []
}

/** Node 的解析器在鸿蒙上多半读的是同一份旧配置，留作兜底。 */
async function viaNode(host: string): Promise<string[]> {
  const records = await dns.lookup(host, { all: true })
  return records.map((record) => record.address)
}

function isLiteral(host: string): boolean {
  return host === 'localhost' || /^[\d.]+$/.test(host) || host.includes(':')
}

/**
 * 解析服务端主机名。成功时返回 `{ MONKEYAI_SERVER_ADDRS: 'host=ip' }`，失败返回空对象：
 * 交给运行时的解析器照旧走，失败不会让登录更难恢复。
 */
export async function serverAddressEnv(serverUrl: string | undefined): Promise<Record<string, string>> {
  if (!serverUrl || !onOhos()) return {}
  let host: string
  try {
    host = new URL(serverUrl).hostname
  } catch {
    return {}
  }
  if (!host || isLiteral(host)) return {}
  const cached = resolved.get(host)
  if (cached && Date.now() - cached.at < FRESH_MS) return { [SERVER_ADDRESSES_ENV]: `${host}=${cached.addresses.join(',')}` }
  for (const [source, attempt] of [['chromium', viaChromium], ['node', viaNode]] as const) {
    try {
      const addresses = preferV4(await attempt(host))
      if (addresses.length > 0) {
        resolved.set(host, { at: Date.now(), addresses })
        writeLog('info', 'main', `[oh-dns] ${host} -> ${addresses.join(',')} via ${source}`)
        return { [SERVER_ADDRESSES_ENV]: `${host}=${addresses.join(',')}` }
      }
    } catch (error) {
      writeLog('warn', 'main', `[oh-dns] ${host} via ${source} failed: ${(error as Error).message}`)
    }
  }
  writeLog('warn', 'main', `[oh-dns] cannot resolve ${host}; the runtime will use its own resolver`)
  return {}
}
