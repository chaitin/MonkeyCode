import { useCallback, useEffect, useState } from "react"
import { useTranslation } from "react-i18next"
import { api, ApiError } from "@/lib/api"
import { useAppToast } from "@/components/animated-toast-provider"
import { Button } from "@/components/ui/button"
import { Badge } from "@/components/ui/badge"
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from "@/components/ui/dialog"
import {
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"

const endpoint = "/api/admin/v1/settings/object-storage"
const fields = [
  "endpoint",
  "region",
  "bucket",
  "prefix",
  "access_key",
  "download_root",
] as const
const names = {
  endpoint: "endpoint",
  region: "region",
  bucket: "bucket",
  prefix: "prefix",
  access_key: "accessKey",
  download_root: "downloadRoot",
} as const
type Destination = { kind: "oss" | "instance" } & Partial<
  Record<(typeof fields)[number], string>
>
type Settings = {
  destination: Destination
  revision: number
  has_secret: boolean
}
export function ObjectStorageSettings({
  refreshKey,
  onChanged,
}: {
  refreshKey: number
  onChanged: () => void
}) {
  const { t } = useTranslation()
  const { showToast } = useAppToast()
  const [saved, setSaved] = useState<Settings | null>(null),
    [editing, setEditing] = useState<Settings | null>(null),
    [draft, setDraft] = useState<Destination>({ kind: "instance" }),
    [secret, setSecret] = useState(""),
    [busy, setBusy] = useState<"save" | "test" | null>(null),
    [error, setError] = useState("")
  const label = (key: string) => t("distributionUi." + key)
  const refresh = useCallback(
    (signal?: AbortSignal) => {
      return api<Settings>(endpoint, { signal }).then((v) => {
        if (!v.destination || !["oss", "instance"].includes(v.destination.kind))
          throw new Error(t("distributionUi.loadFailed"))
        if (!signal?.aborted) setSaved(v)
        return v
      })
    },
    [t]
  )
  useEffect(() => {
    const c = new AbortController()
    if (window.location.hash === "#object-storage")
      document
        .getElementById("object-storage")
        ?.scrollIntoView({ block: "start" })
    void refresh(c.signal).catch((e) => {
      if (!c.signal.aborted) setError(e.message)
    })
    return () => c.abort()
  }, [refresh, refreshKey])
  function close() {
    setEditing(null)
    setSecret("")
  }
  const dirty =
    !!editing &&
    (JSON.stringify(editing.destination) !== JSON.stringify(draft) || !!secret)
  async function test() {
    setBusy("test")
    try {
      await api(endpoint + "/test", { method: "POST" })
      showToast({ status: "success", title: label("tested") })
    } catch (e) {
      showToast({ status: "error", title: (e as Error).message })
    } finally {
      setBusy(null)
    }
  }
  async function save() {
    if (!editing) return
    setBusy("save")
    setError("")
    try {
      await api(endpoint, {
        method: "PUT",
        body: JSON.stringify({
          revision: editing.revision,
          destination: draft,
          secret: draft.kind === "oss" ? secret : undefined,
        }),
      })
      close()
      setSaved(null)
      onChanged()
      showToast({ status: "success", title: label("saved") })
    } catch (e) {
      if (e instanceof ApiError && e.status === 412) {
        close()
        await refresh().catch(() => setSaved(null))
      }
      setError((e as Error).message)
    } finally {
      setBusy(null)
    }
  }
  return (
    <Card id="object-storage" className="order-3 scroll-mt-16">
      <CardHeader>
        <CardTitle>{label("storage")}</CardTitle>
        <CardDescription>{label("storageHint")}</CardDescription>
        <CardAction>
          <Button
            size="sm"
            variant="outline"
            disabled={!saved || !!busy}
            onClick={() => {
              if (saved) {
                setDraft(saved.destination)
                setSecret("")
                setError("")
                setEditing(saved)
              }
            }}
          >
            {label("configure")}
          </Button>
        </CardAction>
      </CardHeader>
      <CardContent className="flex flex-wrap items-center gap-3">
        <Badge variant="secondary">
          {saved ? label(saved.destination.kind) : label("loading")}
        </Badge>
        {saved?.destination.kind === "oss" && (
          <span className="min-w-0 break-all text-sm text-muted-foreground">
            {saved.destination.bucket}
          </span>
        )}
        <Button
          className="ms-auto"
          variant="outline"
          size="sm"
          loading={busy === "test"}
          disabled={!saved || !!busy}
          onClick={test}
        >
          {label("test")}
        </Button>
        {!editing && error && (
          <p role="alert" className="w-full text-sm text-destructive">
            {error}
          </p>
        )}
      </CardContent>
      <Dialog
        open={!!editing}
        onOpenChange={(v) => {
          if (!v && !busy) close()
        }}
      >
        <DialogContent
          closeLabel={t("common.close")}
          className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-2xl"
        >
          <form
            className="grid gap-6"
            onSubmit={(e) => {
              e.preventDefault()
              void save()
            }}
          >
            <DialogHeader>
              <DialogTitle>{label("storage")}</DialogTitle>
              <DialogDescription>{label("storageHint")}</DialogDescription>
            </DialogHeader>
            <FieldGroup className="grid gap-4 sm:grid-cols-2">
              <Field className="sm:col-span-2">
                <FieldLabel htmlFor="oss-kind">{label("provider")}</FieldLabel>
                <Select
                  value={draft.kind}
                  disabled={!!busy}
                  onValueChange={(v) => {
                    if (v === "oss" || v === "instance") {
                      setDraft(
                        editing?.destination.kind === v
                          ? editing.destination
                          : { kind: v }
                      )
                      setSecret("")
                    }
                  }}
                >
                  <SelectTrigger id="oss-kind" className="w-full">
                    <SelectValue>{label(draft.kind)}</SelectValue>
                  </SelectTrigger>
                  <SelectContent>
                    {(["instance", "oss"] as const).map((k) => (
                      <SelectItem key={k} value={k}>
                        {label(k)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </Field>
              {draft.kind === "oss" && (
                <>
                  {fields.map((k) => (
                    <Field
                      key={k}
                      className={
                        k === "endpoint" || k === "download_root"
                          ? "sm:col-span-2"
                          : ""
                      }
                    >
                      <FieldLabel htmlFor={"oss-" + k}>
                        {label(names[k])}
                      </FieldLabel>
                      <Input
                        id={"oss-" + k}
                        type={
                          k === "endpoint" || k === "download_root"
                            ? "url"
                            : "text"
                        }
                        autoComplete="off"
                        required={k !== "prefix"}
                        disabled={!!busy}
                        value={draft[k] ?? ""}
                        onChange={(e) =>
                          setDraft({ ...draft, [k]: e.target.value })
                        }
                      />
                    </Field>
                  ))}
                  <Field className="sm:col-span-2">
                    <FieldLabel htmlFor="oss-secret">
                      {label("secret")}
                    </FieldLabel>
                    <Input
                      id="oss-secret"
                      type="password"
                      autoComplete="new-password"
                      value={secret}
                      disabled={!!busy}
                      required={
                        !editing?.has_secret ||
                        JSON.stringify(draft) !==
                          JSON.stringify(editing.destination)
                      }
                      onChange={(e) => setSecret(e.target.value)}
                    />
                    <FieldDescription>{label("secretHint")}</FieldDescription>
                  </Field>
                </>
              )}
            </FieldGroup>
            {error && (
              <p role="alert" className="text-sm text-destructive">
                {error}
              </p>
            )}
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                disabled={!!busy}
                onClick={close}
              >
                {label("cancel")}
              </Button>
              <Button
                type="submit"
                loading={busy === "save"}
                disabled={!!busy || !dirty}
              >
                {label("save")}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </Card>
  )
}
