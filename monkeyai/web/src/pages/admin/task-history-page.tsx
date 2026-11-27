import { useEffect, useMemo, useState, type FormEvent } from "react"
import { FilterHorizontalIcon, Search02Icon } from "@hugeicons/core-free-icons"
import { HugeiconsIcon } from "@hugeicons/react"
import { useTranslation } from "react-i18next"
import { TableExportButton } from "@/components/table-export-button"
import { LocalizedMessage } from "@/components/localized-message"
import { TablePagination } from "@/components/table-pagination"
import { TableLoading } from "@/components/table-loading"
import { TableLoadError } from "@/components/table-load-error"
import { formatLastActivity, TABLE_DATE_TIME_OPTIONS } from "@/lib/date-time"
import { Link } from "react-router-dom"

import { AccountDialog } from "@/components/billing/account-dialog"
import { UserAvatar } from "@/components/user-avatar"
import { UserSearch } from "@/components/user-search"
import { useAppToast } from "@/components/animated-toast-provider"
import { useStatistics } from "@/hooks/use-statistics"
import { useTableQuery } from "@/hooks/use-table-query"
import { queryDate, queryDateValue } from "@/lib/table-query"
import { DatePickerField } from "@/components/date-picker-field"
import { Button } from "@/components/ui/button"
import { Card, CardContent } from "@/components/ui/card"
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field"
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuOptionsContent,
  DropdownMenuGroup,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Input } from "@/components/ui/input"
import { CONSOLE_ROUTES } from "@/lib/routes"
import { ScrollArea } from "@/components/ui/scroll-area"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"

type TaskHistoryEntry = {
  id: string
  title: string
  user_id?: string
  user_name: string
  user_email: string
  user_avatar_url?: string | null
  started_at: string
  last_active_at: string
  turn_count: number | null
}

type TaskHistory = {
  items: TaskHistoryEntry[]
  has_next: boolean
  page: number
  page_size: number
}

type SearchField = "taskName" | "user" | "dateRange"

type TaskHistoryFilters = {
  taskName: string
  userName: string
  userId: string
  startTime: Date | undefined
  endTime: Date | undefined
}

const DEFAULT_PAGE_SIZE = 50

const EMPTY_FILTERS: TaskHistoryFilters = {
  taskName: "",
  userName: "",
  userId: "",
  startTime: undefined,
  endTime: undefined,
}

const TASK_QUERY_KEYS = ["task", "user", "user_id", "from", "until"] as const
function taskFilterInput(filters: Record<string, string>): TaskHistoryFilters {
  return {
    ...EMPTY_FILTERS,
    taskName: filters.task ?? "",
    userName: filters.user_id ? "" : (filters.user ?? ""),
    userId: filters.user_id ?? "",
    startTime: queryDate(filters.from),
    endTime: queryDate(filters.until, true),
  }
}
function activeTaskFields(filters: Record<string, string>): SearchField[] {
  return [
    ...(filters.task ? ["taskName" as const] : []),
    ...(filters.user || filters.user_id ? ["user" as const] : []),
    ...(filters.from || filters.until ? ["dateRange" as const] : []),
  ]
}

