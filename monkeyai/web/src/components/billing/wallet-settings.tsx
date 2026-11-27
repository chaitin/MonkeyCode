import { useState, type FormEvent } from "react"
import { useTranslation } from "react-i18next"
import { Button } from "@/components/ui/button"
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { ApiError } from "@/lib/api"
import { LocalizedError, uiError, type UiMessage } from "@/lib/ui-message"
import { LocalizedMessage } from "@/components/localized-message"
import { dateTime, type WalletInfo } from "@/lib/billing"

const certificates = [
  {
    key: "certificate",
    label: "billingUi.certificate",
    accept: ".crt,.pem",
  },
  {
    key: "private_key",
    label: "billingUi.privateKey",
    accept: ".key,.pem",
  },
  {
    key: "ca_certificate",
    label: "billingUi.caCertificate",
    accept: ".crt,.pem",
  },
] as const

export type WalletInput = {
  base_url: string
  app_id: number
  certificate: string
  private_key: string
  ca_certificate: string
}

export function WalletSettings({
  info,
  busy,
  onSave,
}: {
  info: WalletInfo
  busy: boolean
  onSave: (input: WalletInput) => Promise<boolean>
}) {
  const { t, i18n } = useTranslation()
  const [baseURL, setBaseURL] = useState(info.base_url ?? "")
  const [appID, setAppID] = useState(info.app_id?.toString() ?? "")
  const [files, setFiles] = useState<
    Partial<Record<(typeof certificates)[number]["key"], File>>
  >({})
  const [error, setError] = useState<UiMessage>("")
  const [saving, setSaving] = useState(false)
  const validID =
    /^\d+$/.test(appID) && Number(appID) >= 1 && Number(appID) <= 999
  const dirty =
    baseURL.trim() !== (info.base_url ?? "") ||
    appID !== (info.app_id?.toString() ?? "") ||
    Object.values(files).some(Boolean)
  const complete =
    validWalletURL(baseURL) &&
    validID &&
    (info.credentials_configured || certificates.every(({ key }) => files[key]))

  const certificateField = ({
    key,
    label,
    accept,
  }: (typeof certificates)[number]) => (
    <Field key={key}>
      <FieldLabel htmlFor={`billing-wallet-${key}`}>{t(label)}</FieldLabel>
      <Input
        id={`billing-wallet-${key}`}
        type="file"
        accept={accept}
        required={!info.credentials_configured}
        onChange={(event) => {
          setFiles((previous) => ({
            ...previous,
            [key]: event.target.files?.[0],
          }))
          setError("")
        }}
      />
    </Field>
  )

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const form = event.currentTarget
    if (!complete || saving || busy) return
    setSaving(true)
    setError("")
    try {
      const input: WalletInput = {
        base_url: baseURL.trim(),
        app_id: Number(appID),
        certificate: "",
        private_key: "",
        ca_certificate: "",
      }
      for (const { key, label } of certificates) {
        const file = files[key]
        if (!file) continue
        if (file.size === 0 || file.size > 64 * 1024) {
          throw new LocalizedError("billingUi.certificateSize", "Certificate must be between 1 byte and 64 KiB", { field: label })
        }
        input[key] = await file.text().catch(() => {
          throw new LocalizedError("billingUi.certificateRead", "Could not read certificate", { field: label })
        })
        if (!input[key].trim()) throw new LocalizedError("billingUi.certificateEmpty", "Certificate is empty", { field: label })
      }
      if (await onSave(input)) {
        form.reset()
        setFiles({})
      }
    } catch (e) {
      if (!(e instanceof ApiError)) setError(uiError(e, "webUi.requestFailed"))
    } finally {
      setSaving(false)
    }
  }

  return (
    <form
      onSubmit={(event) => void submit(event)}
      className="space-y-4 text-sm"
      aria-label={t("billingUi.walletConfig")}
    >
      {info.certificate_expires_at && (
        <p className="text-xs text-muted-foreground">
          {t("billingUi.certificateExpires", { date: dateTime(info.certificate_expires_at, undefined, i18n.language) })}
        </p>
      )}
      {info.source === "environment" && (
        <p className="text-xs text-muted-foreground">
          {t("billingUi.environmentConfig")}
        </p>
      )}
      {info.error && (
        <p role="alert" className="text-destructive">
          {info.error}
        </p>
      )}
      <fieldset
        disabled={busy || saving}
        className="space-y-4 disabled:opacity-60"
      >
        <Field>
          <FieldLabel htmlFor="billing-wallet-url">Base URL</FieldLabel>
          <Input
            id="billing-wallet-url"
            type="url"
            autoComplete="off"
            spellCheck={false}
            required
            placeholder="https://baizhi.cloud"
            value={baseURL}
            aria-invalid={!!baseURL && !validWalletURL(baseURL)}
            aria-describedby={
              baseURL && !validWalletURL(baseURL)
                ? "billing-wallet-url-hint"
                : undefined
            }
            onChange={(event) => setBaseURL(event.target.value)}
          />
          {baseURL && !validWalletURL(baseURL) && (
            <FieldDescription id="billing-wallet-url-hint">
              {t("billingUi.urlHint")}
            </FieldDescription>
          )}
        </Field>
        <Field>
          <FieldLabel htmlFor="billing-wallet-app">App ID</FieldLabel>
          <Input
            id="billing-wallet-app"
            inputMode="numeric"
            autoComplete="off"
            required
            value={appID}
            aria-invalid={!!appID && !validID}
            aria-describedby={
              appID && !validID ? "billing-wallet-app-hint" : undefined
            }
            onChange={(event) => setAppID(event.target.value)}
          />
          {appID && !validID && (
            <FieldDescription id="billing-wallet-app-hint">
              {t("billingUi.appIdHint")}
            </FieldDescription>
          )}
        </Field>
        {certificates.slice(2).map(certificateField)}
        {certificates.slice(0, 2).map(certificateField)}
        {(dirty || saving) && (
          <Button type="submit" variant="outline" disabled={!complete}>
            {t(saving ? "resources.saving" : "pages.billingSettings.save")}
          </Button>
        )}
      </fieldset>
      {error && (
        <p role="alert" className="text-destructive">
          <LocalizedMessage message={typeof error === "string" ? error : { ...error, values: { ...error.values, field: t(String(error.values?.field ?? "")) } }} />
        </p>
      )}
    </form>
  )
}

function validWalletURL(value: string) {
  try {
    const url = new URL(value.trim())
    return (
      /^https:\/\/[^/?#@\\\s]+\/?$/i.test(value.trim()) &&
      url.protocol === "https:" &&
      !!url.hostname &&
      !url.username &&
      !url.password &&
      url.pathname === "/" &&
      !url.search &&
      !url.hash &&
      url.port !== "0"
    )
  } catch {
    return false
  }
}
