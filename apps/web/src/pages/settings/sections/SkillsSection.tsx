import { useDeferredValue, useEffect, useId, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { HugeiconsIcon } from '@hugeicons/react'
import { ArrowDown01Icon, BookOpen01Icon, PlusSignIcon, Search01Icon } from '@hugeicons/core-free-icons'
import { Badge } from '@monkeyai/ui/components/badge'
import { Button } from '@monkeyai/ui/components/button'
import { Checkbox } from '@monkeyai/ui/components/checkbox'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@monkeyai/ui/components/dropdown-menu'
import { Field, FieldDescription, FieldLabel } from '@monkeyai/ui/components/field'
import { Input } from '@monkeyai/ui/components/input'
import { InputGroup, InputGroupAddon, InputGroupInput } from '@monkeyai/ui/components/input-group'
import { ItemMedia } from '@monkeyai/ui/components/item'
import { Popover, PopoverContent, PopoverTrigger } from '@monkeyai/ui/components/popover'
import { Separator } from '@monkeyai/ui/components/separator'
import { Switch } from '@monkeyai/ui/components/switch'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@monkeyai/ui/components/table'
import { Textarea } from '@monkeyai/ui/components/textarea'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@monkeyai/ui/components/tabs'
import { useAuth } from '@/entities/account/store'
import { useSettings, type ServerSkill } from '@/features/settings/store'
import { ResourceToggle } from '@/features/settings/ResourceToggle'
import { resourceSharingSummary, RESOURCE_CATEGORIES } from '@/features/settings/resources'
import { emptySkillQuery, indexSkills, querySkills, SKILL_BATCH_SIZE, UNTAGGED, type SkillQuery } from '@/features/settings/skill-library'
import { host } from '@/services/host'
import { Markdown } from '@/shared/markdown/Markdown'
import { ResourceActions, ResourceDeleteDialog, ResourceDetailsDialog, ResourceDialog, useResourceDetail } from '../ResourceEditor'
import { ResourceOwner } from '../ResourceList'
import { SectionHint, SectionLoading, useSettingsData } from '../shared'
import { ResourceSharingDialog } from './ResourceSharingDialog'
import { SkillImportDialog } from './SkillImportDialog'
import { errorMessage } from '@/shared/errors'
import { ErrorCode, type SkillTags } from '@monkeyai/protocol'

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
  const packages = useSettings(s => s.skillPackages)
  const retrySkill = useSettings(s => s.retrySkill)
  const syncNow = useSettings(s => s.syncNow)
  const getSkillTags = useSettings(s => s.getSkillTags)
  const [refreshing, setRefreshing] = useState(false)
  const defaultFilterId = useId()
  const [query, setQuery] = useState(emptySkillQuery)
  const [limit, setLimit] = useState(SKILL_BATCH_SIZE)
  const [tagQuery, setTagQuery] = useState('')
  const [tagLimit, setTagLimit] = useState(30)
  const [tagOpen, setTagOpen] = useState(false)
  const [tagCatalog, setTagCatalog] = useState<{ accountKey: string; tags: SkillTags['tags'] } | null>(null)
  const [tagsLoading, setTagsLoading] = useState(false)
  const [tagsError, setTagsError] = useState(false)
  const [tagsRetry, setTagsRetry] = useState(0)
  const tagListRef = useRef<HTMLDivElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const bottomRef = useRef<HTMLDivElement>(null)
  const deferredText = useDeferredValue(query.text)
  const entries = useMemo(() => config ? indexSkills(config, userId) : [], [config?.server.skills, config?.skills, userId])
  const counts = useMemo(() => { const counts = { team: 0, mine: 0, shared: 0 }; for (const entry of entries) counts[entry.category]++; return counts }, [entries])
  const result = useMemo(() => querySkills(entries, { ...query, text: deferredText }, config?.resourcePreferences.enabled), [entries, query, deferredText, config?.resourcePreferences.enabled])
  const teamTags = useMemo(() => new Set(entries.filter(entry => entry.category === 'team').flatMap(entry => entry.tags.map(tag => tag.id))), [entries])
  const tagOptions = useMemo(() => {
    if (query.source !== 'team' || tagCatalog?.accountKey !== accountKey) return []
    const counts = new Map(result.tags.map(tag => [tag.id, tag.count]))
    const tags = tagCatalog.tags.filter(tag => teamTags.has(tag.id)).map(tag => ({ ...tag, count: counts.get(tag.id) ?? 0 }))
    return [{ id: UNTAGGED, name: t('settings.skills.untagged'), count: result.untagged }, ...tags].filter(tag => tag.name.toLocaleLowerCase().includes(tagQuery.trim().toLocaleLowerCase()))
  }, [query.source, tagCatalog, accountKey, teamTags, result.tags, result.untagged, tagQuery, t])
  const filtered = Boolean(query.text || query.tags.length || query.defaultOnly)
  const visible = result.entries.slice(0, limit)
  const shown = visible.length, total = result.entries.length, hasMore = shown < total
  const canObserve = typeof IntersectionObserver === 'function'
  const filter = (value: SkillQuery) => {
    setQuery(value)
    setLimit(SKILL_BATCH_SIZE)
    const node = listRef.current
    const scroller = node?.closest('[data-settings-scroll]') ?? node?.ownerDocument.scrollingElement ?? node?.ownerDocument.documentElement
    if (scroller) scroller.scrollTop = 0
  }
  useEffect(() => { setQuery(emptySkillQuery()); setLimit(SKILL_BATCH_SIZE) }, [accountKey])
  useEffect(() => { setTagQuery(''); setTagLimit(30); setTagOpen(false); setTagCatalog(null) }, [query.source, accountKey])
  useEffect(() => {
    if (!tagOpen || query.source !== 'team') return
    let active = true
    setTagsLoading(true)
    setTagsError(false)
    setTagCatalog(null)
    void getSkillTags().then(result => {
      if (active) setTagCatalog({ accountKey, tags: result.tags })
    }).catch(() => {
      if (active) setTagsError(true)
    }).finally(() => {
      if (active) setTagsLoading(false)
    })
    return () => { active = false }
  }, [tagOpen, query.source, accountKey, getSkillTags, tagsRetry])
  useEffect(() => {
    const bottom = bottomRef.current
    if (!bottom || !hasMore || !canObserve || deferredText !== query.text) return
    let consumed = false
    const observer = new IntersectionObserver(entries => {
      if (consumed || !entries.some(entry => entry.isIntersecting)) return
      consumed = true
      observer.disconnect()
      setLimit(current => Math.min(total, current + SKILL_BATCH_SIZE))
    }, { root: bottom.closest('[data-settings-scroll]'), rootMargin: '0px 0px 160px 0px' })
    observer.observe(bottom)
    // Discard already queued callbacks after a filter, account or batch changes.
    return () => { consumed = true; observer.disconnect() }
  }, [hasMore, canObserve, shown, total, deferredText, query.text, query.tags, query.source, query.defaultOnly, accountKey])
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
  const viewing = entries.find(entry => entry.server?.id === viewingId)
  return (
    <div className="flex min-w-0 flex-col gap-4">
      {config.resourceSyncStatus?.skills?.error && <div role="alert" className="flex items-center gap-3 text-sm">
        <p className="min-w-0 flex-1 text-muted-foreground">{t('settings.skills.catalogUnavailable')}</p>
        <Button size="sm" variant="outline" disabled={refreshing} onClick={() => { setRefreshing(true); void syncNow().catch(error => toast.error(errorMessage(error))).finally(() => setRefreshing(false)) }}>{t('settings.resources.reload')}</Button>
      </div>}
      <Tabs value={query.source} className="gap-3" onValueChange={value => {
        if (RESOURCE_CATEGORIES.includes(value as SkillQuery['source'])) filter({ ...emptySkillQuery(value as SkillQuery['source']), defaultOnly: query.defaultOnly })
      }}>
        <div className="flex flex-wrap items-center justify-between gap-3 border-b pb-2">
          <TabsList variant="line" aria-label={t('settings.skills.categoriesLabel')} className="gap-3 px-0">
            {RESOURCE_CATEGORIES.map(category => <TabsTrigger key={category} value={category} aria-label={t('settings.skills.categories.' + category)} className="gap-2 px-3 after:bg-primary-text data-active:text-primary-text dark:data-active:text-primary-text">
              {t('settings.skills.categories.' + category)}
              <span aria-hidden="true" className="text-xs tabular-nums text-muted-foreground">{counts[category]}</span>
            </TabsTrigger>)}
          </TabsList>
          {query.source === 'mine' && <div className="flex items-center gap-2">
            <DropdownMenu>
              <DropdownMenuTrigger render={<Button size="sm" variant="outline" disabled={picking} />}>
                {t('settings.skills.import')}<HugeiconsIcon icon={ArrowDown01Icon} size={12} />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem onClick={() => void importPackage(false)}>{t('settings.skills.fromZip')}</DropdownMenuItem>
                <DropdownMenuItem onClick={() => void importPackage(true)}>{t('settings.skills.fromFolder')}</DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
            <Button size="sm" disabled={picking} onClick={() => setEditing({ id: null })}>
              <HugeiconsIcon icon={PlusSignIcon} size={14} />{t('settings.skills.create')}
            </Button>
          </div>}
        </div>
        {RESOURCE_CATEGORIES.map(category => <TabsContent key={category} value={category}>
          {category === query.source && <div className="flex min-w-0 flex-col gap-3">
            <div className="flex flex-wrap items-center gap-3">
              <InputGroup className="min-w-52 flex-1">
                <InputGroupAddon><HugeiconsIcon icon={Search01Icon} size={16} /></InputGroupAddon>
                <InputGroupInput aria-label={t('settings.skills.search')} placeholder={t(query.source === 'team' ? 'settings.skills.searchWithTags' : 'settings.skills.search')} value={query.text} onChange={event => filter({ ...query, text: event.target.value })} />
              </InputGroup>
              {query.source === 'team' && <Popover open={tagOpen} onOpenChange={open => { setTagOpen(open); if (open) { setTagQuery(''); setTagLimit(30) } }}>
                <PopoverTrigger render={<Button variant="outline" />}>{t('settings.skills.filterTags')}{query.tags.length > 0 && ` (${query.tags.length})`}<HugeiconsIcon icon={ArrowDown01Icon} size={14} /></PopoverTrigger>
                <PopoverContent align="end" className="w-72 space-y-3 p-3">
                  <Input aria-label={t('settings.skills.searchTags')} placeholder={t('settings.skills.searchTags')} value={tagQuery} onChange={event => { setTagQuery(event.target.value); setTagLimit(30); if (tagListRef.current) tagListRef.current.scrollTop = 0 }} />
                  <div ref={tagListRef} data-skill-tags-scroll className="max-h-64 space-y-1 overflow-y-auto overscroll-contain" onScroll={event => {
                    const node = event.currentTarget
                    if (node.scrollHeight - node.scrollTop - node.clientHeight <= 48 && tagLimit < tagOptions.length) setTagLimit(Math.min(tagOptions.length, tagLimit + 30))
                  }}>
                    {tagsLoading && <SectionLoading />}
                    {tagsError && <div role="alert" className="space-y-2 py-2 text-sm">
                      <p className="text-muted-foreground">{t('settings.skills.tagsUnavailable')}</p>
                      <Button size="sm" variant="ghost" onClick={() => setTagsRetry(value => value + 1)}>{t('settings.skills.retry')}</Button>
                    </div>}
                    {tagOptions.slice(0, tagLimit).map(tag => <label key={tag.id} className="flex cursor-pointer items-center gap-2 rounded px-1 py-1.5 hover:bg-accent">
                      <Checkbox checked={query.tags.includes(tag.id)} onCheckedChange={checked => filter({ ...query, tags: checked ? [...query.tags, tag.id] : query.tags.filter(id => id !== tag.id) })} />
                      <span className="min-w-0 flex-1 truncate" title={tag.name}>{tag.name}</span><span className="text-xs tabular-nums text-muted-foreground">{tag.count}</span>
                    </label>)}
                    {!tagsLoading && !tagsError && !tagOptions.length && <p className="py-3 text-sm text-muted-foreground">{t('settings.skills.noMatches')}</p>}
                  </div>
                  {query.tags.length > 0 && <Button size="sm" variant="ghost" onClick={() => filter({ ...query, tags: [] })}>{t('settings.skills.clearTags')}</Button>}
                </PopoverContent>
              </Popover>}
              {filtered && <Button size="sm" variant="ghost" onClick={() => filter(emptySkillQuery(query.source))}>{t('settings.skills.clearFilters')}</Button>}
              <Separator orientation="vertical" className="hidden h-5 data-vertical:self-center sm:block" />
              <Field orientation="horizontal" className="w-auto gap-3">
                <FieldLabel htmlFor={defaultFilterId} className="cursor-pointer whitespace-nowrap font-normal">{t('settings.skills.onlyDefaults')}</FieldLabel>
                <Switch id={defaultFilterId} aria-label={t('settings.skills.onlyDefaults')} checked={query.defaultOnly} onCheckedChange={value => filter({ ...query, defaultOnly: value })} />
              </Field>
            </div>
            <div ref={listRef}>
              <Table className="table-fixed" aria-label={t('settings.sections.skills')}>
                <TableHeader className="bg-muted/50">
                  <TableRow className="hover:bg-transparent">
                    <TableHead scope="col" className="px-3 text-xs text-muted-foreground">{t('settings.sections.skills')}</TableHead>
                    <TableHead scope="col" className="w-20 px-2 text-xs text-muted-foreground lg:w-32 lg:px-3">{t('settings.resources.owner')}</TableHead>
                    <TableHead scope="col" className="w-36 px-3 text-right text-xs whitespace-normal text-muted-foreground md:w-48">{t('settings.skills.defaultUse')}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {visible.map(entry => {
                    const skill = entry.server
                    const state = packages[entry.id]
                    const defaultUse = config.resourcePreferences.enabled[entry.id] === true
                    const failed = skill && defaultUse && state?.packageVersion === skill.version && state.status === 'failed'
                    return <TableRow key={entry.id} data-skill-row>
                      <TableCell className="px-3 py-3 whitespace-normal">
                        <div className="flex min-w-0 items-start gap-3">
                          <ItemMedia variant="icon" className="size-9 rounded-lg bg-muted/60 text-muted-foreground"><HugeiconsIcon icon={BookOpen01Icon} className="size-4" /></ItemMedia>
                          <div className="min-w-0 flex-1 space-y-1">
                            {skill
                              ? <Button variant="link" className="h-auto max-w-full min-w-0 justify-start p-0 text-left text-foreground" title={entry.name} onClick={() => setViewingId(skill.id)}><span className="truncate">{entry.name}</span></Button>
                              : <span className="block truncate font-medium" title={entry.name}>{entry.name}</span>}
                            {entry.description && <p className="line-clamp-2 text-xs leading-5 break-words text-muted-foreground">{entry.description}</p>}
                            {entry.category === 'team' && entry.tags.length > 0 && <div className="flex min-w-0 max-w-full flex-wrap items-center gap-1.5 pt-1">
                              {entry.tags.slice(0, 3).map(tag => <Badge key={tag.id} variant="secondary" className="max-w-full rounded-full font-normal" render={<button type="button" onClick={() => filter({ ...query, tags: [tag.id] })} />}>
                                <span className="truncate" title={tag.name}>{tag.name}</span>
                              </Badge>)}
                              {entry.tags.length > 3 && <span className="text-xs text-muted-foreground">+{entry.tags.length - 3}</span>}
                            </div>}
                            {skill && resourceSharingSummary(skill, t) && <p className="text-xs text-muted-foreground">{resourceSharingSummary(skill, t)}</p>}
                            {!skill && <Badge variant="outline" className="rounded-full font-normal">{t('settings.liveResources.local')}</Badge>}
                            {failed && <div className="flex flex-wrap items-center gap-2">
                              <span role="status" className="text-xs text-destructive">{t('settings.skills.unavailable')}</span>
                              <Button size="xs" variant="outline" onClick={() => void retrySkill(skill.id).catch(() => toast.error(t('settings.skills.unavailable')))}>{t('settings.skills.retry')}</Button>
                            </div>}
                          </div>
                        </div>
                      </TableCell>
                      <TableCell className="px-2 py-3 lg:px-3">
                        {skill ? <ResourceOwner user={skill.user} /> : <span className="text-muted-foreground">—</span>}
                      </TableCell>
                      <TableCell className="px-3 py-3 text-right">
                        <div className="flex items-center justify-end gap-3">
                          {skill && entry.category === 'mine' && <ResourceActions name={skill.name} onEdit={() => setEditing({ id: skill.id })} onShare={() => setSharing(skill)} onDelete={() => setDeleting(skill)}>
                            <DropdownMenuItem onClick={() => setReplacing(skill)}>{t('settings.skills.replacePackage')}</DropdownMenuItem>
                          </ResourceActions>}
                          <ResourceToggle id={entry.id} name={entry.name} defaultEnabled={false} size="default" />
                        </div>
                      </TableCell>
                    </TableRow>
                  })}
                  {!total && <TableRow className="hover:bg-transparent"><TableCell colSpan={3} className="py-12 text-center text-sm whitespace-normal text-muted-foreground">{t(query.defaultOnly && !query.text && !query.tags.length ? 'settings.skills.noDefaults' : 'settings.skills.noMatches')}</TableCell></TableRow>}
                </TableBody>
              </Table>
              {hasMore && canObserve && <div ref={bottomRef} data-skill-list-bottom aria-hidden="true" className="h-px" />}
            </div>
            {hasMore && !canObserve && <Button size="sm" variant="ghost" className="self-center" onClick={() => setLimit(current => Math.min(total, current + SKILL_BATCH_SIZE))}>{t('settings.skills.showMore')}</Button>}
          </div>}
        </TabsContent>)}
      </Tabs>
      {importing?.accountKey === accountKey && <SkillImportDialog key={accountKey} paths={importing.paths} onClose={() => setImporting(null)} />}
      {editing && <SkillDialog key={editing.id ?? 'new'} id={editing.id} onClose={() => setEditing(null)} />}
      {viewing?.server && <SkillDetails key={viewing.id + ':' + viewing.server.version} skill={viewing.server} showTags={viewing.category === 'team'} onClose={() => setViewingId(null)} />}
      {sharing && <ResourceSharingDialog key={sharing.id} resource={{ kind: 'skill', id: sharing.id, name: sharing.name }} onClose={() => setSharing(null)} />}
      {deleting && <ResourceDeleteDialog key={deleting.id} kind="skill" item={deleting} onClose={() => setDeleting(null)} />}
      {replacing && <ReplaceSkillDialog key={replacing.id} skill={replacing} onClose={() => setReplacing(null)} />}
    </div>
  )
}

function SkillDetails({ skill, showTags, onClose }: { skill: ServerSkill; showTags: boolean; onClose: () => void }) {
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
    <ResourceDetailsDialog title={skill.name} description={skill.description} onClose={onClose}>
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
