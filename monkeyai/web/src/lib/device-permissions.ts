export interface DevicePermission {
  toolCall: {
    toolCallId: string
    title?: string
    name?: string
    kind?: string
    rawInput?: unknown
  }
  options: {
    optionId: string
    name: string
    kind: "allow_once" | "reject_once" | "allow_always" | "reject_always"
  }[]
}

const record = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v)

export function readPermission(
  p: Record<string, unknown>
): DevicePermission | undefined {
  const call = p.toolCall
  if (
    !record(call) ||
    typeof call.toolCallId !== "string" ||
    !call.toolCallId ||
    !Array.isArray(p.options) ||
    !p.options.length
  )
    return
  const options: DevicePermission["options"] = []
  const ids = new Set<string>()
  for (const option of p.options) {
    if (
      !record(option) ||
      typeof option.optionId !== "string" ||
      !option.optionId ||
      ids.has(option.optionId) ||
      typeof option.name !== "string"
    )
      return
    const kind = option.kind
    if (
      kind !== "allow_once" &&
      kind !== "reject_once" &&
      kind !== "allow_always" &&
      kind !== "reject_always"
    )
      return
    ids.add(option.optionId)
    options.push({ optionId: option.optionId, name: option.name, kind })
  }
  return {
    toolCall: {
      toolCallId: call.toolCallId,
      name: typeof call.name === "string" ? call.name : undefined,
      title: typeof call.title === "string" ? call.title : undefined,
      kind: typeof call.kind === "string" ? call.kind : undefined,
      rawInput: call.rawInput,
    },
    options,
  }
}
