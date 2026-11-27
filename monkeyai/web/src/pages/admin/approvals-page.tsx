import { useRef, useState } from "react"
import { Search02Icon } from "@hugeicons/core-free-icons"
import { HugeiconsIcon } from "@hugeicons/react"
import { useTranslation } from "react-i18next"
import { Navigate } from "react-router-dom"

import { TableExportButton } from "@/components/table-export-button"
import {
  AccountDialog,
  type AccountMember,
} from "@/components/billing/account-dialog"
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

function mockRequester(alias: string, name: string): AccountMember {
  return {
    id: `demo-user-${alias}`,
    name,
    email: `${alias}@example.com`,
    role: "user",
    supervised_groups: [],
    status: "active",
    joined_at: "2026-11-01T09:00:00+08:00",
  }
}

const mockRequesters = {
  chenSiyuan: mockRequester("chen.siyuan", "陈思远"),
  linYue: mockRequester("lin.yue", "林悦"),
  zhouHang: mockRequester("zhou.hang", "周航"),
  xuNing: mockRequester("xu.ning", "许宁"),
}

const mockApprovals = [
  {
    id: "demo-01",
    time: "2026-11-27T10:42:00+08:00",
    requester: mockRequesters.chenSiyuan,
    action: "addModel",
    resource: "Qwen3-32B",
    status: "pending",
  },
  {
    id: "demo-02",
    time: "2026-11-27T10:18:00+08:00",
    requester: mockRequesters.linYue,
    action: "shareKnowledgeBase",
    resource: "新人入职手册",
    status: "pending",
  },
  {
    id: "demo-03",
    time: "2026-11-27T09:56:00+08:00",
    requester: mockRequesters.zhouHang,
    action: "editModel",
    resource: "DeepSeek-V3",
    status: "rejected",
  },
  {
    id: "demo-04",
    time: "2026-11-27T09:21:00+08:00",
    requester: mockRequesters.xuNing,
    action: "shareModel",
    resource: "Qwen2.5-72B",
    status: "approved",
  },
  {
    id: "demo-05",
    time: "2026-11-26T17:34:00+08:00",
    requester: mockRequesters.linYue,
    action: "addKnowledgeBase",
    resource: "客户服务指南",
    status: "approved",
  },
  {
    id: "demo-06",
    time: "2026-11-26T16:08:00+08:00",
    requester: mockRequesters.chenSiyuan,
    action: "shareSkill",
    resource: "会议纪要整理",
    status: "pending",
  },
  {
    id: "demo-07",
    time: "2026-11-26T14:45:00+08:00",
    requester: mockRequesters.xuNing,
    action: "addExpert",
    resource: "财务报销助手",
    status: "approved",
  },
  {
    id: "demo-08",
    time: "2026-11-26T11:30:00+08:00",
    requester: mockRequesters.zhouHang,
    action: "addConnector",
    resource: "项目工单",
    status: "rejected",
  },
  {
    id: "demo-09",
    time: "2026-11-26T09:12:00+08:00",
    requester: mockRequesters.linYue,
    action: "editRule",
    resource: "文档引用规范",
    status: "approved",
  },
] as const

const statusVariants = {
  approved: "successOutline",
  rejected: "destructiveOutline",
} as const

type Decision = keyof typeof statusVariants
type Approval = Omit<(typeof mockApprovals)[number], "status"> & {
  status: Decision | "pending"
}

const initialFilters = { requester: "", status: "all" }