export function TaskHistoryPage() {
  const { i18n, t } = useTranslation()
  const { showToast } = useAppToast()
  const tableQuery = useTableQuery(TASK_QUERY_KEYS, DEFAULT_PAGE_SIZE)
  const { filters, filterQuery, page, pageSize, setPage, setPageSize } =
    tableQuery
  const [previousQuery, setPreviousQuery] = useState(filterQuery)
  const [filterInput, setFilterInput] = useState<TaskHistoryFilters>(() =>
    taskFilterInput(filters)
  )
  const [visibleFields, setVisibleFields] = useState<Set<SearchField>>(
    () => new Set(["taskName", "user", ...activeTaskFields(filters)])
  )
  const [now, setNow] = useState(() => Date.now())
  const [accountUserID, setAccountUserID] = useState<string | null>(null)
  const locale = i18n.resolvedLanguage ?? i18n.language
  if (previousQuery !== filterQuery) {
    setPreviousQuery(filterQuery)
    setFilterInput(taskFilterInput(filters))
    setVisibleFields(
      (current) => new Set([...current, ...activeTaskFields(filters)])
    )
  }

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 60_000)
    return () => window.clearInterval(timer)
  }, [])

  const query = new URLSearchParams({
    task: filters.task ?? "",
    user: filters.user_id ? "" : (filters.user ?? ""),
    page: String(page),
    page_size: String(pageSize),
  })
  if (filters.user_id) query.set("user_id", filters.user_id)
  if (filters.from) query.set("from", filters.from)
  if (filters.until) query.set("until", filters.until)
  const path = `/api/admin/v1/statistics/history?${query}`
  const request = useStatistics<TaskHistory>(
    path,
    0,
    { retryAction: false }
  )
  const currentPage = request.data?.page ?? page
  useEffect(() => {
    if (
      !request.loading &&
      !request.error &&
      request.data?.page === page &&
      page > 1 &&
      request.data.items.length === 0
    )
      setPage(1, { replace: true })
  }, [request.loading, request.error, request.data, page, setPage])
  const visibleTasks = request.data?.items ?? []
  const pendingCounts = visibleTasks.some((task) => task.turn_count === null)
  const reload = request.reload
  useEffect(() => {
    if (!pendingCounts || request.loading || request.error) return
    const timer = window.setInterval(() => {
      if (document.visibilityState !== "hidden") reload()
    }, 5_000)
    return () => window.clearInterval(timer)
  }, [pendingCounts, request.loading, request.error, reload])
  const numberFormatter = useMemo(() => new Intl.NumberFormat(locale), [locale])
  const relativeFormatter = useMemo(
    () => new Intl.RelativeTimeFormat(locale, { numeric: "auto" }),
    [locale]
  )
  const dateFormatter = useMemo(
    () => new Intl.DateTimeFormat(locale, TABLE_DATE_TIME_OPTIONS),
    [locale]
  )

  const fieldOptions: { key: SearchField; label: string }[] = [
    { key: "taskName", label: t("pages.taskHistory.filters.taskName") },
    { key: "user", label: t("pages.billingDetails.filters.userPlaceholder") },
    {
      key: "dateRange",
      label: `${t("pages.taskHistory.filters.startTime")} – ${t("pages.taskHistory.filters.endTime")}`,
    },
  ]
  const updateTextFilterInput = (key: "taskName", value: string) => {
    setFilterInput((current) => ({ ...current, [key]: value }))
  }
  const applySearch = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (filterInput.userName.trim() && !filterInput.userId) {
      event.currentTarget.reportValidity()
      return
    }
    const next = {
      task: filterInput.taskName,
      user: "",
      user_id: filterInput.userId.trim(),
      from: queryDateValue(filterInput.startTime, filters.from, "from"),
      until: queryDateValue(
        filterInput.endTime,
        filters.until,
        "exclusiveUntil"
      ),
    }
    if (!tableQuery.commit(next)) request.reload()
  }
  const openAccount = (task: TaskHistoryEntry) => {
    if (!task.user_id) {
      showToast({
        status: "error",
        title: <LocalizedMessage message={{ key: "webUi.historyUserMissing" }} />,
      })
      return
    }
    setAccountUserID(task.user_id)
  }

  return (
    <section className="flex min-h-0 flex-1 flex-col p-4 pt-px md:h-[calc(100vh-5rem)] md:flex-none md:overflow-hidden">
      <Card className="min-h-0 flex-1">
        <CardContent className="min-h-0 flex-1 gap-4 px-0">
          <form onSubmit={applySearch} className="px-[var(--card-spacing)]">
            <FieldGroup className="flex-row flex-wrap items-end gap-2">
              {visibleFields.has("taskName") && (
                <Field className="sm:w-44">
                  <FieldLabel
                    htmlFor="task-history-task-name"
                    className="sr-only"
                  >
                    {t("pages.taskHistory.filters.taskName")}
                  </FieldLabel>
                  <Input
                    id="task-history-task-name"
                    value={filterInput.taskName}
                    onChange={(event) =>
                      updateTextFilterInput("taskName", event.target.value)
                    }
                    placeholder={t(
                      "pages.taskHistory.filters.taskNamePlaceholder"
                    )}
                  />
                </Field>
              )}
              {visibleFields.has("user") && (
                <Field className="w-auto">
                  <FieldLabel htmlFor="task-history-user" className="sr-only">
                    {t("pages.billingDetails.filters.userPlaceholder")}
                  </FieldLabel>
                  <UserSearch
                    managed
                    id="task-history-user"
                    includeDeleted
                    selectionOnly
                    userID={filterInput.userId}
                    query={filterInput.userName}
                    onChange={({ userID, query }) =>
                      setFilterInput((current) => ({
                        ...current,
                        userId: userID,
                        userName: query,
                      }))
                    }
                  />
                </Field>
              )}
              {visibleFields.has("dateRange") && (
                <>
                  <DatePickerField
                    id="task-history-start-time"
                    className="sm:w-40"
                    label={t("pages.taskHistory.filters.startTime")}
                    placeholder={t("pages.taskHistory.filters.startTime")}
                    locale={locale}
                    value={filterInput.startTime}
                    onChange={(value) =>
                      setFilterInput((current) => ({
                        ...current,
                        startTime: value,
                      }))
                    }
                    disabled={
                      filterInput.endTime
                        ? { after: filterInput.endTime }
                        : undefined
                    }
                  />
                  <DatePickerField
                    id="task-history-end-time"
                    className="sm:w-40"
                    label={t("pages.taskHistory.filters.endTime")}
                    placeholder={t("pages.taskHistory.filters.endTime")}
                    locale={locale}
                    value={filterInput.endTime}
                    onChange={(value) =>
                      setFilterInput((current) => ({
                        ...current,
                        endTime: value,
                      }))
                    }
                    disabled={
                      filterInput.startTime
                        ? { before: filterInput.startTime }
                        : undefined
                    }
                  />
                </>
              )}
              <DropdownMenu>
                <DropdownMenuTrigger
                  render={<Button type="button" variant="outline" />}
                >
                  <HugeiconsIcon
                    icon={FilterHorizontalIcon}
                    data-icon="inline-start"
                  />
                  {t("common.more")}
                </DropdownMenuTrigger>
                <DropdownMenuOptionsContent align="start">
                  <DropdownMenuGroup>
                    {fieldOptions.map(({ key, label }) => (
                      <DropdownMenuCheckboxItem
                        key={key}
                        checked={visibleFields.has(key)}
                        onCheckedChange={(checked) => {
                          setVisibleFields((current) => {
                            const next = new Set(current)
                            if (checked) next.add(key)
                            else next.delete(key)
                            return next
                          })
                          if (!checked && key === "user")
                            setFilterInput((current) => ({
                              ...current,
                              userId: "",
                              userName: "",
                            }))
                        }}
                      >
                        {label}
                      </DropdownMenuCheckboxItem>
                    ))}
                  </DropdownMenuGroup>
                </DropdownMenuOptionsContent>
              </DropdownMenu>
              <Field className="sm:w-auto">
                <FieldLabel className="sr-only">
                  {t("pages.taskHistory.filters.search")}
                </FieldLabel>
                <Button type="submit" className="w-full xl:w-auto">
                  <HugeiconsIcon icon={Search02Icon} data-icon="inline-start" />
                  {t("pages.taskHistory.filters.search")}
                </Button>
              </Field>
              <TableExportButton<TaskHistoryEntry>
                path={path}
                name={t("pages.taskHistory.title")}
                columns={[
                  [t("pages.taskHistory.columns.startedAt"), task => dateFormatter.format(new Date(task.started_at))],
                  [t("pages.taskHistory.columns.user"), task => task.user_name],
                  [t("pages.taskHistory.columns.task"), task => task.title],
                  [t("pages.taskHistory.columns.conversationCount"), task => task.turn_count],
                  [t("pages.taskHistory.columns.lastActiveAt"), task => dateFormatter.format(new Date(task.last_active_at))],
                ]}
              />
            </FieldGroup>
          </form>
          <ScrollArea
            horizontal
            className="min-h-0 min-w-0 flex-1 [&_[data-slot=table-container]]:h-full [&_[data-slot=table-container]]:overflow-visible"
          >
            <Table
              className={
                !visibleTasks.length
                  ? "h-full min-w-4xl table-fixed"
                  : "min-w-4xl table-fixed"
              }
              aria-label={t("pages.taskHistory.title")}
              aria-busy={request.loading}
            >
              <TableHeader className="sticky top-0 z-10">
                <TableRow>
                  <TableHead className="w-52 ps-[var(--card-spacing)]">
                    {t("pages.taskHistory.columns.startedAt")}
                  </TableHead>
                  <TableHead className="w-44">
                    {t("pages.taskHistory.columns.user")}
                  </TableHead>
                  <TableHead>{t("pages.taskHistory.columns.task")}</TableHead>
                  <TableHead className="w-28">
                    {t("pages.taskHistory.columns.conversationCount")}
                  </TableHead>
                  <TableHead className="w-36 pe-[var(--card-spacing)]">
                    {t("pages.taskHistory.columns.lastActiveAt")}
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody
                className={!visibleTasks.length ? "h-full" : undefined}
              >
                {visibleTasks.length > 0 ? (
                  visibleTasks.map((task) => (
                    <TableRow key={task.id}>
                      <TableCell className="ps-[var(--card-spacing)] text-muted-foreground">
                        <span
                          className="block truncate"
                          title={dateFormatter.format(
                            new Date(task.started_at)
                          )}
                        >
                          {dateFormatter.format(new Date(task.started_at))}
                        </span>
                      </TableCell>
                      <TableCell>
                        <button
                          type="button"
                          className="account-user-link flex w-full min-w-0 cursor-pointer items-center gap-2 rounded-sm text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                          title={task.user_email}
                          onClick={() => openAccount(task)}
                        >
                          <UserAvatar src={task.user_avatar_url} />
                          <span className="min-w-0 truncate">
                            {task.user_name}
                          </span>
                        </button>
                      </TableCell>
                      <TableCell>
                        <Link
                          to={`${CONSOLE_ROUTES.conversationHistory}?task_id=${encodeURIComponent(task.id)}`}
                          className="account-user-link block min-w-0 cursor-pointer truncate rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                          title={task.title}
                        >
                          {task.title}
                        </Link>
                      </TableCell>
                      <TableCell className="truncate tabular-nums">
                        {task.turn_count == null
                          ? "—"
                          : numberFormatter.format(task.turn_count)}
                      </TableCell>
                      <TableCell
                        className="whitespace-nowrap pe-[var(--card-spacing)] text-muted-foreground"
                        title={dateFormatter.format(
                          new Date(task.last_active_at)
                        )}
                      >
                        <span className="block truncate">
                          {formatLastActivity(
                            task.last_active_at,
                            now,
                            locale,
                            relativeFormatter
                          )}
                        </span>
                      </TableCell>
                    </TableRow>
                  ))
                ) : (
                  <TableRow className="h-full">
                    <TableCell
                      colSpan={5}
                      className="h-full text-center text-muted-foreground"
                    >
                      {request.loading ? (
                        <TableLoading />
                      ) : request.error ? (
                        <TableLoadError
                          error={request.error}
                          onRetry={request.reload}
                        />
                      ) : (
                        t("pages.taskHistory.empty")
                      )}
                    </TableCell>
                  </TableRow>
                )}
              </TableBody>
            </Table>
          </ScrollArea>
          <TablePagination
            page={currentPage}
            pageSize={pageSize}
            itemCount={visibleTasks.length}
            hasNext={request.data?.has_next ?? false}
            loading={request.loading}
            error={Boolean(request.error)}
            onPageSizeChange={(size) => {
              setPageSize(size)
            }}
            onPrevious={() => setPage(Math.max(1, page - 1))}
            onNext={() => setPage(page + 1)}
          />
        </CardContent>
      </Card>
      {accountUserID && (
        <AccountDialog
          key={accountUserID}
          userId={accountUserID}
          onClose={() => setAccountUserID(null)}
        />
      )}
    </section>
  )
}
