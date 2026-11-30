/**
 * [INPUT]: 依赖可信 IPC、本机 runtime 能力连接与配对 ACP 方法名。
 * [OUTPUT]: 提供配对创建、状态、批准、取消四个 IPC 通道，校验参数并把批准失败的原因码传给桌面弹窗。
 * [POS]: 主进程的配对入口；secret 只透传给本机页面，不落盘、不写日志。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { ErrorCode } from '@monkeyai/protocol'
import { MONKEYAI_METHODS as M } from '@monkeyai/protocol/methods'
import { handle, none, text } from './ipc'
import { localRuntimeRequest, runtimeReasonError } from './runtime'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
const USER_CODE = /^[A-Z2-9]{4}-[A-Z2-9]{4}$/

/** 只接受规范小写 UUID；配对码必须已经是 `ABCD-EFGH` 形态，不在主进程做模糊纠正。 */
export function validatePairingId(value: unknown): string {
  const id = text(value, ErrorCode.invalidRequest, 64)
  if (!UUID.test(id)) throw new Error(ErrorCode.invalidRequest)
  return id
}

export function validateUserCode(value: unknown): string {
  const code = text(value, ErrorCode.invalidRequest, 9)
  if (!USER_CODE.test(code)) throw new Error(ErrorCode.invalidRequest)
  return code
}

export function setupPairing(): void {
  handle('pairing:create', none, event =>
    localRuntimeRequest(event.sender, M.pairingCreate.name, {}))

  handle('pairing:status', args => [validatePairingId(args[0])] as [string], (event, pairingId) =>
    localRuntimeRequest(event.sender, M.pairingStatus.name, { pairingId }))

  handle('pairing:approve', args => [validatePairingId(args[0]), validateUserCode(args[1])] as [string, string], async (event, pairingId, userCode) => {
    try { await localRuntimeRequest(event.sender, M.pairingApprove.name, { pairingId, userCode }) }
    catch (error) { throw runtimeReasonError(error) }
  })

  handle('pairing:cancel', args => [validatePairingId(args[0])] as [string], async (event, pairingId) => {
    await localRuntimeRequest(event.sender, M.pairingCancel.name, { pairingId })
    return undefined
  })
}
