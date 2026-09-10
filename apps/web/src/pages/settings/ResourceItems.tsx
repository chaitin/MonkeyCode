import { useState, type ReactNode } from 'react'
import { ResourceRow } from './ResourceList'
import { useTranslation } from 'react-i18next'
import { SparklesIcon } from '@hugeicons/core-free-icons'
import { Badge } from '@monkeyai/ui/components/badge'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@monkeyai/ui/components/dialog'
import { useSettings, type ServerExpert } from '@/features/settings/store'

export function ExpertItems({ items, onOpen, actions }: {
  items: readonly ServerExpert[]
  onOpen?: (expert: ServerExpert) => void
  actions?: (expert: ServerExpert) => ReactNode
}) {
  const { t } = useTranslation()
  const models = useSettings((s) => s.config?.models.all ?? [])
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const selected = items.find((item) => item.id === selectedId)
  if (!items.length) return null
  const issues = selected
    ? [
        ...new Set(
          selected.issues.flatMap((issue) => (typeof issue === 'object' && issue !== null && 'message' in issue && typeof issue.message === 'string' ? [issue.message] : [])),
        ),
      ]
    : []
  if (selected && !selected.available && !issues.length) issues.push(t('settings.experts.dependenciesUnavailable'))
  return (
    <>
      {items.map((expert) => (
        <ResourceRow
          key={expert.id}
          icon={SparklesIcon}
          name={expert.name}
          description={expert.description || expert.prompt.slice(0, 120)}
          badges={!expert.available && <Badge variant="outline">{t('settings.experts.unavailable')}</Badge>}
          metadata={expert.shared_users?.length ? t('settings.resources.sharing.shared', { count: expert.shared_users.length }) : undefined}
          onOpen={() => onOpen ? onOpen(expert) : setSelectedId(expert.id)}
          actions={actions?.(expert)}
        />
      ))}
      {selected && (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open) setSelectedId(null)
          }}
        >
          <DialogContent className="sm:max-w-xl">
            <DialogHeader>
              <DialogTitle>{selected.name}</DialogTitle>
            </DialogHeader>
            {selected.description && <p className="text-sm text-muted-foreground">{selected.description}</p>}
            <dl className="space-y-3 text-sm">
              <div className="space-y-1">
                <dt className="text-xs text-muted-foreground">{t('settings.experts.defaultModel')}</dt>
                <dd>
                  {selected.default_model_id
                    ? (models.find((model) => model.id === selected.default_model_id)?.display_name ?? t('settings.experts.unavailable'))
                    : t('settings.experts.followDefault')}
                </dd>
              </div>
              {selected.skills.length > 0 && (
                <div className="space-y-1">
                  <dt className="text-xs text-muted-foreground">{t('settings.sections.skills')}</dt>
                  <dd className="flex flex-wrap gap-1">
                    {selected.skills.map((skill) => (
                      <Badge key={skill} variant="secondary">
                        {skill}
                      </Badge>
                    ))}
                  </dd>
                </div>
              )}
            </dl>
            <div className="space-y-2">
              <h3 className="text-xs text-muted-foreground">{t('settings.experts.systemPrompt')}</h3>
              <p className="whitespace-pre-wrap break-words text-sm leading-relaxed">{selected.prompt}</p>
            </div>
            {issues.length > 0 && (
              <div role="status" className="space-y-1 text-sm text-destructive">
                {issues.map((issue) => (
                  <p key={issue}>{issue}</p>
                ))}
              </div>
            )}
          </DialogContent>
        </Dialog>
      )}
    </>
  )
}
