import { useState, type FormEvent } from "react"
import { useTranslation } from "react-i18next"
import { api } from "@/lib/api"
import { base } from "@/lib/resources"
import { loadProxies, type SystemProxy } from "@/lib/proxy-settings"
import { SystemProxySelect } from "@/components/proxy-settings"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog"
import { Field, FieldGroup, FieldLabel, FieldDescription } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { Switch } from "@/components/ui/switch"

type Kind = "vision" | "embedding"
type Config = {
  id: string; kind: Kind; model_id: string; base_url: string; protocol: string
  proxy_id: string; enabled: boolean; updated_at: string; api_key_configured: boolean
  embedding_config?: { dimension?: number }; advanced_config?: { max_output_tokens?: number; concurrency?: number }
}
const protocols = [
  { value: "openai_chat_completions", label: "OpenAI Chat Completions" },
  { value: "openai_responses", label: "OpenAI Responses" },
  { value: "anthropic", label: "Anthropic" },
]

export function KbModelSettings() {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const [kind, setKind] = useState<Kind | "concurrency">("vision")
  const [concurrency, setConcurrency] = useState({ learning_concurrency: 1, image_concurrency: 1 })
  const [items, setItems] = useState<Config[]>([])
  const [proxies, setProxies] = useState<SystemProxy[]>([])
  const [busy, setBusy] = useState(false)
  const [ready, setReady] = useState(false)
  const [error, setError] = useState("")
  const selected = items.find(item => item.kind === kind)
  async function show() {
    setOpen(true); setBusy(true); setReady(false); setError("")
    try {
      const [models, network, limits] = await Promise.all([api<{items: Config[]}>(`${base}/kb-models`), loadProxies(), api<typeof concurrency>(`${base}/kb-concurrency`)])
      setConcurrency(limits); setItems(models.items); setProxies(network); setReady(true)
    } catch (reason) { setError((reason as Error).message) }
    finally { setBusy(false) }
  }
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    setBusy(true); setError("")
    try {
      if (kind === "concurrency") {
        const saved = await api<typeof concurrency>(`${base}/kb-concurrency`, { method: "PUT", body: JSON.stringify({
          learning_concurrency: Number(form.get("learning_concurrency")),
          image_concurrency: Number(form.get("image_concurrency")),
        }) })
        setConcurrency(saved)
        setOpen(false)
        return
      }
      const saved = await api<Config>(`${base}/kb-models/${kind}`, {method: "PUT", body: JSON.stringify({
        model_id: form.get("model_id"), base_url: form.get("base_url"), api_key: form.get("api_key"),
        protocol: kind === "embedding" ? "openai_embeddings" : form.get("protocol"),
        proxy_id: String(form.get("proxyId") ?? "").replace("__direct__", ""),
        max_output_tokens: kind === "vision" ? Number(form.get("max_output_tokens")) : 0,
        enabled: form.get("enabled") === "on",
      })})
      setItems(current => [...current.filter(item => item.kind !== kind), saved])
      setOpen(false)
    } catch (reason) { setError((reason as Error).message) }
    finally { setBusy(false) }
  }
  return <>
    <Button variant="outline" onClick={() => void show()}>{t("pages.knowledgeBases.settings.title")}</Button>
    <Dialog open={open} onOpenChange={value => { if (!busy) setOpen(value) }}>
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>{t("pages.knowledgeBases.settings.title")}</DialogTitle>
          <DialogDescription>{t("pages.knowledgeBases.settings.description")}</DialogDescription>
        </DialogHeader>
        {error && <Alert variant="destructive"><AlertDescription>{error}</AlertDescription></Alert>}
        <Tabs value={kind} onValueChange={value => {setKind(value as Kind | "concurrency"); setError("")}}>
          <TabsList className="w-full">
            <TabsTrigger value="vision" disabled={busy}>{t("pages.knowledgeBases.settings.vision")}</TabsTrigger>
            <TabsTrigger value="embedding" disabled={busy}>{t("pages.models.embeddingKind")}</TabsTrigger>
            <TabsTrigger value="concurrency" disabled={busy}>{t("pages.knowledgeBases.settings.concurrency")}</TabsTrigger>
          </TabsList>
        </Tabs>
        {ready && <form key={`${kind}-${selected?.updated_at ?? ""}`} onSubmit={save} className="flex flex-col gap-5">
          {kind === "concurrency" ? <FieldGroup>
            <Field>
              <FieldLabel htmlFor="kb-learning-concurrency">{t("pages.knowledgeBases.settings.learning")}</FieldLabel>
              <Input id="kb-learning-concurrency" name="learning_concurrency" type="number" min={1} max={20} step={1} defaultValue={concurrency.learning_concurrency} required disabled={busy}/>
              <FieldDescription>{t("pages.knowledgeBases.settings.learningHint")}</FieldDescription>
            </Field>
            <Field>
              <FieldLabel htmlFor="kb-image-concurrency">{t("pages.knowledgeBases.settings.image")}</FieldLabel>
              <Input id="kb-image-concurrency" name="image_concurrency" type="number" min={1} max={20} step={1} defaultValue={concurrency.image_concurrency} required disabled={busy}/>
              <FieldDescription>{t("pages.knowledgeBases.settings.imageHint")}</FieldDescription>
            </Field>
          </FieldGroup> : <FieldGroup>
            <FieldGroup className={kind === "vision" ? "grid gap-4 sm:grid-cols-2" : undefined}>
              <Field><FieldLabel htmlFor="kb-model-name">{t("pages.models.modelId")}</FieldLabel><Input id="kb-model-name" name="model_id" defaultValue={selected?.model_id ?? ""} required maxLength={1024} disabled={busy}/></Field>
              {kind === "vision" && <Field><FieldLabel>{t("pages.models.protocol")}</FieldLabel><Select name="protocol" items={protocols} defaultValue={selected?.protocol ?? protocols[0].value} disabled={busy}><SelectTrigger className="w-full"><SelectValue/></SelectTrigger><SelectContent><SelectGroup>{protocols.map(p => <SelectItem key={p.value} value={p.value} label={p.label}>{p.label}</SelectItem>)}</SelectGroup></SelectContent></Select></Field>}
            </FieldGroup>
            <FieldGroup className="grid sm:grid-cols-2">
              <Field><FieldLabel htmlFor="kb-model-url">{t("pages.models.baseUrl")}</FieldLabel><Input id="kb-model-url" name="base_url" type="url" placeholder="https://api.example.com/v1" defaultValue={selected?.base_url ?? ""} required disabled={busy}/></Field>
              <Field><FieldLabel htmlFor="kb-model-key">{t("pages.models.apiKey")}</FieldLabel><Input id="kb-model-key" name="api_key" type="password" autoComplete="new-password" required={!selected?.api_key_configured} placeholder={selected?.api_key_configured ? t("pages.knowledgeBases.settings.keepKey") : ""} disabled={busy}/></Field>
            </FieldGroup>
            {kind === "embedding" && <FieldDescription>{t("pages.knowledgeBases.settings.embeddingHint")}{selected?.embedding_config?.dimension ? ` (${selected.embedding_config.dimension})` : ""}</FieldDescription>}
            <Field orientation="horizontal" className="justify-between">
              <FieldLabel htmlFor="kb-model-enabled">{t("pages.models.enable")}</FieldLabel>
              <Switch id="kb-model-enabled" name="enabled" defaultChecked={selected?.enabled ?? true} disabled={busy}/>
            </Field>
            <details><summary>{t("pages.models.advancedOptions")}</summary><FieldGroup className="pt-4">
              {kind === "vision" && <>
                <Field><FieldLabel htmlFor="kb-model-output">{t("pages.models.maxOutputTokens")}</FieldLabel><Input id="kb-model-output" name="max_output_tokens" type="number" min={1} max={65536} defaultValue={selected?.advanced_config?.max_output_tokens ?? 8192} required disabled={busy}/></Field>
              </>}
              <Field><FieldLabel htmlFor="kb-model-proxy">{t("pages.models.networkProxy")}</FieldLabel><SystemProxySelect id="kb-model-proxy" selected={selected?.proxy_id ?? ""} proxies={proxies}/></Field>
            </FieldGroup></details>
          </FieldGroup>}
          <DialogFooter><Button type="button" variant="outline" disabled={busy} onClick={() => setOpen(false)}>{t("pages.models.cancel")}</Button><Button type="submit" disabled={busy}>{busy ? t("resources.saving") : t("pages.models.save")}</Button></DialogFooter>
        </form>}
      </DialogContent>
    </Dialog>
  </>
}
