/**
 * [INPUT]: 当前 ACP 连接及 initialize 的 resourceSupport 声明。
 * [OUTPUT]: 校验头像写入能力；缺失、未知版本和旧连接在发送前拒绝。
 * [POS]: 本机与远程资源保存共用的能力边界；校验先于远程操作落盘。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { ClientContext } from '@agentclientprotocol/sdk'

const object = (value: unknown): value is Record<string, unknown> => Boolean(value && typeof value === 'object' && !Array.isArray(value))

export class ClientResourceSupport {
  private agent: ClientContext | null = null
  private expertAvatar = false
  attach(agent: ClientContext, support: unknown): void {
    this.agent = agent
    this.expertAvatar = object(support) && support.expertAvatar === 1
  }
  detach(): void { this.agent = null; this.expertAvatar = false }
  assertWrite(agent: ClientContext, method: string, params: unknown): void {
    if (method !== '_monkeyai/resources/save' || !object(params) || params.kind !== 'expert' || !object(params.input) || !Object.hasOwn(params.input, 'avatar')) return
    if (this.agent !== agent || !this.expertAvatar) throw new Error('expert_avatar_runtime_unsupported')
  }
}

export const clientResourceSupport = new ClientResourceSupport()
