import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { Delete02Icon, Edit02Icon, PlusSignIcon, SparklesIcon } from '@hugeicons/core-free-icons'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@monkeyai/ui/components/alert-dialog'
import { Badge } from '@monkeyai/ui/components/badge'
import { Button } from '@monkeyai/ui/components/button'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@monkeyai/ui/components/dialog'
import { Field, FieldDescription, FieldGroup, FieldLabel } from '@monkeyai/ui/components/field'
import { Input } from '@monkeyai/ui/components/input'
import { Item, ItemActions, ItemContent, ItemDescription, ItemGroup, ItemMedia, ItemTitle } from '@monkeyai/ui/components/item'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@monkeyai/ui/components/select'
import { Textarea } from '@monkeyai/ui/components/textarea'
import { useSettings, type Expert, type ModelListing } from '@/features/settings/store'
import { useAuth } from '@/features/auth/store'
import { groupResources, RESOURCE_CATEGORIES } from '@/features/settings/resources'
import { ResourceGroup } from '../ResourceGroup'
import { ExpertItems } from '../ResourceItems'
import { SectionHint, SectionLoading, runSave, useSettingsData } from '../shared'

const FOLLOW = '__default__'

export function ExpertsSection() {
  const { t } = useTranslation()
  const userId = useAuth((s) => s.account?.user.id)
  const { config, loading, error } = useSettingsData()
  const saveExperts = useSettings((s) => s.saveExperts)
  const [editing, setEditing] = useState<{ expert: Expert | null } | null>(null)
  const [deleting, setDeleting] = useState<Expert | null>(null)

  if (loading) return <SectionLoading />
  if (!config) return <SectionHint>{error ?? t('settings.common.loadError')}</SectionHint>
  const experts = config.experts.filter((expert) => expert.source !== 'server')
  const users = experts.filter((expert) => expert.source === 'user')
  const localGroups = groupResources(experts, userId)
  const serverGroups = groupResources(config.server.experts, userId)
  const persist = (list: Expert[], message = t('settings.common.savedNextSession')) => runSave(() => saveExperts(list.map(({ source: _source, ...expert }) => expert)), message)

  return (
    <div className="flex max-w-3xl flex-col gap-8">
      {RESOURCE_CATEGORIES.map((category) => (
        <ResourceGroup
          key={category}
          category={category}
          empty={localGroups[category].length + serverGroups[category].length === 0}
          actions={
            category === 'mine' && (
              <Button size="sm" onClick={() => setEditing({ expert: null })}>
                <HugeiconsIcon icon={PlusSignIcon} size={14} />
                {t('settings.experts.addLocal')}
              </Button>
            )
          }
        >
          <ExpertItems items={serverGroups[category]} />
          {localGroups[category].length > 0 && (
            <ItemGroup className="gap-2">
              {localGroups[category].map((expert) => (
                <Item key={expert.source + '-' + expert.id} variant="outline">
                  <ItemMedia variant="icon">
                    <HugeiconsIcon icon={SparklesIcon} size={16} />
                  </ItemMedia>
                  <ItemContent>
                    <ItemTitle>
                      {expert.name}
                      <code className="ml-2 text-xs text-muted-foreground">{expert.id}</code>
                      {expert.source === 'builtin' && (
                        <Badge variant="secondary" className="ml-2">
                          {t('settings.experts.builtin')}
                        </Badge>
                      )}
                      {expert.source === 'user' && (
                        <Badge variant="outline" className="ml-2">
                          {t('settings.experts.local')}
                        </Badge>
                      )}
                    </ItemTitle>
                    <ItemDescription>{expert.description || expert.prompt.slice(0, 120)}</ItemDescription>
                  </ItemContent>
                  {category === 'mine' && expert.source === 'user' && (
                    <ItemActions>
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        aria-label={t('settings.experts.editTitle')}
                        title={t('settings.experts.editTitle')}
                        onClick={() => setEditing({ expert })}
                      >
                        <HugeiconsIcon icon={Edit02Icon} size={16} />
                      </Button>
                      <Button variant="ghost" size="icon-sm" aria-label={t('settings.experts.delete')} title={t('settings.experts.delete')} onClick={() => setDeleting(expert)}>
                        <HugeiconsIcon icon={Delete02Icon} size={16} />
                      </Button>
                    </ItemActions>
                  )}
                </Item>
              ))}
            </ItemGroup>
          )}
        </ResourceGroup>
      ))}
      {editing && (
        <ExpertDialog
          expert={editing.expert}
          existing={config.experts.map((expert) => expert.id)}
          models={config.models.all}
          onClose={() => setEditing(null)}
          onSave={async (expert) => {
            const ok = await persist([...users.filter((item) => item.id !== expert.id), { ...expert, source: 'user' }])
            if (ok) setEditing(null)
          }}
        />
      )}
      <AlertDialog open={deleting !== null} onOpenChange={(open) => !open && setDeleting(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('settings.experts.deleteTitle', { name: deleting?.name ?? '' })}</AlertDialogTitle>
            <AlertDialogDescription>{t('settings.experts.deleteDesc')}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('settings.common.cancel')}</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={() => {
                const expert = deleting
                setDeleting(null)
                if (expert)
                  void persist(
                    users.filter((item) => item.id !== expert.id),
                    t('settings.experts.deleted'),
                  )
              }}
            >
              {t('settings.experts.delete')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}

function ExpertDialog({
  expert,
  existing,
  models,
  onClose,
  onSave,
}: {
  expert: Expert | null
  existing: string[]
  models: ModelListing[]
  onClose: () => void
  onSave: (e: Omit<Expert, 'source'>) => Promise<void>
}) {
  const { t } = useTranslation()
  const [form, setForm] = useState<Omit<Expert, 'source'>>(expert ?? { id: '', name: '', description: '', prompt: '', skills: [], tools: [], mcp_tools: [], model: '' })
  const [busy, setBusy] = useState(false)
  const isNew = expert === null
  const id = form.id.trim().toLowerCase()
  const idOk = /^[a-z0-9][a-z0-9_-]{0,63}$/.test(id) && (!isNew || !existing.includes(id))
  const valid = idOk && form.name.trim() !== '' && form.prompt.trim() !== ''
  const modelItems = { [FOLLOW]: t('settings.experts.followDefault'), ...Object.fromEntries(models.map((m) => [m.id, m.display_name])) }

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[calc(100svh-2rem)] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{t(isNew ? 'settings.experts.addLocal' : 'settings.experts.editLocal')}</DialogTitle>
        </DialogHeader>
        <form
          className="flex flex-col gap-4"
          onSubmit={(e) => {
            e.preventDefault()
            if (!valid) return
            setBusy(true)
            void onSave({ ...form, id }).finally(() => setBusy(false))
          }}
        >
          <FieldGroup>
            <div className="grid grid-cols-2 gap-4">
              <Field>
                <FieldLabel htmlFor="e-id">{t('settings.experts.name')}</FieldLabel>
                <Input
                  id="e-id"
                  value={form.id}
                  placeholder={t('settings.experts.namePlaceholder')}
                  disabled={!isNew}
                  aria-invalid={form.id !== '' && !idOk ? true : undefined}
                  onChange={(e) => setForm({ ...form, id: e.target.value })}
                />
                <FieldDescription>{t('settings.experts.nameHint')}</FieldDescription>
                {form.id !== '' && !idOk && (
                  <p role="alert" className="text-xs text-destructive">
                    {t('settings.experts.nameInvalid')}
                  </p>
                )}
              </Field>
              <Field>
                <FieldLabel htmlFor="e-name">{t('settings.experts.displayName')}</FieldLabel>
                <Input id="e-name" value={form.name} placeholder={t('settings.experts.displayNamePlaceholder')} onChange={(e) => setForm({ ...form, name: e.target.value })} />
              </Field>
            </div>
            <Field>
              <FieldLabel htmlFor="e-desc">{t('settings.experts.description')}</FieldLabel>
              <Input
                id="e-desc"
                value={form.description}
                placeholder={t('settings.experts.descriptionPlaceholder')}
                onChange={(e) => setForm({ ...form, description: e.target.value })}
              />
            </Field>
            <Field>
              <FieldLabel htmlFor="e-model">{t('settings.experts.defaultModel')}</FieldLabel>
              <Select items={modelItems} value={form.model || FOLLOW} onValueChange={(v) => setForm({ ...form, model: v && v !== FOLLOW ? String(v) : '' })}>
                <SelectTrigger id="e-model">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {Object.entries(modelItems).map(([k, label]) => (
                    <SelectItem key={k} value={k}>
                      {label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
            <Field>
              <FieldLabel htmlFor="e-prompt">{t('settings.experts.systemPrompt')}</FieldLabel>
              <Textarea
                id="e-prompt"
                value={form.prompt}
                placeholder={t('settings.experts.systemPromptPlaceholder')}
                rows={8}
                onChange={(e) => setForm({ ...form, prompt: e.target.value })}
              />
              <FieldDescription>{t('settings.experts.systemPromptHint')}</FieldDescription>
            </Field>
          </FieldGroup>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              {t('settings.common.cancel')}
            </Button>
            <Button type="submit" disabled={!valid || busy}>
              {t(busy ? 'settings.common.saving' : 'settings.common.save')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
