/**
 * [INPUT]: 依赖 Electron 的 Chromium 解析器、node:dns、netdns.node、平台标识与日志。
 * [OUTPUT]: 提供 resolutionEnv：把宿主解析出的服务端地址与系统 DNS 服务器包成运行时读得懂的环境变量。
 * [POS]: 鸿蒙网络适配；系统 /etc/resolv.conf 是只读旧配置，纯 Go 子进程解析不了内网域名，改由宿主取真实值交付。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { promises as dns } from 'node:dns'
import { join } from 'node:path'
import { session } from 'electron'
import { writeLog } from './logging'
import { OHOS_BIN_DIR } from './runtime-bin'

/**
 * 两个变量各有分工，都会被 runtime 与 ohmyagent 读取：
 * - MONKEYAI_SERVER_ADDRS：`host=ip[,ip][;host=ip…]`，宿主替服务端那一台主机先解析出来，
 *   纯 Go 的 DialContext 据此改写拨号目标，不依赖系统解析器。
 * - MONKEYAI_DNS_SERVER：系统实际生效的 DNS 服务器地址（逗号分隔），子进程用它替换
 *   net.DefaultResolver 的上游；这是模型网关、MCP 等任意域名都能解析的根本解法。
 */
export const SERVER_ADDRESSES_ENV = 'MONKEYAI_SERVER_ADDRS'
export const DNS_SERVER_ENV = 'MONKEYAI_DNS_SERVER'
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
 * 读系统实际生效的 DNS 服务器。
 *
 * 返回 netdns.node 的原生结果；模块缺失或调用失败都返回 null，调用方按没有这个变量处理。
 * code 原样记进日志：201 是缺 GET_NETWORK_INFO 权限，0 但空列表是当前没有网络，
 * 两种情况都只能降级，但排查方向完全不同。
 */
function systemDnsServers(): { servers: string[]; code: number } | null {
  try {
    // 与 os-info.ts 一致：Electron 主进程是 CJS，直接用全局 require 加载随包的原生模块。
    const { dnsServers } = require(join(OHOS_BIN_DIR, 'netdns.node')) as { dnsServers: () => { servers?: unknown; code?: number } }
    const result = dnsServers()
    const servers = Array.isArray(result?.servers) ? result.servers.filter((value): value is string => typeof value === 'string' && value.trim() !== '') : []
    return { servers, code: typeof result?.code === 'number' ? result.code : -1 }
  } catch (error) {
    writeLog('warn', 'main', `[oh-dns] netdns.node unavailable: ${(error as Error).message}`)
    return null
  }
}

/**
 * 组装子进程需要的解析环境。
 *
 * 两级手段，都成功时一起下发：
 * 1. DNS 服务器（根本解法）：子进程把所有域名交给系统真正在用的解析器。
 * 2. 服务端 IP 覆盖（兜底）：DNS 服务器也连不通时，至少服务端那一台还能连上。
 *
 * 解析不出来就不带对应变量，子进程的既有行为不变。
 */
export async function resolutionEnv(serverUrl: string | undefined): Promise<Record<string, string>> {
  if (!onOhos()) return {}
  const env: Record<string, string> = {}

  const native = systemDnsServers()
  if (native?.servers.length) {
    env[DNS_SERVER_ENV] = native.servers.join(',')
    writeLog('info', 'main', `[oh-dns] system dns servers: ${env[DNS_SERVER_ENV]}`)
  } else if (native) {
    writeLog('warn', 'main', `[oh-dns] cannot read system dns servers (code=${native.code}); falling back to address overrides`)
  }

  if (!serverUrl) return env
  let host: string
  try {
    host = new URL(serverUrl).hostname
  } catch {
    return env
  }
  if (!host || isLiteral(host)) return env
  const cached = resolved.get(host)
  if (cached && Date.now() - cached.at < FRESH_MS) {
    env[SERVER_ADDRESSES_ENV] = `${host}=${cached.addresses.join(',')}`
    return env
  }
  for (const [source, attempt] of [['chromium', viaChromium], ['node', viaNode]] as const) {
    try {
      const addresses = preferV4(await attempt(host))
      if (addresses.length > 0) {
        resolved.set(host, { at: Date.now(), addresses })
        writeLog('info', 'main', `[oh-dns] ${host} -> ${addresses.join(',')} via ${source}`)
        env[SERVER_ADDRESSES_ENV] = `${host}=${addresses.join(',')}`
        return env
      }
    } catch (error) {
      writeLog('warn', 'main', `[oh-dns] ${host} via ${source} failed: ${(error as Error).message}`)
    }
  }
  writeLog('warn', 'main', `[oh-dns] cannot resolve ${host}; the runtime will use its own resolver`)
  return env
}
