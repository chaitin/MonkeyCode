import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { HugeiconsIcon } from '@hugeicons/react'
import { ArrowDown01Icon, BookOpen01Icon } from '@hugeicons/core-free-icons'
import { Badge } from '@monkeyai/ui/components/badge'
import { Button } from '@monkeyai/ui/components/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@monkeyai/ui/components/dropdown-menu'
import { Field, FieldDescription, FieldLabel } from '@monkeyai/ui/components/field'
import { Input } from '@monkeyai/ui/components/input'
import { Textarea } from '@monkeyai/ui/components/textarea'
import { useAuth } from '@/entities/account/store'
import { useSettings, type ServerSkill } from '@/features/settings/store'
import { ResourceToggle } from '@/features/settings/ResourceToggle'
import { groupResources, RESOURCE_CATEGORIES } from '@/features/settings/resources'
import { host } from '@/services/host'
import { Markdown } from '@/shared/markdown/Markdown'
import { ResourceGroup } from '../ResourceGroup'
import { ResourceCreateButton, ResourceList, ResourcePage, ResourceRow } from '../ResourceList'
import { ResourceActions, ResourceDeleteDialog, ResourceDetailsDialog, ResourceDialog, useResourceDetail } from '../ResourceEditor'
import { SectionHint, SectionLoading, useSettingsData } from '../shared'
import { ResourceSharingDialog } from './ResourceSharingDialog'
import { SkillImportDialog } from './SkillImportDialog'
import { errorMessage } from '@/shared/errors'
import { ErrorCode } from '@monkeyai/protocol'

async function selectArchive(message: string) {
  const files = await host.pickFiles()
  if (files.length > 1) throw new Error(message)
  return files[0]
}

