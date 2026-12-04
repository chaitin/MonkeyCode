import { useEffect, useId, useRef, useState, type FormEvent } from "react"
import { useTranslation } from "react-i18next"
import { addDays, differenceInCalendarDays, format, parseISO } from "date-fns"
import { LocalizedMessage } from "@/components/localized-message"
import { TableLoading } from "@/components/table-loading"
import { api } from "@/lib/api"
import { uiError } from "@/lib/ui-message"
import { useBranding } from "@/hooks/use-branding"
import {
  Add01Icon,
  BanIcon,
  CalendarAdd01Icon,
  Copy01Icon,
  Delete02Icon,
  MoreHorizontalIcon,
  PlayIcon,
  RefreshIcon,
} from "@hugeicons/core-free-icons"
import { HugeiconsIcon } from "@hugeicons/react"

import { useAppToast } from "@/components/animated-toast-provider"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  Card,
  CardAction,
  CardContent,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { DatePickerField } from "@/components/date-picker-field"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemTitle,
} from "@/components/ui/item"

const endpoint = "/api/admin/v1/admin-tokens"
type Row = {
  id: string
  name: string
  creator_name: string
  expires_at: string
  disabled: boolean
}
type Issued = { token: Row; secret: string }
const shanghaiDay = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "Asia/Shanghai",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
})
// 日历组件使用本地日期对象，日期本身按上海业务时区计算。
function calendarDay(instant: number) {
  return parseISO(shanghaiDay.format(instant))
}
type Panel =
  | { kind: "create"; from: Date }
  | { kind: "issued"; value: string; rotated?: boolean }
  | { kind: "renew"; row: Row; from: Date }
  | { kind: "reset" | "disable" | "enable" | "delete"; row: Row }
function selectedDeadline(deadline: Date | undefined, base: Date) {
  return deadline && deadline > base && deadline <= addDays(base, 365)
    ? format(deadline, "yyyy-MM-dd")
    : null
}

