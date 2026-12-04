import { createElement, useCallback, useEffect, useRef, useState } from "react"
import { useTranslation } from "react-i18next"

import { useGroupPath } from "@/components/statistics-group"
import { useAppToast } from "@/components/animated-toast-provider"
import { LocalizedMessage } from "@/components/localized-message"
import { api } from "@/lib/api"
import { translateMessage, uiError, type UiMessage } from "@/lib/ui-message"
import { requestErrorToast } from "@/lib/request-error-toast"

export function useStatistics<T>(
  basePath: string,
  interval = 0,
  {
    retryAction = true,
    enabled = true,
  }: { retryAction?: boolean; enabled?: boolean } = {}
) {
  const { t } = useTranslation()
  const path = useGroupPath(basePath)
  const { showToast } = useAppToast()
  const [revision, setRevision] = useState(0)
  const [result, setResult] = useState<{
    path: string
    revision: number
    data?: T
    error?: UiMessage
  }>()
  const lastErrorRef = useRef("")
  const reload = useCallback(() => {
    lastErrorRef.current = ""
    setRevision((value) => value + 1)
  }, [])

  useEffect(() => {
    if (!enabled) return
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    async function load() {
      try {
        const data = await api<T>(path, { signal: controller.signal })
        if (!controller.signal.aborted) {
          lastErrorRef.current = ""
          setResult({ path, revision, data })
        }
      } catch (error) {
        if (!controller.signal.aborted) {
          const message = uiError(error, "webUi.requestFailed")
          const signature = JSON.stringify(message)
          setResult({ path, revision, error: message })
          if (lastErrorRef.current !== signature) {
            lastErrorRef.current = signature
            showToast(
              requestErrorToast(error, retryAction ? {
                label: createElement(LocalizedMessage, { message: { key: "statistics.retry" } }),
                onClick: reload,
              } : undefined)
            )
          }
        }
      } finally {
        if (interval > 0 && !controller.signal.aborted) {
          timer = setTimeout(tick, interval)
        }
      }
    }
    function tick() {
      if (document.visibilityState === "hidden")
        timer = setTimeout(tick, interval)
      else void load()
    }
    void load()
    return () => {
      controller.abort()
      clearTimeout(timer)
    }
  }, [path, revision, interval, reload, showToast, retryAction, enabled])

  const current =
    result?.path === path && result.revision === revision ? result : undefined
  return {
    data: current?.data,
    lastData: result?.data,
    error: current?.error === undefined ? undefined : translateMessage(t, current.error),
    loading: !current,
    reload,
  }
}
