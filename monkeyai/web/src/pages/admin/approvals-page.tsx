import { useEffect, useRef, useState } from "react"
import { api } from "@/lib/api"
import { Search02Icon } from "@hugeicons/core-free-icons"
import { HugeiconsIcon } from "@hugeicons/react"
import { useTranslation } from "react-i18next"
import { Navigate } from "react-router-dom"

import { TableExportButton } from "@/components/table-export-button"
import { TableLoading } from "@/components/table-loading"
import { TableLoadError } from "@/components/table-load-error"
import { translateMessage, uiError, type UiMessage } from "@/lib/ui-message"
import { AccountDialog } from "@/components/billing/account-dialog"
import { TablePagination } from "@/components/table-pagination"
import { UserAvatar } from "@/components/user-avatar"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Card, CardContent } from "@/components/ui/card"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import { useAuth } from "@/hooks/use-auth"
import { TABLE_DATE_TIME_OPTIONS } from "@/lib/date-time"
import { DEFAULT_CONSOLE_PATH } from "@/lib/routes"

const endpoint = "/api/admin/v1/approvals"
const resourceLabels = {
  model: "pages.models.title",
  kb: "pages.knowledgeBases.title",
  connector: "pages.security.mcpNetwork.title",
  skill: "pages.skills.title",
  expert: "pages.experts.title",
  rule: "pages.rules.title",
} as const

const statusVariants = {
  approved: "successOutline",
  rejected: "destructiveOutline",
} as const

type Decision = keyof typeof statusVariants
type Approval = {
  id: string
  requester: string
  requester_id: string
  created_at: string
  resource_id: string
  resource_type: keyof typeof resourceLabels
  action: "create" | "update" | "share" | "permissions"
  summary: Record<string, unknown>
  status: Decision | "pending"
  reason: string
}
const content = (a: Approval) =>
  String(a.summary.display_name ?? a.summary.name ?? a.resource_id)

const initialFilters = { requester: "", status: "all" }

const reviewFields: Record<string, string> = {
  name: "login.name",
  display_name: "pages.models.displayName",
  model_id: "pages.models.modelId",
  protocol: "pages.models.protocol",
  url: "pages.tools.url",
  base_url: "pages.models.baseUrl",
  skip_tls_verify: "pages.tools.skipTLSVerify",
  authorization_mode: "pages.tools.authorizationMode",
  authorization_method: "pages.tools.authorizationMethod",
  package_files: "pages.approvals.detailLabels.files",
  content: "pages.approvals.columns.content",
}
function ReviewDetails({ row }: { row: Approval }) {
  const { t } = useTranslation()
  const summary = row.summary
  const show = (value: unknown) =>
    value == null
      ? "—"
      : typeof value === "object"
        ? JSON.stringify(value, null, 2)
        : String(value)
  const items = Array.isArray(summary.items) ? summary.items : []
  const changes =
    summary.changes && typeof summary.changes === "object"
      ? Object.entries(
          summary.changes as Record<string, { before: unknown; after: unknown }>
        )
      : Object.entries(summary)
          .filter(
            ([key]) =>
              !["items", "revokes_credentials", "credential_changed"].includes(
                key
              )
          )
          .map(([key, after]) => [key, { before: null, after }] as const)
  return (
    <div className="max-h-[45vh] space-y-3 overflow-auto text-sm">
      {summary.revokes_credentials === true && (
        <p className="text-destructive">
          {t("pages.approvals.detailLabels.revokes")}
        </p>
      )}
      {summary.credential_changed === true && (
        <p>{t("pages.approvals.detailLabels.credential")}</p>
      )}
      {items.length > 0 && (
        <ul className="divide-y rounded-md border">
          {items.map((item, i) => (
            <li key={i} className="space-y-1 p-2">
              <div>
                {t(resourceLabels[item.type as keyof typeof resourceLabels])} ·{" "}
                <bdi>{item.id}</bdi>
              </div>
              <div>
                {t("pages.approvals.detailLabels.recipient")} ·{" "}
                {item.subject_type} · <bdi>{item.subject_id}</bdi> ·{" "}
                {t(
                  item.access_level === "read_write"
                    ? "kbPermissions.readWrite"
                    : "kbPermissions.readOnly"
                )}
                {item.withdrawn
                  ? " · " + t("pages.approvals.detailLabels.withdrawn")
                  : ""}
              </div>
            </li>
          ))}
        </ul>
      )}
      {changes.length > 0 && (
        <dl className="space-y-2">
          {changes.map(([key, pair]) => (
            <div key={key} className="rounded-md bg-muted p-3">
              <dt className="font-medium">
                {reviewFields[key] ? t(reviewFields[key]) : key}
              </dt>
              {pair.before != null && (
                <dd className="whitespace-pre-wrap break-all text-muted-foreground">
                  {t("pages.approvals.detailLabels.before")}：
                  {show(pair.before)}
                </dd>
              )}
              <dd className="whitespace-pre-wrap break-all">
                {t("pages.approvals.detailLabels.after")}：{show(pair.after)}
              </dd>
            </div>
          ))}
        </dl>
      )}
    </div>
  )
}

