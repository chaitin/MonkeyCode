import { useEffect, useRef, useState } from "react"
import {
  AlertCircleIcon,
  Loading03Icon,
  LockKeyIcon,
} from "@hugeicons/core-free-icons"
import { HugeiconsIcon } from "@hugeicons/react"
import { Trans, useTranslation } from "react-i18next"
import { LocalizedError, translateMessage, uiError, type UiMessage } from "@/lib/ui-message"
import { useSearchParams } from "react-router-dom"

import { EmailAuthForm } from "@/components/email-auth-form"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog"
import { Button } from "@/components/ui/button"
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
} from "@/components/ui/card"
import { Field, FieldGroup } from "@/components/ui/field"
import { Marker, MarkerContent } from "@/components/ui/marker"
import { useAuth } from "@/hooks/use-auth"
import { api } from "@/lib/api"
import type { AuthUser } from "@/lib/auth-context"
import {
  isLocalRedirect,
  isSafeClientLaunchURL,
  webDeviceListOnCancel,
} from "@/lib/client-callback"
import { TABLE_DATE_TIME_OPTIONS } from "@/lib/date-time"

type Provider = { id: string; provider: string; name: string }
type ClientRequest = {
  request_id: string
  client: {
    client_id: string
    name: string
    redirect_uri: string
    local_redirect_origins?: string[]
  }
  authenticated: boolean
  user: AuthUser | null
  providers: Provider[]
  scopes: string[]
  consent_required: boolean
  csrf_token: string
}

const callbackErrorMessages: Record<string, string> = {
  oauth_callback: "authUi.callbackCancelled",
  provider_unavailable: "authUi.providerUnavailable",
  oauth_exchange: "authUi.oauthFailed",
  user_unavailable: "authUi.userUnavailable",
  session_failed: "authUi.sessionFailed",
}

