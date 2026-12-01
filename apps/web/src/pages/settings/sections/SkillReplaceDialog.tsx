/**
 * [INPUT]: 依赖宿主文件选择、设置仓库的技能预检与上传，以及共享资源弹窗。
 * [OUTPUT]: 提供 ReplaceSkillDialog，选择和预检期间禁用替换，按当前语言显示提交结果。
 * [POS]: 技能替换表单；选择与校验不写服务端，保存时运行时再次校验，版本冲突才重读资源。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { Button } from '@monkeyai/ui/components/button'
import { useSettings, type ServerSkill } from '@/features/settings/store'
import { host } from '@/services/host'
import { errorMessage, friendlyError } from '@/shared/errors'
import { ResourceDialog, useResourceDetail } from '../ResourceEditor'

export function ReplaceSkillDialog({ skill, onClose }: { skill: ServerSkill; onClose: () => void }) {
  const { t, i18n } = useTranslation()
  const state = useResourceDetail('skill', skill.id, false)
  const upload = useSettings(s => s.uploadSkill), discover = useSettings(s => s.discoverSkills)
  const [file, setFile] = useState<{ name: string; uri: string; revision: number } | null>(null)
  const [phase, setPhase] = useState<'selecting' | 'checking' | null>(null), [error, setError] = useState<unknown>(null)
  const active = useRef(true), choosing = useRef(false), generation = useRef(0)
  useEffect(() => {
    active.current = true
    return () => { active.current = false; generation.current++ }
  }, [])

  async function choose() {
    if (choosing.current) return
    choosing.current = true
    setPhase('selecting')
    try {
      const files = await host.pickFiles()
      if (!active.current || !files.length) return
      if (files.length !== 1) {
        setFile(null)
        setError(null)
        toast.error(i18n.t('settings.skills.onePackage'))
        return
      }
      const revision = ++generation.current
      setFile({ ...files[0]!, revision })
      setError(null)
      setPhase('checking')
      try {
        const sources = await discover([files[0]!.uri])
        if (!active.current || generation.current !== revision) return
        if (sources.length !== 1) throw new Error('skill_import_no_skills')
        if (sources[0]!.error) throw new Error(sources[0]!.error)
      } catch (failure) {
        if (active.current && generation.current === revision) setError(failure)
      }
    } catch (failure) {
      if (active.current) toast.error(friendlyError(failure, i18n.t))
    } finally {
      choosing.current = false
      if (active.current) setPhase(null)
    }
  }

  return <ResourceDialog memberWrite
    title={t('settings.skills.replacePackage')}
    description={t('settings.skills.replaceHint', { name: skill.name })}
    submitLabel={t('settings.skills.replacePackage')}
    busyLabel={t('settings.skills.replacing')}
    successText={t('settings.skills.replaced')}
    onClose={onClose}
    loading={state.loading}
    error={state.error}
    reload={state.reload}
    reloadOnFailure={failure => /HTTP 412\b|resource_revision_(?:required|unavailable)/.test(errorMessage(failure))}
    resetKey={String(file?.revision ?? 0)}
    valid={Boolean(file && state.detail?.etag && !phase && !error)}
    onSave={() => upload(file!.uri, skill.id, state.detail!.etag)}
  >
    <Button type="button" variant="outline" disabled={phase !== null} onClick={() => void choose()}>{t('settings.skills.chooseZip')}</Button>
    {file && <p className="break-all text-sm text-muted-foreground"><bdi>{file.name}</bdi></p>}
    {phase === 'checking' && <p role="status" className="text-sm text-muted-foreground">{t('settings.skills.parsingImport')}</p>}
    {Boolean(error) && <p role="alert" className="break-words text-sm text-destructive select-text">{friendlyError(error, t)}</p>}
  </ResourceDialog>
}
