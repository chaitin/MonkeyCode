/**
 * [INPUT]: 技能个人目录合入账号草稿，正式资源沿用执行目录。 依赖当前资源的成员写入策略。 依赖设置仓库、skill-library 检索、共享必填字段、资源卡片与筛选工具栏、默认排序快照、创建向导及宿主文件选择。
 * [OUTPUT]: 导出 SkillsSection；共享目录按名称、命令、描述和标签展示，卡片描述最多两行，列表一行；管理菜单与默认开关分区，完整内容在详情查看。
 * [POS]: 设备身份缺少账号目录写权限时，目录编辑交给主窗口。手动新建要求填写技能指令；编辑已有包时可保留空正文。远程设备支持手动创建，本机另提供包导入与替换。创建成功后展示个人目录。 审核中的技能正文来自作者详情的完整草稿。
 *        本次停留期间开关留在原位，重进分区按最新默认值排序；筛选始终读取实时状态。首次同步等待正式目录，失败时显示作者摘要；账号故障由工作台提示一次。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { resourceEditVersion } from '@monkeyai/protocol/resource-reviews'
import { ResourceReviewContext, DraftReadError, useDraftRows } from '../ResourceReviews'
import { useContext, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useNavigate } from 'react-router'
import { readDraftLinks, reconcileDraft } from '@/features/sessions/skill-draft-links'
import { clientFileReferences } from '@/services/acp/file-references'
import { useSessions } from '@/features/sessions/store'
import { toast } from 'sonner'
import { HugeiconsIcon } from '@hugeicons/react'
import { BookOpen01Icon, FileZipIcon, Folder01Icon, PencilEdit02Icon, Search01Icon } from '@hugeicons/core-free-icons'
import { Badge } from '@monkeyai/ui/components/badge'
import { Button } from '@monkeyai/ui/components/button'
import { DropdownMenuItem } from '@monkeyai/ui/components/dropdown-menu'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@monkeyai/ui/components/tabs'
import { accountErrorAction, recoveryAction } from '@/features/auth/account-recovery'
import { notifyError } from '@/shared/notify-error'
import { useAuth } from '@/entities/account/store'
import { useSettings, type ServerSkill } from '@/features/settings/store'
import { ResourceToggle } from '@/features/settings/ResourceToggle'
import { resourceSharingSummary, RESOURCE_CATEGORIES } from '@/features/settings/resources'
import { emptySkillQuery, indexSkills, querySkills, SKILL_BATCH_SIZE, type SkillQuery } from '@/features/settings/skill-library'
import { useResourceDefaultOrder } from '@/features/settings/useResourceDefaultOrder'
import { host, windowTarget } from '@/services/host'
import { Markdown } from '@/shared/markdown/Markdown'
import { useResourcePolicy } from '../ResourcePolicy'
import { ResourceActions, ResourceDeleteDialog, ResourceDetailsDialog, ResourceDialog, useResourceDetail } from '../ResourceEditor'
import { ResourceTextField, ResourceTextareaField } from '../ResourceForm'
import { ResourceCatalogStatus, ResourceCreateButton, ResourceEmpty, ResourceList, ResourceRow, ResourcePage } from '../ResourceList'
import { ResourceCreateWizard } from '../ResourceCreateWizard'
import { TagBadges } from '../TagFilter'
import { ResourceToolbar } from '../ResourceToolbar'
import { SkillName, skillLabel } from '@/shared/ui/SkillName'
import { ManageInMain, RefreshResources, SectionHint, SectionLoading, useSettingsData } from '../shared'
import { ResourceSharingDialog } from './ResourceSharingDialog'
import { SkillImportDialog } from './SkillImportDialog'
import { ReplaceSkillDialog } from './SkillReplaceDialog'
import { errorMessage } from '@/shared/errors'
import { ErrorCode } from '@monkeyai/protocol'

export function SkillsSection() {
  const { canWrite } = useResourcePolicy()
  const { t } = useTranslation()
  const navigate = useNavigate()
  const draftScope = useAuth(s => s.account?.id || '')
  const [links, setLinks] = useState(() => readDraftLinks(draftScope))
  useEffect(() => {
    const refresh = () => setLinks(readDraftLinks(draftScope))
    refresh(); window.addEventListener('skill-draft-links', refresh); window.addEventListener('storage', refresh)
    return () => { window.removeEventListener('skill-draft-links', refresh); window.removeEventListener('storage', refresh) }
  }, [draftScope])
  const remote = windowTarget()?.transport === 'relay'
  const ready = useSessions(s => s.ready)
  useEffect(() => {
    if (remote || !draftScope || !ready) return
    const checks = new AbortController()
    for (const link of readDraftLinks(draftScope)) {
      void reconcileDraft(draftScope, link.workspace ?? '', link.session, link.dir, false,
        (session, path, refresh) => clientFileReferences.resolveCurrent(session, path, refresh), checks.signal)
    }
    return () => checks.abort()
  }, [remote, draftScope, ready])
  const userId = useAuth((s) => s.account?.user.id)
  const { config, error, catalogReadOnly } = useSettingsData()
  const accountKey = useAuth((s) => [s.account?.user.id, s.account?.server?.url].join('\n'))
  const packages = useSettings(s => s.skillPackages)
  const retrySkill = useSettings(s => s.retrySkill)
  const syncNow = useSettings(s => s.syncNow)
  const getSkillTags = useSettings(s => s.getSkillTags)
  const [refreshing, setRefreshing] = useState(false)
  const [query, setQuery] = useState(emptySkillQuery)
  const [limit, setLimit] = useState(SKILL_BATCH_SIZE)
  const listRef = useRef<HTMLDivElement>(null)
  const bottomRef = useRef<HTMLDivElement>(null)
  const deferredText = useDeferredValue(query.text)
  const { inventory: authorItems } = useContext(ResourceReviewContext)
  const entries = useMemo(() => config ? indexSkills(config, userId, authorItems) : [], [config?.server.skills, config?.skills, userId, authorItems])
  const defaultOrder = useResourceDefaultOrder(accountKey, entries, entry => config?.resourcePreferences.enabled[entry.id] === true)
  const counts = useMemo(() => { const counts = { team: 0, mine: 0, shared: 0 }; for (const entry of entries) counts[entry.category]++; return counts }, [entries])
  const result = useMemo(() => querySkills(entries, { ...query, text: deferredText }, config?.resourcePreferences.enabled, defaultOrder), [entries, query, deferredText, config?.resourcePreferences.enabled, defaultOrder])
  const teamTags = useMemo(() => new Set(entries.filter(entry => entry.category === 'team').flatMap(entry => entry.tags.map(tag => tag.id))), [entries])
  const tagCounts = useMemo(() => new Map(result.tags.map(tag => [tag.id, tag.count])), [result.tags])
  const filtered = Boolean(query.text || query.tags.length || query.defaultOnly)
  const catalogStatus = config?.resourceSyncStatus?.skills
  const catalogPending = !entries.length && !catalogStatus?.error && (catalogStatus?.state === 'idle' || catalogStatus?.state === 'syncing')
  const catalogFailed = !entries.length && Boolean(catalogStatus?.error)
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
  const showCreated = () => filter(emptySkillQuery('mine'))
  useEffect(() => { setQuery(emptySkillQuery()); setLimit(SKILL_BATCH_SIZE) }, [accountKey])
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
  const [creating, setCreating] = useState(false)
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
  const personalIds = useMemo(() => new Set(entries.flatMap(entry => entry.category === 'mine' && entry.server ? [entry.server.id] : [])), [entries])
  const drafts = useDraftRows(query.source === 'mine', query.text, query.defaultOnly, personalIds)
  const actions = <>
    <RefreshResources kind="skill" />
    {catalogReadOnly
      ? <ManageInMain section="skills" />
      : <ResourceCreateButton memberWrite label={t('settings.skills.create')} disabled={!config || picking}
          onClick={() => remote ? setEditing({ id: null }) : setCreating(true)} />}
  </>
  const sharedRecovery = recoveryAction(config) && accountErrorAction(config, catalogStatus?.error)
  const retryCatalog = !sharedRecovery && <Button size="sm" variant="outline" disabled={refreshing} onClick={() => { setRefreshing(true); void syncNow('skill').catch(error => {
    if (active.current) notifyError(error)
  }).finally(() => setRefreshing(false)) }}>{t('settings.resources.reload')}</Button>
  if (!config) return <ResourcePage section="skills" actions={actions}>
    <ResourceCatalogStatus error={error} />
  </ResourcePage>
  const viewing = entries.find(entry => entry.server?.id === viewingId)
  return (
    <ResourcePage section="skills" actions={actions}>
      {catalogStatus?.error && !sharedRecovery && entries.length > 0 && <div role="alert" className="flex items-center gap-3 text-sm">
        <p className="min-w-0 flex-1 text-muted-foreground">{t('settings.skills.catalogUnavailable')}</p>
        {retryCatalog}
      </div>}
      <Tabs value={query.source} className="gap-6" onValueChange={value => {
        if (RESOURCE_CATEGORIES.includes(value as SkillQuery['source'])) filter({ ...emptySkillQuery(value as SkillQuery['source']), defaultOnly: query.defaultOnly })
      }}>
        <ResourceToolbar textKey="settings.skills" searchLabel={t('settings.skills.search')}
          placeholder={t(query.source === 'team' ? 'settings.skills.searchWithTags' : 'settings.skills.search')}
          value={query.text} onChange={text => filter({ ...query, text })}
          showSearch={counts[query.source] > 0 || query.source === 'mine' && drafts.extra > 0 || filtered} filtered={filtered} onClear={() => filter(emptySkillQuery(query.source))}
          defaults={{ checked: query.defaultOnly, onChange: defaultOnly => filter({ ...query, defaultOnly }) }}
          tags={query.source === 'team' ? { textKey: 'settings.skills', loadTags: getSkillTags, available: teamTags, counts: tagCounts, untagged: result.untagged, selected: query.tags, onChange: tags => filter({ ...query, tags }) } : undefined}>
          <TabsList aria-label={t('settings.skills.categoriesLabel')}>
            {RESOURCE_CATEGORIES.map(category => <TabsTrigger key={category} value={category} aria-label={t('settings.skills.categories.' + category)} className="gap-2">
              {t('settings.skills.categories.' + category)}
              <span aria-hidden="true" className="resource-category-count">{catalogPending || catalogFailed ? '\u00a0' : counts[category] + (category === 'mine' ? drafts.extra : 0)}</span>
            </TabsTrigger>)}
          </TabsList>
        </ResourceToolbar>
        {RESOURCE_CATEGORIES.map(category => <TabsContent key={category} value={category}>
          {category === query.source && <div className="flex min-w-0 flex-col gap-3">
            {category === 'mine' && <DraftReadError />}
            <div ref={listRef}>
              {category==='mine' && !remote && !query.defaultOnly && links.filter(l=>l.name.toLowerCase().includes(query.text.toLowerCase())).map(l=><button key={JSON.stringify([l.session,l.dir])} className="flex w-full items-center justify-between rounded-lg border p-3" onClick={()=>void navigate('/sessions/'+encodeURIComponent(l.session))}><strong>{l.name}</strong><span className="text-xs text-muted-foreground">{t('skillDraft.returnToChat')}</span></button>)}
              {catalogFailed && drafts.rows.length > 0 && <ResourceList onEditDraft={canWrite && !catalogReadOnly ? id => setEditing({ id }) : undefined} drafts={drafts.rows} label={t('settings.skills.categories.mine')}>{null}</ResourceList>}
              {catalogPending ? <div className="resource-empty"><SectionLoading /></div>
                : catalogFailed ? <ResourceEmpty title={t('settings.skills.catalogLoadFailed')} actions={retryCatalog} />
                : <ResourceList onEditDraft={canWrite && !catalogReadOnly ? id => setEditing({ id }) : undefined} drafts={drafts.rows} label={t('settings.sections.skills')} empty={!total}
                emptyIcon={<HugeiconsIcon icon={filtered ? Search01Icon : BookOpen01Icon} />}
                emptyText={t(!filtered ? 'settings.skills.empty.' + query.source : query.defaultOnly && !query.text && !query.tags.length ? 'settings.skills.noDefaults' : 'settings.skills.noMatches')}>
                {visible.map(entry => {
                  const skill = entry.server
                  const state = packages[entry.id]
                  const defaultUse = config.resourcePreferences.enabled[entry.id] === true
                  const failed = skill && defaultUse && state?.packageVersion === skill.version && state.status === 'failed'
                  return <ResourceRow key={entry.id} data-skill-row reviewId={skill?.id} icon={BookOpen01Icon}
                    name={skillLabel(entry.command, entry.name)} nameContent={<SkillName command={entry.command} name={entry.name} primary="name" />}
                    description={entry.description} user={skill ? skill.user ?? null : undefined} metadata={skill ? resourceSharingSummary(skill, t) : undefined}
                    onOpen={skill ? () => setViewingId(skill.id) : undefined}
                    badges={<>
                      {entry.category === 'team' && <TagBadges tags={entry.tags} onSelect={id => filter({ ...query, tags: [id] })} />}
                      {!skill && <Badge variant="outline">{t('settings.liveResources.local')}</Badge>}
                    </>}
                    status={failed && <div className="flex flex-wrap items-center gap-2">
                      <span role="status" className="text-xs text-destructive">{t('settings.skills.unavailable')}</span>
                      <Button size="xs" variant="outline" onClick={() => void retrySkill(skill.id).catch(() => toast.error(t('settings.skills.unavailable')))}>{t('settings.skills.retry')}</Button>
                    </div>}
                    actions={skill && entry.category === 'mine' && <ResourceActions name={skill.name} onEdit={!canWrite || catalogReadOnly ? undefined : () => setEditing({ id: skill.id })} onShare={() => setSharing(skill)} onDelete={catalogReadOnly ? undefined : () => setDeleting(skill)}>
                        {!remote && <DropdownMenuItem disabled={!canWrite} onClick={() => setReplacing(skill)}>{t('settings.skills.replacePackage')}</DropdownMenuItem>}
                      </ResourceActions>}
                    toggle={<ResourceToggle id={entry.id} name={entry.name} defaultEnabled={false} />}
                  />
                })}
              </ResourceList>}
              {hasMore && canObserve && <div ref={bottomRef} data-skill-list-bottom aria-hidden="true" className="h-px" />}
            </div>
            {hasMore && !canObserve && <Button size="sm" variant="ghost" className="self-center" onClick={() => setLimit(current => Math.min(total, current + SKILL_BATCH_SIZE))}>{t('settings.skills.showMore')}</Button>}
          </div>}
        </TabsContent>)}
      </Tabs>
      {creating && <ResourceCreateWizard
        title={t('settings.skills.create')}
        description={t('settings.skills.createWizardHint')}
        options={[
          { kind: 'zip', icon: FileZipIcon, title: t('settings.skills.fromZip'), description: t('settings.skills.fromZipDescription') },
          { kind: 'folder', icon: Folder01Icon, title: t('settings.skills.fromFolder'), description: t('settings.skills.fromFolderDescription') },
          { kind: 'manual', icon: PencilEdit02Icon, title: t('settings.skills.manualTitle'), description: t('settings.skills.manualDescription') },
        ]}
        onPick={kind => {
          setCreating(false)
          if (kind === 'manual') setEditing({ id: null })
          else void importPackage(kind === 'folder')
        }}
        onClose={() => setCreating(false)}
      />}
      {importing?.accountKey === accountKey && <SkillImportDialog key={accountKey} paths={importing.paths} onCreated={showCreated} onClose={() => setImporting(null)} />}
      {editing && <SkillDialog key={editing.id ?? 'new'} id={editing.id} onCreated={showCreated} onClose={() => setEditing(null)} />}
      {viewing?.server && <SkillDetails key={viewing.id + ':' + viewing.server.version} skill={viewing.server} command={viewing.command} showTags={viewing.category === 'team'} onClose={() => setViewingId(null)} />}
      {sharing && <ResourceSharingDialog key={sharing.id} resource={{ kind: 'skill', id: sharing.id, name: sharing.name }} onClose={() => setSharing(null)} />}
      {deleting && <ResourceDeleteDialog key={deleting.id} kind="skill" item={deleting} onClose={() => setDeleting(null)} />}
      {replacing && <ReplaceSkillDialog key={replacing.id} skill={replacing} onClose={() => setReplacing(null)} />}
    </ResourcePage>
  )
}

function SkillDetails({ skill, command, showTags, onClose }: { skill: ServerSkill; command: string; showTags: boolean; onClose: () => void }) {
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
    <ResourceDetailsDialog title={<SkillName command={command} name={skill.name} primary="name" />} description={skill.description} onClose={onClose}>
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

function SkillDialog({ id, onCreated, onClose }: { id: string | null; onCreated?: () => void; onClose: () => void }) {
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
    if (id && state.detail?.resource.draft) {
      const { name, description, draft } = state.detail.resource
      if (typeof draft.content === 'string') {
        setForm({ name, description: description ?? '', content: draft.content })
        setLoaded(true)
      } else setManifestError(new Error('invalid_resource_review_response'))
    } else if (id && state.detail)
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
  const validName = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(form.name.trim())
  return (
    <ResourceDialog review={state.detail?.resource} memberWrite
      title={t(id ? 'settings.skills.edit' : 'settings.skills.create')}
      onClose={onClose}
      onSaved={id ? undefined : onCreated}
      loading={state.loading || Boolean(id && state.detail && !loaded && !manifestError)}
      error={state.error || manifestError}
      reload={id ? state.reload : undefined}
      validateFields
      valid={!id || loaded}
      onSave={() => (id ? save('skill', form, id, resourceEditVersion(state.detail)) : create(form))}
    >
      <ResourceTextField id="skill-name" label={t('settings.resources.name')} value={form.name} maxLength={64}
        issue={validName ? undefined : t('settings.skills.nameHint')} onChange={event => setForm({ ...form, name: event.target.value })} />
      <ResourceTextareaField id="skill-description" label={t('settings.resources.description')} value={form.description}
        rows={2} onChange={event => setForm({ ...form, description: event.target.value })} />
      <ResourceTextareaField id="skill-content" label={t('settings.skills.content')} value={form.content} required={id === null}
        rows={10} className="font-mono text-xs" onChange={event => setForm({ ...form, content: event.target.value })} />
    </ResourceDialog>
  )
}
