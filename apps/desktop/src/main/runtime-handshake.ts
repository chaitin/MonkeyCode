/**
 * [INPUT]: 依赖账号设备 ID、旧凭据交接、宿主平台与应用版本。
 * [OUTPUT]: 生成经 stdin 交付的启动参数，解析 stdout 状态与回环端点，确认旧凭据已保存。
 * [POS]: Desktop 与托管 Go runtime 的启动协议。进程生命周期由 runtime.ts 控制。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { randomBytes } from 'node:crypto'
import { app } from 'electron'
import type { Account } from '@monkeyai/host-bridge'
import type { RuntimeEndpoint } from '@monkeyai/protocol'
import { accountMachineId, dropLegacyCredentials, legacyCredentials } from './accounts'
import { deviceName, osName, osVersion } from './os-info'
import { readPrefs } from './prefs'

/** 回环令牌、数据密钥和旧凭据只随本次 init 交付。 */
export function createRuntimeInit(account: Account, dataKey: string, webOrigin: string) {
  const legacy = legacyCredentials(account.id)
  const locale = readPrefs().locale
  return {
    type: 'init', machineId: accountMachineId(account.id),
    device: {
      platform: osName(), os_version: osVersion(), arch: process.arch,
      locale: typeof locale === 'string' ? locale : app.getLocale(),
      system_locale: app.getSystemLocale(), timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      electron_version: process.versions.electron,
    },
    serverUrl: account.server.url, userId: account.user.id, deviceName: deviceName(), dataKey,
    token: randomBytes(32).toString('base64url'), clientVersion: app.isPackaged ? app.getVersion() : 'dev',
    platform: 'desktop', webOrigin, ...(legacy ? { credentials: { server: account.server.url, ...legacy } } : {}),
  }
}

export function readRuntimeEvent(line: string): { event?: unknown; port?: unknown; reason?: unknown; credentials?: unknown } | null {
  if (!line.startsWith('{')) return null
  try { return JSON.parse(line) } catch { return null }
}

/** 只采用有效端口，宿主固定连接本机回环地址。 */
export function runtimeEndpoint(port: unknown, token: string): RuntimeEndpoint | null {
  if (typeof port !== 'number' || !Number.isInteger(port) || port < 1 || port > 65535) return null
  return { httpBase: `http://127.0.0.1:${port}`, token }
}

export function finishCredentialHandoff(accountId: string, result: unknown): void {
  if (result === 'saved') dropLegacyCredentials(accountId)
  else console.warn('[main] the runtime did not save the handed-over credentials; keeping the old copy for the next start')
}
