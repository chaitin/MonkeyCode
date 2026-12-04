import { useEffect, useRef, useState } from "react"
import {
  Coins01Icon,
  Globe02Icon,
  PaintBoardIcon,
  RefreshIcon,
  Settings02Icon,
  UserIcon,
} from "@hugeicons/core-free-icons"
import { HugeiconsIcon } from "@hugeicons/react"
import { useBranding } from "@/hooks/use-branding"
import { Checkbox } from "@/components/ui/checkbox"
import { Badge } from "@/components/ui/badge"
import {
  maskEmail,
  maskName,
  useIdentityPreference,
} from "./identity-preference"
import "./workspace-settings.css"
import { BalanceCard } from "./balance-card"
import { AppearancePanel } from "./workspace-appearance"
import { DeviceSettingsPanel } from "./workspace-device-settings"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog"
import { useAuth } from "@/hooks/use-auth"
import { restoreDeviceGrant } from "@/lib/workspace-oauth"
import {
  lastBalance,
  readBalance,
  rememberBalance,
} from "@/lib/workspace-balance"

function Credits({ user }: { user: string }) {
  const [account, setAccount] = useState(() => lastBalance(user))
  const [error, setError] = useState("")
  const [retry, setRetry] = useState(0)
  const [loading, setLoading] = useState(false)
  useEffect(() => {
    const controller = new AbortController()
    let pending = false
    let paused = false
    async function load() {
      if (document.hidden || pending || paused) return
      pending = true
      setLoading(true)
      try {
        const grant = restoreDeviceGrant(user)
        if (!grant) {
          paused = true
          rememberBalance(null)
          setAccount(null)
          throw new Error("请先完成工作台授权，再查看积分。")
        }
        const response = await fetch("/api/v1/billing/account", {
          headers: { Authorization: "Bearer " + grant.token },
          credentials: "omit",
          redirect: "error",
          cache: "no-store",
          signal: controller.signal,
        })
        paused = [401, 403, 404].includes(response.status)
        if (
          !controller.signal.aborted &&
          [401, 403].includes(response.status)
        ) {
          rememberBalance(null)
          setAccount(null)
        }
        if (!response.ok)
          throw new Error(
            response.status === 401
              ? "工作台授权已失效，请重新授权。"
              : "无法获取积分，请重试。"
          )
        const data = readBalance(await response.json(), user)
        if (!data) throw new Error("积分数据格式无效，请重试。")
        if (!controller.signal.aborted) {
          rememberBalance(data)
          setAccount(data)
          setError("")
        }
      } catch (err) {
        if (!controller.signal.aborted)
          setError(
            err instanceof Error && !(err instanceof TypeError)
              ? err.message
              : "无法获取积分，请重试。"
          )
      } finally {
        pending = false
        if (!controller.signal.aborted) setLoading(false)
      }
    }
    void load()
    const timer = window.setInterval(load, 15000)
    document.addEventListener("visibilitychange", load)
    return () => {
      controller.abort()
      window.clearInterval(timer)
      document.removeEventListener("visibilitychange", load)
    }
  }, [user, retry])
  return (
    <section className="grid content-start gap-3">
      <header className="flex items-center justify-between">
        <h2 className="text-2xl font-semibold leading-8">我的积分</h2>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="刷新积分"
          title="刷新积分"
          loading={loading}
          onClick={() => setRetry((n) => n + 1)}
        >
          {!loading && (
            <HugeiconsIcon icon={RefreshIcon} size={16} aria-hidden="true" />
          )}
        </Button>
      </header>
      <BalanceCard
        balance={account?.balance}
        quota={account?.quota}
        periodEnd={account?.period_end_at}
        stale={!!account && !!error}
      />
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
          {account && " 以下为上次获取的数据。"}
        </p>
      )}
      {!account && !error && (
        <p className="sr-only" role="status">
          正在获取积分…
        </p>
      )}
    </section>
  )
}

