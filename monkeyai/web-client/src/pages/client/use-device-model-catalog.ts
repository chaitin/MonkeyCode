import { useEffect, useState } from "react"
import type { DeviceChannel } from "@/lib/device-connection"
import type { ChatModel } from "@/lib/device-models"

export function useDeviceModelCatalog(channel?: DeviceChannel) {
  const [attempt, retry] = useState(0)
  const [result, setResult] = useState<{
    channel: DeviceChannel
    attempt: number
    models: ChatModel[]
    error?: string
  }>()
  useEffect(() => {
    if (!channel) return
    let live = true
    channel.models().then(
      (models) => {
        if (live) setResult({ channel, attempt, models })
      },
      (error) => {
        if (live)
          setResult({
            channel,
            attempt,
            models: [],
            error:
              error instanceof Error ? error.message : "无法读取模型目录。",
          })
      }
    )
    return () => {
      live = false
    }
  }, [channel, attempt])
  const current =
    result?.channel === channel && result?.attempt === attempt
      ? result
      : undefined
  return {
    models: current?.models ?? [],
    error: current?.error,
    loading: !!channel && !current,
    reload: () => retry((n) => n + 1),
  }
}
