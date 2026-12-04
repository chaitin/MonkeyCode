import { useEffect, useState } from "react"
import { useTranslation } from "react-i18next"
import { useAppToast } from "@/components/animated-toast-provider"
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
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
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
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog"
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldGroup,
  FieldLabel,
  FieldSet,
} from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Switch } from "@/components/ui/switch"
import { Textarea } from "@/components/ui/textarea"
import { api } from "@/lib/api"
import { requestErrorToast } from "@/lib/request-error-toast"
import { uiError, translateMessage, type UiMessage } from "@/lib/ui-message"

const defaults = {
  url: "",
  base: "",
  bind_dn: "",
  ca: "",
  login_attribute: "uid",
  id_attribute: "entryUUID",
  name_attribute: "cn",
  email_attribute: "mail",
  filter: "(&(objectClass=inetOrgPerson)(!(pwdAccountLockedTime=*)))",
  auto_register: false,
}
const templates = {
  openldap: {
    login_attribute: defaults.login_attribute,
    id_attribute: defaults.id_attribute,
    filter: defaults.filter,
  },
  ad: {
    login_attribute: "sAMAccountName",
    id_attribute: "objectGUID",
    filter:
      "(&(objectCategory=person)(objectClass=user)(!(userAccountControl:1.2.840.113556.1.4.803:=2)))",
  },
}
const providers = [
  { value: "openldap", label: "OpenLDAP" },
  { value: "ad", label: "Active Directory" },
]
type State = { revision: number; enabled: boolean; config: typeof defaults }
type Entry = { subject: string; name: string; email: string }
type Match = {
  entry: Entry
  member_id: string
  member_name: string
  member_role: string
  member_email: string
}
const endpoint = "/api/admin/v1/ldap"
const ns = "pages.otherSettings.ldap."
const oauth = "pages.otherSettings.oauth."
const post = <T,>(action: string, body: unknown) =>
  api<T>(endpoint + "/" + action, {
    method: "POST",
    body: JSON.stringify(body),
  })

