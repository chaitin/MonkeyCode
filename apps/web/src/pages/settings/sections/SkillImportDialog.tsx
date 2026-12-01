/**
 * [INPUT]: 收到审核单后刷新个人草稿，策略拒绝时重读限制。 依赖成员写入策略校验导入确认。 依赖宿主选择的路径、技能发现与导入接口、个人技能目录和共享错误文案。
 * [OUTPUT]: 导出 SkillImportDialog，用当前语言的分类名称说明新技能去向和同名跳过原因、按当地数字格式区分已处理数量和成功数量，有成功项时通知列表。逐项展示待审核的技能和审核单号。
 * [POS]: 技能分区的导入表单；排除重名技能，提交期间阻止关闭，保留部分失败结果。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { ResourcePolicyNotice, useResourcePolicy } from '../ResourcePolicy'
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { BookOpen01Icon, Cancel01Icon } from '@hugeicons/core-free-icons'
import type { SkillImportSource } from '@monkeyai/protocol'
import { Badge } from '@monkeyai/ui/components/badge'
import { Button } from '@monkeyai/ui/components/button'
import { Checkbox } from '@monkeyai/ui/components/checkbox'
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@monkeyai/ui/components/dialog'
import { Spinner } from '@monkeyai/ui/components/spinner'
import { useAuth } from '@/entities/account/store'
import { useSettings, type SkillImportProgress, type SkillImportResult } from '@/features/settings/store'
import { errorMessage, friendlyError } from '@/shared/errors'

const skillName = (source: SkillImportSource) => source.skillName ?? source.name
const nameKey = (name: string) => name.trim().toLowerCase()

export function SkillImportDialog({ paths, onCreated, onClose }: { paths: string[]; onCreated?: () => void; onClose: () => void }) {
  const { canWrite, refresh } = useResourcePolicy()
  const { t } = useTranslation()
  const category = t('settings.skills.categories.mine')
  const userId = useAuth((s) => s.account?.user.id)
  const skills = useSettings((s) => s.config?.server.skills)
  const discover = useSettings((s) => s.discoverSkills)
  const importSkills = useSettings((s) => s.importSkills)
  const [phase, setPhase] = useState<'parsing' | 'preview' | 'importing' | 'done'>('parsing')
  const [sources, setSources] = useState<SkillImportSource[]>([])
  const [selected, setSelected] = useState(new Set<string>())
  const [submitted, setSubmitted] = useState<SkillImportSource[]>([])
  const [results, setResults] = useState<SkillImportResult[]>([])
  const [progress, setProgress] = useState<SkillImportProgress | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [retry, setRetry] = useState(0)
  const active = useRef(true)
  const sending = useRef(false)
  const existingNames = new Set((skills ?? []).filter((skill) => skill.ownership_type === 'user' && skill.user?.id === userId).map((skill) => nameKey(skill.name)))
  const existingNamesRef = useRef(existingNames)
  existingNamesRef.current = existingNames
  const eligible = sources.filter((source) => !source.error && !existingNames.has(nameKey(skillName(source))))
  const chosen = eligible.filter((source) => selected.has(source.path))
  const duplicateNames = new Set(chosen.map((source) => nameKey(skillName(source)))).size !== chosen.length
  const busy = phase === 'importing'
  const preview = phase === 'preview'
  const resultByPath = new Map(results.map((result) => [result.path, result]))
  const pending = results.filter(result => result.approval_id).length
  const failures = results.filter((result) => result.error).length

  function errorText(message: string) {
    if (message.includes('HTTP 409')) return t('settings.skills.importConflict')
    return friendlyError(message, t)
  }

  useEffect(() => {
    active.current = true
    return () => {
      active.current = false
    }
  }, [])
  useEffect(() => {
    let live = true
    setPhase('parsing')
    setError(null)
    void discover(paths).then((items) => {
      if (!live) return
      setSources(items)
      const names = new Set(existingNamesRef.current)
      const checked = new Set<string>()
      for (const item of items) {
        const key = nameKey(skillName(item))
        if (item.error || names.has(key)) continue
        names.add(key)
        checked.add(item.path)
      }
      setSelected(checked)
      setPhase('preview')
    }).catch((err) => {
      if (!live) return
      setError(errorMessage(err))
      setPhase('preview')
    })
    return () => {
      live = false
    }
  }, [paths, discover, retry])

  async function confirmImport() {
    if (!canWrite || sending.current || !preview || error || !chosen.length || duplicateNames) return
    sending.current = true
    const confirmed = [...chosen]
    setSubmitted(confirmed)
    setResults([])
    setError(null)
    setPhase('importing')
    try {
      const imported = await importSkills(confirmed, (value) => {
        if (!active.current) return
        setProgress(value)
        setResults(value.results)
      })
      if (active.current) {
        setResults(imported)
        if (imported.some(result => result.approval_id || result.error === 'member_resource_denied')) refresh?.()
        if (imported.some(result => !result.error && !result.approval_id)) onCreated?.()
      }
    } catch (err) {
      if (active.current) {
        const reason = errorMessage(err)
        setError(reason)
        if (reason === 'member_resource_denied') refresh?.()
      }
    } finally {
      sending.current = false
      if (active.current) setPhase('done')
    }
  }

  return (
    <Dialog open onOpenChange={(open, details) => {
      if (open) return
      if (sending.current) details.cancel()
      else onClose()
    }}>
      <DialogContent showCloseButton={false} className="flex max-h-[min(42rem,calc(100svh-var(--titlebar-height)-2rem))] flex-col gap-0 overflow-hidden p-0 sm:max-w-2xl">
        <DialogHeader className="px-6 pt-6 pb-4 pe-12">
          <DialogTitle>{t('settings.skills.import')}</DialogTitle>
          <DialogDescription>
            {phase === 'done' ? t('settings.skills.importFinishedHint') : t('settings.skills.confirmImportHint', { category })}
          </DialogDescription>
          {phase !== 'done' && <ResourcePolicyNotice action="write" />}
        </DialogHeader>
        <DialogClose render={<Button variant="ghost" size="icon-sm" className="absolute top-4 end-4" disabled={busy} aria-label={t('settings.common.close')} />}>
          <HugeiconsIcon icon={Cancel01Icon} size={16} />
        </DialogClose>

        {phase === 'parsing' ? (
          <div role="status" className="flex items-center justify-center gap-3 px-6 py-12 text-muted-foreground">
            <Spinner />{t('settings.skills.parsingImport')}
          </div>
        ) : (
          <>
            {!error && preview && sources.length > 0 && (
              <div className="flex items-center justify-between gap-3 border-y bg-muted/30 px-6 py-3">
                <label className="flex items-center gap-3 text-sm">
                  <Checkbox
                    aria-label={t('settings.skills.selectAllImports')}
                    checked={eligible.length > 0 && chosen.length === eligible.length}
                    indeterminate={chosen.length > 0 && chosen.length < eligible.length}
                    disabled={!eligible.length}
                    onCheckedChange={(checked) => setSelected(new Set(checked ? eligible.map((source) => source.path) : []))}
                  />
                  {t('settings.skills.selectAllImports')}
                </label>
                <span className="text-xs text-muted-foreground">{t('settings.skills.importSelection', { selected: chosen.length, total: sources.length })}</span>
              </div>
            )}
            {(busy || phase === 'done') && (
              <div className="space-y-3 border-y bg-muted/30 px-6 py-3">
                <p role="status" className="flex items-center gap-2 text-sm">
                  {busy && <Spinner />}
                  {phase === 'done' ? t('settings.skills.importSummary', { success: results.length - failures - pending, failed: failures }) + (pending ? ' · ' + t('settings.models.reviewPending') + ' (' + pending + ')' : '')
                    : progress?.current ? t('settings.skills.importProgress', { current: progress.current, completed: progress.completed, total: submitted.length })
                    : t('settings.skills.importingLabel')}
                </p>
                <div role="progressbar" aria-label={t('settings.skills.importProgressLabel')} aria-valuemin={0} aria-valuemax={submitted.length} aria-valuenow={results.length} className="h-1.5 overflow-hidden rounded-full bg-muted">
                  <div className="h-full rounded-full bg-primary transition-[width]" style={{ width: `${results.length / Math.max(submitted.length, 1) * 100}%` }} />
                </div>
              </div>
            )}
            <div className="min-h-0 overflow-y-auto overscroll-contain px-6">
              {error && <p role="alert" className="py-4 text-sm text-destructive">{errorText(error)}</p>}
              {!error && preview && sources.length === 0 && <p className="py-8 text-sm text-muted-foreground">{t('settings.skills.noImportableSkills')}</p>}
              {duplicateNames && preview && <p role="alert" className="pt-4 text-xs text-destructive">{t('settings.skills.duplicateImportNames')}</p>}
              <ul aria-label={t(preview ? 'settings.skills.importPreview' : 'settings.skills.importResults')} className="divide-y">
                {(preview ? sources : submitted).map((source) => {
                  const exists = preview && existingNames.has(nameKey(skillName(source)))
                  const blocked = Boolean(source.error || exists)
                  const result = resultByPath.get(source.path)
                  const current = busy && progress?.currentPath === source.path
                  const message = preview ? source.error : result?.error
                  const status = preview
                    ? source.error ? 'importParseFailed' : exists ? 'importExists' : 'importReady'
                    : result ? result.error ? 'importFailedLabel' : 'importedLabel' : current ? 'importingLabel' : 'importPending'
                  return (
                    <li key={source.path} className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-start gap-3 py-4">
                      {preview ? (
                        <Checkbox
                          className="mt-1"
                          aria-label={t('settings.skills.selectImport', { name: skillName(source) })}
                          checked={!blocked && selected.has(source.path)}
                          disabled={blocked}
                          onCheckedChange={(checked) => setSelected((previous) => {
                            const next = new Set(previous)
                            if (checked) next.add(source.path)
                            else next.delete(source.path)
                            return next
                          })}
                        />
                      ) : <HugeiconsIcon icon={BookOpen01Icon} size={18} className="mt-0.5 text-muted-foreground" />}
                      <div className="min-w-0 space-y-1">
                        <p className="truncate text-sm font-medium" title={skillName(source)}><bdi>{skillName(source)}</bdi></p>
                        {source.description && <p className="line-clamp-2 text-xs leading-relaxed text-muted-foreground">{source.description}</p>}
                        <p className="truncate text-xs text-muted-foreground" title={source.path}>
                          <bdi>{source.name}</bdi>{source.fileCount !== undefined && <> · {t('settings.skills.importFileCount', { count: source.fileCount })}</>}
                        </p>
                        {exists && !source.error && <p className="text-xs text-muted-foreground">{t('settings.skills.importExistsHint', { category })}</p>}
                        {message && <p className="break-words text-xs text-destructive select-text">{errorText(message)}</p>}
                      </div>
                      <Badge variant={message ? 'destructive' : preview ? 'outline' : 'secondary'}>{result?.approval_id ? t('settings.models.reviewPending') + ' · ' + result.approval_id : t('settings.skills.' + status)}</Badge>
                    </li>
                  )
                })}
              </ul>
            </div>
          </>
        )}

        <DialogFooter className="border-t px-6 py-4">
          {phase === 'done' ? (
            <Button onClick={onClose}>{t('settings.skills.importDone')}</Button>
          ) : (
            <>
              <DialogClose render={<Button variant="outline" disabled={busy} />}>{t('settings.common.cancel')}</DialogClose>
              {error ? (
                <Button onClick={() => setRetry((value) => value + 1)}>{t('settings.skills.retryImportParsing')}</Button>
              ) : (
                <Button disabled={!canWrite || !preview || !chosen.length || duplicateNames} onClick={() => void confirmImport()}>
                  {busy
                    ? t('settings.skills.importingLabel')
                    : chosen.length ? t('settings.skills.confirmImport', { count: chosen.length }) : t('settings.skills.confirmImportAction')}
                </Button>
              )}
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
