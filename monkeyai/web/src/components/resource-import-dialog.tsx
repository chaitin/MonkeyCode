import { useEffect, useMemo, useRef, useState, type InputHTMLAttributes } from "react"
import { api, ApiError } from "@/lib/api"
import { useTranslation } from "react-i18next"
import { translateMessage, uiError, type UiMessage } from "@/lib/ui-message"
import { defaultSections, designSummary, sectionDigests, successfulSections, type Discovery, type ImportResult, type ImportSection, type SectionPlan } from "@/lib/design-import"
import { archiveDirectory, clientChunksComplete, createUpload, matchArchives, sortArchives, uploadArchives, uploadBase, uploadedFileBytes, validateSelection, type ResourceUpload, type StagedArchive, type UploadProgress } from "@/lib/resource-upload"
import { ClientDistributionSettings, distributionBase, type ClientPreview } from "@/components/client-distribution-settings"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"

const base = "/api/admin/v1/resource-imports"
const actions = { create: "importUi.create", update: "importUi.update", skip: "importUi.skip", retain: "importUi.retain", retire: "importUi.retire", restore: "importUi.restore" } as const
const types = { skill: "importUi.skill", rule: "importUi.rule", connector: "importUi.connector", expert: "importUi.expert" } as const

type Change = {
  type: string
  slug: string
  name: string
  action: keyof typeof actions
  warnings?: string[]
  source_sha256?: string
  storage_sha256?: string
}
type Preview = {
  publisher: string
  release_id: string
  version: number
  package_sha256: string
  plan_digest: string
  changes: Change[]
  ignored_static: string[]
  already_imported: boolean
  sections?: ImportSection[]
  section_plans?: Partial<Record<ImportSection, SectionPlan>>
}
type Phase = "idle" | "packing" | "uploading" | "checking" | "previewing" | "applying" | "discarding"

