/**
 * [INPUT]: 依赖宿主桥和设备工作台页面的固定目标。
 * [OUTPUT]: 提供宿主实例与只读页面目标；沿用 windowTarget 名称。
 * [POS]: Web 的原生能力接缝；页面启动时确认目标，移动到其他窗口不改变执行归属。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { getHost } from '@monkeyai/host-bridge'
import type { DeviceTarget } from '@monkeyai/protocol'

export const host = getHost()
let target: DeviceTarget | null = null
export async function initializeWindowTarget(): Promise<void> { target = host.devices ? await host.devices.target() : null }
export function windowTarget(): Readonly<DeviceTarget> | null { return target }
