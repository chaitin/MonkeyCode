import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Badge } from '@monkeyai/ui/components/badge'
import { Button } from '@monkeyai/ui/components/button'
import { useSettings, type ServerSkill } from '@/features/settings/store'
import { Markdown } from '@/shared/markdown/Markdown'
import { SkillName } from '@/shared/ui/SkillName'
import { errorMessage } from '@/shared/errors'
import { ResourceDetailsDialog } from './ResourceEditor'
import { SectionHint, SectionLoading } from './shared'

export function SkillDetails({ skill, command, showTags, onClose }: { skill: Pick<ServerSkill, 'id' | 'name' | 'description' | 'tags'>; command: string; showTags: boolean; onClose: () => void }) {
  const { t } = useTranslation()
  const getContent = useSettings((s) => s.getSkillContent)
  const [content, setContent] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [retry, setRetry] = useState(0)
  useEffect(() => {
    let active = true
    setLoading(true)
    setError(null)
    void (async () => {
      if (!active) return null
      return getContent(skill.id)
    })()
      .then((value) => {
        if (active && value) setContent(value.content)
      })
      .catch((err) => {
        if (active) setError(errorMessage(err))
      })
      .finally(() => {
        if (active) setLoading(false)
      })
    return () => {
      active = false
    }
  }, [skill.id, getContent, retry])
  const errorText = error?.includes('skill_not_found')
    ? t('settings.resources.notFound')
    : error?.includes('skill_content_too_large')
      ? t('settings.skills.contentTooLarge')
      : error ? t('settings.skills.contentUnavailable') : null
  return (
    <ResourceDetailsDialog className="skill-details-dialog" title={<SkillName command={command} name={skill.name} primary="name" />} description={skill.description} onClose={onClose}>
      {showTags && skill.tags.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {skill.tags.map((tag) => (
            <Badge key={tag.id} variant="secondary">
              {tag.name}
            </Badge>
          ))}
        </div>
      )}
      {loading ? (
        <SectionLoading />
      ) : errorText ? (
        <div role="alert" className="space-y-3 text-sm">
          <p className="text-destructive">{errorText}</p>
          <Button type="button" size="sm" variant="outline" onClick={() => setRetry((value) => value + 1)}>
            {t('settings.resources.reload')}
          </Button>
        </div>
      ) : content ? (
        <Markdown text={content} snippetCodeBlocks />
      ) : (
        <SectionHint>{t('settings.skills.noContent')}</SectionHint>
      )}
    </ResourceDetailsDialog>
  )
}
