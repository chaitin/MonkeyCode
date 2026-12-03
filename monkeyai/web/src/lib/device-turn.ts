import type { DeviceChannel } from "./device-connection"

const validId = (v: unknown): v is string =>
  typeof v === "string" &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(v)
const record = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === "object" && !Array.isArray(v)

export type Turn = {
  modelState?: import("./device-models").ModelState
  goalPause?: { id: string; generation: number }
  status: string
  executionId?: string
  preparationSeq?: number
}
export type Preparation = {
  channel: DeviceChannel
  session: string
  seq: number
  id: string
}
export type StopTarget = { field: "executionId" | "preparationId"; id: string }

export function readTurn(session: Record<string, unknown>, seq: unknown): Turn {
  const status = typeof session.status === "string" ? session.status : ""
  const { goal, executionId } = session
  if (status === "running" && validId(executionId) && record(goal) && goal.is_current === true &&
      goal.status === "active" && goal.current_execution_id === executionId &&
      typeof goal.goal_id === "string" && goal.goal_id.trim() && typeof goal.generation === "number" &&
      Number.isSafeInteger(goal.generation) && goal.generation > 0) {
    return { status, goalPause: { id: goal.goal_id, generation: goal.generation } }
  }
  // 缺少目标信息的设备不能证明这是普通轮次；不把暂停持续目标降级为取消会话。
  if (
    goal !== null &&
    (!record(goal) ||
      typeof goal.is_current !== "boolean" ||
      typeof goal.status !== "string" ||
      (goal.is_current &&
        goal.status === "active" &&
        (!executionId ||
          !validId(goal.current_execution_id) ||
          goal.current_execution_id === executionId)))
  )
    return { status }
  if (executionId != null && executionId !== "")
    return status === "running" && validId(executionId)
      ? { status, executionId }
      : { status }
  return typeof seq === "number" && Number.isSafeInteger(seq) && seq >= 0
    ? { status, preparationSeq: seq }
    : { status }
}

export function stopTarget(
  channel: DeviceChannel | undefined,
  session: string,
  turn?: Turn,
  preparation?: Preparation
): StopTarget | undefined {
  if (!channel?.canWrite || !session || !turn) return
  if (turn.executionId) return { field: "executionId", id: turn.executionId }
  // 不把上一份队列的准备标识拼到另一轮的会话状态上。
  if (
    preparation &&
    preparation.channel === channel &&
    preparation.session === session &&
    turn.preparationSeq === preparation.seq &&
    validId(preparation.id)
  )
    return { field: "preparationId", id: preparation.id }
}

export async function stopTurn(
  channel: DeviceChannel,
  sessionId: string,
  target: StopTarget
) {
  if (!channel.canWrite || !validId(target.id))
    throw new Error("没有可停止的执行目标。")
  const reply = await channel.request("session/cancel", {
    sessionId,
    _meta: { operationId: crypto.randomUUID(), [target.field]: target.id },
  })
  if (
    !record(reply) ||
    reply.sessionId !== sessionId ||
    reply[target.field] !== target.id ||
    typeof reply.matched !== "boolean" ||
    typeof reply.stopped !== "boolean" ||
    (!reply.matched && reply.stopped)
  )
    throw new Error("设备未返回所选轮次的有效回执。")
  return !reply.matched ? "expired" : reply.stopped ? "stopped" : "notStopped"
}

export async function pauseTurnGoal(channel: DeviceChannel, sessionId: string, goal: NonNullable<Turn["goalPause"]>) {
  if (!channel.canWrite) throw new Error("没有暂停目标的权限。")
  const reply = await channel.request("_monkeyai/session/goal", {
    sessionId, action: "pause", requestId: crypto.randomUUID(), expectedGoalId: goal.id, expectedGeneration: goal.generation,
  })
  if (!record(reply) || !record(reply.goal) || reply.goal.goal_id !== goal.id || reply.goal.status !== "paused") {
    throw new Error("未确认目标暂停，请核对当前目标状态。")
  }
  return "stopped" as const
}
