import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { HugeiconsIcon } from '@hugeicons/react'
import { ArrowDown01Icon, BookOpen01Icon, PlusSignIcon } from '@hugeicons/core-free-icons'
import { Badge } from '@monkeyai/ui/components/badge'
import { Button } from '@monkeyai/ui/components/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@monkeyai/ui/components/dropdown-menu'
import { Field, FieldDescription, FieldLabel } from '@monkeyai/ui/components/field'
import { Input } from '@monkeyai/ui/components/input'
import { Item, ItemActions, ItemContent, ItemDescription, ItemGroup, ItemMedia, ItemTitle } from '@monkeyai/ui/components/item'
import { Textarea } from '@monkeyai/ui/components/textarea'
import { hostErrorMessage, useAuth } from '@/features/auth/store'
import { useSettings, type ServerSkill } from '@/features/settings/store'
import { groupResources, RESOURCE_CATEGORIES } from '@/features/settings/resources'
import { host } from '@/services/host'
import { ResourceGroup } from '../ResourceGroup'
import { ResourceActions, ResourceDeleteDialog, ResourceDialog, useResourceDetail } from '../ResourceEditor'
import { SectionHint, SectionLoading, useSettingsData } from '../shared'
import { ResourceSharingDialog } from './ResourceSharingDialog'

async function selectArchive(message: string) {
  const files = await host.pickFiles()
  if (files.length > 1) throw new Error(message)
  return files[0]
}

