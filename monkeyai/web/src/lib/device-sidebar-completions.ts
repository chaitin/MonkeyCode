import type { Session } from "./device-workspace"

type Turn = {
  seq: number
  version: number
  goal: boolean
  finished: boolean
  at: number
  seenAt: number
}
const record = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object"

// 列表只说明设备当前是否空闲；只有这次连接收到的真实轮次结束事件才能产生未读提醒。
export function sidebarCompletions() {
  const turns = new Map<string, Turn>()
  let version = 0
  return {
    get version() {
      return version
    },
    observe(id: string, params: Record<string, unknown>) {
      const { state, eventSeq: seq } = params
      if (
        !record(state) ||
        typeof seq !== "number" ||
        !Number.isSafeInteger(seq)
      )
        return
      const old = turns.get(id)
      if (old && seq <= old.seq) return
      const turn = old ?? {
        seq,
        version,
        goal: false,
        finished: false,
        at: NaN,
        seenAt: 0,
      }
      const goal = params.goalSummary ?? state.goal
      if (state.status === "running" && (turn.finished || !old))
        turn.goal = false
      if (record(goal) && goal.is_current === true && goal.status === "active")
        turn.goal = true
      if (
        state.status === "running" ||
        state.status === "error" ||
        state.status === "interrupted" ||
        params.finish === true
      ) {
        turn.finished =
          params.finish === true &&
          state.status === "idle" &&
          params.queueContinues !== true &&
          params.scheduleFinished !== true
        turn.at =
          typeof state.updatedAt === "string"
            ? Date.parse(state.updatedAt)
            : NaN
        turn.seenAt = 0
        if (!turn.finished && state.status !== "running") turn.goal = false
      }
      turn.seq = seq
      turn.version = ++version
      turns.set(id, turn)
    },
    read(id: string, updatedAt: string) {
      const turn = turns.get(id)
      const at = Date.parse(updatedAt)
      if (!turn?.finished || !Number.isFinite(at)) return false
      turn.seenAt = Math.max(turn.seenAt, at)
      return turn.seenAt >= turn.at
    },
    list(sessions: Session[], started: number) {
      const ids = new Set(sessions.map((s) => s.id)),
        completed = new Set<string>()
      for (const [id, turn] of turns)
        if (!ids.has(id) && turn.version <= started) turns.delete(id)
      for (const s of sessions) {
        const turn = turns.get(s.id)
        if (turn && turn.version > started) continue // 不用事件之前在途的列表判断已读或目标状态。
        if (s.goalStatus === "active") {
          if (turn) turn.goal = true
          else if (s.status === "running")
            turns.set(s.id, {
              seq: -1,
              version: started,
              goal: true,
              finished: false,
              at: NaN,
              seenAt: 0,
            })
        }
        if (!turn?.finished) continue
        if (!Number.isFinite(turn.at)) turn.at = Date.parse(s.updatedAt)
        if (
          s.status !== "idle" ||
          Date.parse(s.readAt) >= turn.at ||
          turn.seenAt >= turn.at ||
          (turn.goal &&
            s.goalStatus !== "active" &&
            s.goalStatus !== "complete")
        ) {
          turn.finished = false
          turn.goal = false
        } else if (
          !s.agentsRunning &&
          !s.pendingInteraction &&
          s.goalStatus !== "active"
        )
          completed.add(s.id)
      }
      return completed
    },
  }
}
