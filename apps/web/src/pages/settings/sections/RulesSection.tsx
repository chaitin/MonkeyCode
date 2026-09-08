import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '@monkeyai/ui/components/button'
import { Textarea } from '@monkeyai/ui/components/textarea'
import { useSettings } from '@/features/settings/store'
import { useAuth } from '@/features/auth/store'
import { groupResources, RESOURCE_CATEGORIES } from '@/features/settings/resources'
import { ResourceGroup } from '../ResourceGroup'
import { RuleItems } from '../ResourceItems'
import { SectionHint, SectionLoading, runSave, useSettingsData } from '../shared'

export function RulesSection() {
  const { t } = useTranslation()
  const userId = useAuth((s) => s.account?.user.id)
  const { config, loading, error } = useSettingsData()
  const saveRules = useSettings((s) => s.saveRules)
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    if (config) setText(config.rules)
  }, [config])

  if (loading) return <SectionLoading />
  if (!config) return <SectionHint>{error ?? t('settings.common.loadError')}</SectionHint>
  const dirty = text !== config.rules
  const groups = groupResources(config.server.rules, userId)

  return (
    <div className="flex max-w-3xl flex-col gap-8">
      {RESOURCE_CATEGORIES.map((category) => (
        <ResourceGroup key={category} category={category} empty={category !== 'mine' && groups[category].length === 0}>
          <RuleItems items={groups[category]} />
          {category === 'mine' && (
            <>
              <Textarea value={text} onChange={(e) => setText(e.target.value)} aria-label={t('settings.rules.mineTitle')} placeholder={t('settings.rules.placeholder')} className="min-h-72 font-mono text-xs" />
              <div className="flex items-center gap-3">
                <Button
                  size="sm"
                  disabled={!dirty || busy}
                  onClick={() => {
                    setBusy(true)
                    void runSave(() => saveRules(text), t('settings.common.savedNextSession')).finally(() => setBusy(false))
                  }}
                >
                  {t(busy ? 'settings.common.saving' : 'settings.rules.save')}
                </Button>
                <Button size="sm" variant="ghost" disabled={!dirty} onClick={() => setText(config.rules)}>
                  {t('settings.common.discardChanges')}
                </Button>
              </div>
            </>
          )}
        </ResourceGroup>
      ))}
    </div>
  )
}
