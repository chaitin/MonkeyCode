import {
  validQuotes,
  type MessageQuote,
} from "../../lib/device-message-quotes.ts"
import type { DraftFile } from "../../lib/device-uploads.ts"
import type { QueueState } from "../../lib/device-workspace.ts"

export function draftKey(
  user: string,
  machine: string,
  session: string,
  project: string
) {
  return (
    "monkeyai.web.draft:" +
    JSON.stringify([
      user,
      machine,
      session ? "session" : "new",
      session || project,
    ])
  )
}

type Draft = {
  text: string
  files?: DraftFile[]
  pendingFiles?: DraftFile[]
  quotes?: MessageQuote[]
  pending?: string
  pendingOperation?: string
  receiptState?: QueueState
  pendingQuotes?: MessageQuote[]
  destination?: string
  folder?: string
}
// 二进制内容只留在当前页。刷新后保留文件占位，要求重选，不能无附件误发。
function metadata(value: unknown): DraftFile[] | undefined {
  if (!Array.isArray(value)) return
  return value.flatMap((f) =>
    f &&
    typeof f.id === "string" &&
    typeof f.name === "string" &&
    Number.isSafeInteger(f.size) &&
    f.size >= 0
      ? [{ id: f.id, name: f.name, size: f.size }]
      : []
  )
}

export function composerDrafts() {
  const memory = new Map<string, Draft>()
  function read(key: string): Draft {
    const cached = memory.get(key)
    if (cached) return cached
    try {
      const value = JSON.parse(localStorage.getItem(key) || "null")
      if (typeof value?.text === "string") {
        const [, , kind, id] = JSON.parse(
          key.slice("monkeyai.web.draft:".length)
        )
        const session = kind === "session" ? id : ""
        return {
          text: value.text,
          destination: typeof value.destination === "string" ? value.destination : undefined,
          folder: typeof value.folder === "string" ? value.folder : undefined,
          pending: value.pending,
          pendingOperation: value.pendingOperation,
          receiptState: value.receiptState,
          files: metadata(value.files),
          pendingFiles: metadata(value.pendingFiles),
          quotes: validQuotes(value.quotes, session) ? value.quotes : undefined,
          pendingQuotes: validQuotes(value.pendingQuotes, session)
            ? value.pendingQuotes
            : undefined,
        }
      }
    } catch {
      /* 无持久存储时仍可编辑。 */
    }
    try {
      return { text: sessionStorage.getItem(key) || "" }
    } catch {
      return { text: "" }
    }
  }
  function update(key: string, change: Partial<Draft>, durable = false) {
    const next = { ...read(key), ...change }
    try {
      if (
        next.text ||
        next.quotes?.length ||
        next.files?.length ||
        next.pending !== undefined ||
        next.destination !== undefined
      )
        localStorage.setItem(
          key,
          JSON.stringify({
            ...next,
            files: metadata(next.files),
            pendingFiles: metadata(next.pendingFiles),
          })
        )
      else localStorage.removeItem(key)
    } catch {
      if (durable) throw new Error("无法保存发送记录，消息未发送。")
      /* 当前页面的内存副本仍然可用。 */
    }
    memory.set(key, next)
    try {
      sessionStorage.removeItem(key)
    } catch {
      /* 旧草稿存储不可用。 */
    }
  }
  return {
    records(user: string, machine: string) {
      const keys = new Set(memory.keys())
      try {
        for (let i = 0; i < localStorage.length; i++)
          keys.add(localStorage.key(i) || "")
      } catch {
        /* 仍可查看本页记录。 */
      }
      return [...keys]
        .filter((k) => k.startsWith("monkeyai.web.draft:"))
        .flatMap((key) => {
          try {
            const [u, m, kind, session] = JSON.parse(
              key.slice("monkeyai.web.draft:".length)
            )
            const entry = read(key)
            return u === user &&
              m === machine &&
              kind === "session" &&
              entry.pending !== undefined
              ? [{ key, session: String(session), entry }]
              : []
          } catch {
            return []
          }
        })
    },
    read,
    update,
    openProject(key: string) {
      // 侧栏显式指定项目时，保留原稿，但不沿用曾在输入框里改选的目录。
      update(key, { destination: undefined, folder: undefined })
    },
    begin(
      key: string,
      text: string,
      quotes?: MessageQuote[],
      files?: DraftFile[],
      operationId?: string
    ) {
      update(
        key,
        {
          text: "",
          quotes: undefined,
          pending: text,
          pendingOperation: operationId,
          receiptState: "pending",
          pendingQuotes: quotes,
          files: undefined,
          pendingFiles: files,
        },
        !!operationId
      )
    },
    settle(key: string, accepted: boolean) {
      if (accepted)
        update(key, {
          pending: undefined,
          pendingOperation: undefined,
          receiptState: undefined,
          pendingQuotes: undefined,
          pendingFiles: undefined,
        })
      else update(key, { receiptState: "outcome_unknown" })
    },
  }
}