export function SkillsSection() {
  const { t } = useTranslation()
  const userId = useAuth((s) => s.account?.user.id)
  const { config, loading, error } = useSettingsData()
  const upload = useSettings((s) => s.uploadSkill)
  const [editing, setEditing] = useState<{ id: string | null } | null>(null)
  const [sharing, setSharing] = useState<ServerSkill | null>(null)
  const [deleting, setDeleting] = useState<ServerSkill | null>(null)
  const [replacing, setReplacing] = useState<ServerSkill | null>(null)
  const [uploading, setUploading] = useState(false)
  async function importPackage(folder: boolean) {
    setUploading(true)
    try {
      const path = folder ? await host.pickFolder() : (await selectArchive(t('settings.skills.onePackage')))?.uri
      if (path) {
        await upload(path)
        toast.success(t('settings.resources.saved'))
      }
    } catch (err) {
      toast.error(hostErrorMessage(err))
    } finally {
      setUploading(false)
    }
  }
  if (loading) return <SectionLoading />
  if (!config) return <SectionHint>{error ?? t('settings.common.loadError')}</SectionHint>
  const groups = groupResources(config.server.skills, userId)
  return (
    <div className="flex max-w-3xl flex-col gap-8">
      {RESOURCE_CATEGORIES.map((category) => (
        <ResourceGroup
          key={category}
          category={category}
          empty={!groups[category].length}
          actions={
            category === 'mine' && (
              <>
                <Button size="sm" disabled={uploading} onClick={() => setEditing({ id: null })}>
                  <HugeiconsIcon icon={PlusSignIcon} size={14} />
                  {t('settings.skills.create')}
                </Button>
                <DropdownMenu>
                  <DropdownMenuTrigger render={<Button size="sm" variant="outline" disabled={uploading} />}>
                    {t('settings.skills.import')}
                    <HugeiconsIcon icon={ArrowDown01Icon} size={12} />
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    <DropdownMenuItem onClick={() => void importPackage(false)}>{t('settings.skills.fromZip')}</DropdownMenuItem>
                    <DropdownMenuItem onClick={() => void importPackage(true)}>{t('settings.skills.fromFolder')}</DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              </>
            )
          }
        >
          <ItemGroup className="gap-2">
            {groups[category].map((skill) => (
              <Item key={skill.id} variant="outline" size="sm">
                <ItemMedia variant="icon">
                  <HugeiconsIcon icon={BookOpen01Icon} size={16} />
                </ItemMedia>
                <ItemContent>
                  <ItemTitle>
                    {skill.name}
                    {!skill.ready && <Badge variant="outline">{t('settings.skills.notDownloaded')}</Badge>}
                  </ItemTitle>
                  <ItemDescription className="line-clamp-2">{skill.description}</ItemDescription>
                  {skill.tags.length > 0 && (
                    <div className="flex flex-wrap gap-1">
                      {skill.tags.map((tag) => (
                        <Badge key={tag.id} variant="secondary">
                          {tag.name}
                        </Badge>
                      ))}
                    </div>
                  )}
                </ItemContent>
                {category === 'mine' && (
                  <ItemActions>
                    <ResourceActions name={skill.name} onEdit={() => setEditing({ id: skill.id })} onShare={() => setSharing(skill)} onDelete={() => setDeleting(skill)}>
                      <DropdownMenuItem onClick={() => setReplacing(skill)}>{t('settings.skills.replacePackage')}</DropdownMenuItem>
                    </ResourceActions>
                  </ItemActions>
                )}
              </Item>
            ))}
          </ItemGroup>
        </ResourceGroup>
      ))}
      {editing && <SkillDialog key={editing.id ?? 'new'} id={editing.id} onClose={() => setEditing(null)} />}
      {sharing && <ResourceSharingDialog key={sharing.id} resource={{ kind: 'skill', id: sharing.id, name: sharing.name }} onClose={() => setSharing(null)} />}
      {deleting && <ResourceDeleteDialog key={deleting.id} kind="skill" item={deleting} onClose={() => setDeleting(null)} />}
      {replacing && <ReplaceSkillDialog key={replacing.id} skill={replacing} onClose={() => setReplacing(null)} />}
    </div>
  )
}
function SkillDialog({ id, onClose }: { id: string | null; onClose: () => void }) {
  const { t } = useTranslation()
  const state = useResourceDetail('skill', id)
  const getManifest = useSettings((s) => s.getSkillManifest),
    save = useSettings((s) => s.saveResource),
    create = useSettings((s) => s.createSkill)
  const [form, setForm] = useState({ name: '', description: '', content: '' })
  const [loaded, setLoaded] = useState(false),
    [manifestError, setManifestError] = useState<unknown>(null)
  useEffect(() => {
    let active = true
    setLoaded(false)
    setManifestError(null)
    if (id && state.detail)
      void getManifest(id)
        .then((value) => {
          if (!active) return
          if (value.revision !== state.detail!.resource.revision) throw new Error('resource_revision_conflict')
          setForm({ name: value.name, description: value.description, content: value.content })
          setLoaded(true)
        })
        .catch((err) => {
          if (active) setManifestError(err)
        })
    return () => {
      active = false
    }
  }, [id, state.detail, getManifest])
  const valid = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(form.name.trim()) && Boolean(form.description.trim()) && (!id || loaded)
  return (
    <ResourceDialog
      title={t(id ? 'settings.skills.edit' : 'settings.skills.create')}
      onClose={onClose}
      loading={state.loading || Boolean(id && state.detail && !loaded && !manifestError)}
      error={state.error || manifestError}
      reload={id ? state.reload : undefined}
      valid={valid}
      onSave={() => (id ? save('skill', form, id, state.detail!.etag) : create(form))}
    >
      <Field>
        <FieldLabel htmlFor="skill-name">{t('settings.resources.name')}</FieldLabel>
        <Input id="skill-name" value={form.name} maxLength={64} required onChange={(event) => setForm({ ...form, name: event.target.value })} />
        <FieldDescription>{t('settings.skills.nameHint')}</FieldDescription>
      </Field>
      <Field>
        <FieldLabel htmlFor="skill-description">{t('settings.resources.description')}</FieldLabel>
        <Textarea id="skill-description" value={form.description} rows={2} required onChange={(event) => setForm({ ...form, description: event.target.value })} />
      </Field>
      <Field>
        <FieldLabel htmlFor="skill-content">{t('settings.skills.content')}</FieldLabel>
        <Textarea id="skill-content" value={form.content} rows={10} className="font-mono text-xs" onChange={(event) => setForm({ ...form, content: event.target.value })} />
      </Field>
    </ResourceDialog>
  )
}
function ReplaceSkillDialog({ skill, onClose }: { skill: ServerSkill; onClose: () => void }) {
  const { t } = useTranslation()
  const state = useResourceDetail('skill', skill.id),
    upload = useSettings((s) => s.uploadSkill)
  const [file, setFile] = useState<{ name: string; uri: string } | null>(null)
  return (
    <ResourceDialog
      title={t('settings.skills.replacePackage')}
      description={t('settings.skills.replaceHint', { name: skill.name })}
      onClose={onClose}
      loading={state.loading}
      error={state.error}
      reload={state.reload}
      valid={Boolean(file && state.detail)}
      onSave={() => upload(file!.uri, skill.id, state.detail!.etag)}
    >
      <Button
        type="button"
        variant="outline"
        onClick={() =>
          void selectArchive(t('settings.skills.onePackage'))
            .then((file) => setFile(file ?? null))
            .catch((err) => toast.error(hostErrorMessage(err)))
        }
      >
        {t('settings.skills.chooseZip')}
      </Button>
      {file && <p className="break-all text-sm text-muted-foreground">{file.name}</p>}
    </ResourceDialog>
  )
}