export function SkillsSection() {
  const { t } = useTranslation()
  const userId = useAuth((s) => s.account?.user.id)
  const { config, loading, error } = useSettingsData()
  const accountKey = useAuth((s) => [s.account?.user.id, s.account?.server?.url].join('\n'))
  const [editing, setEditing] = useState<{ id: string | null } | null>(null)
  const [viewingId, setViewingId] = useState<string | null>(null)
  const [sharing, setSharing] = useState<ServerSkill | null>(null)
  const [deleting, setDeleting] = useState<ServerSkill | null>(null)
  const [replacing, setReplacing] = useState<ServerSkill | null>(null)
  const [picking, setPicking] = useState(false)
  const [importing, setImporting] = useState<{ paths: string[]; accountKey: string } | null>(null)
  const pickingRef = useRef(false)
  const active = useRef(true)
  useEffect(() => {
    active.current = true
    return () => {
      active.current = false
    }
  }, [])
  async function importPackage(folder: boolean) {
    if (pickingRef.current) return
    pickingRef.current = true
    setPicking(true)
    try {
      const paths = folder ? await host.pickFolders() : (await host.pickFiles()).map((file) => file.uri)
      if (paths.length && active.current) setImporting({ paths, accountKey })
    } catch (err) {
      if (active.current) toast.error(errorMessage(err))
    } finally {
      pickingRef.current = false
      if (active.current) setPicking(false)
    }
  }
  if (loading && !config) return <SectionLoading />
  if (!config) return <SectionHint>{error ?? t('settings.common.loadError')}</SectionHint>
  const groups = groupResources(config.server.skills, userId)
  const viewing = config.server.skills.find((skill) => skill.id === viewingId)
  return (
    <ResourcePage>
      <SectionHint>{t('settings.liveResources.defaultsHint')}</SectionHint>
      {RESOURCE_CATEGORIES.map((category) => (
        <ResourceGroup
          key={category}
          category={category}
          empty={!groups[category].length && (category !== 'mine' || !config.skills.length)}
          actions={
            category === 'mine' && (
              <>
                <DropdownMenu>
                  <DropdownMenuTrigger render={<Button size="sm" variant="outline" disabled={picking} />}>
                    {t('settings.skills.import')}
                    <HugeiconsIcon icon={ArrowDown01Icon} size={12} />
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    <DropdownMenuItem onClick={() => void importPackage(false)}>{t('settings.skills.fromZip')}</DropdownMenuItem>
                    <DropdownMenuItem onClick={() => void importPackage(true)}>{t('settings.skills.fromFolder')}</DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
                <ResourceCreateButton label={t('settings.skills.create')} disabled={picking} onClick={() => setEditing({ id: null })} />
              </>
            )
          }
        >
          <ResourceList>
            {category === 'mine' && config.skills.map(skill => <ResourceRow key={skill.id} icon={BookOpen01Icon} name={skill.name} description={skill.description}
              badges={<><Badge variant="outline">{t('settings.liveResources.local')}</Badge><ResourceToggle id={skill.id} name={skill.name} /></>} />)}
            {groups[category].map((skill) => (
              <ResourceRow
                key={skill.id}
                icon={BookOpen01Icon}
                name={skill.name}
                description={skill.description}
                badges={<><ResourceToggle id={skill.resourceId} name={skill.name} />{!skill.ready && <Badge variant="outline">{t('settings.skills.notDownloaded')}</Badge>}</>}
                metadata={
                  skill.tags.length > 0
                    ? skill.tags.map((tag) => (
                        <Badge key={tag.id} variant="secondary">
                          {tag.name}
                        </Badge>
                      ))
                    : undefined
                }
                onOpen={() => (category === 'mine' ? setEditing({ id: skill.id }) : setViewingId(skill.id))}
                actions={
                  category === 'mine' && (
                    <ResourceActions name={skill.name} onEdit={() => setEditing({ id: skill.id })} onShare={() => setSharing(skill)} onDelete={() => setDeleting(skill)}>
                      <DropdownMenuItem onClick={() => setReplacing(skill)}>{t('settings.skills.replacePackage')}</DropdownMenuItem>
                    </ResourceActions>
                  )
                }
              />
            ))}
          </ResourceList>
        </ResourceGroup>
      ))}
      {importing?.accountKey === accountKey && <SkillImportDialog key={accountKey} paths={importing.paths} onClose={() => setImporting(null)} />}
      {editing && <SkillDialog key={editing.id ?? 'new'} id={editing.id} onClose={() => setEditing(null)} />}
      {viewing && <SkillDetails key={viewing.id + ':' + viewing.version + ':' + viewing.ready} skill={viewing} onClose={() => setViewingId(null)} />}
      {sharing && <ResourceSharingDialog key={sharing.id} resource={{ kind: 'skill', id: sharing.id, name: sharing.name }} onClose={() => setSharing(null)} />}
      {deleting && <ResourceDeleteDialog key={deleting.id} kind="skill" item={deleting} onClose={() => setDeleting(null)} />}
      {replacing && <ReplaceSkillDialog key={replacing.id} skill={replacing} onClose={() => setReplacing(null)} />}
    </ResourcePage>
  )
}

function SkillDetails({ skill, onClose }: { skill: ServerSkill; onClose: () => void }) {
  const { t } = useTranslation()
  const getContent = useSettings((s) => s.getSkillContent)
  const refresh = useSettings((s) => s.syncNow)
  const [content, setContent] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [retry, setRetry] = useState(0)
  useEffect(() => {
    let active = true
    setLoading(true)
    setError(null)
    void (async () => {
      if (retry) await refresh()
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
  }, [skill.id, getContent, refresh, retry])
  const errorText = error?.includes('skill_not_found')
    ? t('settings.resources.notFound')
    : error?.includes('skill_content_too_large')
      ? t('settings.skills.contentTooLarge')
      : error?.includes('skill_content_unavailable')
        ? t('settings.skills.contentUnavailable')
        : error
  return (
    <ResourceDetailsDialog title={skill.name} description={skill.description} onClose={onClose}>
      {skill.tags.length > 0 && (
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
        <Markdown text={content} />
      ) : (
        <SectionHint>{t('settings.skills.noContent')}</SectionHint>
      )}
    </ResourceDetailsDialog>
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
          if (value.revision !== state.detail!.resource.revision) throw new Error(ErrorCode.resourceRevisionConflict)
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
            .catch((err) => toast.error(errorMessage(err)))
        }
      >
        {t('settings.skills.chooseZip')}
      </Button>
      {file && <p className="break-all text-sm text-muted-foreground">{file.name}</p>}
    </ResourceDialog>
  )
}
