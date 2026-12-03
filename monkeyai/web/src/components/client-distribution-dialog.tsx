import { useEffect, useRef, useState } from "react"
import { Link } from "react-router-dom"
import { useTranslation } from "react-i18next"
import { api, ApiError } from "@/lib/api"
import { CONSOLE_ROUTES } from "@/lib/routes"
import {
  uploadBase,
  uploadArchives,
  matchArchives,
  type ResourceUpload,
} from "@/lib/resource-upload"
import { Button } from "@/components/ui/button"
import { Badge } from "@/components/ui/badge"
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogTrigger,
  DialogFooter,
  DialogClose,
} from "@/components/ui/dialog"
import {
  Field,
  FieldLabel,
  FieldDescription,
  FieldGroup,
} from "@/components/ui/field"
import {
  Select,
  SelectTrigger,
  SelectValue,
  SelectContent,
  SelectItem,
} from "@/components/ui/select"
import { FileInput } from "@/components/ui/file-input"
import { Progress } from "@/components/ui/progress"
import { Separator } from "@/components/ui/separator"
import { Alert, AlertDescription } from "@/components/ui/alert"

const base = "/api/admin/v1/client-distribution"
type State = {
  mode: "online" | "offline"
  revision: number
  previous: string
  version: string
  storage_kind: "instance" | "oss"
}
type Preview = {
  publisher_id: string
  version: string
  targets: string[]
  package_sha256: string
  revision: number
  destination: "instance" | "oss"
  oem_profile?: { product_name: string }
}
function load(signal: AbortSignal) {
  return Promise.all([
    api<State>(base, { signal }),
    api<{ items: ResourceUpload[] }>(uploadBase, { signal }),
  ])
}
export function ClientDistributionDialog() {
  const { t } = useTranslation()
  return (
    <Dialog>
      <DialogTrigger render={<Button variant="outline" />}>
        {t("distributionUi.title")}
      </DialogTrigger>
      <DialogContent
        className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-xl"
        closeLabel={t("common.close")}
      >
        <DialogHeader>
          <DialogTitle>{t("distributionUi.title")}</DialogTitle>
          <DialogDescription>{t("distributionUi.subtitle")}</DialogDescription>
        </DialogHeader>
        <DistributionForm />
      </DialogContent>
    </Dialog>
  )
}
function DistributionForm() {
  const { t } = useTranslation()
  const l = (k: string) => t("distributionUi." + k)
  const [state, setState] = useState<State | null>(null),
    [mode, setMode] = useState<State["mode"]>("online"),
    [file, setFile] = useState<File | null>(null),
    [uploads, setUploads] = useState<ResourceUpload[]>([]),
    [selected, select] = useState(""),
    [preview, setPreview] = useState<Preview | null>(null),
    [busy, setBusy] = useState(false),
    [progress, setProgress] = useState<number | null>(null),
    [message, setMessage] = useState(""),
    [error, setError] = useState("")
  const request = useRef<AbortController | null>(null)
  function apply([s, u]: Awaited<ReturnType<typeof load>>) {
    setState(s)
    setMode(s.mode)
    setUploads(u.items.filter((x) => x.purpose === "client"))
  }
  useEffect(() => {
    const c = new AbortController()
    void load(c.signal)
      .then((v) => {
        if (!c.signal.aborted) apply(v)
      })
      .catch((e) => {
        if (!c.signal.aborted) setError(e.message)
      })
    return () => {
      c.abort()
      request.current?.abort()
    }
  }, [])
  async function reload(signal: AbortSignal) {
    const v = await load(signal)
    if (!signal.aborted) apply(v)
  }
  async function run(fn: (signal: AbortSignal) => Promise<string>) {
    if (request.current) return
    const c = new AbortController()
    request.current = c
    setBusy(true)
    setMessage("")
    setError("")
    try {
      const m = await fn(c.signal)
      if (!c.signal.aborted) setMessage(m)
    } catch (e) {
      if (!c.signal.aborted) {
        if (e instanceof ApiError && e.status === 412) {
          setPreview(null)
          await reload(c.signal).catch(() => {})
        }
        setError((e as Error).message)
      }
    } finally {
      request.current = null
      setBusy(false)
      setProgress(null)
    }
  }
  if (!state)
    return (
      <p role="status" className="text-sm text-muted-foreground">
        {error || l("loading")}
      </p>
    )
  const dirty = state.mode !== mode
  const session = uploads.find((x) => x.id === selected)
  const upload = () =>
    run(async (signal) => {
      if (!file) throw Error(l("choose"))
      let u = session
      if (!u) {
        u = await api<ResourceUpload>(uploadBase, {
          method: "POST",
          signal,
          body: JSON.stringify({
            purpose: "client",
            files: [{ name: file.name, size: file.size }],
          }),
        })
        const created = u
        setUploads((x) => [created, ...x])
        select(created.id)
      } else {
        u = await api<ResourceUpload>(uploadBase + "/" + u.id, { signal })
      }
      if (!matchArchives([file], u.files)) throw Error(l("sameFile"))
      setProgress(0)
      await uploadArchives(u, [file], signal, (p) =>
        setProgress(
          Math.floor(
            (100 * (p.chunks.reduce((n, x) => n + x.size, 0) + p.loaded)) /
              file.size
          )
        )
      )
      setPreview(
        await api<Preview>(base + "/preview", {
          method: "POST",
          signal,
          body: JSON.stringify({ upload_id: u.id }),
        })
      )
      return l("previewReady")
    })
  const publish = () =>
    run(async (signal) => {
      if (!preview) return ""
      await api(base + "/publish", {
        method: "POST",
        signal,
        body: JSON.stringify({
          upload_id: selected,
          package_sha256: preview.package_sha256,
          revision: preview.revision,
        }),
      })
      select("")
      setFile(null)
      setPreview(null)
      await reload(signal)
      return l("published")
    })
  return (
    <>
      <FieldGroup className="gap-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-sm font-medium">{l("current")}</span>
          <Badge variant="secondary">{state.version || l("none")}</Badge>
        </div>
        <Field>
          <FieldLabel htmlFor="dist-mode">{l("mode")}</FieldLabel>
          <div className="flex items-center gap-2">
            <Select
              value={mode}
              disabled={busy}
              onValueChange={(v) => {
                if (v === "online" || v === "offline") {
                  setMode(v)
                  setPreview(null)
                }
              }}
            >
              <SelectTrigger id="dist-mode" className="min-w-0 flex-1">
                <SelectValue>{l(mode)}</SelectValue>
              </SelectTrigger>
              <SelectContent>
                {(["online", "offline"] as const).map((v) => (
                  <SelectItem value={v} key={v}>
                    {l(v)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {dirty && (
              <Button
                disabled={busy}
                onClick={() =>
                  run(async (signal) => {
                    await api(base + "/mode", {
                      method: "PATCH",
                      signal,
                      body: JSON.stringify({ mode, revision: state.revision }),
                    })
                    await reload(signal)
                    return l("saved")
                  })
                }
              >
                {l("save")}
              </Button>
            )}
          </div>
        </Field>
        <FieldDescription>
          {l("publishTo")}{" "}
          <span className="font-medium text-foreground">
            {l(state.storage_kind)}
          </span>{" "}
          ·{" "}
          <Link to={CONSOLE_ROUTES.otherSettings + "#object-storage"}>
            {l("manageStorage")}
          </Link>
        </FieldDescription>
        <Separator />
        {uploads.length > 0 && (
          <Field>
            <FieldLabel htmlFor="dist-session">{l("session")}</FieldLabel>
            <Select
              value={selected || "new"}
              disabled={busy}
              onValueChange={(v) => {
                select(v === "new" ? "" : (v ?? ""))
                setFile(null)
                setPreview(null)
                setMessage("")
                setError("")
              }}
            >
              <SelectTrigger id="dist-session" className="w-full">
                <SelectValue>
                  {session
                    ? session.files[0].name + " · " + session.id.slice(0, 8)
                    : l("newUpload")}
                </SelectValue>
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="new">{l("newUpload")}</SelectItem>
                {uploads.map((u) => (
                  <SelectItem key={u.id} value={u.id}>
                    {u.files[0].name} · {u.id.slice(0, 8)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
        )}
        <Field>
          <FieldLabel>{l("package")}</FieldLabel>
          <fieldset disabled={busy} className="min-w-0">
            <FileInput
              accept=".zip"
              chooseLabel={l("choose")}
              file={file}
              onChange={(v) => {
                setFile(v)
                setPreview(null)
                setMessage("")
                setError("")
              }}
            />
          </fieldset>
          <FieldDescription>
            {session ? l("sameFile") : l("zipHint")}
          </FieldDescription>
        </Field>
        {progress !== null && (
          <Progress aria-label={l("upload")} value={progress}>
            <span className="text-xs text-muted-foreground">{progress}%</span>
          </Progress>
        )}
        {preview && (
          <div className="grid gap-2 rounded-lg border bg-muted/30 p-3 text-sm">
            <strong>
              {preview.version} ·{" "}
              {preview.oem_profile?.product_name || l("generic")}
            </strong>
            <span className="break-all text-muted-foreground">
              {preview.publisher_id} → {l(preview.destination)}
            </span>
            <div className="flex flex-wrap gap-1">
              {preview.targets.map((v) => (
                <Badge key={v} variant="outline">
                  {v}
                </Badge>
              ))}
            </div>
          </div>
        )}
        {error && (
          <Alert variant="destructive">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}
        {message && (
          <p role="status" className="text-sm text-muted-foreground">
            {message}
          </p>
        )}
      </FieldGroup>
      <DialogFooter className="flex-wrap">
        <div className="me-auto flex flex-wrap gap-1">
          {selected && (
            <Button
              variant="ghost"
              disabled={busy || dirty}
              onClick={() =>
                run(async (signal) => {
                  await api(uploadBase + "/" + selected, {
                    method: "DELETE",
                    signal,
                  })
                  select("")
                  setFile(null)
                  setPreview(null)
                  await reload(signal)
                  return l("discarded")
                })
              }
            >
              {l("discard")}
            </Button>
          )}
          {state.previous && (
            <Button
              variant="ghost"
              disabled={busy || dirty}
              onClick={() =>
                run(async (signal) => {
                  await api(base + "/rollback", {
                    method: "POST",
                    signal,
                    body: JSON.stringify({ revision: state.revision }),
                  })
                  setPreview(null)
                  await reload(signal)
                  return l("rolledBack")
                })
              }
            >
              {l("rollback")}
            </Button>
          )}
        </div>
        <DialogClose render={<Button variant="outline" />}>
          {t("common.close")}
        </DialogClose>
        <Button
          disabled={busy || dirty || !file}
          loading={busy}
          onClick={preview ? publish : upload}
        >
          {l(preview ? "publish" : "upload")}
        </Button>
      </DialogFooter>
    </>
  )
}