export function ClientLoginPage() {
  const { t, i18n } = useTranslation()
  const { logout } = useAuth()
  const errorMessages: Record<string, string> = {
    ...callbackErrorMessages,
    seats_exceeded: "login.seatsExceeded",
    seats_unavailable: "login.seatsUnavailable",
  }
  const [search] = useSearchParams()
  const requestId = search.get("request_id") ?? ""
  const callbackError = search.get("error") ?? ""
  const [request, setRequest] = useState<ClientRequest | null>(null)
  const returnToDevices =
    request &&
    webDeviceListOnCancel(request.client.client_id, request.client.redirect_uri)
  const [productName, setProductName] = useState("MonkeyAI")
  const [workspaceName, setWorkspaceName] = useState("Monkey AI")
  const [hasEmailLogin, setHasEmailLogin] = useState(false)
  const [oauthSubmitting, setOauthSubmitting] = useState("")
  const [failedAvatarURL, setFailedAvatarURL] = useState("")
  const avatarURL = request?.user?.avatar_url?.trim() ?? ""
  const avatarSrc = avatarURL !== failedAvatarURL ? avatarURL : ""
  const [launchURL, setLaunchURL] = useState("")
  const [error, setError] = useState<UiMessage>("")
  const [submitting, setSubmitting] = useState(false)
  const [switchingAccount, setSwitchingAccount] = useState(false)
  const [switchDialogOpen, setSwitchDialogOpen] = useState(false)
  const [switchError, setSwitchError] = useState<UiMessage>("")
  const pendingAction = useRef<"approve" | "switch" | null>(null)
  const lastLoginAt = request?.user?.last_login_at
    ? new Date(request.user.last_login_at)
    : null
  const requestError = !requestId
    ? t(errorMessages[callbackError] ?? "authUi.missingRequest")
    : callbackError
      ? t(errorMessages[callbackError] ?? "authUi.loginFailed")
      : translateMessage(t, error)

  useEffect(() => {
    const controller = new AbortController()
    api<{ product_name: string; workspace_name: string }>(
      "/api/auth/v1/branding",
      { signal: controller.signal }
    )
      .then(({ product_name, workspace_name }) => {
        if (controller.signal.aborted) return
        setProductName(product_name.trim() || "MonkeyAI")
        setWorkspaceName(workspace_name.trim() || "Monkey AI")
      })
      .catch(() => undefined)
    return () => controller.abort()
  }, [])

  useEffect(() => {
    if (!requestId) return
    const controller = new AbortController()
    api<ClientRequest>(
      `/api/auth/v1/client-requests/${encodeURIComponent(requestId)}`,
      { signal: controller.signal }
    )
      .then(setRequest)
      .catch((reason: Error) => {
        if (!controller.signal.aborted) setError(uiError(reason, "authUi.loginFailed"))
      })
    return () => controller.abort()
  }, [requestId])

  const approve = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!request?.authenticated || pendingAction.current) return
    pendingAction.current = "approve"
    setSubmitting(true)
    setError("")
    try {
      const { launch_url } = await api<{ launch_url: string }>(
        `/api/auth/v1/client-requests/${encodeURIComponent(requestId)}/complete`,
        {
          method: "POST",
          headers: { "X-CSRF-Token": request.csrf_token },
          body: JSON.stringify({ approved_scopes: request.scopes ?? [] }),
        }
      )
      if (
        !isSafeClientLaunchURL(
          request.client.client_id,
          request.client.redirect_uri,
          launch_url,
          window.location.href,
          request.client.local_redirect_origins
        )
      ) {
        throw new LocalizedError("authUi.unsafeCallback", "授权回调地址校验失败，请从客户端重新发起登录。")
      }
      setLaunchURL(launch_url)
      window.location.assign(launch_url)
    } catch (reason) {
      setError(uiError(reason, "authUi.authorizationFailed"))
      pendingAction.current = null
    } finally {
      setSubmitting(false)
    }
  }

  const switchAccount = async () => {
    if (!request?.authenticated || pendingAction.current) return
    pendingAction.current = "switch"
    setSwitchingAccount(true)
    setError("")
    setSwitchError("")
    let loggedOut = false
    try {
      await logout()
      loggedOut = true
      setSwitchDialogOpen(false)
      setRequest(null)
      setHasEmailLogin(false)
      setOauthSubmitting("")
      setFailedAvatarURL("")
      const nextRequest = await api<ClientRequest>(
        `/api/auth/v1/client-requests/${encodeURIComponent(requestId)}`
      )
      setRequest(nextRequest)
    } catch (reason) {
      const message =
        uiError(reason, "authUi.switchFailed")
      if (loggedOut) setError(message)
      else setSwitchError(message)
    } finally {
      pendingAction.current = null
      setSwitchingAccount(false)
    }
  }

  const startLogin = (provider: Provider) => {
    if (oauthSubmitting) return
    setOauthSubmitting(provider.id)
    const query = new URLSearchParams({ request_id: requestId })
    try {
      window.location.assign(
        `/api/auth/v1/oauth/${encodeURIComponent(provider.id)}/start?${query}`
      )
    } catch (reason) {
      setOauthSubmitting("")
      setError(uiError(reason, "authUi.loginFailed"))
    }
  }

  return (
    <main className="relative flex min-h-screen items-center justify-center overflow-hidden bg-background px-4 py-12">
      <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(circle_at_50%_10%,rgb(var(--primary-rgb)/0.14),transparent_48%)]" />
      <Card className="relative w-full max-w-md gap-6 border-border/80 bg-card/95 py-6 shadow-2xl shadow-black/5 backdrop-blur">
        <CardHeader className="items-center px-8 text-center">
          <div className="mx-auto mb-5 flex max-w-full items-center justify-center gap-3">
            <img
              key={avatarURL}
              src={avatarSrc || "/monkeyai-logo.webp"}
              alt={avatarSrc ? request?.user?.name || t("authUi.userAvatar") : productName}
              width={48}
              height={48}
              className="size-12 shrink-0 rounded-md object-cover"
              onError={
                avatarSrc ? () => setFailedAvatarURL(avatarSrc) : undefined
              }
            />
          </div>
          <CardDescription className="text-base text-foreground">
            {launchURL ? (
              t("authUi.returning")
            ) : (
              <Trans
                i18nKey="authUi.workspaceLogin"
                values={{ productName, workspaceName }}
                components={{ product: <strong className="mx-1 font-semibold" />, workspace: <strong className="mx-1 font-semibold" /> }}
              />
            )}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3 px-8">
          {!request && !requestError && (
            <p
              className="flex items-center justify-center gap-2 py-5 text-sm text-muted-foreground"
              role="status"
            >
              <HugeiconsIcon
                icon={Loading03Icon}
                aria-hidden="true"
                className="size-4 animate-spin motion-reduce:animate-none"
              />
              {t("authUi.checking")}
            </p>
          )}
          {requestError && (
            <Alert>
              <HugeiconsIcon icon={AlertCircleIcon} strokeWidth={2} />
              <AlertTitle>{t("authUi.requestFailed")}</AlertTitle>
              <AlertDescription>
                {requestError === "授权请求不存在、已完成或已过期" ||
                requestError === "授权请求不存在"
                  ? t("authUi.requestExpired")
                  : requestError}
              </AlertDescription>
            </Alert>
          )}
          {request && !request.authenticated && (
            <FieldGroup className="w-full">
              <EmailAuthForm
                disabled={Boolean(oauthSubmitting)}
                hasProviders={request.providers.length > 0}
                onLoginMethodsChange={setHasEmailLogin}
                onAuthenticated={() =>
                  api<ClientRequest>(
                    `/api/auth/v1/client-requests/${encodeURIComponent(requestId)}`
                  )
                    .then(setRequest)
                    .catch((reason: Error) => setError(uiError(reason, "authUi.loginFailed")))
                }
              />
              {request.providers.length > 0 && (
                <>
                  {hasEmailLogin && (
                    <Marker variant="separator">
                      <MarkerContent>
                        {t("login.otherLoginMethods")}
                      </MarkerContent>
                    </Marker>
                  )}
                  <Field className="flex flex-col gap-3">
                    {request.providers.map((provider) => (
                      <Button
                        key={provider.id}
                        variant="outline"
                        size="lg"
                        type="button"
                        className="w-full min-w-0"
                        disabled={Boolean(oauthSubmitting)}
                        aria-busy={oauthSubmitting === provider.id}
                        aria-label={t("login.loginWith", {
                          provider: provider.name,
                        })}
                        title={provider.name}
                        onClick={() => startLogin(provider)}
                      >
                        <HugeiconsIcon
                          aria-hidden="true"
                          icon={
                            oauthSubmitting === provider.id
                              ? Loading03Icon
                              : LockKeyIcon
                          }
                          className={
                            oauthSubmitting === provider.id
                              ? "animate-spin motion-reduce:animate-none"
                              : undefined
                          }
                          strokeWidth={2}
                        />
                        <span className="truncate">{provider.name}</span>
                      </Button>
                    ))}
                  </Field>
                </>
              )}
            </FieldGroup>
          )}
          {request?.authenticated && !launchURL && (
            <form onSubmit={approve} className="space-y-8">
              <dl className="divide-y divide-input rounded-md border border-input bg-transparent text-sm shadow-xs dark:bg-input/30">
                <div className="flex items-baseline gap-3 px-5 py-2.5">
                  <dt className="w-24 shrink-0 break-words text-start text-muted-foreground">
                    {t("login.name")}
                  </dt>
                  <dd className="min-w-0 flex-1 select-text break-all text-end">
                    {request.user?.name || "—"}
                  </dd>
                </div>
                <div className="flex items-baseline gap-3 px-5 py-2.5">
                  <dt className="w-24 shrink-0 break-words text-start text-muted-foreground">
                    {t("authUi.account")}
                  </dt>
                  <dd className="min-w-0 flex-1 select-text break-all text-end">
                    {request.user?.email || "—"}
                  </dd>
                </div>
                <div className="flex items-baseline gap-3 px-5 py-2.5">
                  <dt className="w-24 shrink-0 break-words text-start text-muted-foreground">
                    {t("authUi.lastLogin")}
                  </dt>
                  <dd className="min-w-0 flex-1 select-text break-all text-end">
                    {lastLoginAt && !Number.isNaN(lastLoginAt.getTime())
                      ? lastLoginAt.toLocaleString(
                          i18n.resolvedLanguage ?? i18n.language,
                          TABLE_DATE_TIME_OPTIONS
                        )
                      : "—"}
                  </dd>
                </div>
              </dl>
              {isLocalRedirect(request.client.redirect_uri, request.client.local_redirect_origins) && (
                <p className="break-all text-sm">授权后将返回本机地址：{request.client.redirect_uri}</p>
              )}
              <div className="space-y-2">
                {request.scopes.includes("session:read") && (
                  <p className="text-sm text-muted-foreground">
                    本次授权允许工作台读取设备会话。
                  </p>
                )}
                {request.scopes.includes("session:control") && (
                  <p className="text-sm text-muted-foreground">
                    本次授权允许工作台在远程设备上创建会话并发送任务。
                  </p>
                )}
                {request.scopes.includes("files:read") && (
                  <p className="text-sm text-muted-foreground">
                    本次授权允许工作台读取获准的设备文件，用于浏览工作区目录。
                  </p>
                )}
                {request.scopes.includes("files:write") && (
                  <p className="text-sm text-muted-foreground">
                    本次授权允许工作台向设备上传附件。
                  </p>
                )}
                {request.scopes.includes("environment:manage") && (
                  <p className="text-sm text-muted-foreground">
                    本次授权允许工作台创建和管理你自己的云电脑。
                  </p>
                )}
                <Button
                  type="submit"
                  size="lg"
                  className="h-auto min-h-11 w-full cursor-pointer whitespace-normal"
                  disabled={switchingAccount}
                  loading={submitting}
                >
                  {t("authUi.approve")}
                </Button>
                {returnToDevices && (
                  <Button
                    type="button"
                    variant="ghost"
                    className="w-full"
                    disabled={submitting || switchingAccount}
                    onClick={() => location.replace(returnToDevices)}
                  >
                    取消并返回我的设备
                  </Button>
                )}
                <AlertDialog
                  open={switchDialogOpen}
                  onOpenChange={(open) => {
                    if (pendingAction.current) return
                    setSwitchDialogOpen(open)
                    if (open) setSwitchError("")
                  }}
                >
                  <AlertDialogTrigger
                    render={
                      <Button
                        type="button"
                        variant="outline"
                        size="lg"
                        className="h-auto min-h-11 w-full cursor-pointer whitespace-normal"
                        disabled={submitting || switchingAccount}
                      />
                    }
                  >
                    {t("authUi.switchAccount")}
                  </AlertDialogTrigger>
                  <AlertDialogContent>
                    <AlertDialogHeader>
                      <AlertDialogTitle>{t("authUi.switchAccount")}</AlertDialogTitle>
                    </AlertDialogHeader>
                    <AlertDialogDescription>
                      {t("authUi.switchWarning")}
                    </AlertDialogDescription>
                    {switchError && (
                      <Alert>
                        <HugeiconsIcon icon={AlertCircleIcon} strokeWidth={2} />
                        <AlertTitle>{t("authUi.logoutFailed")}</AlertTitle>
                        <AlertDescription>{translateMessage(t, switchError)}</AlertDescription>
                      </Alert>
                    )}
                    <AlertDialogFooter>
                      <AlertDialogCancel
                        type="button"
                        disabled={switchingAccount}
                      >
                        {t("authUi.cancel")}
                      </AlertDialogCancel>
                      <AlertDialogAction
                        type="button"
                        loading={switchingAccount}
                        onClick={() => void switchAccount()}
                      >
                        {t("navigation.logout")}
                      </AlertDialogAction>
                    </AlertDialogFooter>
                  </AlertDialogContent>
                </AlertDialog>
              </div>
            </form>
          )}
          {launchURL && (
            <Button
              nativeButton={false}
              render={<a href={launchURL} />}
              size="lg"
              className="w-full cursor-pointer"
            >
              {t("authUi.openApp", { name: request?.client.name ?? productName })}
            </Button>
          )}
        </CardContent>
      </Card>
    </main>
  )
}
