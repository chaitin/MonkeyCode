/**
 * [INPUT]: 依赖 node:os、Electron 的 app，以及鸿蒙随包的 deviceinfo.node（deviceinfo + DeviceManager NDK）。
 * [OUTPUT]: 提供 osName()、osVersion()、deviceName() 三个平台信息的读取，结果在进程内缓存。
 * [POS]: 平台身份的唯一来源；设备登记、诊断页与设备作用域都从这里取，避免各处各写一套。
 * [PROTOCOL]: 变更时更新此头部，然后检查 harmony/docs/guidelines.md
 */
import { hostname, release } from 'node:os'
import { join } from 'node:path'
import { writeLog } from './logging'
import { OHOS_BIN_DIR } from './runtime-bin'

function isOhos(): boolean {
  // Electron 的 Platform 类型不含 'ohos'（鸿蒙运行时确实返回 'ohos'），用 string 比较绕过收窄
  return (process.platform as string) === 'ohos'
}

/**
 * 鸿蒙的发行版系统信息。`distributionOSName` 只在配置了 ISV 的发行版上非空，
 * 空串时用 openharmony 兜底；`incrementalVersion` 是增量构建号（如 6.1.1.125）。
 *
 * 只能用 SystemCapability.Startup.SystemInfo 的 C API：node:os 在鸿蒙上只给内核版本（4.19.x），
 * process.getSystemVersion() 也拿不到增量构建号与软件版本串。
 */
interface OhosOsInfo {
  osName: string
  incrementalVersion: string
  marketName: string
  displayVersion: string
  distVersion: string
}

let ohosInfo: OhosOsInfo | undefined

/**
 * 从 `const.product.software.version` 里取出用户看到的版本。
 * 该值是厂商串，形如 `MNT-W54 6.1.0.135(SP57ENTC302E111R1P3)`；
 * 系统设置「关于本机」显示的是 `6.1.0.135 SP57`，即版本号加上括号里的 SP 补丁号。
 * 取不到 SP 时只用版本号；完全解析不出来时退回构建号。
 */
export function parseOhosVersion(displayVersion: string, fallback: string): string {
  const match = /(\d+(?:\.\d+){2,3})\s*(?:\(SP(\d+))?/.exec(displayVersion)
  if (!match) return fallback
  return match[2] ? `${match[1]} SP${match[2]}` : match[1]
}

function ohosOsInfo(): OhosOsInfo {
  if (ohosInfo) return ohosInfo
  try {
    const { osInfo } = require(join(OHOS_BIN_DIR, 'deviceinfo.node')) as {
      osInfo: () => { osName?: string; incrementalVersion?: string; marketName?: string; displayVersion?: string; distVersion?: string }
    }
    const info = osInfo()
    const resolved: OhosOsInfo = {
      osName: (info.osName?.trim() || 'openharmony').toLowerCase(),
      incrementalVersion: info.incrementalVersion?.trim() ?? '',
      marketName: info.marketName?.trim() ?? '',
      displayVersion: info.displayVersion?.trim() ?? '',
      distVersion: info.distVersion?.trim() ?? '',
    }
    ohosInfo = resolved
    const version = parseOhosVersion(resolved.displayVersion, resolved.distVersion || resolved.incrementalVersion || 'unknown')
    writeLog('info', 'main', `鸿蒙系统信息：platform=${resolved.osName} os_version=${version} 构建号=${resolved.incrementalVersion || '(空)'} 软件版本=${resolved.displayVersion || '(空)'} market=${resolved.marketName || '(空)'}`)
  } catch (error) {
    writeLog('warn', 'main', `读取鸿蒙系统信息失败，将使用默认值：${String(error)}`)
    ohosInfo = { osName: 'openharmony', incrementalVersion: '', marketName: '', displayVersion: '', distVersion: '' }
  }
  return ohosInfo
}

/**
 * 系统名称。鸿蒙给发行版名称（harmonyos / openharmony），其余平台沿用
 * desktop 上报的历史写法（macos / windows / linux），与设备登记保持一致。
 */
export function osName(): string {
  if (isOhos()) return ohosOsInfo().osName
  return process.platform === 'darwin' ? 'macos' : process.platform === 'win32' ? 'windows' : 'linux'
}

/**
 * 系统版本。鸿蒙取用户可见的版本（与系统设置「关于本机」一致，如 `6.1.0.135 SP57`）：
 * 先解析 `const.product.software.version`，退到 ISV 发行版版本，再退到增量构建号。
 * 其余平台是内核版本。
 */
export function osVersion(): string {
  if (!isOhos()) return release()
  const info = ohosOsInfo()
  return parseOhosVersion(info.displayVersion, info.distVersion || info.incrementalVersion || 'unknown')
}

/** 设备显示名（系统设置「关于本机」里的名字），由 deviceinfo.node 调 DeviceManager 取得 */
function ohosLocalDeviceName(): string {
  try {
    const { deviceName } = require(join(OHOS_BIN_DIR, 'deviceinfo.node')) as { deviceName: () => string }
    return (deviceName() ?? '').trim()
  } catch (error) {
    writeLog('warn', 'main', `读取设备显示名失败：${String(error)}`)
    return ''
  }
}

let deviceNameCache: string | undefined

/**
 * 设备名。按优先级取：
 *   1. OH_DeviceManager_GetLocalDeviceNameC()：系统的本地设备显示名。
 *      有 ohos.permission.READ_LOCAL_DEVICE_NAME 时是用户设置的名字
 *      （如 `yro3sc83的擎云 HM740`），没有时是出厂默认名。
 *   2. OH_GetMarketName() 出厂传播名，如 `HUAWEI MateBook Pro`
 *   3. os.hostname()
 *   4. 产品名
 *
 * 为什么不用 settings.general.DEVICE_NAME：它在 DEVICE_SHARED 域里返回的恒为出厂名
 * （实测 USER_PROPERTY 域为空），用户改过的显示名在 DeviceManager 的本地设备名里 ——
 * 系统设置「关于本机」读的也是那一份。该 API 有 NDK 版本，不必绕 ArkTS 落盘交接。
 *
 * 这个名字有两个非可选的用途，不能为空：
 *   - 设备登记 PUT 的 device_name，服务端 `text(..., 128)` 空串直接 400
 *   - 设备作用域的 DeviceTarget.name，`parseDeviceTarget` 要求非空，而它挂在
 *     每个 IPC 通道前面 —— 一个空名字会让整个界面报 invalid_device_target
 * 鸿蒙上 `os.hostname()` 实测会返回空串（同一台机器时而为 "desktop"、时而为空）。
 */
export function deviceName(): string {
  if (deviceNameCache !== undefined) return deviceNameCache
  const sources: Array<[string, () => string]> = [
    ['devicemanager', () => isOhos() ? ohosLocalDeviceName() : ''],
    ['market', () => isOhos() ? ohosOsInfo().marketName : ''],
    ['hostname', () => hostname().trim()],
  ]
  let source = 'fallback'
  for (const [name, read] of sources) {
    const value = read()
    if (value) { deviceNameCache = value; source = name; break }
  }
  deviceNameCache ??= 'MonkeyAI'
  // 设备名有几个来源；服务端看到的名字从哪来不由协议体现，启动时记一次便于对账
  writeLog('info', 'main', `设备名（${source}）：${deviceNameCache}`)
  return deviceNameCache
}
