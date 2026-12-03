import type { DeviceChannel } from "./device-connection"

export type SidebarAction =
  | {
      kind: "renameSession" | "renameProject" | "relocate"
      id: string
      value: string
    }
  | { kind: "removeProject"; id: string }
  | {
      kind: "flag"
      ids: string[]
      field: "pinned" | "archived"
      value: boolean
    }
  | { kind: "delete"; ids: string[]; operationId: string }

const object = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v)
export type SidebarActionResult = {
  succeeded: string[]
  failures: { id: string; reason: string }[]
}
export async function applySidebarAction(
  ch: DeviceChannel,
  op: SidebarAction
): Promise<SidebarActionResult> {
  if (!ch.canWrite) throw new Error("当前设备连接为只读。")
  const result: SidebarActionResult = {
    succeeded: [],
    failures: [],
  }
  switch (op.kind) {
    case "renameSession":
      await ch.request("_monkeyai/session/rename", {
        sessionId: op.id,
        title: op.value,
      })
      break
    case "renameProject":
      await ch.request("_monkeyai/projects/update", {
        id: op.id,
        name: op.value,
      })
      break
    case "relocate":
      await ch.request("_monkeyai/projects/update", {
        id: op.id,
        cwd: op.value,
      })
      break
    case "removeProject":
      await ch.request("_monkeyai/projects/remove", { id: op.id })
      break
    case "flag": {
      const replies = await Promise.allSettled(
        op.ids.map(async (id) =>
          ch.request("_monkeyai/session/flags", {
            sessionId: id,
            [op.field]: op.value,
          })
        )
      )
      replies.forEach((reply, i) => {
        if (reply.status === "fulfilled") result.succeeded.push(op.ids[i])
        else
          result.failures.push({
            id: op.ids[i],
            reason:
              reply.reason instanceof Error
                ? reply.reason.message
                : "设备操作失败。",
          })
      })
      break
    }
    case "delete": {
      const _meta = { operationId: op.operationId }
      if (op.ids.length === 1) {
        const response = await ch.request("session/delete", {
          sessionId: op.ids[0],
          _meta,
        })
        if (
          !object(response) ||
          response.sessionId !== op.ids[0] ||
          response.deleted !== true
        )
          throw new Error("设备未确认删除，请刷新列表核对。")
        result.succeeded.push(op.ids[0])
        break
      }
      const response = await ch.request("_monkeyai/sessions/delete", {
        sessionIds: op.ids,
        _meta,
      })
      if (
        !object(response) ||
        !Array.isArray(response.deleted) ||
        !Array.isArray(response.failed)
      )
        throw new Error("设备未确认批量删除结果。")
      const pending = new Set(op.ids)
      for (const id of response.deleted) {
        if (typeof id !== "string" || !pending.delete(id))
          throw new Error("删除结果与所选会话不符。")
        result.succeeded.push(id)
      }
      for (const f of response.failed) {
        if (
          !object(f) ||
          typeof f.sessionId !== "string" ||
          typeof f.reason !== "string" ||
          !pending.delete(f.sessionId)
        )
          throw new Error("删除结果与所选会话不符。")
        result.failures.push({ id: f.sessionId, reason: f.reason })
      }
      if (pending.size) throw new Error("设备未返回完整的删除结果。")
    }
  }
  if ("id" in op) result.succeeded.push(op.id)
  return result
}

export type FolderPage = {
  path: string
  parent: string | null
  roots: { name: string; path: string; home: boolean }[]
  entries: { name: string; path: string }[]
  nextOffset: number | null
  revision: string
}
export async function readSidebarFolder(
  ch: DeviceChannel,
  user: string,
  machine: string,
  path: string,
  offset = 0,
  revision?: string
): Promise<FolderPage> {
  if (!ch.canBrowseFolders) throw new Error("当前连接不支持浏览设备目录。")
  const v = await ch.request("_monkeyai/directories/list", {
    ...(path ? { path } : {}),
    ...(offset ? { offset, revision } : {}),
  })
  if (
    !object(v) ||
    !object(v.target) ||
    v.target.userId !== user ||
    v.target.machineId !== machine
  )
    throw new Error("目录与当前设备不符。")
  if (
    typeof v.path !== "string" ||
    !v.path ||
    (v.parent !== null && typeof v.parent !== "string") ||
    typeof v.revision !== "string" ||
    !v.revision ||
    (offset && (revision !== v.revision || path !== v.path)) ||
    (v.roots !== undefined && !Array.isArray(v.roots)) ||
    !Array.isArray(v.entries) ||
    (v.nextOffset !== null &&
      (typeof v.nextOffset !== "number" ||
        !Number.isSafeInteger(v.nextOffset) ||
        v.nextOffset <= offset))
  )
    throw new Error("设备目录已变化或返回数据无效，请重新打开。")
  return {
    path: v.path,
    parent: v.parent,
    roots: (v.roots ?? []).map((root: unknown) => {
      if (
        !object(root) ||
        typeof root.name !== "string" ||
        !root.name ||
        typeof root.path !== "string" ||
        !root.path
      )
        throw new Error("设备根目录无效。")
      return { name: root.name, path: root.path, home: root.home === true }
    }),
    revision: v.revision,
    nextOffset: v.nextOffset,
    entries: v.entries.map((e) => {
      if (
        !object(e) ||
        typeof e.name !== "string" ||
        typeof e.path !== "string" ||
        !e.path
      )
        throw new Error("设备目录条目无效。")
      return { name: e.name, path: e.path }
    }),
  }
}

export async function createDeviceFolder(
  ch: DeviceChannel,
  user: string,
  machine: string,
  path: string,
  name: string
) {
  if (!ch.canCreateFolders)
    throw new Error("当前设备连接不支持新建文件夹或未获写入授权。")
  if (
    !path ||
    !name.trim() ||
    name === "." ||
    name === ".." ||
    /[\\/\0\r\n]/.test(name)
  )
    throw new Error("请输入单个文件夹名称，不要包含路径。")
  const v = await ch.request("_monkeyai/directories/create", { path, name })
  if (
    !object(v) ||
    !object(v.target) ||
    v.target.userId !== user ||
    v.target.machineId !== machine ||
    typeof v.path !== "string" ||
    !/^(?:\/|[a-z]:[\\/]|\\\\[^\\/]+\\[^\\/]+)/i.test(v.path)
  )
    throw new Error("设备未确认新文件夹，请刷新目录核对。")
  return v.path
}
