/**
 * [INPUT]: 本机 ZIP 路径、专家预检/导入仓库、当前连接器目录、共享 ExpertPreview 与错误文案。
 * [OUTPUT]: 单栏页签预览、连接器映射、一次性确认及结果；带头像时要求 ZIP 头像能力，预检错误翻译具体原因。
 * [POS]: 专家库导入弹窗；提交后禁止关闭和重提，不伪造进度或回滚已创建资源。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { BookOpen01Icon, Cancel01Icon, FileZipIcon, GraduationCapIcon, McpServerIcon, Shield01Icon } from '@hugeicons/core-free-icons'
import type { ExpertImportPreview, ExpertImportResult } from '@monkeyai/protocol'
import { Button } from '@monkeyai/ui/components/button'
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@monkeyai/ui/components/dialog'
import { Field, FieldLabel } from '@monkeyai/ui/components/field'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@monkeyai/ui/components/select'
import { Spinner } from '@monkeyai/ui/components/spinner'
import { useSettings } from '@/features/settings/store'
import { errorMessage, friendlyError } from '@/shared/errors'
import { ExpertPreview, ExpertResourceRow } from '../ExpertPreview'

export function ExpertImportDialog({ path, onCreated, onClose }: { path: string; onCreated?: () => void; onClose: () => void }) {
  const { t } = useTranslation()
  const discover = useSettings(s => s.discoverExpert)
  const importExpert = useSettings(s => s.importExpert)
  const connectors = useSettings(s => s.config?.server.connectors) ?? []
  const [phase, setPhase] = useState<'parsing' | 'preview' | 'importing' | 'done'>('parsing')
  const [preview, setPreview] = useState<ExpertImportPreview | null>(null)
  const [mapping, setMapping] = useState<Record<string, string>>({})
  const [result, setResult] = useState<ExpertImportResult | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [tab, setTab] = useState('instructions')
  const bodyRef = useRef<HTMLDivElement>(null)
  const sending = useRef(false)
  const submitted = useRef(false)
  const active = useRef(true)
  const busy = phase === 'importing'
  const slugs = [...new Set(preview?.connectors ?? [])]
  const ids = slugs.map(slug => mapping[slug])
  const valid = slugs.every(slug => connectors.some(item => item.id === mapping[slug])) && new Set(ids).size === ids.length
  const needsMapping = Boolean(phase === 'preview' && preview && !error && !valid)
  useEffect(() => {
    active.current = true
    return () => { active.current = false }
  }, [])
  useEffect(() => {
    let live = true
    void discover(path).then(value => {
      if (live) { setPreview(value); setPhase('preview') }
    }).catch(err => {
      if (live) { setError(errorMessage(err)); setPhase('preview') }
    })
    return () => { live = false }
  }, [path, discover])

  async function confirmImport() {
    if (submitted.current || sending.current || phase !== 'preview' || !preview || error || !valid) return
    submitted.current = true
    sending.current = true
    setPhase('importing')
    try {
      const hasAvatar = Boolean(preview.avatar) || preview.ignoredFields.includes('avatar')
      const value = await importExpert(path, preview.sha256, Object.fromEntries(slugs.map(slug => [slug, mapping[slug]!])), hasAvatar)
      if (active.current) {
        setResult(value)
        if (value.expert) onCreated?.()
      }
    } catch (err) {
      // 本机能力拒绝发生在发送前；其他异常仍不能推断服务端未写入。
      const message = errorMessage(err)
      if (active.current) setResult({ skills: [], rules: [], error: message, outcomeUnknown: message !== 'expert_avatar_runtime_unsupported' })
    } finally {
      sending.current = false
      if (active.current) setPhase('done')
    }
  }

  function chooseConnections() {
    setTab('connectors')
    const index = slugs.findIndex((slug, index) => !connectors.some(item => item.id === mapping[slug]) || ids.indexOf(mapping[slug]) !== index)
    requestAnimationFrame(() => bodyRef.current?.querySelector<HTMLElement>('#expert-import-connector-' + Math.max(0, index))?.focus())
  }

  return <Dialog open onOpenChange={(open, details) => {
    if (open) return
    if (sending.current) details.cancel()
    else onClose()
  }}>
    <DialogContent showCloseButton={false} className="expert-dialog expert-details expert-import flex flex-col gap-0 overflow-hidden p-0">
      <DialogHeader className="px-6 pt-6 pb-4 pr-12">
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
      </DialogHeader>
      <DialogClose render={<Button variant="ghost" size="icon-sm" className="absolute top-4 right-4" disabled={busy} aria-label={t('settings.common.close')} />}>
        <HugeiconsIcon icon={Cancel01Icon} size={16} />
      </DialogClose>
      <div ref={bodyRef} data-slot="resource-details-body" className="min-h-0 overflow-y-auto overscroll-contain">
        {phase === 'parsing' && <p role="status" className="expert-details-state flex items-center justify-center gap-3 text-muted-foreground"><Spinner />{t('settings.skills.parsingImport')}</p>}
        {error && <p role="alert" className="expert-details-state break-words text-sm text-destructive">{error === 'expert_import_local_only' ? t('settings.experts.importLocalOnly') : friendlyError(error, t)}</p>}
        {preview && phase !== 'done' && <ExpertPreview prompt={preview.prompt} promptTruncated={preview.promptTruncated} value={tab} onValueChange={setTab} groups={[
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
                    <SelectContent>{connectors.map(item => <SelectItem key={item.id} value={item.id} disabled={slugs.some(other => other !== slug && mapping[other] === item.id)}>{item.name} · {item.id}</SelectItem>)}</SelectContent>
                  </Select>
                </Field>
              </li>)}
            </ul> },
        ]} />}
        {result && <section aria-label={t('settings.experts.importResults')} className="expert-details-state space-y-3 border-t text-sm">
          {result.expert && <p role="status">{t('settings.experts.importCreated', { name: result.expert.resource.name })}</p>}
          {result.error && <p role="alert" className="break-words text-destructive">{friendlyError(result.error, t)}</p>}
          {result.failedResource && <p className="break-words text-destructive">{t('settings.experts.importFailedResource', { resource: result.failedResource })}</p>}
          {(result.outcomeUnknown || (!result.expert && !result.error)) && <p role="alert" className="text-destructive">{t('settings.experts.importUnknown')}</p>}
          {(result.skills.length > 0 || result.rules.length > 0) && <>
            <h3 className="font-medium">{t('settings.experts.importCreatedResources')}</h3>
            <ul className="space-y-1">{(['skills', 'rules'] as const).flatMap(kind => result[kind].map(item => <li key={kind + item.id} className="break-words">{t(kind === 'skills' ? 'settings.liveResources.kinds.skill' : 'settings.liveResources.rules')}: {item.name} · {item.id}</li>))}</ul>
          </>}
          {(!result.expert || result.error || result.outcomeUnknown) && <p className="text-muted-foreground">{t('settings.experts.importRetained')}</p>}
        </section>}
      </div>
      <DialogFooter className="border-t px-6 py-4">
        {phase === 'done' ? <Button onClick={onClose}>{t('settings.common.close')}</Button> : <>
          <DialogClose render={<Button variant="outline" disabled={busy} />}>{t('settings.common.cancel')}</DialogClose>
          <Button disabled={phase !== 'preview' || !preview || Boolean(error)} onClick={needsMapping ? chooseConnections : () => void confirmImport()}>
            {busy && <Spinner />}<span role={busy ? 'status' : undefined}>{t(busy ? 'settings.experts.importing' : needsMapping ? 'settings.experts.reviewImportConnections' : 'settings.experts.confirmImport')}</span>
          </Button>
        </>}
      </DialogFooter>
    </DialogContent>
  </Dialog>
}
