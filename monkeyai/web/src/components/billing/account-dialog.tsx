import { useCallback, useEffect, useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import { uiError } from "@/lib/ui-message"
import { LocalizedMessage } from "@/components/localized-message"
import { Link } from "react-router-dom"

import { useAppToast } from "@/components/animated-toast-provider"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group"
import { ScrollArea } from "@/components/ui/scroll-area"
import { useAuth } from "@/hooks/use-auth"
import { UserAvatar } from "@/components/user-avatar"
import { ApiError, api } from "@/lib/api"
import {
  credits,
  dateTime,
  validCredits,
  type AccountDetails,
} from "@/lib/billing"
import { CONSOLE_ROUTES } from "@/lib/routes"

export type AccountMember = {
  id: string
  name: string
  avatar_url?: string | null
  email: string
  role: "admin" | "user"
  supervised_groups: { id: string; name: string }[]
  status: "active" | "disabled"
  joined_at: string
  last_login_at?: string
}

type AccountDialogProps = {
  userId: string
  onClose: () => void
  onChanged?: () => void
}

export function AccountDialog(
  props: AccountDialogProps | { previewMember: AccountMember; onClose: () => void }
) {
  const { user } = useAuth()
  if ("previewMember" in props) {
    return (
      <AccountDialogBody
        key={props.previewMember.id}
        userId={props.previewMember.id}
        previewMember={props.previewMember}
        onClose={props.onClose}
        billing={false}
      />
    )
  }
  return (
    <AccountDialogBody
      key={`${user?.id}:${user?.role}:${props.userId}`}
      {...props}
      billing={user?.role === "admin"}
    />
  )
}

function AccountDialogBody({
  billing,
  previewMember,
  userId,
  onClose,
  onChanged,
}: AccountDialogProps & { billing: boolean; previewMember?: AccountMember }) {
  const { t, i18n } = useTranslation()
  const { showToast } = useAppToast()
  const displayCredits = (value: string | null | undefined) =>
    credits(value, i18n.language, 0, "floor")
  const [data, setData] = useState<AccountDetails | null>(null)
  const [loadedMember, setMember] = useState<AccountMember | null>(null)
  const member = previewMember ?? loadedMember
  const [loadFailed, setLoadFailed] = useState(false)
  const [pendingAction, setPendingAction] = useState<
    "adjust" | "wallet" | null
  >(null)
  const busy = pendingAction !== null
  const [adjustOpen, setAdjustOpen] = useState(false)
  const [adjustmentType, setAdjustmentType] = useState<"add" | "deduct">("add")
  const [adjustmentAmount, setAdjustmentAmount] = useState("")
  const [adjustmentReason, setAdjustmentReason] = useState("")
  const [external, setExternal] = useState("")
  const running = useRef(false)
  const accountPath = `/api/admin/v1/billing/accounts/${encodeURIComponent(userId)}`
  const memberPath = `/api/admin/v1/users/${encodeURIComponent(userId)}`
  const load = useCallback(
    () =>
      Promise.all([
        api<AccountMember>(memberPath),
        billing ? api<AccountDetails>(accountPath) : Promise.resolve(null),
      ]).then(([person, value]) => {
        setMember(person)
        setData(value)
        setExternal(value?.external_user_id ?? "")
        setLoadFailed(false)
      }),
    [accountPath, memberPath, billing]
  )
  const loadAccount = useCallback(() => {
    void load().catch((error: Error) => {
      setLoadFailed(true)
      showToast({
        status: "error",
        title: (
          <LocalizedMessage message={uiError(error, "webUi.requestFailed")} />
        ),
      })
    })
  }, [load, showToast])
  useEffect(() => {
    if (!previewMember) loadAccount()
  }, [loadAccount, previewMember])
  const run = async (kind: "adjust" | "wallet") => {
    if (!billing || running.current) return
    running.current = true
    setPendingAction(kind)
    try {
      if (kind === "adjust") {
        await api(`${accountPath}/adjustments`, {
          method: "POST",
          body: JSON.stringify({
            delta:
              adjustmentType === "add"
                ? adjustmentAmount
                : `-${adjustmentAmount}`,
            reason: adjustmentReason.trim(),
            version: data?.account.version,
          }),
        })
        setAdjustOpen(false)
        setAdjustmentAmount("")
        setAdjustmentReason("")
      }
      if (kind === "wallet")
        await api(`${accountPath}/wallet`, {
          method: "PUT",
          body: JSON.stringify({ external_user_id: external }),
        })
      await load()
      onChanged?.()
      showToast({
        status: "success",
        title: (
          <LocalizedMessage message={{ key: "resources.operationCompleted" }} />
        ),
      })
    } catch (e) {
      showToast({
        status: "error",
        title: <LocalizedMessage message={uiError(e, "webUi.requestFailed")} />,
      })
      if (e instanceof ApiError && (e.status === 409 || e.status === 412)) {
        await load().catch((error: Error) =>
          showToast({
            status: "error",
            title: (
              <LocalizedMessage
                message={uiError(error, "webUi.requestFailed")}
              />
            ),
          })
        )
      }
    } finally {
      running.current = false
      setPendingAction(null)
    }
  }
  const adjustmentValid =
    validCredits(adjustmentAmount) &&
    !/^0(?:\.0+)?$/.test(adjustmentAmount) &&
    adjustmentReason.trim().length > 0
  const userLabel = member?.name || member?.email || userId
  return (
    <>
      <Dialog
        open
        onOpenChange={(open) => {
          if (!open && !busy) onClose()
        }}
      >
        <DialogContent className="flex max-h-[85vh] flex-col overflow-hidden sm:max-w-xl">
          <DialogHeader className="shrink-0 pe-8">
            <DialogTitle>
              {billing
                ? member?.name
                  ? t("billingUi.accountFor", { name: member.name })
                  : t("billingUi.accountDetails")
                : t("billingUi.memberProfile")}
            </DialogTitle>
          </DialogHeader>
          <ScrollArea
            className="-me-3 flex min-h-0 flex-1 flex-col [&_[data-slot=scroll-area-viewport]]:min-h-0"
            data-account-dialog-body=""
          >
            <div className="space-y-6 pe-3">
              {loadFailed && (
                <Button type="button" variant="outline" onClick={loadAccount}>
                  {t("statistics.retry")}
                </Button>
              )}
              {((billing && !data) || !member) && !loadFailed ? (
                <p role="status">{t("resources.loading")}</p>
              ) : member ? (
                <div className="space-y-6">
                  <dl className="divide-y rounded-lg border">
                    <div className="flex items-center justify-between gap-4 px-4 py-3 text-sm">
                      <dt className="shrink-0 text-muted-foreground">{t("login.name")}</dt>
                      <dd className="flex min-w-0 items-center gap-2 text-end">
                        <UserAvatar src={member.avatar_url} />
                        <span className="min-w-0 break-all">{member.name}</span>
                      </dd>
                    </div>
                    {[
                      [t("importUi.status"), t(member.status === "active" ? "billingUi.active" : "billingUi.disabled")],
                      [t("login.email"), member.email],
                      [t("billingUi.userId"), member.id],
                      [
                        t("pages.membersAndGroups.bulk.role"),
                        member.role === "admin"
                          ? t("pages.membersAndGroups.bulk.administrator")
                          : member.supervised_groups?.length
                            ? t("pages.membersAndGroups.supervisorBadgeHint", {
                                groups: member.supervised_groups
                                  .map((group) => group.name)
                                  .join(", "),
                              })
                            : t("pages.membersAndGroups.bulk.member"),
                      ],
                      [t("billingUi.joined"), dateTime(member.joined_at, undefined, i18n.language)],
                      [
                        t("authUi.lastLogin"),
                        member.last_login_at
                          ? dateTime(member.last_login_at, undefined, i18n.language)
                          : t("billingUi.neverSignedIn"),
                      ],
                    ].map(([label, value]) => (
                      <div
                        key={label}
                        className="flex items-center justify-between gap-4 px-4 py-3 text-sm"
                      >
                        <dt className="shrink-0 text-muted-foreground">
                          {label}
                        </dt>
                        <dd className="min-w-0 break-all text-end">
                          {value}
                        </dd>
                      </div>
                    ))}

                    {data && (
                      <div className="flex items-center justify-between gap-4 px-4 py-3 text-sm">
                        <dt className="shrink-0 text-muted-foreground">
                          {t("billingUi.balance")}
                        </dt>
                        <dd className="min-w-0 break-all text-end tabular-nums">
                          {displayCredits(data.account.balance)} /{" "}
                          {displayCredits(data.account.quota)}
                        </dd>
                      </div>
                    )}
                  </dl>
                  {data?.wallet.configured && (
                    <div className="space-y-3 border-t pt-4">
                      <Field>
                        <FieldLabel htmlFor="wallet-user">
                          {t("billingUi.walletUser")}
                        </FieldLabel>
                        <Input
                          id="wallet-user"
                          value={external}
                          onChange={(e) => setExternal(e.target.value)}
                        />
                        <FieldDescription>
                          {t("billingUi.bindHint")}
                        </FieldDescription>
                      </Field>
                      <Button
                        variant="outline"
                        disabled={busy || !external.trim()}
                        loading={pendingAction === "wallet"}
                        onClick={() => void run("wallet")}
                      >
                        {t("billingUi.bind")}
                      </Button>
                      {data.wallet_available !== undefined && (
                        <p>
                          {t("billingUi.walletAvailable", { credits: displayCredits(data.wallet_available) })}{" "}
                          <span className="text-xs text-muted-foreground">
                            {t("billingUi.queriedAt", { date: dateTime(data.wallet_queried_at, undefined, i18n.language) })}
                          </span>
                        </p>
                      )}
                      {data.wallet_error && (
                        <p className="text-sm text-destructive">
                          {data.wallet_error}
                        </p>
                      )}
                    </div>
                  )}
                </div>
              ) : null}
            </div>
          </ScrollArea>
          {data && member && (
            <div
              className="flex shrink-0 flex-wrap gap-2"
              data-slot="account-dialog-actions"
            >
              {userId && (
                <Button
                  nativeButton={false}
                  variant="secondary"
                  render={
                    <Link
                      to={`${CONSOLE_ROUTES.billingDetails}?view=entries&user_id=${encodeURIComponent(userId)}`}
                    />
                  }
                >
                  {t("pages.billingDetails.title")}
                </Button>
              )}
              <Button
                type="button"
                variant="secondary"
                onClick={() => {
                  setAdjustmentType("add")
                  setAdjustmentAmount("")
                  setAdjustmentReason("")
                  setAdjustOpen(true)
                }}
              >
                {t("billingUi.adjust")}
              </Button>
              {userId && (
                <Button
                  nativeButton={false}
                  variant="secondary"
                  render={
                    <Link
                      to={`${CONSOLE_ROUTES.memberAnalysis}?user_id=${encodeURIComponent(userId)}`}
                      onClick={onClose}
                    />
                  }
                >
                  {t("billingUi.analysis")}
                </Button>
              )}
            </div>
          )}
        </DialogContent>
      </Dialog>
      <Dialog
        open={adjustOpen}
        onOpenChange={(open) => {
          if (!busy) setAdjustOpen(open)
        }}
      >
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{t("billingUi.adjust")}</DialogTitle>
            <DialogDescription>
              {t("billingUi.adjustHint", { name: userLabel })}
            </DialogDescription>
          </DialogHeader>
          <form
            className="space-y-4"
            onSubmit={(event) => {
              event.preventDefault()
              if (adjustmentValid) void run("adjust")
            }}
          >
            <Field>
              <FieldLabel>{t("billingUi.adjustType")}</FieldLabel>
              <RadioGroup
                className="grid grid-cols-2 gap-3"
                value={adjustmentType}
                onValueChange={(value) =>
                  setAdjustmentType(value as "add" | "deduct")
                }
                aria-label={t("billingUi.adjustType")}
              >
                {[
                  ["add", t("billingUi.addCredits")],
                  ["deduct", t("billingUi.deductCredits")],
                ].map(([value, label]) => (
                  <FieldLabel
                    key={value}
                    htmlFor={`adjustment-type-${value}`}
                    className="min-h-9 h-auto w-full cursor-pointer rounded-md border border-input px-2.5 font-normal shadow-xs transition-[color,box-shadow] hover:bg-muted/50 has-[:focus-visible]:border-ring has-[:focus-visible]:ring-3 has-[:focus-visible]:ring-ring/50 dark:bg-input/30"
                  >
                    <RadioGroupItem
                      id={`adjustment-type-${value}`}
                      value={value}
                      disabled={busy}
                    />
                    <span>{label}</span>
                  </FieldLabel>
                ))}
              </RadioGroup>
            </Field>
            <Field>
              <FieldLabel htmlFor="adjustment-amount">{t("billingUi.creditAmount")}</FieldLabel>
              <Input
                id="adjustment-amount"
                value={adjustmentAmount}
                onChange={(event) => setAdjustmentAmount(event.target.value)}
                placeholder={t("billingUi.positiveNumber")}
                inputMode="decimal"
                disabled={busy}
                autoFocus
              />
            </Field>
            <Field>
              <FieldLabel htmlFor="adjustment-reason">{t("billingUi.adjustReason")}</FieldLabel>
              <Input
                id="adjustment-reason"
                value={adjustmentReason}
                onChange={(event) => setAdjustmentReason(event.target.value)}
                maxLength={500}
                disabled={busy}
              />
            </Field>
            <DialogFooter className="pt-2">
              <Button
                type="button"
                variant="secondary"
                disabled={busy}
                onClick={() => setAdjustOpen(false)}
              >
                {t("authUi.cancel")}
              </Button>
              <Button
                type="submit"
                variant={
                  adjustmentType === "deduct" ? "destructive" : "default"
                }
                disabled={busy || !adjustmentValid}
                loading={pendingAction === "adjust"}
              >
                {t("billingUi.confirmAdjustment")}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  )
}
