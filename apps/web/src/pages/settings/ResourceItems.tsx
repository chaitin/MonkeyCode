import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { SparklesIcon } from '@hugeicons/core-free-icons'
import { Badge } from '@monkeyai/ui/components/badge'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@monkeyai/ui/components/dialog'
import { Item, ItemContent, ItemDescription, ItemGroup, ItemMedia, ItemTitle } from '@monkeyai/ui/components/item'
import { useSettings, type ServerExpert } from '@/features/settings/store'

export function ExpertItems({ items }: { items: readonly ServerExpert[] }) {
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
  return (
    <>
      <ItemGroup className="gap-2">
        {items.map((expert) => (
          <Item key={expert.id} variant="outline" size="sm">
            <ItemMedia variant="icon">
              <HugeiconsIcon icon={SparklesIcon} size={16} />
            </ItemMedia>
            <ItemContent>
              <ItemTitle>
                <button type="button" className="text-left hover:underline" onClick={() => setSelectedId(expert.id)}>
                  {expert.name}
                </button>
                {!expert.available && <Badge variant="outline">{t('settings.experts.unavailable')}</Badge>}
              </ItemTitle>
              <ItemDescription className="line-clamp-2">{expert.description || expert.prompt.slice(0, 120)}</ItemDescription>
            </ItemContent>
          </Item>
        ))}
      </ItemGroup>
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