export function DirectorySettings() {
  const { t } = useTranslation()
  const { showToast } = useAppToast()
  const [state, setState] = useState<State | null>(null),
    [error, setError] = useState<UiMessage | null>(null),
    [reload, setReload] = useState(0)
  const [panel, setPanel] = useState<"config" | "bind" | "disable" | null>(
      null
    ),
    [busy, setBusy] = useState(false)
  const [cfg, setCfg] = useState(defaults),
    [password, setPassword] = useState(""),
    [sample, setSample] = useState(""),
    [replace, setReplace] = useState(false),
    [tested, setTested] = useState<Entry | null>(null)
  const [email, setEmail] = useState(""),
    [login, setLogin] = useState(""),
    [match, setMatch] = useState<Match | null>(null)
  useEffect(() => {
    const controller = new AbortController()
    api<State>(endpoint, { signal: controller.signal })
      .then(setState)
      .catch((reason) => {
        if (!controller.signal.aborted)
          setError(uiError(reason, "webUi.requestFailed"))
      })
    return () => controller.abort()
  }, [reload])
  function refresh() {
    setState(null)
    setError(null)
    setReload((n) => n + 1)
  }
  function open(next: typeof panel) {
    if (busy) return
    setPanel(next)
    setCfg(state?.revision ? state.config : defaults)
    setPassword("")
    setSample("")
    setReplace(false)
    setTested(null)
    setMatch(null)
    setEmail("")
    setLogin("")
  }
  async function submit(
    action: "test" | "save" | "disable" | "lookup" | "bind"
  ) {
    if (!state || busy || (action === "bind" && !match)) return
    setBusy(true)
    try {
      const revision = state.revision
      if (action === "test" || action === "save") {
        const body = { revision, config: cfg, password, sample, replace }
        if (action === "test") {
          setTested(null)
          setTested(await post<Entry>(action, body))
          return
        }
        await post(action, body)
      } else if (action === "disable") await post(action, { revision })
      else if (action === "lookup") {
        setMatch(null)
        setMatch(await post<Match>(action, { revision, email, login }))
        return
      } else
        await post(action, {
          revision,
          email,
          login,
          subject: match!.entry.subject,
          memberID: match!.member_id,
        })
      showToast({
        status: "success",
        title: t(
          ns +
            ({ save: "saved", disable: "disabled", bind: "bound" } as const)[
              action
            ]
        ),
      })
      setPanel(null)
      setPassword("")
      setMatch(null)
      refresh()
    } catch (reason) {
      if (action === "bind") setMatch(null)
      showToast(requestErrorToast(reason))
    } finally {
      setBusy(false)
    }
  }
  const field = (
    key:
      | "url"
      | "base"
      | "bind_dn"
      | "login_attribute"
      | "id_attribute"
      | "name_attribute"
      | "email_attribute"
      | "filter",
    label: string,
    placeholder?: string
  ) => (
    <Field key={key}>
      <FieldLabel htmlFor={"ldap-" + key}>{label}</FieldLabel>
      <Input
        id={"ldap-" + key}
        value={cfg[key]}
        placeholder={placeholder}
        required
        onChange={(e) => {
          setCfg({ ...cfg, [key]: e.target.value })
          setTested(null)
        }}
      />
    </Field>
  )
  const cancel = (
    <DialogClose
      render={<Button type="button" variant="outline" disabled={busy} />}
    >
      {t(oauth + "cancel")}
    </DialogClose>
  )
  return (
    <Card className="order-1">
      <CardHeader>
        <CardTitle>{t(ns + "title")}</CardTitle>
        <CardDescription>{t(ns + "description")}</CardDescription>
        <CardAction>
          {state && (
            <Badge variant={state.enabled ? "secondary" : "outline"}>
              {t(oauth + (state.enabled ? "enabled" : "disabled"))}
            </Badge>
          )}
        </CardAction>
      </CardHeader>
      <CardContent>
        {!state ? (
          error ? (
            <Alert variant="destructive">
              <AlertDescription>{translateMessage(t, error)}</AlertDescription>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={refresh}
              >
                {t("statistics.retry")}
              </Button>
            </Alert>
          ) : (
            <p role="status" className="text-sm text-muted-foreground">
              {t("environmentAdmin.loading")}
            </p>
          )
        ) : (
          <div className="flex flex-wrap gap-2">
            <Dialog
              open={panel === "config"}
              onOpenChange={(v) => open(v ? "config" : null)}
            >
              <DialogTrigger render={<Button variant="outline" />}>
                {t("environmentAdmin.configure")}
              </DialogTrigger>
              <DialogContent
                className="max-h-[calc(100vh-2rem)] overflow-y-auto sm:max-w-lg"
                showCloseButton={!busy}
              >
                <form
                  className="flex flex-col gap-6"
                  onSubmit={(e) => {
                    e.preventDefault()
                    void submit("save")
                  }}
                >
                  <DialogHeader>
                    <DialogTitle>{t(ns + "title")}</DialogTitle>
                    <DialogDescription>
                      {t(ns + "configHint")}
                    </DialogDescription>
                  </DialogHeader>
                  <FieldSet disabled={busy}>
                    <FieldGroup className="gap-4">
                      <Field>
                        <FieldLabel htmlFor="ldap-template">
                          {t(ns + "template")}
                        </FieldLabel>
                        <Select
                          items={providers}
                          value={
                            cfg.id_attribute.toLowerCase() === "objectguid"
                              ? "ad"
                              : "openldap"
                          }
                          disabled={busy}
                          onValueChange={(v) => {
                            if (v === "ad" || v === "openldap") {
                              setCfg({ ...cfg, ...templates[v] })
                              setTested(null)
                            }
                          }}
                        >
                          <SelectTrigger id="ldap-template">
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            {providers.map((p) => (
                              <SelectItem key={p.value} value={p.value}>
                                {p.label}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </Field>
                      {field(
                        "url",
                        t(ns + "url"),
                        "ldaps://ldap.example.org:636"
                      )}
                      {field("base", "Base DN", "ou=people,dc=example,dc=org")}
                      {field(
                        "bind_dn",
                        "Bind DN",
                        "cn=readonly,dc=example,dc=org"
                      )}
                      <Field>
                        <FieldLabel htmlFor="ldap-secret">
                          {t(ns + "password")}
                        </FieldLabel>
                        <Input
                          id="ldap-secret"
                          type="password"
                          autoComplete="new-password"
                          required={!state.revision || replace}
                          placeholder={
                            state.revision
                              ? t(oauth + "secretUpdatePlaceholder")
                              : undefined
                          }
                          value={password}
                          onChange={(e) => {
                            setPassword(e.target.value)
                            setTested(null)
                          }}
                        />
                      </Field>
                      <Field>
                        <FieldLabel htmlFor="ldap-ca">
                          {t(ns + "ca")}
                        </FieldLabel>
                        <Textarea
                          id="ldap-ca"
                          dir="ltr"
                          aria-describedby="ldap-ca-hint"
                          value={cfg.ca}
                          onChange={(e) => {
                            setCfg({ ...cfg, ca: e.target.value })
                            setTested(null)
                          }}
                        />
                        <FieldDescription id="ldap-ca-hint">
                          {t(ns + "caHint")}
                        </FieldDescription>
                      </Field>
                      <div className="grid gap-4 sm:grid-cols-2">
                        {field("login_attribute", t(oauth + "usernameField"))}
                        {field("id_attribute", t(oauth + "idField"))}
                        {field("name_attribute", t(ns + "nameField"))}
                        {field("email_attribute", t(oauth + "emailField"))}
                      </div>
                      {field("filter", t(ns + "filter"))}
                      <Field>
                        <FieldLabel htmlFor="ldap-sample">
                          {t(ns + "sample")}
                        </FieldLabel>
                        <Input
                          id="ldap-sample"
                          required
                          value={sample}
                          onChange={(e) => {
                            setSample(e.target.value)
                            setTested(null)
                          }}
                        />
                      </Field>
                      <Field orientation="horizontal">
                        <FieldContent>
                          <FieldLabel htmlFor="ldap-auto">
                            {t(
                              "pages.otherSettings.loginMethods.autoRegisterMissingUsers"
                            )}
                          </FieldLabel>
                          <FieldDescription id="ldap-auto-hint">
                            {t(ns + "autoHint")}
                          </FieldDescription>
                        </FieldContent>
                        <Switch
                          id="ldap-auto"
                          aria-describedby="ldap-auto-hint"
                          disabled={busy}
                          checked={cfg.auto_register}
                          onCheckedChange={(v) =>
                            setCfg({ ...cfg, auto_register: v })
                          }
                        />
                      </Field>
                      {!state.enabled && state.revision > 0 && (
                        <Field orientation="horizontal">
                          <FieldLabel htmlFor="ldap-replace">
                            {t(ns + "replace")}
                          </FieldLabel>
                          <Switch
                            id="ldap-replace"
                            disabled={busy}
                            checked={replace}
                            onCheckedChange={(v) => {
                              setReplace(v)
                              setTested(null)
                            }}
                          />
                        </Field>
                      )}
                    </FieldGroup>
                  </FieldSet>
                  {tested && (
                    <Alert role="status">
                      <AlertTitle>{t(ns + "tested")}</AlertTitle>
                      <AlertDescription className="break-all">
                        {[tested.name, tested.email, tested.subject].join(
                          " · "
                        )}
                      </AlertDescription>
                    </Alert>
                  )}
                  <DialogFooter>
                    {cancel}
                    <Button
                      type="button"
                      variant="outline"
                      disabled={busy}
                      onClick={(e) => {
                        if (e.currentTarget.form?.reportValidity())
                          void submit("test")
                      }}
                    >
                      {t(ns + "test")}
                    </Button>
                    <Button type="submit" disabled={busy}>
                      {t(ns + "save")}
                    </Button>
                  </DialogFooter>
                </form>
              </DialogContent>
            </Dialog>
            {state.enabled && (
              <>
                <Dialog
                  open={panel === "bind"}
                  onOpenChange={(v) => open(v ? "bind" : null)}
                >
                  <DialogTrigger render={<Button variant="outline" />}>
                    {t(ns + "bind")}
                  </DialogTrigger>
                  <DialogContent
                    showCloseButton={!busy}
                    className="max-h-[calc(100vh-2rem)] overflow-y-auto"
                  >
                    <form
                      className="flex flex-col gap-6"
                      onSubmit={(e) => {
                        e.preventDefault()
                        void submit("lookup")
                      }}
                    >
                      <DialogHeader>
                        <DialogTitle>{t(ns + "bind")}</DialogTitle>
                        <DialogDescription>
                          {t(ns + "bindHint")}
                        </DialogDescription>
                      </DialogHeader>
                      <FieldGroup>
                        <Field>
                          <FieldLabel htmlFor="ldap-member">
                            {t(ns + "memberEmail")}
                          </FieldLabel>
                          <Input
                            id="ldap-member"
                            type="email"
                            required
                            disabled={busy}
                            value={email}
                            onChange={(e) => {
                              setEmail(e.target.value)
                              setMatch(null)
                            }}
                          />
                        </Field>
                        <Field>
                          <FieldLabel htmlFor="ldap-login">
                            {t(ns + "login")}
                          </FieldLabel>
                          <Input
                            id="ldap-login"
                            required
                            disabled={busy}
                            value={login}
                            onChange={(e) => {
                              setLogin(e.target.value)
                              setMatch(null)
                            }}
                          />
                        </Field>
                      </FieldGroup>
                      {match && (
                        <Alert role="status">
                          <AlertTitle>{t(ns + "lookup")}</AlertTitle>
                          <AlertDescription className="break-all">
                            <p>
                              {t(ns + "memberEmail")}：{match.member_name} ·{" "}
                              {match.member_email} · {match.member_role}
                            </p>
                            <p>
                              LDAP：{match.entry.name} · {match.entry.email} ·{" "}
                              {match.entry.subject}
                            </p>
                          </AlertDescription>
                        </Alert>
                      )}
                      <DialogFooter>
                        {cancel}
                        {match ? (
                          <Button
                            key="confirm"
                            type="button"
                            disabled={busy}
                            onClick={() => void submit("bind")}
                          >
                            {t(ns + "confirmBind")}
                          </Button>
                        ) : (
                          <Button key="lookup" type="submit" disabled={busy}>
                            {t(ns + "lookup")}
                          </Button>
                        )}
                      </DialogFooter>
                    </form>
                  </DialogContent>
                </Dialog>
                <AlertDialog
                  open={panel === "disable"}
                  onOpenChange={(v) => open(v ? "disable" : null)}
                >
                  <AlertDialogTrigger render={<Button variant="outline" />}>
                    {t(oauth + "disable")}
                  </AlertDialogTrigger>
                  <AlertDialogContent>
                    <AlertDialogHeader>
                      <AlertDialogTitle>
                        {t(oauth + "disableDialogTitle", { name: "LDAP" })}
                      </AlertDialogTitle>
                      <AlertDialogDescription>
                        {t(ns + "disableHint")}
                      </AlertDialogDescription>
                    </AlertDialogHeader>
                    <AlertDialogFooter>
                      <AlertDialogCancel disabled={busy}>
                        {t(oauth + "cancel")}
                      </AlertDialogCancel>
                      <AlertDialogAction
                        variant="destructive"
                        disabled={busy}
                        onClick={() => void submit("disable")}
                      >
                        {t(oauth + "disable")}
                      </AlertDialogAction>
                    </AlertDialogFooter>
                  </AlertDialogContent>
                </AlertDialog>
              </>
            )}
          </div>
        )}
      </CardContent>
    </Card>
  )
}