function sizeLabel(size: number) {
  if (size < 1024) return `${size} B`
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KiB`
  return `${(size / 1024 / 1024).toFixed(2)} MiB`
}
function message(reason: unknown) { return uiError(reason, "importUi.failed") }

export function ResourceImportDialog({ initialUpload, onClose, onChanged, onImported }: {
  initialUpload: ResourceUpload | null
  onClose: () => void
  onChanged: () => void
  onImported: () => void
}) {
  const { t } = useTranslation()
  const [files, setFiles] = useState<File[]>([])
  const [upload, setUpload] = useState(initialUpload)
  const [preview, setPreview] = useState<Preview | null>(null)
  const [clientPreview, setClientPreview] = useState<ClientPreview | null>(null)
  const [discovery, setDiscovery] = useState<Discovery | null>(null)
  const [sections, setSections] = useState<ImportSection[]>([])
  const [result, setResult] = useState<ImportResult | null>(null)
  const [stale, setStale] = useState(false)
  const [phase, setPhase] = useState<Phase>(initialUpload?.status === "ready" ? "previewing" : "idle")
  const [sourceActionLabel, setSourceActionLabel] = useState<string | null>(null)
  const [error, setError] = useState<UiMessage>("")
  const [notice, setNotice] = useState<UiMessage>(initialUpload?.status === "uploading" && !clientChunksComplete(initialUpload) ? { key: "importUi.resumeHint" } : "")
  const [progress, setProgress] = useState<UploadProgress>({ chunks: initialUpload?.chunks ?? [], index: -1, loaded: 0 })
  const [modes, setModes] = useState<Record<string, string>>({})
  const [confirmed, setConfirmed] = useState(false)
  const [normalization, setNormalization] = useState(false)
  const [typeFilter, setTypeFilter] = useState("all")
  const [actionFilter, setActionFilter] = useState("changed")
  const archiveInputRef = useRef<HTMLInputElement>(null)
  const directoryInputRef = useRef<HTMLInputElement>(null)
  const cleanupRef = useRef<StagedArchive["cleanup"]>(undefined)
  const controllerRef = useRef<AbortController | null>(null)
  const busy = phase !== "idle"
  const canPreview = upload && (upload.status === "ready" || clientChunksComplete(upload))
  const sourceButtonLabel = canPreview ? "importUi.preview" : upload ? "importUi.resumePreview" : "importUi.uploadPreview"

  useEffect(() => () => {
    controllerRef.current?.abort()
    if (cleanupRef.current) void cleanupRef.current().catch(() => {})
  }, [])

  useEffect(() => {
    if (initialUpload?.status !== "ready" || initialUpload.purpose === "client") return
    const controller = new AbortController()
    controllerRef.current = controller
    void api<Discovery>(`${base}/preview`, { method: "POST", signal: controller.signal, body: JSON.stringify({ upload_id: initialUpload.id, discover_only: true }) })
      .then((value) => { setDiscovery(value); setSections(defaultSections(value)) })
      .catch((reason: unknown) => { if (!controller.signal.aborted) setError(message(reason)) })
      .finally(() => { if (!controller.signal.aborted) setPhase("idle") })
    return () => controller.abort()
  }, [initialUpload])

  const selectionError = useMemo(() => {
    if (!files.length) return ""
    try {
      validateSelection(files)
      if (upload && !matchArchives(files, upload.files)) return { key: "importUi.fileMismatch" }
      return ""
    } catch (reason) { return message(reason) }
  }, [files, upload])
  const listedFiles = upload?.files ?? files
  const total = upload?.total_size ?? files.reduce((sum, file) => sum + file.size, 0)
  const fileBytes = uploadedFileBytes(listedFiles, upload?.chunk_size ?? 64 * 1024 * 1024, progress)
  const uploaded = fileBytes.reduce((sum, size) => sum + size, 0)
  const percent = total ? Math.min(100, Math.floor(uploaded / total * 100)) : 0
  const step = preview || clientPreview ? 2 : upload || busy ? 1 : 0
  const needsNormalization = preview?.changes.some((item) => item.type === "skill" && item.action !== "retain" && (item.warnings?.length ?? 0) > 0)
  const filteredChanges = preview?.changes.filter((item) => (typeFilter === "all" || item.type === typeFilter) && (actionFilter === "all" || (actionFilter === "changed" ? item.action !== "skip" : item.action === actionFilter))) ?? []
  const retired = preview?.changes.filter((item) => item.action === "retire").length ?? 0
  const design = designSummary(preview?.section_plans)
  const knowledge = preview?.section_plans?.knowledge?.knowledge
  const allDone = Boolean(preview?.already_imported) || Boolean(result && successfulSections(result)) || Boolean(preview?.section_plans && Object.values(preview.section_plans).every((plan) => plan.already_imported))
  const selectSection = (section: ImportSection, checked: boolean) => {
    setSections((current) => checked ? [...current.filter((value) => value !== section), section] : current.filter((value) => value !== section))
    setStale(true)
    setConfirmed(false)
    setResult(null)
  }

  const cleanupStaged = () => {
    const cleanup = cleanupRef.current
    cleanupRef.current = undefined
    if (cleanup) void cleanup().catch(() => {})
  }
  const close = () => {
    if (phase === "applying" || phase === "packing" || phase === "discarding") return
    controllerRef.current?.abort()
    onChanged()
    onClose()
  }
  const selectFiles = (selected: File[], append = false) => {
    if (busy || (upload && upload.status !== "uploading")) return
    cleanupStaged()
    const next = append ? [...new Map([...files, ...selected].map((file) => [file.name, file])).values()] : selected
    setFiles(sortArchives(next))
    setError("")
    setNotice("")
  }
  const selectDirectory = async (list: FileList) => {
    setPhase("packing")
    setError("")
    setNotice("")
    cleanupStaged()
    try {
      const staged = await archiveDirectory(list)
      cleanupRef.current = staged.cleanup
      setFiles([staged.file])
    } catch (reason) { setError(message(reason)) }
    finally { setPhase("idle") }
  }
  const options = (confirm = false) => ({ authorization_modes: modes, accept_normalization: normalization, confirm_final: confirm })

  const run = async (apply: boolean) => {
    if (busy) return
    const controller = new AbortController()
    controllerRef.current = controller
    setError("")
    setNotice("")
    try {
      let current = upload
      if (apply) {
        if (current?.purpose === "client" && clientPreview) {
          setPhase("applying")
          await api(distributionBase + "/publish", { method: "POST", signal: controller.signal, body: JSON.stringify({upload_id: current.id, package_sha256: clientPreview.package_sha256, revision: clientPreview.revision}) })
          setClientPreview(null);setUpload(null);setFiles([]);setNotice({key:"distributionUi.published"});onChanged();return
        }
        if (!current || !preview || stale) return
        setPhase("applying")
        const outcome = await api<ImportResult>(base, { method: "POST", signal: controller.signal, body: JSON.stringify({ upload_id: current.id, sections: preview.sections, section_plan_digests: sectionDigests(preview.section_plans ?? {}), options: preview.sections?.includes("agent") ? options(true) : { confirm_final: true, authorization_modes: {}, accept_normalization: false }, package_sha256: preview.package_sha256, plan_digest: preview.plan_digest }) })
        setResult(outcome)
        setConfirmed(false)
        setStale(!successfulSections(outcome))
        setNotice(outcome.warning ?? { key: successfulSections(outcome) ? "importUi.importedNotice" : "importUi.partialNotice" })
        onChanged()
        return
      }
      if (!current || current.status === "uploading") {
        setPhase("uploading")
        if (!current) {
          current = await createUpload(files, controller.signal)
          setUpload(current)
          onChanged()
        } else {
          current = await api<ResourceUpload>(`${uploadBase}/${current.id}`, { signal: controller.signal })
          if (current.status === "imported") { onImported(); return }
          setUpload(current)
        }
        setProgress({ chunks: current.chunks, index: -1, loaded: 0 })
        if (current.status === "uploading" && (files.length || !clientChunksComplete(current))) {
          current = await uploadArchives(current, files, controller.signal, setProgress)
          setUpload(current)
        }
        if (current.status === "uploading" && current.purpose !== "client") {
          setPhase("checking")
          current = await api<ResourceUpload>(`${uploadBase}/${current.id}/complete`, { method: "POST", signal: controller.signal })
          setUpload(current)
          onChanged()
        }
      }
      setPhase("previewing")
      if (current.purpose === "client") {
        const p = await api<ClientPreview>(distributionBase + "/preview", {method: "POST", signal: controller.signal, body: JSON.stringify({ upload_id: current.id })})
        setClientPreview(p);setNotice({key:"distributionUi.previewReady"});return
      }
      if (!discovery) {
        const found = await api<Discovery>(`${base}/preview`, { method: "POST", signal: controller.signal, body: JSON.stringify({ upload_id: current.id, discover_only: true }) })
        setDiscovery(found)
        setSections(defaultSections(found))
        setNotice({ key: "importUi.selectSectionsHint" })
        return
      }
      if (!sections.length) { setError({ key: "importUi.selectSection" }); return }
      const nextOptions = sections.includes("agent") ? options() : { authorization_modes: {}, accept_normalization: false, confirm_final: false }
      const result = await api<Preview>(`${base}/preview`, { method: "POST", signal: controller.signal, body: JSON.stringify({ upload_id: current.id, sections, options: nextOptions }) })
      setPreview(result)
      setResult(null)
      setStale(false)
      setConfirmed(false)
    } catch (reason) {
      if (controller.signal.aborted) setNotice({ key: "importUi.pausedNotice" })
      else {
        setError(message(reason))
        if (reason instanceof ApiError && reason.details && typeof reason.details === "object" && "sections" in reason.details) setResult(reason.details as ImportResult)
      }
      if (apply) { setClientPreview(null); setStale(true); setConfirmed(false) }
      onChanged()
    } finally {
      setProgress((value) => ({ ...value, index: -1, loaded: 0 }))
      setPhase("idle")
      setSourceActionLabel(null)
    }
  }

  const restart = async () => {
    if (busy) return
    setPhase("discarding")
    setError("")
    try {
      if (upload) await api(`${uploadBase}/${upload.id}`, { method: "DELETE" })
      cleanupStaged()
      setUpload(null)
      setFiles([])
      setPreview(null)
      setClientPreview(null)
      setDiscovery(null)
      setSections([])
      setResult(null)
      setStale(false)
      setProgress({ chunks: [], index: -1, loaded: 0 })
      setConfirmed(false)
      setNormalization(false)
      setModes({})
      setNotice("")
      onChanged()
    } catch (reason) { setError(message(reason)) }
    finally { setPhase("idle") }
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open) close() }}>
      <DialogContent className={`max-h-[90vh] overflow-y-auto ${preview ? "sm:max-w-3xl" : "sm:max-w-xl"}`} closeLabel={t("common.close")}>
        <DialogHeader>
          <DialogTitle>{t("importUi.title")}</DialogTitle>
          <p className="text-sm text-muted-foreground">{t("importUi.supportedFiles")} {t("importUi.clientFiles")}</p>
        </DialogHeader>
        <ol aria-label={t("importUi.steps")} className="grid gap-3 text-sm sm:grid-cols-3">
          {["importUi.chooseFiles", "importUi.uploadParse", "importUi.confirm"].map((label, index) => <li key={label} aria-current={step === index ? "step" : undefined} className={`flex items-center gap-2 ${step === index ? "font-medium text-foreground" : "text-muted-foreground"}`}><span className={`flex size-6 shrink-0 items-center justify-center rounded-full border ${step === index ? "border-primary bg-primary text-primary-foreground" : ""}`}>{index + 1}</span>{t(label)}</li>)}
        </ol>
        {!upload && !files.length && <ClientDistributionSettings />}
        {!preview && !clientPreview && <>
          <Input ref={archiveInputRef} type="file" multiple className="hidden" aria-label={t("importUi.chooseZip")} disabled={busy} onChange={(event) => {
            const selected = Array.from(event.currentTarget.files ?? [])
            if (selected.length) selectFiles(selected, !upload)
            event.currentTarget.value = ""
          }} />
          <Input ref={directoryInputRef} type="file" className="hidden" aria-label={t("importUi.chooseDirectory")} disabled={busy} {...({ webkitdirectory: "" } as InputHTMLAttributes<HTMLInputElement>)} onChange={(event) => {
            const list = event.currentTarget.files
            if (list?.length) void selectDirectory(list)
            event.currentTarget.value = ""
          }} />
          {!canPreview && <div className="space-y-3 rounded-lg border border-dashed p-5" onDragOver={(event) => event.preventDefault()} onDrop={(event) => {
            event.preventDefault()
            if (event.dataTransfer.files.length) selectFiles(Array.from(event.dataTransfer.files), !upload)
          }}>
            <p className="text-sm">{t(upload ? "importUi.reselectFiles" : "importUi.dropFiles")}</p>
            <div className="flex flex-wrap gap-2">
              <Button type="button" variant="outline" disabled={busy} onClick={() => archiveInputRef.current?.click()}>{t(files.length && !upload ? "importUi.addFiles" : "importUi.chooseZip")}</Button>
              <Button type="button" variant="outline" disabled={busy || files.length > 0} onClick={() => directoryInputRef.current?.click()}>{t("importUi.chooseDirectory")}</Button>
            </div>
          </div>}
          {listedFiles.length > 0 && <div className="max-h-56 space-y-2 overflow-y-auto rounded-lg border p-3">
            {listedFiles.map((file, index) => <div key={`${file.name}:${index}`} className="flex min-w-0 items-center gap-3 text-sm">
              <span className="min-w-0 flex-1 truncate" title={file.name}>{file.name}</span>
              <span className="whitespace-nowrap text-muted-foreground">{sizeLabel(file.size)}</span>
              {upload ? <span className="w-20 shrink-0 text-end text-xs">{fileBytes[index] >= file.size ? t("importUi.uploaded") : fileBytes[index] > 0 ? `${Math.floor(fileBytes[index] / file.size * 100)}%` : t("importUi.queued")}</span> : <Button type="button" size="sm" variant="ghost" disabled={busy} aria-label={t("importUi.removeFile", { name: file.name })} onClick={() => setFiles((value) => value.filter((_, at) => at !== index))}>{t("importUi.remove")}</Button>}
            </div>)}
          </div>}
          {listedFiles.length > 0 && <p className="text-sm text-muted-foreground">{t("importUi.fileSummary", { count: listedFiles.length, size: sizeLabel(total) })}</p>}
          {upload && <div className="space-y-2" role="status" aria-live="polite">
            <div className="flex justify-between gap-3 text-sm"><span className="min-w-0 break-words">{t(phase === "checking" ? "importUi.checking" : phase === "previewing" ? "importUi.parsing" : phase === "uploading" ? "importUi.uploading" : upload.status === "ready" ? "importUi.uploadReady" : "importUi.progressSaved")}</span><span className="shrink-0">{percent}%</span></div>
            <progress className="h-2 w-full accent-primary" aria-label={t("importUi.progress")} max={100} value={percent} />
            <p className="text-xs text-muted-foreground">{sizeLabel(uploaded)} / {sizeLabel(total)} · {t("importUi.retention")}</p>
          </div>}
          {phase === "packing" && <p role="status" className="text-sm">{t("importUi.packing")}</p>}
        </>}
        {discovery && <fieldset disabled={busy} className="space-y-3 rounded-lg border p-4">
          <legend className="px-1 text-sm font-medium">{t("importUi.sections")}</legend>
          {discovery.available_sections.map((section) => <div key={section} className="flex items-start gap-2 text-sm">
            <Checkbox id={`import-section-${section}`} checked={sections.includes(section)} disabled={!discovery.sections[section].supported} onCheckedChange={(checked) => selectSection(section, checked)} />
            <label htmlFor={`import-section-${section}`} className="space-y-1"><span className="font-medium">{t(section === "agent" ? "importUi.agent" : section === "knowledge" ? "importUi.knowledge" : "importUi.design")}</span><p className="text-muted-foreground">{t(!discovery.sections[section].supported ? "importUi.unsupportedSection" : section === "agent" ? "importUi.agentWarning" : section === "knowledge" ? "importUi.knowledgeWarning" : "importUi.designWarning")}</p></label>
          </div>)}
          {!discovery.available_sections.length && <p role="status" className="text-sm text-muted-foreground">{t("importUi.noSections")}</p>}
        </fieldset>}
        {result && <div className="space-y-2 rounded-lg border p-3" aria-live="polite">
          <p className="text-sm font-medium">{t(result.status === "succeeded" ? "importUi.succeeded" : result.status === "partial" ? "importUi.partial" : "importUi.failed")}</p>
          {Object.entries(result.sections).map(([section, item]) => <div key={section} className="text-sm"><span>{t(section === "agent" ? "importUi.agent" : section === "knowledge" ? "importUi.knowledge" : "importUi.design")}：{t(item.status === "succeeded" ? item.replayed ? "importUi.replayed" : "importUi.succeeded" : "importUi.failed")}</span>{item.result?.release_id && <p className="break-all text-xs text-muted-foreground">{t("importUi.releaseId", { id: item.result.release_id })}</p>}{item.error && <p role="alert" className="text-destructive">{item.error.message}</p>}</div>)}
        </div>}
        {(error || selectionError) && <p role="alert" className="break-words text-sm text-destructive">{translateMessage(t, error || selectionError)}</p>}
        {notice && <p role="status" className="text-sm text-muted-foreground">{translateMessage(t, notice)}</p>}
        {clientPreview && <div className="grid gap-2 rounded-lg border p-3 text-sm">
          <h3 className="font-medium">{t("distributionUi.package")} · {clientPreview.version}</h3>
          <p>{clientPreview.oem_profile?.product_name || t("distributionUi.generic")} · {clientPreview.publisher_id}</p>
          <p>{t("distributionUi.publishTo")} {t("distributionUi." + clientPreview.destination)}</p>
          <div className="flex flex-wrap gap-1">{clientPreview.targets.map(v=><Badge key={v} variant="outline">{v}</Badge>)}</div>
          <DialogFooter><Button variant="outline" disabled={busy} onClick={close}>{t("importUi.later")}</Button><Button disabled={busy} loading={busy} onClick={()=>void run(true)}>{t("distributionUi.publish")}</Button></DialogFooter>
        </div>}
        {!preview && !clientPreview && <DialogFooter className="flex-wrap">
          {upload && <Button type="button" variant="outline" loading={phase === "discarding"} disabled={busy} onClick={() => { void restart() }}>{t("importUi.restart")}</Button>}
          {!upload && files.length > 0 && <Button type="button" variant="outline" disabled={busy} onClick={() => { cleanupStaged(); setFiles([]); setError("") }}>{t("importUi.clear")}</Button>}
          <Button type="button" variant="outline" disabled={phase === "packing" || phase === "applying" || phase === "discarding"} onClick={close}>{t(upload ? "importUi.later" : "authUi.cancel")}</Button>
          {phase === "uploading" && <Button type="button" variant="outline" onClick={() => controllerRef.current?.abort()}>{t("importUi.pause")}</Button>}
          <Button type="button" loading={busy && phase !== "discarding"} disabled={busy || Boolean(selectionError) || (!files.length && !canPreview)} onClick={() => { setSourceActionLabel(sourceButtonLabel); void run(false) }}>{t(sourceActionLabel ?? sourceButtonLabel)}</Button>
        </DialogFooter>}
        {preview && <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2"><h2 className="break-all font-medium">{knowledge && !preview.sections?.includes("agent") ? `${t("importUi.knowledge")} / ${knowledge.release_id}` : design && !preview.sections?.includes("agent") ? `${t("importUi.design")} / ${design.release_id}` : `${preview.publisher} / v${preview.version}`}</h2><span className="text-sm text-muted-foreground">{t("importUi.agentCount", { count: preview.changes.length })}{design ? ` · ${t("importUi.designCount", { count: Object.values(design.counts).reduce((total, count) => total + count, 0) })}` : ""}</span></div>
          {knowledge && <section className="flex flex-col gap-3 rounded-lg border p-4" aria-label={t("importUi.knowledgePreview")}>
            <h3 className="font-medium">{t("importUi.knowledge")}</h3>
            <p className="text-sm text-muted-foreground">{t("importUi.knowledgeVisibility")}</p>
            <div className="flex max-h-64 flex-col gap-2 overflow-y-auto">{knowledge.changes.map((item) => <div key={item.slug} className="flex flex-wrap items-center justify-between gap-2 text-sm">
              <span>{item.name}</span><Badge variant="outline" className="max-w-full whitespace-normal">{t("importUi.knowledgeCounts", { documents: item.documents, folders: item.folders, images: item.images ?? 0 })}</Badge>
            </div>)}</div>
            <p className="text-sm text-muted-foreground">{t("importUi.learningHint")}</p>
          </section>}
          {design && <section className="space-y-3 rounded-lg border p-4" aria-label={t("importUi.designPreview")}>
            <div className="space-y-1 text-sm"><h3 className="font-medium">{t("importUi.design")}</h3><p className="break-all text-muted-foreground">{t("importUi.publisher", { name: design.publisher_id })}</p><p className="break-all text-muted-foreground">{t("importUi.releaseId", { id: design.release_id })}</p></div>
            <div className="flex flex-wrap gap-2">{([["template", "importUi.template"], ["design-system", "importUi.designSystem"], ["style", "importUi.style"], ["direction", "importUi.direction"]] as const).map(([kind, label]) => <Badge key={kind} variant="outline">{t(label)} {design.counts[kind]}</Badge>)}</div>
            <div className="max-h-48 space-y-1 overflow-y-auto text-sm">{design.changes.map((item) => <div key={`${item.kind}:${item.id}`} className="flex justify-between gap-3"><span className="min-w-0 break-all">{item.name}</span><span className="max-w-[45%] shrink-0 break-words text-end text-muted-foreground">{t(({ create: "importUi.create", update: "importUi.update", skip: "importUi.unchanged", remove: "importUi.removeFromCatalog" } as Record<string, string>)[item.action] ?? item.action)}</span></div>)}</div>
            <p className="text-sm text-muted-foreground">{t("importUi.snapshotHint")}</p>
          </section>}
          {preview.sections?.includes("agent") && <>
          <div className="flex flex-wrap gap-2">{Object.entries(actions).map(([action, label]) => <Badge key={action} variant={action === "retire" ? "destructiveOutline" : "outline"}>{t(label)} {preview.changes.filter((item) => item.action === action).length}</Badge>)}</div>
          {preview.already_imported && <p role="status" className="text-sm">{t("importUi.alreadyImported")}</p>}
          {preview.ignored_static.length > 0 && <p className="text-sm text-muted-foreground">{t("importUi.ignoredCount", { count: preview.ignored_static.length })}</p>}
          <div className="flex flex-wrap gap-2">
            <Select value={typeFilter} onValueChange={(value) => { if (value) setTypeFilter(value) }}><SelectTrigger className="min-w-36 max-w-full w-auto" aria-label={t("importUi.filterType")}><SelectValue>{t(typeFilter === "all" ? "importUi.allTypes" : types[typeFilter as keyof typeof types])}</SelectValue></SelectTrigger><SelectContent><SelectGroup><SelectItem value="all">{t("importUi.allTypes")}</SelectItem>{Object.entries(types).map(([type, label]) => <SelectItem key={type} value={type}>{t(label)}</SelectItem>)}</SelectGroup></SelectContent></Select>
            <Select value={actionFilter} onValueChange={(value) => { if (value) setActionFilter(value) }}><SelectTrigger className="min-w-36 max-w-full w-auto" aria-label={t("importUi.filterAction")}><SelectValue>{t(actionFilter === "all" ? "importUi.allActions" : actionFilter === "changed" ? "importUi.changesOnly" : actions[actionFilter as keyof typeof actions])}</SelectValue></SelectTrigger><SelectContent><SelectGroup><SelectItem value="changed">{t("importUi.changesOnly")}</SelectItem><SelectItem value="all">{t("importUi.allActions")}</SelectItem>{Object.entries(actions).map(([action, label]) => <SelectItem key={action} value={action}>{t(label)}</SelectItem>)}</SelectGroup></SelectContent></Select>
          </div>
          <div className="max-h-80 space-y-2 overflow-y-auto rounded-lg border p-2">
            {!filteredChanges.length && <p className="p-3 text-sm text-muted-foreground">{t("importUi.noChanges")}</p>}
            {filteredChanges.map((item) => <div key={`${item.type}:${item.slug}`} className="rounded-md bg-muted/50 p-3 text-sm">
              <div className="flex flex-wrap items-center justify-between gap-2"><span className="min-w-0 break-all font-medium">{item.name} <span className="font-normal text-muted-foreground">· {t(types[item.type as keyof typeof types] ?? item.type)} / {item.slug}</span></span><Badge variant={item.action === "retire" ? "destructiveOutline" : item.action === "restore" ? "successOutline" : "outline"}>{t(actions[item.action])}</Badge></div>
              {item.warnings?.map((warning) => <p key={warning} className="mt-1 text-warning">{warning}</p>)}
              {(item.warnings?.length ?? 0) > 0 && item.storage_sha256 && <p className="mt-1 break-all text-xs text-muted-foreground">{t("importUi.hashes", { source: item.source_sha256, stored: item.storage_sha256 })}</p>}
              {item.type === "connector" && item.action !== "retire" && item.action !== "retain" && <div className="mt-2 flex flex-wrap items-center gap-2"><span>{t("importUi.credentials")}</span><Select disabled={busy} value={modes[item.slug] ?? "independent"} onValueChange={(value) => {
                if (!value) return
                setModes((old) => ({ ...old, [item.slug]: value }))
                setStale(true)
                setConfirmed(false)
              }}><SelectTrigger size="sm" aria-label={t("importUi.credentialsFor", { name: item.name })}><SelectValue>{t(modes[item.slug] === "centralized" ? "importUi.centralized" : "importUi.independent")}</SelectValue></SelectTrigger><SelectContent><SelectGroup><SelectItem value="independent">{t("importUi.independent")}</SelectItem><SelectItem value="centralized">{t("importUi.centralized")}</SelectItem></SelectGroup></SelectContent></Select></div>}
            </div>)}
          </div>
          </>}
          {stale && <p role="status" className="text-sm text-warning">{t("importUi.stale")}</p>}
          {retired > 0 && <p className="rounded-lg border border-warning/30 bg-warning/5 p-3 text-sm">{t("importUi.retireWarning", { count: retired })}</p>}
          {!allDone && <>
            {needsNormalization && <div className="flex items-start gap-2 text-sm"><Checkbox id="import-normalization" disabled={busy} checked={normalization} onCheckedChange={setNormalization} /><label htmlFor="import-normalization">{t("importUi.normalization")}</label></div>}
            <div className="flex items-start gap-2 text-sm"><Checkbox id="import-final" disabled={busy || stale} checked={confirmed} onCheckedChange={setConfirmed} /><label htmlFor="import-final">{t(sections.includes("knowledge") ? "importUi.confirmKnowledge" : sections.includes("agent") && sections.includes("design") ? "importUi.confirmBoth" : sections.includes("design") ? "importUi.confirmDesign" : "importUi.confirmAgent")}</label></div>
          </>}
          <DialogFooter className="flex-wrap">
            <Button type="button" variant="outline" loading={phase === "discarding"} disabled={busy} onClick={() => { void restart() }}>{t("importUi.reselect")}</Button>
            <Button type="button" variant="outline" disabled={phase === "applying" || phase === "discarding"} onClick={close}>{t("importUi.later")}</Button>
            <Button type="button" variant="outline" loading={phase === "previewing"} disabled={busy || !sections.length} onClick={() => { void run(false) }}>{t("importUi.repreview")}</Button>
            {allDone ? <Button type="button" onClick={onImported}>{t("importUi.done")}</Button> : <Button type="button" loading={phase === "applying"} disabled={busy || stale || !confirmed || (needsNormalization && !normalization)} onClick={() => { void run(true) }}>{t("importUi.confirm")}</Button>}
          </DialogFooter>
        </div>}
      </DialogContent>
    </Dialog>
  )
}