function highlightParts(text: string, values: string[]) {
  const pattern = values
    .filter(Boolean)
    .map((value) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
    .join("|")
  if (!pattern) return text
  return text.split(new RegExp("(" + pattern + ")")).map((part, index) =>
    values.includes(part) ? (
      <span key={index} className="text-yellow-600 dark:text-yellow-400">
        {part}
      </span>
    ) : (
      part
    )
  )
}

export function AdminTokenCard() {
  const { t, i18n } = useTranslation()
  const { showToast } = useAppToast()
  const { branding } = useBranding()
  const label = (key: string, values?: Record<string, string>) =>
    t("pages.security.adminTokens." + key, values)
  const origin = window.location.origin
  const tokenPlaceholder = "<YOUR_API_TOKEN>"
  const task = label("agentPromptTask")
  const agentPrompt = label("agentPrompt", {
    origin,
    token: tokenPlaceholder,
    task,
  })
  const [rows, setRows] = useState<Row[] | null>(null)
  const [loadFailed, setLoadFailed] = useState(false)
  const [refresh, setRefresh] = useState(0)
  const [busy, setBusy] = useState(false)
  const inFlight = useRef(false)
  useEffect(() => {
    const c = new AbortController()
    api<{ items: Row[] }>(endpoint, { signal: c.signal, cache: "no-store" })
      .then(({ items }) => {
        if (!c.signal.aborted) {
          setRows(items)
          setLoadFailed(false)
        }
      })
      .catch((e) => {
        if (c.signal.aborted) return
        setLoadFailed(true)
        showToast({
          status: "error",
          title: (
            <LocalizedMessage message={uiError(e, "webUi.requestFailed")} />
          ),
        })
      })
    return () => c.abort()
  }, [refresh, showToast])
  const [panel, setPanel] = useState<Panel | null>(null)
  const [name, setName] = useState("")
  const [deadline, setDeadline] = useState<Date>()
  const selectedExpiry =
    panel?.kind === "create" || panel?.kind === "renew"
      ? selectedDeadline(deadline, panel.from)
      : null
  const invalidDeadline = deadline !== undefined && selectedExpiry === null
  const valueRef = useRef<HTMLInputElement>(null)
  const opener = useRef<HTMLButtonElement>(null)
  const rowOpener = useRef<HTMLButtonElement | null>(null)
  const formId = useId()

  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 60_000)
    return () => window.clearInterval(timer)
  }, [])
  const relativeDate = new Intl.RelativeTimeFormat(i18n.resolvedLanguage, {
    numeric: "always",
  })
  function expiryText(expires: number) {
    const days = differenceInCalendarDays(
      calendarDay(expires),
      calendarDay(now)
    )
    const relative = relativeDate
      .format(days, "day")
      .replace(/([0-9])(?=天)/u, "$1 ")
    const expiryLabel =
      expires <= now
        ? label("expired")
        : days === 0
          ? label("expiresToday")
          : t("pages.security.adminTokens.expiresRelative", { relative })
    return (
      <time
        dateTime={new Date(expires).toISOString()}
        title={date.format(expires)}
        className={days < 30 ? "text-destructive" : undefined}
      >
        {expiryLabel}
      </time>
    )
  }
  const date = new Intl.DateTimeFormat(i18n.resolvedLanguage, {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: "Asia/Shanghai",
  })

  async function change(run: () => Promise<void>) {
    if (inFlight.current) return
    inFlight.current = true
    setBusy(true)
    try {
      await run()
    } catch (e) {
      showToast({
        status: "error",
        title: <LocalizedMessage message={uiError(e, "webUi.requestFailed")} />,
      })
    } finally {
      inFlight.current = false
      setBusy(false)
    }
  }
  function replaceRow(row: Row) {
    setRows((old) => old?.map((x) => (x.id === row.id ? row : x)) ?? null)
  }
  function submitDeadline(e: FormEvent) {
    e.preventDefault()
    if (
      (panel?.kind !== "create" && panel?.kind !== "renew") ||
      !selectedExpiry
    )
      return
    void change(async () => {
      const expires_on = selectedExpiry
      if (panel.kind === "create") {
        const { token, secret } = await api<Issued>(endpoint, {
          method: "POST",
          body: JSON.stringify({ name: name.trim(), expires_on }),
        })
        setRows((old) => [token, ...(old ?? [])])
        setPanel({ kind: "issued", value: secret })
      } else {
        replaceRow(
          await api<Row>(endpoint + "/" + panel.row.id + "/expiry", {
            method: "PATCH",
            body: JSON.stringify({ expires_on }),
          })
        )
        setPanel(null)
      }
    })
  }
  function confirmAction() {
    if (!panel || !("row" in panel) || panel.kind === "renew") return
    const path = endpoint + "/" + panel.row.id
    void change(async () => {
      if (panel.kind === "reset") {
        const { token, secret } = await api<Issued>(path + "/rotate", {
          method: "POST",
          body: "{}",
        })
        replaceRow(token)
        setPanel({ kind: "issued", value: secret, rotated: true })
        return
      } else if (panel.kind === "delete") {
        await api<void>(path, { method: "DELETE" })
        setRows((old) => old?.filter((x) => x.id !== panel.row.id) ?? null)
      } else {
        replaceRow(
          await api<Row>(path + "/status", {
            method: "PATCH",
            body: JSON.stringify({ disabled: panel.kind === "disable" }),
          })
        )
      }
      setPanel(null)
    })
  }

  async function copy(value: string) {
    try {
      await navigator.clipboard.writeText(value)
      showToast({ status: "success", title: label("copied") })
    } catch {
      valueRef.current?.focus()
      valueRef.current?.select()
      showToast({ status: "error", title: label("manual") })
    }
  }

  async function copyPrompt() {
    try {
      await navigator.clipboard.writeText(agentPrompt)
      showToast({ status: "success", title: label("promptCopied") })
    } catch {
      showToast({ status: "error", title: label("promptCopyFailed") })
    }
  }

  return (
    <Card id="admin-api-tokens" className="min-w-0">
      <CardHeader className="items-center max-sm:flex max-sm:flex-col max-sm:items-stretch">
        <CardTitle>API Token</CardTitle>
        <CardAction className="row-span-1 flex flex-wrap gap-2 self-center max-sm:self-start">
          <Dialog>
            <DialogTrigger render={<Button variant="outline" />}>
              {label("guideTitle")}
            </DialogTrigger>
            <DialogContent
              showCloseButton={false}
              aria-describedby={formId + "-guide"}
              className="max-h-[85vh] overflow-y-auto sm:max-w-lg"
            >
              <DialogTitle>{label("guideTitle")}</DialogTitle>
              <p id={formId + "-guide"} className="text-sm leading-relaxed">
                {label("guideDescription", {
                  productName: branding.product_name,
                })}
              </p>
              <pre className="max-h-72 select-text overflow-auto whitespace-pre-wrap break-words rounded-lg border bg-muted/50 p-3 font-mono text-xs leading-relaxed">
                {highlightParts(agentPrompt, [tokenPlaceholder])}
              </pre>
              <DialogFooter>
                <Button variant="outline" onClick={() => void copyPrompt()}>
                  <HugeiconsIcon
                    icon={Copy01Icon}
                    strokeWidth={2}
                    aria-hidden="true"
                  />
                  {label("copyPrompt")}
                </Button>
                <DialogClose render={<Button type="button" />}>
                  {t("common.close")}
                </DialogClose>
              </DialogFooter>
            </DialogContent>
          </Dialog>
          <Button
            ref={opener}
            disabled={!rows || busy}
            onClick={() => {
              rowOpener.current = null
              setName("")
              setDeadline(undefined)
              setPanel({ kind: "create", from: calendarDay(Date.now()) })
            }}
          >
            <HugeiconsIcon icon={Add01Icon} aria-hidden="true" />
            {label("create")}
          </Button>
        </CardAction>
      </CardHeader>
      <CardContent>
        <ItemGroup aria-label="API Token">
          {rows?.map((row) => (
            <Item key={row.id} role="listitem" variant="outline">
              <ItemContent className="min-w-0 basis-48">
                <ItemTitle className="max-w-full">
                  <bdi className="break-all">{row.name}</bdi>
                  {row.disabled && (
                    <Badge variant="secondary">{label("disabled")}</Badge>
                  )}
                </ItemTitle>
                <ItemDescription className="line-clamp-none break-words text-xs">
                  <bdi>
                    {t("pages.security.adminTokens.createdBy", {
                      name: row.creator_name,
                    })}
                  </bdi>
                  {" · "}
                  {expiryText(Date.parse(row.expires_at))}
                </ItemDescription>
              </ItemContent>
              <ItemActions className="ms-auto">
                <DropdownMenu>
                  <DropdownMenuTrigger
                    render={
                      <Button
                        type="button"
                        size="icon-sm"
                        variant="ghost"
                        aria-label={t("common.more") + " · " + row.name}
                        onFocus={(e) => {
                          rowOpener.current = e.currentTarget
                        }}
                      />
                    }
                  >
                    <HugeiconsIcon
                      icon={MoreHorizontalIcon}
                      strokeWidth={2}
                      aria-hidden="true"
                    />
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" className="w-max">
                    <DropdownMenuGroup>
                      <DropdownMenuItem
                        onClick={() => {
                          setDeadline(undefined)
                          setPanel({
                            kind: "renew",
                            row,
                            from: calendarDay(
                              Math.max(Date.parse(row.expires_at), Date.now())
                            ),
                          })
                        }}
                      >
                        <HugeiconsIcon
                          icon={CalendarAdd01Icon}
                          strokeWidth={2}
                          aria-hidden="true"
                        />
                        {label("renew")}
                      </DropdownMenuItem>
                      <DropdownMenuItem
                        onClick={() => setPanel({ kind: "reset", row })}
                      >
                        <HugeiconsIcon
                          icon={RefreshIcon}
                          strokeWidth={2}
                          aria-hidden="true"
                        />
                        {label("reset")}
                      </DropdownMenuItem>
                    </DropdownMenuGroup>
                    <DropdownMenuSeparator />
                    <DropdownMenuGroup>
                      <DropdownMenuItem
                        onClick={() =>
                          setPanel({
                            kind: row.disabled ? "enable" : "disable",
                            row,
                          })
                        }
                      >
                        <HugeiconsIcon
                          icon={row.disabled ? PlayIcon : BanIcon}
                          strokeWidth={2}
                          aria-hidden="true"
                        />
                        {label(row.disabled ? "enable" : "disable")}
                      </DropdownMenuItem>
                      <DropdownMenuItem
                        variant="destructive"
                        onClick={() => setPanel({ kind: "delete", row })}
                      >
                        <HugeiconsIcon
                          icon={Delete02Icon}
                          strokeWidth={2}
                          aria-hidden="true"
                        />
                        {label("delete")}
                      </DropdownMenuItem>
                    </DropdownMenuGroup>
                  </DropdownMenuContent>
                </DropdownMenu>
              </ItemActions>
            </Item>
          ))}
        </ItemGroup>
        {loadFailed ? (
          <Button
            variant="outline"
            onClick={() => {
              setLoadFailed(false)
              setRefresh((x) => x + 1)
            }}
          >
            {t("accountSettings.retry")}
          </Button>
        ) : rows === null ? (
          <TableLoading />
        ) : (
          !rows.length && (
            <p className="py-6 text-center text-sm text-muted-foreground">
              {label("empty")}
            </p>
          )
        )}
      </CardContent>
      <Dialog
        open={panel !== null}
        onOpenChange={(open) => {
          if (!open && !inFlight.current) setPanel(null)
        }}
      >
        {panel && (
          <DialogContent
            finalFocus={() =>
              rowOpener.current?.isConnected
                ? rowOpener.current
                : opener.current
            }
          >
            <DialogHeader>
              <DialogTitle>
                {label(
                  panel.kind === "issued" && panel.rotated
                    ? "rotated"
                    : panel.kind === "create" || panel.kind === "renew"
                      ? panel.kind + "Title"
                      : panel.kind
                )}
              </DialogTitle>
              {panel.kind !== "create" && (
                <DialogDescription>
                  {panel.kind === "renew" ? (
                    <bdi>{panel.row.name}</bdi>
                  ) : "row" in panel ? (
                    t(
                      "pages.security.adminTokens." +
                        {
                          reset: "resetHint",
                          disable: "disableHint",
                          enable: "enableHint",
                          delete: "deleteHint",
                        }[panel.kind],
                      {
                        name: panel.row.name,
                      }
                    )
                  ) : (
                    label("once")
                  )}
                </DialogDescription>
              )}
            </DialogHeader>
            {(panel.kind === "create" || panel.kind === "renew") && (
              <form onSubmit={submitDeadline} className="grid gap-5">
                {panel.kind === "create" && (
                  <div className="grid gap-2">
                    <label className="font-medium" htmlFor={formId}>
                      {label("name")}
                    </label>
                    <Input
                      id={formId}
                      autoFocus
                      maxLength={80}
                      required
                      value={name}
                      placeholder="ops-audit"
                      onChange={(e) => setName(e.target.value)}
                    />
                  </div>
                )}
                <div className="grid gap-2">
                  <label htmlFor={formId + "-deadline"} className="font-medium">
                    {label("expires")}
                  </label>
                  <DatePickerField
                    id={formId + "-deadline"}
                    className="sm:w-full"
                    label={label("expires")}
                    placeholder={label("chooseDeadline")}
                    defaultMonth={addDays(panel.from, 1)}
                    locale={i18n.resolvedLanguage ?? i18n.language}
                    value={deadline}
                    onChange={setDeadline}
                    disabled={{
                      before: addDays(panel.from, 1),
                    }}
                    errorId={invalidDeadline ? formId + "-limit" : undefined}
                  />
                  {invalidDeadline && (
                    <p
                      id={formId + "-limit"}
                      role="alert"
                      className="text-xs text-destructive"
                    >
                      {label("limit")}
                    </p>
                  )}
                </div>
                <DialogFooter>
                  <Button
                    type="button"
                    variant="outline"
                    disabled={busy}
                    onClick={() => setPanel(null)}
                  >
                    {t("pages.security.additionPolicy.cancel")}
                  </Button>
                  <Button
                    type="submit"
                    disabled={
                      busy ||
                      selectedExpiry === null ||
                      (panel.kind === "create" && !name.trim())
                    }
                  >
                    {label(panel.kind)}
                  </Button>
                </DialogFooter>
              </form>
            )}
            {panel.kind === "issued" && (
              <>
                <Input
                  ref={valueRef}
                  readOnly
                  dir="ltr"
                  aria-label="API Token"
                  className="font-mono"
                  value={panel.value}
                  onFocus={(e) => e.target.select()}
                />
                <DialogFooter>
                  <Button
                    variant="outline"
                    onClick={() => void copy(panel.value)}
                  >
                    {label("copy")}
                  </Button>
                  <Button onClick={() => setPanel(null)}>
                    {t("common.close")}
                  </Button>
                </DialogFooter>
              </>
            )}
            {(panel.kind === "reset" ||
              panel.kind === "disable" ||
              panel.kind === "enable" ||
              panel.kind === "delete") && (
              <DialogFooter>
                <Button
                  variant="outline"
                  disabled={busy}
                  onClick={() => setPanel(null)}
                >
                  {t("pages.security.additionPolicy.cancel")}
                </Button>
                <Button
                  variant={panel.kind === "enable" ? "default" : "destructive"}
                  onClick={confirmAction}
                  disabled={busy}
                >
                  {label(panel.kind)}
                </Button>
              </DialogFooter>
            )}
          </DialogContent>
        )}
      </Dialog>
    </Card>
  )
}