export function ApprovalsPage() {
  const { user } = useAuth()
  return user?.role === "admin" ? (
    <Inbox />
  ) : (
    <Navigate to={DEFAULT_CONSOLE_PATH} replace />
  )
}
function Inbox() {
  const { i18n, t } = useTranslation()
  const [draft, setDraft] = useState(initialFilters)
  const [filters, setFilters] = useState(initialFilters)
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(50)
  const [response, setResponse] = useState<{
    key: string
    items: Approval[]
    total: number
    error?: UiMessage
  }>()
  const [refresh, setRefresh] = useState(0)
  const [busy, setBusy] = useState(false)
  const [decisionError, setDecisionError] = useState("")
  const [reason, setReason] = useState("")
  const [reviewId, setReviewId] = useState<Approval["id"] | null>(null)
  const [profile, setProfile] = useState<string | null>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const searchRef = useRef<HTMLInputElement>(null)

  const params = new URLSearchParams({
    page: String(page),
    page_size: String(pageSize),
    requester: filters.requester.trim(),
  })
  if (filters.status !== "all") params.set("status", filters.status)
  const path = endpoint + "?" + params.toString(),
    key = path + ":" + refresh
  useEffect(() => {
    const c = new AbortController()
    api<{ items: Approval[]; total: number }>(path, { signal: c.signal })
      .then((r) => {
        if (!c.signal.aborted) setResponse({ ...r, key })
      })
      .catch((e) => {
        if (!c.signal.aborted)
          setResponse({
            items: [],
            total: 0,
            key,
            error: uiError(e, "webUi.requestFailed"),
          })
      })
    return () => c.abort()
  }, [path, key])
  const loading = response?.key !== key
  const rows = loading ? [] : response.items
  const action = (a: Approval) =>
    t("audit.actions." + (a.action === "permissions" ? "grants" : a.action)) +
    " · " +
    t(resourceLabels[a.resource_type])

  const formatter = new Intl.DateTimeFormat(
    i18n.resolvedLanguage ?? i18n.language,
    {
      ...TABLE_DATE_TIME_OPTIONS,
      timeZone: "Asia/Shanghai",
    }
  )

  const reviewing = rows.find((r) => r.id === reviewId)
  async function decide(status: Decision) {
    if (!reviewing || busy) return
    setBusy(true)
    setDecisionError("")
    try {
      await api(endpoint + "/" + reviewing.id + "/decision", {
        method: "POST",
        body: JSON.stringify({ status, reason: reason.trim() }),
      })
      setReviewId(null)
      setRefresh((n) => n + 1)
    } catch (e) {
      setDecisionError(String(e))
    } finally {
      setBusy(false)
    }
  }
  const statusOptions = [
    { value: "all", label: t("pages.feedback.allStates") },
    ...(["pending", "approved", "rejected"] as const).map((value) => ({
      value,
      label: t(`pages.approvals.states.${value}`),
    })),
  ]

  return (
    <section className="flex min-h-0 flex-1 flex-col p-4 pt-px md:h-[calc(100vh-5rem)] md:flex-none md:overflow-hidden">
      <Card className="min-h-0 flex-1">
        <CardContent className="min-h-0 flex-1 gap-4 px-0">
          <form
            className="flex flex-wrap items-center gap-2 px-[var(--card-spacing)]"
            onSubmit={(event) => {
              event.preventDefault()
              setFilters(draft)
              setPage(1)
            }}
          >
            <Input
              ref={searchRef}
              type="search"
              className="w-40 max-w-full"
              aria-label={t("pages.approvals.columns.requester")}
              placeholder={t("pages.approvals.columns.requester")}
              value={draft.requester}
              onChange={(event) =>
                setDraft({ ...draft, requester: event.target.value })
              }
            />
            <Select<string>
              items={statusOptions}
              value={draft.status}
              onValueChange={(value) => {
                if (value !== null) setDraft({ ...draft, status: value })
              }}
            >
              <SelectTrigger aria-label={t("pages.approvals.columns.status")}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectGroup>
                  {statusOptions.map((item) => (
                    <SelectItem key={item.value} value={item.value}>
                      {item.label}
                    </SelectItem>
                  ))}
                </SelectGroup>
              </SelectContent>
            </Select>
            <Button type="submit">
              <HugeiconsIcon
                icon={Search02Icon}
                data-icon="inline-start"
                aria-hidden="true"
              />
              {t("pages.operationLogs.filters.search")}
            </Button>
            <TableExportButton<Approval>
              path={path}
              name={t("pages.approvals.title")}
              columns={[
                [
                  t("pages.approvals.columns.time"),
                  (row) => formatter.format(new Date(row.created_at)),
                ],
                [
                  t("pages.approvals.columns.requester"),
                  (row) => row.requester,
                ],
                [t("pages.approvals.columns.action"), action],
                [t("pages.approvals.columns.content"), content],
                [
                  t("pages.approvals.columns.status"),
                  (row) => t(`pages.approvals.states.${row.status}`),
                ],
              ]}
            />
          </form>
          <div className="min-h-0 flex-1 overflow-auto [&_[data-slot=table-container]]:h-full">
            <Table
              aria-label={t("pages.approvals.title")}
              aria-busy={loading}
              className={!rows.length ? "h-full" : undefined}
            >
              <TableHeader className="sticky top-0 z-10">
                <TableRow>
                  <TableHead scope="col" className="ps-[var(--card-spacing)]">
                    {t("pages.approvals.columns.time")}
                  </TableHead>
                  <TableHead scope="col">
                    {t("pages.approvals.columns.requester")}
                  </TableHead>
                  <TableHead scope="col">
                    {t("pages.approvals.columns.action")}
                  </TableHead>
                  <TableHead scope="col">
                    {t("pages.approvals.columns.content")}
                  </TableHead>
                  <TableHead scope="col" className="pe-[var(--card-spacing)]">
                    {t("pages.approvals.columns.status")}
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {!rows.length && (
                  <TableRow>
                    <TableCell
                      colSpan={5}
                      className="py-12 text-center text-muted-foreground"
                    >
                      {loading ? (
                        <TableLoading />
                      ) : response?.error ? (
                        <TableLoadError
                          error={translateMessage(t, response.error)}
                          onRetry={() => setRefresh((n) => n + 1)}
                        />
                      ) : (
                        t("pages.approvals.empty")
                      )}
                    </TableCell>
                  </TableRow>
                )}
                {rows.map((row) => (
                  <TableRow key={row.id}>
                    <TableCell className="ps-[var(--card-spacing)] text-muted-foreground">
                      <time dateTime={row.created_at}>
                        {formatter.format(new Date(row.created_at))}
                      </time>
                    </TableCell>
                    <TableCell>
                      <button
                        type="button"
                        className="account-user-link flex max-w-52 cursor-pointer items-center gap-2 rounded-sm text-start focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                        title={row.requester}
                        aria-haspopup="dialog"
                        onClick={() => setProfile(row.requester_id)}
                      >
                        <UserAvatar />
                        <bdi className="truncate">{row.requester}</bdi>
                      </button>
                    </TableCell>
                    <TableCell>{action(row)}</TableCell>
                    <TableCell className="text-muted-foreground">
                      <bdi>{content(row)}</bdi>
                    </TableCell>
                    <TableCell className="pe-[var(--card-spacing)]">
                      {row.status === "pending" ? (
                        <Button
                          type="button"
                          size="xs"
                          variant="outline"
                          aria-haspopup="dialog"
                          onClick={(event) => {
                            triggerRef.current = event.currentTarget
                            setReviewId(row.id)
                            setDecisionError("")
                            setReason("")
                          }}
                        >
                          {t("pages.approvals.states.pending")}
                        </Button>
                      ) : (
                        <Badge variant={statusVariants[row.status]}>
                          {t(`pages.approvals.states.${row.status}`)}
                        </Badge>
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
          <TablePagination
            page={page}
            pageSize={pageSize}
            itemCount={rows.length}
            total={response?.total ?? 0}
            loading={loading}
            onPageSizeChange={(size) => {
              setPageSize(size)
              setPage(1)
            }}
            onPrevious={() => setPage(page - 1)}
            onNext={() => setPage(page + 1)}
          />
        </CardContent>
      </Card>
      {profile && (
        <AccountDialog userId={profile} onClose={() => setProfile(null)} />
      )}
      <Dialog
        open={Boolean(reviewing)}
        onOpenChange={(open) => {
          if (!open && !busy) setReviewId(null)
        }}
      >
        {reviewing && (
          <DialogContent
            finalFocus={() =>
              triggerRef.current?.isConnected
                ? triggerRef.current
                : searchRef.current
            }
          >
            <DialogHeader>
              <DialogTitle>{t("pages.approvals.title")}</DialogTitle>
              <DialogDescription>
                {t("pages.approvals.reviewSummary", {
                  requester: reviewing.requester,
                  action: action(reviewing),
                  resource: content(reviewing),
                })}
              </DialogDescription>
            </DialogHeader>
            <ReviewDetails row={reviewing} />
            <Input
              value={reason}
              disabled={busy}
              aria-label={t("pages.approvals.reviewNote")}
              placeholder={t("pages.approvals.reviewNote")}
              onChange={(e) => setReason(e.target.value)}
            />
            {decisionError && (
              <p role="alert" className="text-destructive">
                {decisionError}
              </p>
            )}
            <DialogFooter>
              <DialogClose render={<Button type="button" variant="outline" />}>
                {t("common.close")}
              </DialogClose>
              <Button
                type="button"
                variant="destructive"
                disabled={busy}
                onClick={() => decide("rejected")}
              >
                {t("pages.approvals.reject")}
              </Button>
              <Button
                type="button"
                disabled={busy}
                onClick={() => decide("approved")}
              >
                {t("pages.approvals.approve")}
              </Button>
            </DialogFooter>
          </DialogContent>
        )}
      </Dialog>
    </section>
  )
}