export function ApprovalsPage() {
  const { user } = useAuth()
  const { i18n, t } = useTranslation()
  const [draft, setDraft] = useState(initialFilters)
  const [filters, setFilters] = useState(initialFilters)
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(50)
  const [records, setRecords] = useState<readonly Approval[]>(mockApprovals)
  const [reviewId, setReviewId] = useState<Approval["id"] | null>(null)
  const [profile, setProfile] = useState<AccountMember | null>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const searchRef = useRef<HTMLInputElement>(null)

  if (user?.role !== "admin") {
    return <Navigate to={DEFAULT_CONSOLE_PATH} replace />
  }

  const formatter = new Intl.DateTimeFormat(
    i18n.resolvedLanguage ?? i18n.language,
    {
      ...TABLE_DATE_TIME_OPTIONS,
      timeZone: "Asia/Shanghai",
    }
  )

  const reviewing = records.find(
    (row) => row.id === reviewId && row.status === "pending"
  )
  function decide(status: Decision) {
    if (!reviewing) return
    setRecords((current) =>
      current.map((row) =>
        row.id === reviewing.id && row.status === "pending"
          ? { ...row, status }
          : row
      )
    )
    setReviewId(null)
  }

  const rows = records.filter(
    (row) =>
      row.requester.name.includes(filters.requester.trim()) &&
      (filters.status === "all" || row.status === filters.status)
  )
  const pageRows = rows.slice((page - 1) * pageSize, page * pageSize)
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
            <TableExportButton
              rows={rows}
              name={t("pages.approvals.title")}
              columns={[
                [
                  t("pages.approvals.columns.time"),
                  (row) => formatter.format(new Date(row.time)),
                ],
                [
                  t("pages.approvals.columns.requester"),
                  (row) => row.requester.name,
                ],
                [
                  t("pages.approvals.columns.action"),
                  (row) => t(`pages.approvals.actions.${row.action}`),
                ],
                [t("pages.approvals.columns.content"), (row) => row.resource],
                [
                  t("pages.approvals.columns.status"),
                  (row) => t(`pages.approvals.states.${row.status}`),
                ],
              ]}
            />
          </form>
          <div className="min-h-0 flex-1 overflow-auto [&_[data-slot=table-container]]:h-full">
            <Table aria-label={t("pages.approvals.title")}>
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
                      {t("pages.approvals.empty")}
                    </TableCell>
                  </TableRow>
                )}
                {pageRows.map((row) => (
                  <TableRow key={row.id}>
                    <TableCell className="ps-[var(--card-spacing)] text-muted-foreground">
                      <time dateTime={row.time}>
                        {formatter.format(new Date(row.time))}
                      </time>
                    </TableCell>
                    <TableCell>
                      <button
                        type="button"
                        className="account-user-link flex max-w-52 cursor-pointer items-center gap-2 rounded-sm text-start focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                        title={row.requester.email}
                        aria-haspopup="dialog"
                        onClick={() => setProfile(row.requester)}
                      >
                        <UserAvatar src={row.requester.avatar_url} />
                        <bdi className="truncate">{row.requester.name}</bdi>
                      </button>
                    </TableCell>
                    <TableCell>
                      {t(`pages.approvals.actions.${row.action}`)}
                    </TableCell>
                    <TableCell className="text-muted-foreground">
                      <bdi>{row.resource}</bdi>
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
            itemCount={pageRows.length}
            total={rows.length}
            loading={false}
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
        <AccountDialog
          previewMember={profile}
          onClose={() => setProfile(null)}
        />
      )}
      <Dialog
        open={Boolean(reviewing)}
        onOpenChange={(open) => {
          if (!open) setReviewId(null)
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
                  requester: reviewing.requester.name,
                  action: t(`pages.approvals.actions.${reviewing.action}`),
                  resource: reviewing.resource,
                })}
              </DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <DialogClose render={<Button type="button" variant="outline" />}>
                {t("common.close")}
              </DialogClose>
              <Button
                type="button"
                variant="destructive"
                onClick={() => decide("rejected")}
              >
                {t("pages.approvals.reject")}
              </Button>
              <Button type="button" onClick={() => decide("approved")}>
                {t("pages.approvals.approve")}
              </Button>
            </DialogFooter>
          </DialogContent>
        )}
      </Dialog>
    </section>
  )
}