function AccountPanel({ onLogout }: { onLogout: () => void }) {
  const { user } = useAuth()
  const { branding } = useBranding()
  const [hidden, setHidden] = useIdentityPreference()
  return (
    <section className="flex min-w-0 flex-col gap-6">
      <h2 className="text-2xl font-semibold">账号</h2>
      <div className="flex min-w-0 flex-col gap-8">
        <div className="flex flex-col gap-3">
          <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-8 gap-y-3 text-sm">
            <dt className="text-muted-foreground">当前账号</dt>
            <dd className="select-text break-words">
              {user?.name || user?.email}
            </dd>
            <dt className="text-muted-foreground">团队名称</dt>
            <dd className="select-text break-words">
              {branding.workspace_name || "—"}
            </dd>
            <dt className="text-muted-foreground">服务器</dt>
            <dd>
              私有化部署
              <span className="ml-2 select-text break-all text-muted-foreground">
                {window.location.origin}
              </span>
            </dd>
          </dl>
          <label className="flex cursor-pointer select-none items-start gap-2 text-sm">
            <Checkbox
              className="mt-0.5"
              checked={hidden}
              onCheckedChange={setHidden}
            />
            <span>
              隐藏名字和邮箱
              <span className="mt-1 block text-xs text-muted-foreground">
                工作台中的名字、邮箱会打码。这一页仍显示完整身份，方便核对。
              </span>
            </span>
          </label>
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" size="sm" onClick={onLogout}>
              退出登录
            </Button>
          </div>
        </div>
        <section
          aria-label="此设备上的账号"
          className="flex min-w-0 flex-col gap-3"
        >
          <h3 className="text-sm font-medium">此设备上的账号</h3>
          <p className="text-xs text-muted-foreground">
            此处显示当前浏览器登录的账号。
          </p>
          {user && (
            <ul className="divide-y rounded-md border">
              <li className="flex items-center gap-1 px-1.5 py-1">
                <div className="flex min-w-0 flex-1 flex-col px-1.5 py-1.5">
                  <div className="flex items-center gap-2">
                    <span className="truncate text-sm">
                      {user.name
                        ? hidden
                          ? maskName(user.name)
                          : user.name
                        : hidden
                          ? maskEmail(user.email)
                          : user.email}
                    </span>
                    <Badge variant="secondary">当前</Badge>
                  </div>
                  <span className="truncate text-xs text-muted-foreground">
                    私有化部署 ·{" "}
                    {window.location.host}
                  </span>
                </div>
                <Button
                  disabled
                  variant="ghost"
                  size="sm"
                  className="text-destructive"
                >
                  移除
                </Button>
              </li>
            </ul>
          )}
          <div>
            <Button disabled variant="outline" size="sm">
              添加账号
            </Button>
          </div>
        </section>
      </div>
    </section>
  )
}

function BillingPanel() {
  const { user } = useAuth()
  return user && <Credits key={user.id} user={user.id} />
}

const sections = [
  { id: "account", label: "账号", icon: UserIcon, Panel: AccountPanel },
  { id: "devices", label: "设备", icon: Globe02Icon, Panel: DeviceSettingsPanel },
  { id: "billing", label: "积分", icon: Coins01Icon, Panel: BillingPanel },
  { id: "appearance", label: "外观", icon: PaintBoardIcon, Panel: AppearancePanel },
] as const

