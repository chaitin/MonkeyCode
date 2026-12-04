import { readPermission, type DevicePermission } from "./device-permissions.ts"

export type DeviceQuestion = {
  header: string
  question: string
  options: { label: string; description?: string }[]
  multiSelect?: boolean
}
export type QuestionAnswer = Pick<DeviceQuestion, "header" | "question"> & {
  selected: string[]
  custom?: boolean
}
type Response = { answers: QuestionAnswer[] } | { cancelled: true }
type Params = Record<string, unknown>
type RpcId = number | string
const ANSWER = "_monkeyai/session/interaction/answer"
const abandoned = { _meta: { abandoned: true } }
const expired = (error: unknown) =>
  error instanceof Error &&
  (error.message === "interaction_not_found" ||
    error.message === "already_resolved")
const release = (kind: PendingInteraction["kind"]) =>
  kind === "permission"
    ? { ...abandoned, outcome: { outcome: "cancelled" } }
    : abandoned
const record = (v: unknown): v is Params =>
  !!v && typeof v === "object" && !Array.isArray(v)
const uuid = (v: unknown): v is string =>
  typeof v === "string" &&
  /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(v)
const questions = (v: unknown): v is DeviceQuestion[] =>
  Array.isArray(v) &&
  v.length > 0 &&
  v.every(
    (q) =>
      record(q) &&
      typeof q.header === "string" &&
      typeof q.question === "string" &&
      (q.multiSelect == null || typeof q.multiSelect === "boolean") &&
      Array.isArray(q.options) &&
      q.options.every(
        (o) =>
          record(o) &&
          typeof o.label === "string" &&
          (o.description == null || typeof o.description === "string")
      )
  )

interface PendingDelivery {
  key: string
  error?: string
  load?: () => void
}
export interface PendingQuestion extends PendingDelivery {
  kind: "question"
  questions?: DeviceQuestion[]
  answer: (response: Response) => Promise<void>
}
export interface PendingPermission extends PendingDelivery {
  kind: "permission"
  permission?: DevicePermission
  select: (optionId: string) => Promise<void>
}
type PendingInteraction = PendingQuestion | PendingPermission
type Kind = PendingInteraction["kind"]

