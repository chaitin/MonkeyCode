import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Shield01Icon } from '@hugeicons/core-free-icons'
import { Badge } from '@monkeyai/ui/components/badge'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@monkeyai/ui/components/dialog'
import { Field, FieldLabel } from '@monkeyai/ui/components/field'
import { Input } from '@monkeyai/ui/components/input'
import { Textarea } from '@monkeyai/ui/components/textarea'
import { useSettings, type ServerRule } from '@/features/settings/store'
import { ResourceToggle } from '@/features/settings/ResourceToggle'
import { ResourceSharingDialog } from './ResourceSharingDialog'
import { useAuth } from '@/entities/account/store'
import { groupResources, RESOURCE_CATEGORIES } from '@/features/settings/resources'
import { ResourceGroup } from '../ResourceGroup'
import { ResourceCreateButton, ResourceList, ResourcePage, ResourceRow } from '../ResourceList'
import { ResourceActions, ResourceDeleteDialog, ResourceDialog, useResourceDetail } from '../ResourceEditor'
import { SectionHint, SectionLoading, useSettingsData } from '../shared'

export function RulesSection() {
  const { t } = useTranslation()
  const userId = useAuth((s) => s.account?.user.id)
  const { config, loading, error } = useSettingsData()
  const [editing, setEditing] = useState<{ id: string | null } | null>(null)
  const [deleting, setDeleting] = useState<ServerRule | null>(null)
  const [sharing, setSharing] = useState<ServerRule | null>(null)
  const [viewing, setViewing] = useState<ServerRule | null>(null)
  if (loading && !config) return <SectionLoading />
  if (!config) return <SectionHint>{error ?? t('settings.common.loadError')}</SectionHint>
  const groups = groupResources(config.server.rules, userId)
  return (
    <ResourcePage>
      <SectionHint>{t('settings.liveResources.rulesHint')}</SectionHint>
      {RESOURCE_CATEGORIES.map((category) => (
        <ResourceGroup
          key={category}
          category={category}
          empty={!groups[category].length}
          actions={category === 'mine' && <ResourceCreateButton label={t('settings.rules.create')} onClick={() => setEditing({ id: null })} />}
        >
          <ResourceList>
            {groups[category].map((rule) => (
              <ResourceRow
                key={rule.id}
                icon={Shield01Icon}
                name={rule.name}
                description={rule.content}
                badges={rule.required
                  ? <Badge variant="outline">{t('settings.rules.required')}</Badge>
                  : <ResourceToggle id={'rule/server/' + rule.id} name={rule.name} defaultEnabled={category === 'team'} />}
                onOpen={() => (category === 'mine' ? setEditing({ id: rule.id }) : setViewing(rule))}
                actions={
                  category === 'mine' && (
                    <ResourceActions name={rule.name} onEdit={() => setEditing({ id: rule.id })} onShare={() => setSharing(rule)} onDelete={() => setDeleting(rule)} />
                  )
                }
              />
            ))}
          </ResourceList>
        </ResourceGroup>
      ))}
      {editing && <RuleDialog key={editing.id ?? 'new'} id={editing.id} onClose={() => setEditing(null)} />}
      {deleting && <ResourceDeleteDialog key={deleting.id} kind="rule" item={deleting} onClose={() => setDeleting(null)} />}
      {sharing && <ResourceSharingDialog key={sharing.id} resource={{ kind: 'rule', id: sharing.id, name: sharing.name }} onClose={() => setSharing(null)} />}
      {viewing && (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open) setViewing(null)
          }}
        >
          <DialogContent className="sm:max-w-xl">
            <DialogHeader>
              <DialogTitle>{viewing.name}</DialogTitle>
            </DialogHeader>
            <div className="whitespace-pre-wrap break-words text-sm leading-relaxed">{viewing.content}</div>
          </DialogContent>
        </Dialog>
      )}
    </ResourcePage>
  )
}
function RuleDialog({ id, onClose }: { id: string | null; onClose: () => void }) {
  const { t } = useTranslation()
  const state = useResourceDetail('rule', id)
  const save = useSettings((s) => s.saveResource)
  const [name, setName] = useState(''),
    [content, setContent] = useState('')
  useEffect(() => {
    if (state.detail) {
      setName(state.detail.resource.name)
      setContent(state.detail.resource.content)
    }
  }, [state.detail])
  return (
    <ResourceDialog
      title={t(id ? 'settings.rules.edit' : 'settings.rules.create')}
      onClose={onClose}
      loading={state.loading}
      error={state.error}
      reload={id ? state.reload : undefined}
      valid={Boolean(name.trim()) && (!id || Boolean(state.detail))}
      onSave={() => save('rule', { name, content }, id ?? undefined, state.detail?.etag)}
    >
      <Field>
        <FieldLabel htmlFor="rule-name">{t('settings.resources.name')}</FieldLabel>
        <Input id="rule-name" value={name} maxLength={200} onChange={(event) => setName(event.target.value)} required />
      </Field>
      <Field>
        <FieldLabel htmlFor="rule-content">{t('settings.rules.content')}</FieldLabel>
        <Textarea
          id="rule-content"
          value={content}
          onChange={(event) => setContent(event.target.value)}
          placeholder={t('settings.rules.placeholder')}
          rows={10}
          className="font-mono text-xs"
        />
      </Field>
    </ResourceDialog>
  )
}