export function WorkspaceSettings({ iconOnly = false }: { iconOnly?: boolean }) {
  const { logout } = useAuth()
  const [open, setOpen] = useState(false)
  const [section, setSection] = useState<(typeof sections)[number]>(sections[0])
  const [confirm, setConfirm] = useState(false)
  const [busy, setBusy] = useState(false)
  const popup = useRef<HTMLDivElement>(null)
  const lock = useRef(false)
  const [error, setError] = useState("")
  async function signOut() {
    if (lock.current) return
    lock.current = true
    setBusy(true)
    setError("")
    try {
      await logout()
    } catch {
      setError("退出失败，请重试。")
    } finally {
      lock.current = false
      setBusy(false)
    }
  }
  return (
    <Dialog
      open={open}
      onOpenChange={(value, details) => {
        if (lock.current) return
        // 揭开时全页快照可能把弹窗内部的连续点击报告成外部点击。
        if (!value && details.reason === "outside-press" && document.documentElement.hasAttribute("data-theme-reveal") && details.event instanceof MouseEvent) {
          const bounds = popup.current?.getBoundingClientRect()
          const { clientX, clientY } = details.event
          if (bounds && clientX >= bounds.left && clientX < bounds.right && clientY >= bounds.top && clientY < bounds.bottom) {
            details.cancel()
            return
          }
        }
        setOpen(value)
        if (!value) return
        setConfirm(false)
        setSection(sections[0])
        setError("")
      }}
    >
      <DialogTrigger render={<Button variant="ghost" size={iconOnly ? "icon-sm" : "sm"} aria-label="设置" title={iconOnly ? "设置" : undefined} />}>
        <HugeiconsIcon
          icon={Settings02Icon}
          size={16}
          strokeWidth={1.6}
          aria-hidden="true"
        />
        {!iconOnly && "设置"}
      </DialogTrigger>
      <DialogContent
        ref={popup}
        closeLabel="关闭设置"
        showCloseButton={!busy}
        data-workspace-settings=""
        className={
          confirm
            ? "h-fit"
            : "workspace-settings-panel flex w-[calc(100%-2rem)] max-w-none flex-col gap-0 overflow-hidden bg-background p-0 sm:max-w-6xl"
        }
      >
        <DialogHeader
          className={confirm ? undefined : "h-12 shrink-0 justify-center px-5"}
        >
          <DialogTitle className="leading-tight">
            {busy ? "正在退出登录…" : confirm ? "确认退出登录？" : "设置"}
          </DialogTitle>
          <DialogDescription
            aria-live="polite"
            className={confirm ? undefined : "sr-only"}
          >
            {confirm
              ? busy
                ? "请稍候，正在结束当前网页登录会话。"
                : "退出后，需要重新登录才能使用当前网页工作台。"
              : "管理当前账号和设备，查看积分余额与周期额度，调整工作台外观。"}
          </DialogDescription>
        </DialogHeader>
        {confirm ? (
          <>
            {error && <p role="alert">{error}</p>}
            <DialogFooter>
              <Button
                variant="outline"
                disabled={busy}
                onClick={() => {
                  setConfirm(false)
                  setError("")
                }}
              >
                取消
              </Button>
              <Button
                variant="destructive"
                loading={busy}
                onClick={() => void signOut()}
              >
                {busy ? "正在退出…" : "确认退出"}
              </Button>
            </DialogFooter>
          </>
        ) : (
          <div className="flex min-h-0 flex-1 flex-col sm:flex-row">
            <nav
              aria-label="设置分区"
              className="shrink-0 overflow-auto overscroll-contain border-b p-2 sm:w-52 sm:border-b-0 sm:border-r sm:p-3"
            >
              <p className="mb-2 hidden px-2 text-xs font-medium text-muted-foreground sm:block">
                常规
              </p>
              <ul className="flex w-max gap-1 sm:w-full sm:flex-col">
                {sections.map((s) => (
                  <li key={s.id} className="w-32 shrink-0 sm:w-full">
                    <Button
                      variant={s === section ? "secondary" : "ghost"}
                      className="w-full justify-start gap-2.5 font-normal shadow-none aria-[current=page]:font-medium"
                      aria-current={s === section ? "page" : undefined}
                      onClick={() => setSection(s)}
                    >
                      <HugeiconsIcon
                        icon={s.icon}
                        size={16}
                        aria-hidden="true"
                      />
                      <span className="truncate">{s.label}</span>
                    </Button>
                  </li>
                ))}
              </ul>
            </nav>
            <div
              key={section.id}
              className="min-h-0 min-w-0 flex-1 overflow-auto overscroll-contain p-5 [scrollbar-gutter:stable] sm:p-8"
            >
              <section.Panel onLogout={() => setConfirm(true)} onClose={() => setOpen(false)} />
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  )
}