// 请求属于连接和会话，不属于一次组件挂载；切换会话不能替用户回答。
export function createDeviceInteractions(io: {
  read: (reference: Params, signal: AbortSignal) => Promise<unknown>
  request: (method: string, params: Params) => Promise<unknown>
  reply: (id: RpcId, result: unknown) => void
}) {
  type Entry = {
    session: string
    requestId: string
    version?: string
    view: PendingInteraction
    abort?: AbortController
  }
  const entries = new Map<RpcId, Entry>()
  const reports = new Map<string, { kind?: Kind; revision: number }>()
  let revision = 0
  const withdrawn = new Set<string>()
  const listeners = new Set<() => void>()
  const notify = () => listeners.forEach((fn) => fn())
  const reported = (session: string) => reports.get(session)?.kind
  // 即便种类没有变化，新通知也比之前已发出的快照请求更新。
  function report(session: string, value: unknown, started: number) {
    if ((reports.get(session)?.revision ?? 0) > started) return
    if (value !== "permission" && value !== "question" && value !== null && value !== "") return
    const kind = value || undefined
    const changed = reported(session) !== kind
    reports.set(session, { kind, revision: ++revision })
    if (changed) notify()
  }
  function remove(id: RpcId) {
    const entry = entries.get(id)
    if (!entry) return
    entry.abort?.abort()
    entries.delete(id)
    const kind = reported(entry.session)
    reports.set(entry.session, {
      kind: kind === entry.view.kind ? undefined : kind,
      revision: ++revision,
    })
    notify()
  }
  const current = (session: string) =>
    Array.from(entries.values()).find((e) => e.session === session)?.view
  return {
    current,
    reported,
    get revision() { return revision },
    applyList(sessions: { id: string; pendingInteraction?: Kind }[], started: number) {
      let changed = false
      for (const { id, pendingInteraction } of sessions) {
        const prior = reports.get(id)
        if ((prior?.revision ?? 0) > started || prior?.kind === pendingInteraction) continue
        reports.set(id, { kind: pendingInteraction, revision: prior?.revision ?? 0 })
        changed = true
      }
      if (changed) notify()
    },
    async watchSession(session: string, signal: AbortSignal) {
      const started = revision
      const ack = await io.request("_monkeyai/session/subscribe", { sessionId: session })
      if (!signal.aborted && record(ack) && ack.sessionId === session)
        report(session, ack.pendingInteraction, started)
    },
    observeState(p: Params) {
      if (typeof p.sessionId !== "string") return
      const state = record(p.state) ? p.state : {}
      report(p.sessionId, Object.hasOwn(p, "pendingInteraction") ? p.pendingInteraction : state.pendingInteraction, revision)
    },
    subscribe(fn: () => void) {
      listeners.add(fn)
      return () => {
        listeners.delete(fn)
      }
    },
    clear() {
      for (const entry of entries.values()) entry.abort?.abort()
      entries.clear()
      reports.clear()
      withdrawn.clear()
      notify()
    },
    cancel(p: Params) {
      if (typeof p.sessionId === "string" && uuid(p.interactionVersion)) {
        withdrawn.add(JSON.stringify([p.sessionId, p.interactionVersion]))
        const oldest = withdrawn.values().next().value
        if (withdrawn.size > 1024 && oldest) withdrawn.delete(oldest)
      }
      for (const [id, e] of entries) {
        if (
          e.session !== p.sessionId ||
          e.requestId !==
            (!e.version && e.view.kind === "permission"
              ? (p.toolCallId ?? p.requestId)
              : p.requestId) ||
          (p.interactionVersion && p.interactionVersion !== e.version)
        )
          continue
        remove(id)
        io.reply(id, release(e.view.kind))
      }
    },
    receive(id: RpcId, method: string, p: unknown) {
      const referenced = method === "_monkeyai/session/interaction/request"
      if (!record(p)) return false
      const kind = referenced
        ? p.kind
        : method === "session/request_permission"
          ? "permission"
          : method === "_monkeyai/session/question"
            ? "question"
            : undefined
      if (kind !== "permission" && kind !== "question") return false
      const { sessionId } = p
      const meta = record(p._meta) ? p._meta : undefined
      const permission =
        !referenced && kind === "permission" ? readPermission(p) : undefined
      const requestId =
        referenced || kind === "question"
          ? p.requestId
          : meta?.interactionVersion !== undefined
            ? meta.requestId
            : permission?.toolCall.toolCallId
      if (
        typeof sessionId !== "string" ||
        !sessionId ||
        typeof requestId !== "string" ||
        !requestId
      )
        return false
      const version = referenced
        ? p.interactionVersion
        : meta?.interactionVersion
      if (
        referenced
          ? !uuid(version) || !uuid(p.deliveryId)
          : (kind === "permission" ? !permission : !questions(p.questions)) ||
            ((version !== undefined || meta?.answerMethod !== undefined) &&
              (!uuid(version) ||
                !record(meta) ||
                meta.requestId !== requestId ||
                meta.answerMethod !== ANSWER))
      )
        return false
      if (entries.has(id)) return true
      if (version && withdrawn.has(JSON.stringify([sessionId, version]))) {
        io.reply(id, release(kind))
        return true
      }
      const reference = {
        sessionId,
        requestId,
        interactionVersion: version,
        deliveryId: p.deliveryId,
        kind,
      }
      let attempt: { id: string; serialized: string } | undefined
      let sending = false
      async function submit(
        response:
          Response | { outcome: { outcome: "selected"; optionId: string } }
      ) {
        if (
          entries.get(id) !== entry ||
          current(entry.session) !== entry.view ||
          entry.view.load
        )
          throw new Error("这个请求已失效或尚未就绪。")
        if (sending) return
        sending = true
        try {
          if (entry.version) {
            const serialized = JSON.stringify(response)
            if (attempt && attempt.serialized !== serialized)
              throw new Error("回答已发出，请重试原回答以确认结果。")
            attempt ??= { id: crypto.randomUUID(), serialized }
            const answerId = attempt.id
            const result = await io.request(ANSWER, {
              sessionId,
              requestId,
              interactionVersion: entry.version,
              answerId,
              response,
              _meta: { operationId: answerId },
            })
            if (entries.get(id) !== entry) return
            if (
              !record(result) ||
              result.sessionId !== sessionId ||
              result.requestId !== requestId ||
              result.interactionVersion !== entry.version ||
              result.answerId !== answerId ||
              result.state !== "resolved"
            )
              throw new Error("设备未确认这次回答，请重试。")
            // 版本化请求已通过独立 RPC 回答；只释放原始投递，不能再答一次。
            io.reply(id, release(entry.view.kind))
          } else io.reply(id, response)
          remove(id)
        } catch (error) {
          if (entry.version && expired(error)) {
            if (entries.get(id) === entry) {
              remove(id)
              io.reply(id, release(entry.view.kind))
            }
            return
          }
          throw error
        } finally {
          sending = false
        }
      }
      const key = JSON.stringify([
        kind,
        sessionId,
        requestId,
        version ?? id,
        id,
      ])
      const entry: Entry = {
        session: sessionId,
        requestId,
        version: typeof version === "string" ? version : undefined,
        view:
          kind === "permission"
            ? {
                key,
                kind,
                permission,
                async select(optionId) {
                  if (
                    entry.view.kind !== "permission" ||
                    !entry.view.permission?.options.some(
                      (option) =>
                        option.optionId === optionId &&
                        option.kind !== "allow_always"
                    )
                  )
                    throw new Error("这不是当前请求可选的操作。")
                  await submit({ outcome: { outcome: "selected", optionId } })
                },
              }
            : {
                key,
                kind,
                questions:
                  !referenced && questions(p.questions)
                    ? p.questions
                    : undefined,
                answer: submit,
              },
      }
      if (referenced)
        entry.view.load = () => {
          if (
            entries.get(id) !== entry ||
            current(sessionId) !== entry.view ||
            entry.abort ||
            !entry.view.load
          )
            return
          const controller = new AbortController()
          entry.abort = controller
          entry.view = { ...entry.view, error: undefined }
          notify()
          void io
            .read(reference, controller.signal)
            .then((body) => {
              if (controller.signal.aborted) return
              if (
                !record(body) ||
                Object.entries(reference).some(([k, v]) => body[k] !== v)
              )
                throw new Error("设备返回的交互与当前请求不符。")
              const params = body.params
              if (
                !record(params) ||
                params.sessionId !== sessionId ||
                !record(params._meta) ||
                params._meta.requestId !== requestId ||
                params._meta.interactionVersion !== version ||
                params._meta.answerMethod !== ANSWER
              )
                throw new Error("设备返回的交互内容无效。")
              if (entry.view.kind === "permission") {
                const bodyPermission = readPermission(params)
                if (!bodyPermission) throw new Error("设备返回的审批内容无效。")
                entry.view = {
                  ...entry.view,
                  permission: bodyPermission,
                  load: undefined,
                }
              } else {
                if (
                  params.requestId !== requestId ||
                  !questions(params.questions)
                )
                  throw new Error("设备返回的问题内容无效。")
                entry.view = {
                  ...entry.view,
                  questions: params.questions,
                  load: undefined,
                }
              }
            })
            .catch((error) => {
              if (controller.signal.aborted) return
              if (expired(error)) {
                remove(id)
                io.reply(id, release(kind))
                return
              }
              entry.view = {
                ...entry.view,
                error:
                  error instanceof Error ? error.message : "未能读取请求。",
              }
            })
            .finally(() => {
              if (!controller.signal.aborted) {
                entry.abort = undefined
                notify()
              }
            })
        }
      entries.set(id, entry)
      notify()
      return true
    },
  }
}
