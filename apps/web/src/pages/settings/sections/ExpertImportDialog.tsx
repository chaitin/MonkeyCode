/**
 * [INPUT]: 收到审核单后刷新个人草稿，策略拒绝时重读限制。 依赖专家、技能、规则的成员写入策略，本机 ZIP 预检和导入仓库，以及连接器目录与知识库选择。
 * [OUTPUT]: 预览依赖，在弹窗边界内滚动选择连接器，展示运行时进度和本地化的部分结果。先引导选择包内引用的知识库，再选择连接器。支持核对已保存依赖后继续。待审依赖显示审核单与专家导入停止的位置。
 * [POS]: 专家库导入弹窗；仅在请求进行时锁定提交，运行时确认可继续后才提供恢复入口。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { BookOpen01Icon, Cancel01Icon, FileZipIcon, GraduationCapIcon, McpServerIcon, Shield01Icon } from '@hugeicons/core-free-icons'
import type { ExpertDependencyKind, ExpertImportProgress, ExpertImportResult } from '@monkeyai/protocol'
import { Button } from '@monkeyai/ui/components/button'
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@monkeyai/ui/components/dialog'
import { Field, FieldLabel } from '@monkeyai/ui/components/field'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@monkeyai/ui/components/select'
import { Spinner } from '@monkeyai/ui/components/spinner'
import { useSettings } from '@/features/settings/store'
import { useKnowledgeQuery } from '@/features/settings/useKnowledgeQuery'
import { errorMessage, friendlyError } from '@/shared/errors'
import { ResourcePolicyNotice, useResourcePolicy } from '../ResourcePolicy'
import { ExpertPreview, ExpertResourceRow } from '../ExpertPreview'
import { ExpertKnowledgePicker } from './ExpertKnowledgePicker'

export function ExpertImportDialog({ path, onCreated, onClose }: { path: string; onCreated?: () => void; onClose: () => void }) {
  const { canWrite, policy, refresh: refreshReviews } = useResourcePolicy()
  const { t } = useTranslation()
  const discover = useSettings(s => s.discoverExpert)
  const importExpert = useSettings(s => s.importExpert)
  const connectors = useSettings(s => s.config?.server.connectors) ?? []
  const restrictSkills = policy?.skill.write === 'deny', restrictRules = policy?.rule.write === 'deny'
  const reuseOnly = useMemo(() => {
    const kinds: ExpertDependencyKind[] = []
    if (restrictSkills) kinds.push('skill')
    if (restrictRules) kinds.push('rule')
    return kinds
  }, [restrictSkills, restrictRules])
  const load = useCallback(() => discover(path, reuseOnly), [discover, path, reuseOnly])
  const { data: preview, error: readError, loading, refresh } = useKnowledgeQuery(load)
  const [phase, setPhase] = useState<'preview' | 'importing' | 'done'>('preview')
  const [mapping, setMapping] = useState<Record<string, string>>({})
  const [books, setBooks] = useState<Record<string,string>>({})
  const [result, setResult] = useState<ExpertImportResult | null>(null)
  const [progress, setProgress] = useState<ExpertImportProgress | null>(null)
  const [tab, setTab] = useState('instructions')
  const [dialogElement, setDialogElement] = useState<HTMLDivElement | null>(null)
  const bodyRef = useRef<HTMLDivElement>(null)
  const sending = useRef(false)
  const active = useRef(true)
  const busy = phase === 'importing'
  const slugs = [...new Set(preview?.connectors ?? [])]
  const ids = slugs.map(slug => mapping[slug])
  const refs = preview?.knowledge_bases ?? []
  const bookIds = refs.map(ref => Object.hasOwn(books, ref) ? books[ref] : undefined)
  const missingBook = bookIds.findIndex((id, index) => !id || bookIds.indexOf(id) !== index)
  const booksValid = missingBook === -1
  const needsCheck = preview && ((restrictSkills && preview.skills.length > 0) || (restrictRules && preview.rules.length > 0))
  const check = preview?.dependencyCheck
  const error = readError ? errorMessage(readError) : check?.error || (needsCheck && !check ? 'expert_import_catalog_unavailable' : '')
  const blocked = check?.failedResource?.match(/^(skill|rule):(.+)$/s)
  const valid = booksValid && slugs.every(slug => connectors.some(item => item.id === mapping[slug])) && new Set(ids).size === ids.length
  const needsMapping = Boolean(phase === 'preview' && preview && !error && !valid)
  useEffect(() => {
    active.current = true
    return () => { active.current = false }
  }, [])
  async function confirmImport() {
    if (!canWrite || loading || sending.current || (phase !== 'preview' && !(phase === 'done' && result?.canResume)) || !preview || error || !valid) return
    setResult(null)
    setProgress(null)
    sending.current = true
    setPhase('importing')
    try {
      const hasAvatar = Boolean(preview.avatar) || preview.ignoredFields.includes('avatar')
      const value = await importExpert(path, preview.sha256, Object.fromEntries(slugs.map(slug => [slug, mapping[slug]!])), hasAvatar, update => { if (active.current) setProgress(update) }, Object.fromEntries(refs.map(ref => [ref,books[ref]!])), reuseOnly)
      if (active.current) {
        setResult(value)
        if (value.approval_id || value.error === 'member_resource_denied') refreshReviews?.()
        if (value.expert) onCreated?.()
      }
    } catch (err) {
      // 本机能力拒绝发生在发送前；其他异常仍不能推断服务端未写入。
      const message = errorMessage(err)
      if (active.current) {
        if (message === 'member_resource_denied') refreshReviews?.()
        setResult({ skills: [], rules: [], error: message, outcomeUnknown: message !== 'expert_avatar_runtime_unsupported' })
      }
    } finally {
      sending.current = false
      if (active.current) setPhase('done')
    }
  }

  function chooseDependencies() {
    if (!booksValid) {
      setTab('knowledge')
      requestAnimationFrame(() => bodyRef.current?.querySelector<HTMLInputElement>(`[data-import-knowledge="${missingBook}"] input`)?.focus())
      return
    }
    setTab('connectors')
    const index = slugs.findIndex((slug, index) => !connectors.some(item => item.id === mapping[slug]) || ids.indexOf(mapping[slug]) !== index)
    requestAnimationFrame(() => bodyRef.current?.querySelector<HTMLElement>('#expert-import-connector-' + Math.max(0, index))?.focus())
  }

  const step = (result?.pendingResource ?? result?.failedResource)?.match(/^(skill|rule|expert):(.+)$/s)
  const resource = step ? t('settings.experts.importItem.' + step[1], { name: step[2] }) : ''
  const rawError = result?.error?.split('; creation outcome unknown')[0] ?? ''
  const status = rawError.match(/HTTP (\d{3})\b/)?.[1]
  let reason = ''
  if (result?.cause === 'timeout' || status === '408') reason = t('settings.experts.importTimeout')
  else if (result?.cause === 'connection') reason = t('settings.experts.importConnection')
  else if (rawError === 'expert_import_policy_unavailable') reason = t('settings.common.loadError')
  else if (rawError === 'expert_import_catalog_unavailable') reason = t('settings.experts.importCatalogUnavailable')
  else if (rawError === 'expert_import_dependency_conflict') reason = t('settings.experts.importDependencyConflict')
  else if (result?.cause === 'conflict' || status === '409') reason = t('settings.experts.importConflict')
  else if (status) reason = t('settings.experts.importHttpError', { status })
  else if (rawError && !['Expert import failed', 'Expert import canceled'].includes(rawError)) {
    const translated = friendlyError(rawError, t)
    if (translated !== rawError || !result?.outcomeUnknown) reason = translated
  }
  return <Dialog open onOpenChange={(open, details) => {
    if (open) return
    if (sending.current) details.cancel()
    else onClose()
  }}>
    <DialogContent ref={setDialogElement} showCloseButton={false} className="expert-dialog expert-details expert-import flex flex-col gap-0 overflow-hidden p-0">
      <DialogHeader className="px-6 pt-6 pb-4 pe-12">
        <div className="flex min-w-0 items-start gap-3">
          <span className="expert-details-avatar bg-muted/60 text-muted-foreground">
            {preview?.avatar
              ? <img src={preview.avatar} alt="" draggable={false} className="size-full object-cover" />
              : <HugeiconsIcon icon={preview ? FileZipIcon : GraduationCapIcon} className="size-5" />}
          </span>
          <div className="min-w-0 space-y-1">
            <DialogTitle className="text-xl break-words">{preview?.name || t('settings.experts.import')}</DialogTitle>
            {(!preview || preview.description) && <DialogDescription className="whitespace-pre-wrap">{preview ? preview.description : t('settings.experts.importHint')}</DialogDescription>}
          </div>
        </div>
        {(phase !== 'done' || result?.canResume) && <ResourcePolicyNotice action="write" />}
      </DialogHeader>
      <DialogClose render={<Button variant="ghost" size="icon-sm" className="absolute top-4 end-4" disabled={busy} aria-label={t('settings.common.close')} />}>
        <HugeiconsIcon icon={Cancel01Icon} size={16} />
      </DialogClose>
      <div ref={bodyRef} data-slot="resource-details-body" className="min-h-0 overflow-y-auto overscroll-contain">
        {loading && phase === 'preview' && <p role="status" className="expert-details-state flex items-center justify-center gap-3 text-muted-foreground"><Spinner />{t('settings.skills.parsingImport')}</p>}
        {error && (phase === 'preview' || result?.canResume) && <div role="alert" className="expert-details-state break-words text-sm text-destructive">
          {blocked && <p>{t('settings.experts.importItem.' + blocked[1], { name: blocked[2] })}</p>}
          {error === 'expert_import_local_only' ? t('settings.experts.importLocalOnly')
            : error === 'expert_import_catalog_unavailable' ? t('settings.experts.importCatalogUnavailable')
            : error === 'expert_import_dependency_conflict' ? t('settings.experts.importDependencyConflict') : friendlyError(error, t)}
          {needsCheck && <Button variant="ghost" size="sm" disabled={loading} onClick={refresh}>{t('settings.resources.sharing.retry')}</Button>}
        </div>}
        {busy && <div role="status" aria-live="polite" className="expert-details-state space-y-3">
          <p className="flex items-center gap-2 font-medium"><Spinner />{progress
            ? t('settings.experts.importStage.' + progress.stage, { name: progress.name })
            : t('settings.experts.importPreparing')}</p>
          {progress && <>
            <progress className="block h-2 w-full" aria-label={t('settings.experts.importResults')} value={progress.completed} max={progress.total} />
            <p className="text-sm text-muted-foreground">{t('settings.experts.importCount', { done: progress.completed, total: progress.total })}</p>
          </>}
        </div>}
        {preview && phase === 'preview' && <ExpertPreview prompt={preview.prompt} promptTruncated={preview.promptTruncated} value={tab} onValueChange={setTab} groups={[
          { id: 'knowledge', label: t('settings.sections.knowledgeBases'), count: refs.length, content: <>{refs.map((ref, index) => <div key={ref} data-import-knowledge={index}><strong><bdi>{ref}</bdi></strong><ExpertKnowledgePicker single ids={Object.hasOwn(books,ref) && books[ref] ? [books[ref]!] : []} excluded={Object.entries(books).filter(([key])=>key!==ref).map(([,id])=>id)} onChange={ids=>setBooks({...books,[ref]:ids[0] ?? ''})}/></div>)}</> },
          { id: 'skills', label: t('settings.sections.skills'), count: preview.skills.length, content:
            <ul data-import-skills aria-label={t('settings.sections.skills')}>
              {preview.skills.map((skill, index) => <ExpertResourceRow key={index} name={skill.name} description={skill.description}
                metadata={t('settings.skills.importFileCount', { count: skill.fileCount })}
                icon={<HugeiconsIcon icon={BookOpen01Icon} className="size-4" />} />)}
            </ul> },
          { id: 'rules', label: t('settings.sections.rules'), count: preview.rules.length, content:
            <ul data-import-rules aria-label={t('settings.sections.rules')}>
              {preview.rules.map(rule => <ExpertResourceRow key={rule.slug} name={rule.name} icon={<HugeiconsIcon icon={Shield01Icon} className="size-4" />} />)}
            </ul> },
          { id: 'connectors', label: t('settings.sections.tools'), count: slugs.length, content:
            <ul data-import-connectors aria-label={t('settings.sections.tools')}>
              {slugs.map((slug, index) => <li key={slug} className="expert-import-connector">
                <span className="expert-details-resource-icon" aria-hidden="true"><HugeiconsIcon icon={McpServerIcon} className="size-4" /></span>
                <Field className="expert-import-connector-field">
                  <FieldLabel htmlFor={'expert-import-connector-' + index}><span>{slug}</span><span className="expert-import-binding-label">{t('settings.experts.importBindTo')}</span></FieldLabel>
                  <Select items={Object.fromEntries(connectors.map(item => [item.id, item.name + ' · ' + item.id]))} value={mapping[slug] ?? null} disabled={phase !== 'preview'} onValueChange={value => setMapping(previous => ({ ...previous, [slug]: value ? String(value) : '' }))}>
                    <SelectTrigger id={'expert-import-connector-' + index} className="w-full"><SelectValue placeholder={t('settings.experts.importSelectConnector')} /></SelectTrigger>
                    <SelectContent collisionBoundary={dialogElement ?? undefined} className="max-h-[min(320px,var(--available-height))]">
                      {connectors.map(item => <SelectItem key={item.id} value={item.id} disabled={slugs.some(other => other !== slug && mapping[other] === item.id)}>{item.name} · {item.id}</SelectItem>)}
                    </SelectContent>
                  </Select>
                </Field>
              </li>)}
            </ul> },
        ]} />}
        {result && <section aria-label={t('settings.experts.importResults')} className="expert-details-state space-y-3 border-t text-sm">
          {result.expert && <p role="status">{t('settings.experts.importCreated', { name: result.expert.resource.name })}</p>}
          {result.approval_id && <p role="status">{resource} · {t('settings.models.reviewPending')} · {result.approval_id}</p>}
          {result.approval_id && step?.[1] !== 'expert' && <p>{t('settings.experts.importExpertPending')}</p>}
          {!result.expert && !result.approval_id && <div role="alert" className="space-y-2">
            <p className="font-medium">{resource
              ? t(result.outcomeUnknown ? 'settings.experts.importUnconfirmedItem' : 'settings.experts.importStoppedItem', { resource })
              : t('settings.experts.importStopped')}</p>
            {reason && <p className="break-words">{reason}</p>}
            {step && step[1] !== 'expert' && <p>{t('settings.experts.importExpertPending')}</p>}
            {(result.outcomeUnknown || !result.error) && !result.canResume && <p>{t('settings.experts.importUnknown')}</p>}
          </div>}
          {(result.skills.length > 0 || result.rules.length > 0) && <>
            <h3 className="font-medium">{t('settings.experts.importReadyResources')}</h3>
            <ul className="space-y-1">{(['skills', 'rules'] as const).flatMap(kind => result[kind].map(item => <li key={kind + item.id} className="break-words">{item.name}{item.reused && <span className="ms-2 text-muted-foreground">{t('settings.experts.importReused')}</span>}</li>))}</ul>
          </>}
          {result.canResume && <p className="text-muted-foreground">{t('settings.experts.importResumeHint')}</p>}
        </section>}
      </div>
      <DialogFooter className="border-t px-6 py-4">
        {phase === 'done' ? <>
          <Button variant={result?.canResume ? 'outline' : 'default'} onClick={onClose}>{t('settings.common.close')}</Button>
          {result?.canResume && <Button onClick={() => void confirmImport()} disabled={!canWrite || !preview || loading || Boolean(error) || !valid}>{t('settings.experts.importResume')}</Button>}
        </> : <>
          <DialogClose render={<Button variant="outline" disabled={busy} />}>{t('settings.common.cancel')}</DialogClose>
          <Button disabled={!canWrite || loading || phase !== 'preview' || !preview || Boolean(error)} onClick={needsMapping ? chooseDependencies : () => void confirmImport()}>
            {busy && <Spinner />}<span role={busy ? 'status' : undefined}>{t(busy ? 'settings.experts.importing' : needsMapping ? !booksValid ? 'settings.experts.reviewImportKnowledge' : 'settings.experts.reviewImportConnections' : 'settings.experts.confirmImport')}</span>
          </Button>
        </>}
      </DialogFooter>
    </DialogContent>
  </Dialog>
}
