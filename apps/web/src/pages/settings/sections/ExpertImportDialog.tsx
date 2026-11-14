/**
 * [INPUT]: 本机 ZIP 路径、专家预检/导入仓库、当前连接器目录与共享错误文案。
 * [OUTPUT]: 只读预览、连接器映射、一次性确认及结果；带头像时要求 ZIP 头像能力，预检错误翻译具体原因。
 * [POS]: 专家库导入弹窗；提交后禁止关闭和重提，不伪造进度或回滚已创建资源。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { BookOpen01Icon, Cancel01Icon, FileZipIcon, GraduationCapIcon, McpServerIcon } from '@hugeicons/core-free-icons'
import type { ExpertImportPreview, ExpertImportResult } from '@monkeyai/protocol'
import { Button } from '@monkeyai/ui/components/button'
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@monkeyai/ui/components/dialog'
import { Field, FieldLabel } from '@monkeyai/ui/components/field'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@monkeyai/ui/components/select'
import { Spinner } from '@monkeyai/ui/components/spinner'
import { useSettings } from '@/features/settings/store'
import { Markdown } from '@/shared/markdown/Markdown'
import { errorMessage, friendlyError } from '@/shared/errors'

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
  const sending = useRef(false)
  const submitted = useRef(false)
  const active = useRef(true)
  const busy = phase === 'importing'
  const slugs = [...new Set(preview?.connectors ?? [])]
  const ids = slugs.map(slug => mapping[slug])
  const valid = slugs.every(slug => connectors.some(item => item.id === mapping[slug])) && new Set(ids).size === ids.length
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

  return <Dialog open onOpenChange={(open, details) => {
    if (open) return
    if (sending.current) details.cancel()
    else onClose()
  }}>
    <DialogContent showCloseButton={false} className="flex max-h-[min(42rem,calc(100svh-var(--titlebar-height)-2rem))] flex-col gap-0 overflow-hidden p-0 sm:max-w-3xl">
      <DialogHeader className="px-6 pt-6 pb-4 pr-12">
        {/* 与专家信息弹窗同一头部：头像 + 大号专家名 + 描述；预检完成前先显示通用标题 */}
        <div className="flex min-w-0 items-start gap-3">
          <span className="grid size-12 shrink-0 place-items-center overflow-hidden rounded-xl bg-muted/60 text-muted-foreground">
            {preview?.avatar
              ? <img src={preview.avatar} alt="" draggable={false} className="size-full object-cover" />
              : <HugeiconsIcon icon={preview ? FileZipIcon : GraduationCapIcon} className="size-5" />}
          </span>
          <div className="min-w-0 space-y-1">
            <DialogTitle className="text-xl break-words">{preview?.name || t('settings.experts.import')}</DialogTitle>
            <DialogDescription className="line-clamp-3 whitespace-pre-wrap break-words">{preview?.description || t('settings.experts.importHint')}</DialogDescription>
          </div>
        </div>
      </DialogHeader>
      <DialogClose render={<Button variant="ghost" size="icon-sm" className="absolute top-4 right-4" disabled={busy} aria-label={t('settings.common.close')} />}>
        <HugeiconsIcon icon={Cancel01Icon} size={16} />
      </DialogClose>
      <div className="min-h-0 space-y-4 overflow-y-auto overscroll-contain px-6 pb-6">
        {phase === 'parsing' && <p role="status" className="flex items-center justify-center gap-3 py-8 text-muted-foreground"><Spinner />{t('settings.skills.parsingImport')}</p>}
        {error && <p role="alert" className="break-words text-sm text-destructive">{error === 'expert_import_local_only' ? t('settings.experts.importLocalOnly') : friendlyError(error, t)}</p>}
        {preview && phase !== 'done' && <>
          {/* 没有规则就整块不出现，别用空状态占地方 */}
          {preview.rules.length > 0 && <section className="space-y-2">
            <h3 className="text-sm font-medium">{t('settings.sections.rules')}</h3>
            <ul className="list-disc space-y-1 pl-5 text-sm">{preview.rules.map(rule => <li key={rule.slug} className="break-words">{rule.name}</li>)}</ul>
          </section>}
          <section className="space-y-2">
            <h3 className="text-sm font-medium">{t('settings.sections.skills')}</h3>
            <ul className="grid grid-cols-1 gap-2 sm:grid-cols-2">{preview.skills.map((skill, index) => <li key={index} className="flex min-w-0 items-start gap-3 rounded-lg border p-3">
              <span className="grid size-8 shrink-0 place-items-center rounded-md bg-muted/60 text-muted-foreground"><HugeiconsIcon icon={BookOpen01Icon} className="size-4" /></span>
              <span className="min-w-0 flex-1 space-y-1">
                <span className="block truncate text-sm font-semibold" title={skill.name}>{skill.name}</span>
                {skill.description && <span className="line-clamp-2 text-xs leading-5 text-muted-foreground">{skill.description}</span>}
                <span className="block text-xs text-muted-foreground">{t('settings.skills.importFileCount', { count: skill.fileCount })}</span>
              </span>
            </li>)}</ul>
          </section>
          {slugs.length > 0 && <section className="space-y-2">
            <h3 className="text-sm font-medium">{t('settings.sections.tools')}</h3>
            <p className="text-sm text-muted-foreground">{t('settings.experts.importConnectorsHint')}</p>
            <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3">{slugs.map((slug, index) => <li key={slug} className="min-w-0 space-y-2">
              <span className="flex min-w-0 items-center gap-2 text-sm">
                <span className="grid size-7 shrink-0 place-items-center rounded-md bg-muted/60 text-muted-foreground"><HugeiconsIcon icon={McpServerIcon} className="size-4" /></span>
                <span className="min-w-0 truncate" title={slug}>{slug}</span>
              </span>
              <Field>
                <FieldLabel htmlFor={'expert-import-connector-' + index} className="sr-only">{slug}</FieldLabel>
                <Select items={Object.fromEntries(connectors.map(item => [item.id, item.name + ' · ' + item.id]))} value={mapping[slug] ?? null} disabled={phase !== 'preview'} onValueChange={value => setMapping(previous => ({ ...previous, [slug]: value ? String(value) : '' }))}>
                  <SelectTrigger id={'expert-import-connector-' + index} className="w-full"><SelectValue placeholder={t('settings.experts.importSelectConnector')} /></SelectTrigger>
                  <SelectContent>{connectors.map(item => <SelectItem key={item.id} value={item.id} disabled={slugs.some(other => other !== slug && mapping[other] === item.id)}>{item.name} · {item.id}</SelectItem>)}</SelectContent>
                </Select>
              </Field>
            </li>)}</ul>
          </section>}
          <section className="space-y-2">
            <h3 className="text-sm font-medium">{t('settings.experts.systemPrompt')}</h3>
            {/* 与专家信息弹窗同款卡片：淡底色、限高，超出的部分在卡片内滚动；正文整体缩到 0.8 */}
            <div className="max-h-[480px] overflow-y-auto overscroll-contain rounded-lg border bg-muted/30 p-4">
              <div data-import-prompt style={{ zoom: 0.8 }}>
                {preview.prompt ? <Markdown text={preview.prompt} /> : <p className="text-sm text-muted-foreground">{t('settings.experts.noInstructions')}</p>}
              </div>
            </div>
            {preview.promptTruncated && <p className="text-xs text-muted-foreground">{t('settings.experts.promptTruncated')}</p>}
          </section>
        </>}
        {busy && <p role="status" className="flex items-center gap-3 text-sm"><Spinner />{t('settings.experts.importing')}</p>}
        {result && <section aria-label={t('settings.experts.importResults')} className="space-y-3 border-t pt-4 text-sm">
          {result.expert && <p role="status">{t('settings.experts.importCreated', { name: result.expert.resource.name })}</p>}
          {result.error && <p role="alert" className="break-words text-destructive">{friendlyError(result.error, t)}</p>}
          {result.failedResource && <p className="break-words text-destructive">{t('settings.experts.importFailedResource', { resource: result.failedResource })}</p>}
          {(result.outcomeUnknown || (!result.expert && !result.error)) && <p role="alert" className="text-destructive">{t('settings.experts.importUnknown')}</p>}
          <h3 className="font-medium">{t('settings.experts.importCreatedResources')}</h3>
          <ul className="space-y-1">{(['skills', 'rules'] as const).flatMap(kind => result[kind].map(item => <li key={kind + item.id} className="break-words">{t(kind === 'skills' ? 'settings.liveResources.kinds.skill' : 'settings.liveResources.rules')}: {item.name} · {item.id}</li>))}</ul>
          <p className="text-muted-foreground">{t('settings.experts.importRetained')}</p>
        </section>}
      </div>
      <DialogFooter className="border-t px-6 py-4">
        {phase === 'done' ? <Button onClick={onClose}>{t('settings.common.close')}</Button> : <>
          <DialogClose render={<Button variant="outline" disabled={busy} />}>{t('settings.common.cancel')}</DialogClose>
          <Button disabled={phase !== 'preview' || !preview || Boolean(error) || !valid} onClick={() => void confirmImport()}>{t(busy ? 'settings.experts.importing' : 'settings.experts.confirmImport')}</Button>
        </>}
      </DialogFooter>
    </DialogContent>
  </Dialog>
}
