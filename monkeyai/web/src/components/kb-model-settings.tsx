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
const protocols = ["openai_chat_completions", "openai_responses", "anthropic"]

export function KbModelSettings() {
  const { i18n } = useTranslation()
  const zh = i18n.language.startsWith("zh")
  const label = (cn: string, en: string) => zh ? cn : en
  const [open, setOpen] = useState(false)
  const [kind, setKind] = useState<Kind>("vision")
  const [items, setItems] = useState<Config[]>([])
  const [proxies, setProxies] = useState<SystemProxy[]>([])
  const [busy, setBusy] = useState(false)
  const [ready, setReady] = useState(false)
  const [error, setError] = useState("")
  const selected = items.find(item => item.kind === kind)
  async function show() {
    setOpen(true); setBusy(true); setReady(false); setError("")
    try {
      const [models, network] = await Promise.all([api<{items: Config[]}>(`${base}/kb-models`), loadProxies()])
      setItems(models.items); setProxies(network); setReady(true)
    } catch (reason) { setError((reason as Error).message) }
    finally { setBusy(false) }
  }
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    setBusy(true); setError("")
    try {
      const saved = await api<Config>(`${base}/kb-models/${kind}`, {method: "PUT", body: JSON.stringify({
        model_id: form.get("model_id"), base_url: form.get("base_url"), api_key: form.get("api_key"),
        protocol: kind === "embedding" ? "openai_embeddings" : form.get("protocol"),
        proxy_id: String(form.get("proxyId") ?? "").replace("__direct__", ""),
        max_output_tokens: kind === "vision" ? Number(form.get("max_output_tokens")) : 0,
        concurrency: kind === "vision" ? Number(form.get("concurrency")) : undefined,
        enabled: form.get("enabled") === "on",
      })})
      setItems(current => [...current.filter(item => item.kind !== kind), saved])
      setOpen(false)
    } catch (reason) { setError((reason as Error).message) }
    finally { setBusy(false) }
  }
  return <>
    <Button variant="outline" onClick={() => void show()}>{label("模型配置", "Model settings")}</Button>
    <Dialog open={open} onOpenChange={value => { if (!busy) setOpen(value) }}>
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>{label("知识库模型配置", "Knowledge base models")}</DialogTitle>
          <DialogDescription>{label("配置知识库视觉模型及最新的系统向量模型。", "Configure the knowledge base vision model and latest system embedding model.")}</DialogDescription>
        </DialogHeader>
        {error && <Alert variant="destructive"><AlertDescription>{error}</AlertDescription></Alert>}
        <Tabs value={kind} onValueChange={value => {setKind(value as Kind); setError("")}}>
          <TabsList className="w-full">
            <TabsTrigger value="vision" disabled={busy}>{label("视觉模型", "Vision model")}</TabsTrigger>
            <TabsTrigger value="embedding" disabled={busy}>{label("向量模型", "Embedding model")}</TabsTrigger>
          </TabsList>
        </Tabs>
        {ready && <form key={`${kind}-${selected?.updated_at ?? ""}`} onSubmit={save} className="flex flex-col gap-5">
          <FieldGroup>
            <Field><FieldLabel htmlFor="kb-model-name">{label("模型名称", "Model name")}</FieldLabel><Input id="kb-model-name" name="model_id" defaultValue={selected?.model_id ?? ""} required maxLength={1024} disabled={busy}/></Field>
            <FieldGroup className="grid sm:grid-cols-2">
              <Field><FieldLabel htmlFor="kb-model-url">Base URL</FieldLabel><Input id="kb-model-url" name="base_url" type="url" placeholder="https://api.example.com/v1" defaultValue={selected?.base_url ?? ""} required disabled={busy}/></Field>
              <Field><FieldLabel htmlFor="kb-model-key">{label("密钥", "API key")}</FieldLabel><Input id="kb-model-key" name="api_key" type="password" autoComplete="new-password" required={!selected?.api_key_configured} placeholder={selected?.api_key_configured ? label("已配置，留空保留", "Configured; leave blank to keep") : ""} disabled={busy}/></Field>
            </FieldGroup>
            {kind === "embedding" && <FieldDescription>{label("保存时自动检测向量维度。更换模型会重新学习使用该模型的知识库。", "Saving detects dimensions. Changing the model rebuilds vectors for knowledge bases using it.")}{selected?.embedding_config?.dimension ? ` (${selected.embedding_config.dimension})` : ""}</FieldDescription>}
            <Field orientation="horizontal" className="justify-between">
              <FieldLabel htmlFor="kb-model-enabled">{label("启用模型", "Enable model")}</FieldLabel>
              <Switch id="kb-model-enabled" name="enabled" defaultChecked={selected?.enabled ?? true} disabled={busy}/>
            </Field>
            <details><summary>{label("高级选项", "Advanced options")}</summary><FieldGroup className="pt-4">
              {kind === "vision" && <>
                <Field><FieldLabel>{label("协议", "Protocol")}</FieldLabel><Select name="protocol" defaultValue={selected?.protocol ?? protocols[0]} disabled={busy}><SelectTrigger className="w-full"><SelectValue/></SelectTrigger><SelectContent><SelectGroup>{protocols.map(p => <SelectItem key={p} value={p}>{p}</SelectItem>)}</SelectGroup></SelectContent></Select></Field>
                <Field><FieldLabel htmlFor="kb-model-concurrency">{label("图片识别并发数", "Image recognition concurrency")}</FieldLabel><Input id="kb-model-concurrency" name="concurrency" type="number" min={1} max={10} step={1} defaultValue={selected?.advanced_config?.concurrency ?? 1} required disabled={busy}/><FieldDescription>{label("默认 1，最多 10。调高可加快多图识别，请按模型服务的限流额度设置。", "Default 1, maximum 10. Increase to process images faster, within your model provider’s rate limits.")}</FieldDescription></Field>
                <Field><FieldLabel htmlFor="kb-model-output">{label("最大输出 Token", "Maximum output tokens")}</FieldLabel><Input id="kb-model-output" name="max_output_tokens" type="number" min={1} max={65536} defaultValue={selected?.advanced_config?.max_output_tokens ?? 8192} required disabled={busy}/></Field>
              </>}
              <Field><FieldLabel htmlFor="kb-model-proxy">{label("网络代理", "Network proxy")}</FieldLabel><SystemProxySelect id="kb-model-proxy" selected={selected?.proxy_id ?? ""} proxies={proxies}/></Field>
            </FieldGroup></details>
          </FieldGroup>
          <DialogFooter><Button type="button" variant="outline" disabled={busy} onClick={() => setOpen(false)}>{label("取消", "Cancel")}</Button><Button type="submit" disabled={busy}>{busy ? label("保存中…", "Saving…") : label("保存", "Save")}</Button></DialogFooter>
        </form>}
      </DialogContent>
    </Dialog>
  </>
}
