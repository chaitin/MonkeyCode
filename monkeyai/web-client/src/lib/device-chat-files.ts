import type { DeviceChannel } from "./device-connection"

export type ChatFile = { id: string; title: string; target: string; fileRef?: unknown }
export type FilePanelRequest = { path: string } | { files: ChatFile[] }
export function saveDeviceBlob(blob: Blob, path: string) {
  const url = URL.createObjectURL(blob)
  const link = document.createElement("a")
  link.href = url
  link.download = path.split("/").at(-1) || "文件"
  link.click()
  window.setTimeout(() => URL.revokeObjectURL(url), 60000)
}
const obj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v)

export function deliveredFiles(value: unknown) {
  const turns = new Map<string, Map<string, ChatFile>>()
  if (!Array.isArray(value)) return turns
  const latest = new Map<string, { revision: number; at: number; turn: string; items: unknown[] }>()
  for (const row of value) {
    if (!obj(row) || typeof row.id !== "string" || typeof row.turnId !== "string" || !row.turnId || !Array.isArray(row.items)) continue
    const revision = typeof row.revision === "number" ? row.revision : 0
    if ((latest.get(row.id)?.revision ?? -1) < revision)
      latest.set(row.id, { revision, at: typeof row.at === "number" ? row.at : 0, turn: row.turnId, items: row.items })
  }
  for (const { turn, items } of [...latest.values()].sort((a, b) => a.at - b.at)) {
    const files = turns.get(turn) ?? new Map<string, ChatFile>()
    for (const item of items) {
      if (!obj(item) || item.kind !== "file" || typeof item.id !== "string" || typeof item.target !== "string" || !item.target) continue
      files.set(item.id, { id: item.id, title: typeof item.title === "string" && item.title || item.target, target: item.target, fileRef: item.fileRef })
    }
    if (files.size) turns.set(turn, files)
  }
  return turns
}

// 绝对路径、file URI 和历史引用一律由来源设备解析，不在浏览器拼工作区路径。
export async function resolveChatFile(channel: DeviceChannel, sessionId: string, file: ChatFile) {
  const ref = file.fileRef
  if (ref !== undefined && (!obj(ref) || ref.sessionId !== sessionId || typeof ref.path !== "string" || !ref.path))
    throw new Error("文件不属于当前会话。")
  const input = obj(ref) ? ref.path : file.target
  if (!channel.download || typeof input !== "string" || !input) throw new Error("当前文件无法打开。")
  const data = await channel.request("_monkeyai/workspace/resolve", { sessionId, paths: [input] })
  const row = obj(data) && data.sessionId === sessionId && Array.isArray(data.items) ? data.items.find(r => obj(r) && r.input === input) : undefined
  if (!obj(row) || row.status !== "resolved" || row.kind !== "file" || typeof row.path !== "string" || !row.path) throw new Error("文件不存在，或不在当前会话可访问的范围内。")
  if (obj(ref)) {
    const actual = row.fileRef
    if (!obj(actual) || ["serverId", "userId", "machineId", "sessionId", "path"].some(k => typeof ref[k] !== "string" || !ref[k] || ref[k] !== actual[k]))
      throw new Error("文件引用与当前设备不匹配。")
  }
  if (row.fileRef != null && (!obj(row.fileRef) || row.fileRef.sessionId !== sessionId || row.fileRef.path !== row.path))
    throw new Error("设备返回的文件引用与当前会话不匹配。")
  if (/^[a-z]:|[\\\p{Cc}]/iu.test(row.path) || row.path.split("/").some(segment => !segment || segment === "." || segment === ".."))
    throw new Error("设备未返回有效的工作区相对路径。")
  return row.path
}
