import { useEffect, useState } from "react"
import { useTranslation } from "react-i18next"
import { api, ApiError } from "@/lib/api"
import { distributionBase } from "@/lib/client-distribution"
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  CardDescription,
} from "@/components/ui/card"
import { Button } from "@/components/ui/button"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"

type State = {
  mode: "online" | "offline"
  revision: number
  previous: string
  version: string
  storage_kind: "instance" | "oss"
}

export function ClientDistributionSettings({
  refreshKey,
  onChanged,
}: {
  refreshKey: number
  onChanged: () => void
}) {
  const { t } = useTranslation()
  const l = (key: string) => t("distributionUi." + key)
  const [state, setState] = useState<State | null>(null)
  const [mode, setMode] = useState<State["mode"]>("offline")
  const [reload, refresh] = useState(0)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const [message, setMessage] = useState("")
  useEffect(() => {
    const c = new AbortController()
    void api<State>(distributionBase + "/", { signal: c.signal })
      .then((s) => {
        if (!c.signal.aborted) {
          setState(s)
          setMode(s.mode)
        }
      })
      .catch((e) => {
        if (!c.signal.aborted) setError(e.message)
      })
    return () => c.abort()
  }, [reload, refreshKey])
  async function change(action: "mode" | "rollback") {
    if (!state || busy) return
    setBusy(true)
    setError("")
    setMessage("")
    try {
      await api(distributionBase + "/" + action, {
        method: action === "mode" ? "PATCH" : "POST",
        body: JSON.stringify(
          action === "mode"
            ? { mode, revision: state.revision }
            : { revision: state.revision }
        ),
      })
      setMessage(l(action === "mode" ? "saved" : "rolledBack"))
      setState(null)
      onChanged()
    } catch (e) {
      setError((e as Error).message)
      if (e instanceof ApiError && e.status === 412) {
        setState(null)
        refresh((n) => n + 1)
      }
    } finally {
      setBusy(false)
    }
  }
  return (
    <Card id="client-distribution" className="order-3">
      <CardHeader>
        <CardTitle>{l("title")}</CardTitle>
        <CardDescription>{l("sourceHint")}</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-3 text-sm">
        {state && (
          <>
            <p>
              {l("current")}：{state.version || l("none")}
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <label htmlFor="dist-mode">{l("mode")}</label>
              <Select
                value={mode}
                disabled={busy}
                onValueChange={(v) => {
                  if (v === "online" || v === "offline") setMode(v)
                }}
              >
                <SelectTrigger id="dist-mode">
                  <SelectValue>{l(mode)}</SelectValue>
                </SelectTrigger>
                <SelectContent>
                  {(["offline", "online"] as const).map((v) => (
                    <SelectItem key={v} value={v}>
                      {l(v)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {mode !== state.mode && (
                <Button disabled={busy} onClick={() => void change("mode")}>
                  {l("save")}
                </Button>
              )}
            </div>
            <p>
              {l("publishTo")}{" "}
              <span className="font-medium">{l(state.storage_kind)}</span>
            </p>
            {state.previous && (
              <Button
                variant="outline"
                disabled={busy || mode !== state.mode}
                onClick={() => void change("rollback")}
              >
                {l("rollback")}
              </Button>
            )}
          </>
        )}
        {!state && !error && <p role="status">{l("loading")}</p>}
        {message && <p role="status">{message}</p>}
        {error && (
          <p role="alert" className="text-destructive">
            {error}
          </p>
        )}
      </CardContent>
    </Card>
  )
}
