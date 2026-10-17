/**
 * [INPUT]: 依赖主进程确认的账号上下文、工作台页面与设备目标校验。
 * [OUTPUT]: 提供 DeviceWindows，捕获并核对页面目标和账号代次。
 * [POS]: 桌面连接发放边界；renderer 不能更换已绑定页面的目标，异步回包须重新核验。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { ErrorCode, parseDeviceTarget, sameDevice, type DeviceTarget } from '@monkeyai/protocol'

export interface DeviceAccountContext {
  accountId: string
  userId: string
  serverUrl: string
  machineId: string
  machineName: string
  /** 仅来自经过确认的服务发现；旧服务端不虚构 serverId。 */
  serverId?: string
}
export interface DeviceWindowBinding {
  readonly generation: number
  readonly account: Readonly<DeviceAccountContext>
  /** null 表示尚无规范 serverId 的原本机入口，不是远程默认目标。 */
  readonly target: Readonly<DeviceTarget> | null
}
function accountKey(account: DeviceAccountContext): string {
  return JSON.stringify([account.accountId, account.userId, account.serverUrl, account.machineId, account.serverId ?? null])
}
export class DeviceWindows {
  private generation = 0
  private bindings = new WeakMap<object, DeviceWindowBinding>()

  /** 账号变更立即使在途结果失效；远程窗口保留旧绑定，不能自动变成本机窗口。 */
  invalidate(): void { this.generation++ }

  lookup(owner: object): DeviceWindowBinding | undefined { return this.bindings.get(owner) }

  private create(owner: object, account: DeviceAccountContext, target: DeviceTarget | null): DeviceWindowBinding {
    const binding = Object.freeze({ generation: this.generation, account: Object.freeze({ ...account }), target: target ? Object.freeze({ ...target }) : null })
    this.bindings.set(owner, binding)
    return binding
  }
  /** 仅由主进程创建工作台时调用；页面的设备和传输方式不可替换，页面可移动到另一窗口。 */
  bind(owner: object, account: DeviceAccountContext, value: DeviceTarget): DeviceWindowBinding {
    const target = parseDeviceTarget(value)
    if (!account.serverId || target.serverId !== account.serverId.toLowerCase() || target.userId !== account.userId.toLowerCase()) throw new Error(ErrorCode.deviceTargetChanged)
    if (target.transport === 'local' && target.machineId !== account.machineId.toLowerCase()) throw new Error(ErrorCode.deviceTargetChanged)
    const previous = this.bindings.get(owner)
    if (previous) {
      this.assertCurrent(owner, previous, account)
      if (!previous.target || !sameDevice(previous.target, target) || previous.target.transport !== target.transport) throw new Error(ErrorCode.deviceTargetChanged)
      return previous
    }
    return this.create(owner, account, target)
  }
  /** 原本机窗口跟随显式账号切换；已经绑定远程设备的窗口须保持原作用域。 */
  capture(owner: object, account: DeviceAccountContext): DeviceWindowBinding {
    const previous = this.bindings.get(owner)
    if (previous?.target?.transport === 'relay') {
      this.assertCurrent(owner, previous, account)
      return previous
    }
    if (previous && previous.generation === this.generation && accountKey(previous.account) === accountKey(account)) return previous
    const target = account.serverId ? parseDeviceTarget({ serverId: account.serverId, userId: account.userId, machineId: account.machineId, transport: 'local', name: account.machineName }) : null
    return this.create(owner, account, target)
  }
  assertCurrent(owner: object, binding: DeviceWindowBinding, account: DeviceAccountContext | null): void {
    if (!account || this.bindings.get(owner) !== binding || binding.generation !== this.generation || accountKey(binding.account) !== accountKey(account)) throw new Error(ErrorCode.deviceTargetChanged)
  }
  release(owner: object): void { this.bindings.delete(owner) }
}
