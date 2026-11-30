import { useState, type FormEvent } from "react"
import { useTranslation } from "react-i18next"
import { Button } from "@/components/ui/button"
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
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemTitle,
} from "@/components/ui/item"
import { Textarea } from "@/components/ui/textarea"
import { ApiError } from "@/lib/api"
import { translateMessage, uiError, type UiMessage } from "@/lib/ui-message"

const labels = "pages.otherSettings.email"
const domainLabel = /^[\p{L}\p{N}](?:[\p{L}\p{N}-]{0,61}[\p{L}\p{N}])?$/u

export function RegistrationDomainAllowlist({
  domains,
  onSave,
}: {
  domains: string[]
  onSave: (domains: string[]) => Promise<void>
}) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const [draft, setDraft] = useState("")
  const [invalidLine, setInvalidLine] = useState<number | null>(null)
  const [failure, setFailure] = useState<UiMessage>("")
  const [saving, setSaving] = useState(false)
  const updateOpen = (next: boolean) => {
    if (saving) return
    if (next) {
      setDraft(domains.join("\n"))
      setInvalidLine(null)
      setFailure("")
    }
    setOpen(next)
  }
  const save = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (saving) return
    const unique = new Set<string>()
    const sourceLines: number[] = []
    for (const [i, raw] of draft.split("\n").entries()) {
      const domain = raw.trim().toLowerCase()
      if (!domain) continue
      const parts = domain.split(".")
      if (
        domain.length > 253 ||
        parts.length < 2 ||
        !parts.every((part) => domainLabel.test(part)) ||
        /^\d+$/.test(parts[parts.length - 1])
      ) {
        setInvalidLine(i + 1)
        return
      }
      if (!unique.has(domain)) {
        unique.add(domain)
        sourceLines.push(i + 1)
      }
    }
    setSaving(true)
    setFailure("")
    try {
      await onSave([...unique])
      setOpen(false)
    } catch (e) {
      const line =
        e instanceof ApiError &&
        e.status === 400 &&
        typeof e.details === "object" &&
        e.details &&
        "line" in e.details
          ? e.details.line
          : null
      if (typeof line === "number" && sourceLines[line - 1])
        setInvalidLine(sourceLines[line - 1])
      else setFailure(uiError(e, "webUi.requestFailed"))
    } finally {
      setSaving(false)
    }
  }
  return (
    <Dialog open={open} onOpenChange={updateOpen}>
      <Item variant="outline">
        <ItemContent className="min-w-0">
          <ItemTitle>{t(labels + ".registrationDomainAllowlist")}</ItemTitle>
          <ItemDescription className="line-clamp-none break-words">
            {domains.length ? (
              <bdi dir="ltr">{domains.join(", ")}</bdi>
            ) : (
              t(labels + ".notConfigured")
            )}
          </ItemDescription>
        </ItemContent>
        <ItemActions>
          <DialogTrigger render={<Button type="button" variant="secondary" />}>
            {t(labels + ".configure")}
          </DialogTrigger>
        </ItemActions>
      </Item>
      <DialogContent
        className="sm:max-w-lg"
        closeLabel={t("common.close")}
        showCloseButton={!saving}
      >
        <DialogHeader>
          <DialogTitle>
            {t(labels + ".registrationDomainAllowlist")}
          </DialogTitle>
          <DialogDescription>{t(labels + ".domainHint")}</DialogDescription>
        </DialogHeader>
        <form onSubmit={save} className="space-y-4">
          <Textarea
            disabled={saving}
            className="field-sizing-fixed max-h-[40dvh] min-h-36 font-mono"
            dir="ltr"
            rows={6}
            spellCheck={false}
            autoCapitalize="none"
            autoComplete="off"
            aria-label={t(labels + ".registrationDomainAllowlist")}
            aria-invalid={invalidLine !== null}
            aria-describedby={
              invalidLine !== null ? "registration-domain-error" : undefined
            }
            placeholder={"example.com\ncompany.org"}
            value={draft}
            onChange={(e) => {
              setDraft(e.target.value)
              setInvalidLine(null)
              setFailure("")
            }}
          />
          {invalidLine !== null && (
            <p
              id="registration-domain-error"
              role="alert"
              className="text-sm text-destructive"
            >
              {t(labels + ".invalidDomainLine", { line: invalidLine })}
            </p>
          )}
          {failure && (
            <p role="alert" className="text-sm text-destructive">
              {translateMessage(t, failure)}
            </p>
          )}
          <DialogFooter>
            <DialogClose
              disabled={saving}
              render={<Button type="button" variant="outline" />}
            >
              {t(labels + ".cancel")}
            </DialogClose>
            <Button
              type="submit"
              loading={saving}
              disabled={saving || draft === domains.join("\n")}
            >
              {t(labels + ".save")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
