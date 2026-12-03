import { useEffect, useState } from "react"
import { Link } from "react-router-dom"
import { useTranslation } from "react-i18next"
import { api, ApiError } from "@/lib/api"
import { CONSOLE_ROUTES } from "@/lib/routes"
import { Button } from "@/components/ui/button"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"

export const distributionBase = "/api/admin/v1/client-distribution"
export type ClientPreview = {
  publisher_id: string
  version: string
  targets: string[]
  package_sha256: string
  revision: number
  destination: "instance" | "oss"
  oem_profile?: { product_name: string }
}
type State = {
  mode: "online" | "offline"
  revision: number
  previous: string
  version: string
  storage_kind: "instance" | "oss"
}

export function ClientDistributionSettings() {
  const { t } = useTranslation()
  const l = (key: string) => t("distributionUi." + key)
  const [expanded, setExpanded] = useState(false)
  return (
    <details
      className="rounded-md border p-3 text-sm"
      onToggle={(e) => setExpanded(e.currentTarget.open)}
    >
      <summary className="cursor-pointer font-medium">{l("title")}</summary>
      {expanded && <SettingsForm />}
    </details>
  )
}

function SettingsForm() {
  const { t } = useTranslation()
  const l = (key: string) => t("distributionUi." + key)
  const [state, setState] = useState<State | null>(null)
  const [mode, setMode] = useState<State["mode"]>("online")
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
  }, [reload])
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
      refresh((n) => n + 1)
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
    <div className="mt-3 grid gap-3">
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
                {(["online", "offline"] as const).map((v) => (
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
            {l("publishTo")} <span className="font-medium">{l(state.storage_kind)}</span> ·{" "}
            <Link to={CONSOLE_ROUTES.otherSettings + "#object-storage"}>
              {l("manageStorage")}
            </Link>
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
    </div>
  )
}
