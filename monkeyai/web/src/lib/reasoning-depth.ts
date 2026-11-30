export const reasoningLevels = [
  "none",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
] as const
export type Level = (typeof reasoningLevels)[number]
export type ReasoningDepth = {
  supported: readonly Level[]
  defaultLevel: Level
}

export const initialReasoningDepth: ReasoningDepth = {
  supported: reasoningLevels,
  defaultLevel: "medium",
}

export type ApiReasoning = {
  supported_efforts: Exclude<Level, "none">[]
  default_effort: Level
}

export function fromApiReasoning(config?: ApiReasoning): ReasoningDepth {
  return config
    ? {
        supported: ["none", ...config.supported_efforts],
        defaultLevel: config.default_effort,
      }
    : initialReasoningDepth
}

export function toApiReasoning(depth: ReasoningDepth): ApiReasoning {
  return {
    supported_efforts: depth.supported.filter((level) => level !== "none"),
    default_effort: depth.defaultLevel,
  }
}
