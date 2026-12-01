/**
 * [INPUT]: 依赖当前账号的有效授权、逐对象待审清单和审核记录；旧服务端使用申请明细或接收者查询。
 * [OUTPUT]: 扩大共享受限时仍展示接收者与撤销入口。 提供资源向用户或分组共享、查看接收者和撤销授权的弹窗。按窗口语言列出未随专家共享的知识库。只有生效对象进入接收者列表，其他结果按对象显示。
 * [POS]: 各资源分区共用的共享入口；区分用户与分组授权，写入时阻止重复提交和关闭，失败保留选择并折叠原始报错。 按审核单与接收方去重回执。后台刷新保留已有名单，读取成功后恢复授权操作。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { ShareHistory, useShareHistory, reviewTargetKey } from '../ResourceReviews'
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { HugeiconsIcon } from '@hugeicons/react'
import { Cancel01Icon } from '@hugeicons/core-free-icons'
import { ROOT_GROUP_ID, type ShareableResourceType, type UserSummary, type ResourceRecipients, type ShareTargets } from '@monkeyai/protocol'
import { Badge } from '@monkeyai/ui/components/badge'
import { Button } from '@monkeyai/ui/components/button'
import { Checkbox } from '@monkeyai/ui/components/checkbox'
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@monkeyai/ui/components/dialog'
import { Input } from '@monkeyai/ui/components/input'
import { Label } from '@monkeyai/ui/components/label'
import { Tabs, TabsList, TabsTrigger } from '@monkeyai/ui/components/tabs'
import { Spinner } from '@monkeyai/ui/components/spinner'
import { useAuth } from '@/entities/account/store'
import { useSettings } from '@/features/settings/store'
import { groupListUnsupported, groupTree, type GroupNode } from '@/features/settings/resource-groups'
import { ResourcePolicyNotice, useResourcePolicy } from '../ResourcePolicy'
import { ShareOutcomeList, type NamedShareOutcome } from './ShareOutcomeList'
import { errorMessage } from '@/shared/errors'

const MAX_RECIPIENTS = 100
const SEARCH_LIMIT = 20
type Recipient = UserSummary & { type: 'user' | 'group'; parent_id?: string }
type SearchState = { query: string; type: Recipient['type']; pending: boolean; users: Recipient[]; error: string | null }
type GroupListState = { status: 'pending' | 'ready' | 'error' | 'unsupported'; groups: Recipient[]; error: string | null }
const recipientKey = (recipient: Recipient) => recipient.type + '/' + recipient.id
const recipientsList = ({ users, groups }: ResourceRecipients): Recipient[] => [
  ...users.map(user => ({ ...user, type: 'user' as const })),
  ...groups.map(group => ({ ...group, type: 'group' as const })),
]
function shareTargets(recipients: Recipient[]): ShareTargets {
  const users = recipients.filter(item => item.type === 'user').map(item => item.id)
  const groups = recipients.filter(item => item.type === 'group').map(item => item.id)
  return { ...(users.length ? { user_ids: users } : {}), ...(groups.length ? { group_ids: groups } : {}) }
}

function userLabel(user: UserSummary): string {
  return user.email ? user.name + ' (' + user.email + ')' : user.name === user.id ? user.id : user.name + ' (' + user.id + ')'
}

function SharingError({ title, detail, onRetry, busy }: { title: string; detail: string | null; onRetry?: () => void; busy?: boolean }) {
  const { t } = useTranslation()
  return (
    <div role="alert" className="space-y-2 text-sm">
      <p className="text-destructive">{title}</p>
      {detail && <details className="text-xs text-muted-foreground">
        <summary className="w-fit cursor-pointer rounded-sm focus-visible:outline-2 focus-visible:outline-ring">{t('errors.showDetails')}</summary>
        <p className="mt-2 select-text whitespace-pre-wrap break-all">{detail}</p>
      </details>}
      {onRetry && <Button size="sm" variant="link" disabled={busy} onClick={onRetry}>{t('settings.resources.sharing.retry')}</Button>}
    </div>
  )
}

export function ResourceSharingDialog({ resource, onClose }: { resource: { kind: ShareableResourceType; id: string; name: string }; onClose: () => void }) {
  const { canExpand, refresh: refreshPolicy } = useResourcePolicy()
  const { t, i18n } = useTranslation()
  const userId = useAuth((s) => s.account?.user.id)
  const searchGroups = useSettings((s) => s.searchGroups)
  const [targetType, setTargetType] = useState<Recipient['type']>('user')
  const searchUsers = useSettings((s) => s.searchUsers)
  const getRecipients = useSettings((s) => s.getRecipients)
  const history = useShareHistory(resource.kind, resource.id, getRecipients)
  const shareResource = useSettings((s) => s.shareResource)
  const [confirmed, setConfirmed] = useState<{ snapshot?: ResourceRecipients; rows: Recipient[] } | null>(null)
  const recipients = confirmed && confirmed.snapshot === history.recipients ? confirmed.rows : history.recipients ? recipientsList(history.recipients) : []
  const hasRecipients = Boolean(history.recipients)
  const ready = hasRecipients && !history.error && !history.loading
  const loadError = history.error ? errorMessage(history.error) : null
  const [query, setQuery] = useState('')
  const [searchRetry, setSearchRetry] = useState(0)
  const [search, setSearch] = useState<SearchState>({ query: '', type: 'user', pending: false, users: [], error: null })
  const [groupList, setGroupList] = useState<GroupListState | null>(null)
  const [selected, setSelected] = useState<Recipient[]>([])
  const [mutation, setMutation] = useState<string | null>(null)
  const [outcomes, setOutcomes] = useState<NamedShareOutcome[]>([])
  const [actionError, setActionError] = useState<string | null>(null)
  const [unsharedBooks, setUnsharedBooks] = useState<string[]>([])
  const mounted = useRef(true)
  const inFlight = useRef(false)
  const searchInput = useRef<HTMLInputElement>(null)
  const busy = mutation !== null
  const q = query.trim()
  const queryTooLong = new TextEncoder().encode(q).length > 200
  const recipientIds = new Set(recipients.map(recipientKey))
  const pendingRecipients = new Map<string, 'pending' | 'waiting_for_content'>()
  for (const target of history.pending ?? []) pendingRecipients.set(target.subject_type + '/' + target.subject_id, target.status)
  const listedTargets = new Set(history.data?.flatMap(review => review.targets.map(target => reviewTargetKey(review.id, target))))
  for (const target of history.pending ?? []) listedTargets.add(reviewTargetKey(target.approval_id, target))
  const newOutcomes = outcomes.filter(item => !item.approval_id || !listedTargets.has(reviewTargetKey(item.approval_id, item)))
  for (const review of history.pending === undefined ? history.data ?? [] : []) {
    if (review.status !== 'pending' && !review.waiting) continue
    for (const target of review.targets) if (!target.withdrawn) pendingRecipients.set(target.subject_type + '/' + target.subject_id, review.waiting ? 'waiting_for_content' : 'pending')
  }
  for (const item of newOutcomes) {
    if (item.status === 'pending' || item.status === 'waiting_for_content') pendingRecipients.set(item.subject_type + '/' + item.subject_id, item.status)
  }
  const availableSelection = selected.filter(item => !recipientIds.has(recipientKey(item)) && !pendingRecipients.has(recipientKey(item)))
  useEffect(() => {
    if (availableSelection.length !== selected.length) setSelected(availableSelection)
  }, [availableSelection, selected.length])
  const selectedIds = new Set(availableSelection.map(recipientKey))
  const searchMatches = search.query === q && search.type === targetType
  const searchPending = Boolean(q) && !queryTooLong && (!searchMatches || search.pending)
  const results = searchMatches ? search.users : []
  const searchError = searchMatches ? search.error : null
  // 分组标签页没有关键词时按树展示全部分组；有关键词时与用户一样走服务端搜索，结果平铺
  const listing = targetType === 'group' && !q
  const tree = listing && groupList?.status === 'ready' ? groupTree(groupList.groups) : null
  const candidates = !listing && q && !queryTooLong && !searchPending && !searchError ? results : null

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  useEffect(() => {
    let active = true
    if (!q || queryTooLong) {
      setSearch({ query: q, type: targetType, pending: false, users: [], error: null })
      return
    }
    setSearch({ query: q, type: targetType, pending: true, users: [], error: null })
    const timer = window.setTimeout(() => {
      void (targetType === 'user' ? searchUsers(q) : searchGroups(q, SEARCH_LIMIT))
        .then((users) => {
          if (active) setSearch({ query: q, type: targetType, pending: false, users: users.filter((user) => targetType === 'group' || user.id !== userId).map(user => ({ ...user, type: targetType })), error: null })
        })
        .catch((error) => {
          if (active) setSearch({ query: q, type: targetType, pending: false, users: [], error: errorMessage(error) })
        })
    }, 250)
    return () => {
      active = false
      window.clearTimeout(timer)
    }
  }, [q, queryTooLong, targetType, searchUsers, searchGroups, userId, searchRetry])

  // 切到分组标签时加载一次分组列表；结果与资源无关，弹窗内复用，重试时清空状态重新加载
  useEffect(() => {
    if (targetType !== 'group' || groupList) return
    setGroupList({ status: 'pending', groups: [], error: null })
    void searchGroups('')
      .then((groups) => {
        if (mounted.current) setGroupList({ status: 'ready', groups: groups.map((group) => ({ ...group, type: 'group' as const })), error: null })
      })
      .catch((error) => {
        if (!mounted.current) return
        setGroupList(groupListUnsupported(error) ? { status: 'unsupported', groups: [], error: null } : { status: 'error', groups: [], error: errorMessage(error) })
      })
  }, [targetType, groupList, searchGroups])

  async function performMutation<T>(kind: string, request: () => Promise<T>, commit: (result: T) => void) {
    if (inFlight.current || !ready) return
    inFlight.current = true
    setMutation(kind)
    setActionError(null)
    setUnsharedBooks([])
    try {
      const result = await request()
      if (mounted.current) {
        commit(result)
        if (history.supported) history.refresh()
      }
    } catch (error) {
      if (mounted.current) {
        const reason = errorMessage(error)
        setActionError(reason)
        if (reason === 'member_resource_denied') refreshPolicy?.()
      }
    } finally {
      inFlight.current = false
      if (mounted.current) setMutation(null)
    }
  }

  function addRecipients() {
    const users = availableSelection
    if (!canExpand || !users.length || users.length > MAX_RECIPIENTS) return
    void performMutation(
      'share',
      () =>
        shareResource(
          resource.kind,
          resource.id,
          shareTargets(users),
        ),
      result => {
        if (result?.results?.some(item => item.status === 'denied')) refreshPolicy?.()
        if (resource.kind === 'expert') setUnsharedBooks((result?.unshared_knowledge_bases ?? []).filter(book => book.reason === 'cannot_manage_visibility').map(book => book.name))
        const byTarget = new Map(result?.results?.filter(row => row.resource_type === resource.kind && row.resource_id === resource.id)
          .map(row => [row.subject_type + '/' + row.subject_id, row]))
        const effective = users.filter(user => byTarget.get(recipientKey(user))?.status === 'effective')
        const updates = users.map(({ type, id, name }): NamedShareOutcome => ({
          ...byTarget.get(type + '/' + id) ?? {
            resource_type: resource.kind, resource_id: resource.id, subject_type: type, subject_id: id, status: 'unconfirmed',
          },
          name,
        })).filter(row => row.status !== 'effective')
        const submitted = new Set(users.map(recipientKey))
        setOutcomes(previous => [...previous.filter(item => !submitted.has(item.subject_type + '/' + item.subject_id)), ...updates])
        setConfirmed({ snapshot: history.recipients, rows: [...new Map([...recipients, ...effective].map(user => [recipientKey(user), user])).values()] })
        setSelected([])
        setQuery('')
        if (effective.length) toast.success(t('settings.resources.sharing.sharedTargets', { count: effective.length }))
      },
    )
  }

  /** 搜索结果与分组树共用的一行：复选框、名称与可选的说明；根组可选，勾选它等于共享给全部成员 */
  function recipientRow(user: Recipient, options: { detail?: string; inherited?: boolean } = {}) {
    const key = recipientKey(user)
    const root = user.type === 'group' && user.id === ROOT_GROUP_ID
    const alreadyShared = recipientIds.has(key)
    const waiting = pendingRecipients.get(key)
    const checked = selectedIds.has(key)
    return (
      <label className="flex cursor-pointer items-center gap-3 px-3 py-2">
        <Checkbox
          checked={alreadyShared || checked}
          disabled={!ready || busy || alreadyShared || Boolean(waiting) || (!checked && availableSelection.length >= MAX_RECIPIENTS)}
          aria-label={userLabel(user)}
          onCheckedChange={(value) => {
            if (!ready || busy || alreadyShared || waiting) return
            setSelected((previous) => {
              if (!value) return previous.filter((item) => recipientKey(item) !== key)
              return previous.some((item) => recipientKey(item) === key) || availableSelection.length >= MAX_RECIPIENTS ? previous : [...previous, user]
            })
          }}
        />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm" title={user.name}>{user.name}</span>
          {root ? (
            <span className="block text-xs text-muted-foreground">{t('settings.resources.sharing.rootGroupHint')}</span>
          ) : (
            options.detail && <span className="block truncate text-xs text-muted-foreground">{options.detail}</span>
          )}
        </span>
        {root && <Badge variant="outline">{t('settings.resources.sharing.rootGroup')}</Badge>}
        {alreadyShared && <Badge variant="outline">{t('settings.resources.sharing.alreadyShared')}</Badge>}
        {!alreadyShared && waiting && <Badge variant="outline">{t('settings.resources.sharing.outcome.' + waiting)}</Badge>}
        {!alreadyShared && options.inherited && <Badge variant="secondary">{t('settings.resources.sharing.inheritedShare')}</Badge>}
      </label>
    )
  }

  /** 递归渲染分组树；上级已共享时下级标“已随上级共享”，仍可单独勾选 */
  function renderTree(nodes: GroupNode<Recipient>[], inherited: boolean) {
    return nodes.map(({ group, children }) => {
      const shared = recipientIds.has(recipientKey(group))
      return (
        <li key={recipientKey(group)}>
          {recipientRow(group, { inherited })}
          {children.length > 0 && <ul className="ms-5 border-s ps-1">{renderTree(children, inherited || shared)}</ul>}
        </li>
      )
    })
  }

  return (
    <Dialog
      open
      onOpenChange={(open, details) => {
        if (open) return
        if (inFlight.current) details.cancel()
        else onClose()
      }}
    >
      <DialogContent showCloseButton={false} initialFocus={searchInput} className="flex flex-col gap-0 overflow-hidden p-0 sm:max-w-xl">
        <DialogHeader className="px-6 pt-6 pb-4 pe-12">
          <DialogTitle>{t('settings.resources.sharing.title', { name: resource.name })}</DialogTitle>
          <DialogDescription>
            {t('settings.resources.sharing.description')}
            {resource.kind === 'model' && <span className="mt-2 block">{t('settings.resources.sharing.modelHint')}</span>}
            {resource.kind === 'rule' && <span className="mt-2 block">{t('settings.resources.sharing.ruleHint')}</span>}
            {resource.kind === 'connector' && <span className="mt-2 block">{t('settings.resources.sharing.connectorHint')}</span>}
            {resource.kind === 'expert' && <span className="mt-2 block">{t('settings.resources.sharing.expertHint')}</span>}
          </DialogDescription>
        </DialogHeader>
        <DialogClose render={<Button variant="ghost" size="icon-sm" className="absolute top-4 end-4" disabled={busy} aria-label={t('settings.resources.sharing.close')} />}>
          <HugeiconsIcon icon={Cancel01Icon} size={16} />
        </DialogClose>
        <div className="min-h-0 min-w-0 space-y-5 overflow-y-auto overscroll-contain px-6 pt-1 pb-5">
          <ResourcePolicyNotice action="share" />
          {canExpand && <section className="space-y-3">
            <Tabs value={targetType} onValueChange={(value) => {
              if (value !== 'user' && value !== 'group') return
              setTargetType(value)
              setQuery('')
            }}>
              <TabsList aria-label={t('settings.resources.sharing.targetType')}>
                <TabsTrigger value="user" disabled={busy}>{t('settings.resources.sharing.users')}</TabsTrigger>
                <TabsTrigger value="group" disabled={busy}>{t('settings.resources.sharing.groups')}</TabsTrigger>
              </TabsList>
            </Tabs>
            {targetType === 'group' && <p className="text-xs text-muted-foreground">{t('settings.resources.sharing.groupHint')}</p>}
            <Label htmlFor="resource-share-search">{t(targetType === 'group' ? 'settings.resources.sharing.groupSearchLabel' : 'settings.resources.sharing.searchLabel')}</Label>
            <Input
              ref={searchInput}
              id="resource-share-search"
              type="search"
              autoComplete="off"
              value={query}
              disabled={busy}
              maxLength={200}
              aria-invalid={queryTooLong || undefined}
              placeholder={t(targetType === 'group' ? 'settings.resources.sharing.groupSearchPlaceholder' : 'settings.resources.sharing.searchPlaceholder')}
              onChange={(event) => setQuery(event.target.value)}
            />
            {availableSelection.length > 0 && (
              <div className="space-y-2">
                <p className="text-xs text-muted-foreground">{t('settings.resources.sharing.selected', { count: availableSelection.length })}</p>
                <div className="flex flex-wrap gap-1.5">
                  {availableSelection.map((user) => (
                    <Badge key={recipientKey(user)} variant="secondary" className="h-auto max-w-full gap-1 py-1 pr-1">
                      <span className="min-w-0 max-w-64 truncate" title={userLabel(user)}>
                        {user.type === 'group' && t('settings.resources.sharing.groupPrefix')}{userLabel(user)}
                      </span>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-xs"
                        disabled={busy}
                        aria-label={t('settings.resources.sharing.removeSelection', { name: userLabel(user) })}
                        onClick={() => setSelected((previous) => previous.filter((item) => recipientKey(item) !== recipientKey(user)))}
                      >
                        <HugeiconsIcon icon={Cancel01Icon} size={12} />
                      </Button>
                    </Badge>
                  ))}
                </div>
              </div>
            )}
            {queryTooLong && (
              <p role="alert" className="text-xs text-destructive">
                {t('settings.resources.sharing.queryTooLong')}
              </p>
            )}
            {searchPending && (
              <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
                <Spinner />
                {t('settings.resources.sharing.searching')}
              </p>
            )}
            {searchError && !queryTooLong && (
              <SharingError title={t(targetType === 'group' ? 'settings.resources.sharing.groupSearchFailed' : 'settings.resources.sharing.searchFailed')} detail={searchError} busy={busy} onRetry={() => setSearchRetry((value) => value + 1)} />
            )}
            {listing && groupList?.status === 'pending' && (
              <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
                <Spinner />
                {t('settings.resources.sharing.groupListLoading')}
              </p>
            )}
            {listing && groupList?.status === 'error' && (
              <SharingError title={t('settings.resources.sharing.groupListFailed')} detail={groupList.error} busy={busy} onRetry={() => setGroupList(null)} />
            )}
            {listing && groupList?.status === 'unsupported' && <p className="text-xs text-muted-foreground">{t('settings.resources.sharing.groupListUnsupported')}</p>}
            {tree &&
              (tree.length === 0 ? (
                <p role="status" className="text-sm text-muted-foreground">
                  {t('settings.resources.sharing.groupListEmpty')}
                </p>
              ) : (
                <ul aria-label={t('settings.resources.sharing.groupTree')} className="max-h-64 overflow-y-auto rounded-md border p-1">
                  {renderTree(tree, false)}
                </ul>
              ))}
            {candidates &&
              (candidates.length === 0 ? (
                <p role="status" className="text-sm text-muted-foreground">
                  {t(targetType === 'group' ? 'settings.resources.sharing.noGroups' : 'settings.resources.sharing.noResults')}
                </p>
              ) : (
                <ul aria-label={t('settings.resources.sharing.searchResults')} className="max-h-52 divide-y overflow-y-auto rounded-md border">
                  {candidates.map((user) => (
                    <li key={recipientKey(user)}>{recipientRow(user, { detail: user.email || user.id })}</li>
                  ))}
                </ul>
              ))}
            {availableSelection.length >= MAX_RECIPIENTS && <p className="text-xs text-muted-foreground">{t('settings.resources.sharing.selectionLimit')}</p>}
            {!listing && results.length === SEARCH_LIMIT && !searchPending && <p className="text-xs text-muted-foreground">{t('settings.resources.sharing.searchLimit')}</p>}
          </section>}
          <section className="space-y-3">
            <h3 className="text-sm font-medium">
              {t('settings.resources.sharing.recipients')}
              {hasRecipients && <span className="ms-2 text-muted-foreground">{recipients.length.toLocaleString(i18n.language)}</span>}
            </h3>
            {!hasRecipients && !loadError && (
              <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
                <Spinner />
                {t('settings.resources.sharing.loading')}
              </p>
            )}
            {loadError && (
              <SharingError title={t('settings.resources.sharing.loadFailed')} detail={loadError} onRetry={history.refresh} />
            )}
            {hasRecipients &&
              (recipients.length === 0 ? (
                <p className="text-sm text-muted-foreground">{t('settings.resources.sharing.none')}</p>
              ) : (
                <ul aria-label={t('settings.resources.sharing.recipients')} className="max-h-52 divide-y overflow-y-auto rounded-md border">
                  {recipients.map((user) => (
                    <li key={recipientKey(user)} className="flex items-center gap-3 px-3 py-2.5">
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm" title={user.name}>
                          {user.name}
                        </span>
                        {(user.email || user.name !== user.id) && <span className="block truncate text-xs text-muted-foreground">{user.email || user.id}</span>}
                      </span>
                      <Badge variant="outline">{t(user.type !== 'group' ? 'settings.resources.sharing.user' : user.id === ROOT_GROUP_ID ? 'settings.resources.sharing.rootGroup' : 'settings.resources.sharing.group')}</Badge>
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={!ready || busy}
                        aria-label={t('settings.resources.sharing.revokeUser', { name: userLabel(user) })}
                        onClick={() =>
                          void performMutation(
                            recipientKey(user),
                            () => shareResource(resource.kind, resource.id, shareTargets([user]), true),
                            () => {
                              setConfirmed({ snapshot: history.recipients, rows: recipients.filter(item => recipientKey(item) !== recipientKey(user)) })
                              toast.success(t('settings.resources.sharing.revoked'))
                            },
                          )
                        }
                      >
                        {t(mutation === recipientKey(user) ? 'settings.resources.sharing.revoking' : 'settings.resources.sharing.revoke')}
                      </Button>
                    </li>
                  ))}
                </ul>
              ))}
          </section>
          {recipients.some(item => item.type === 'group') && <p className="text-xs text-muted-foreground">{t('settings.resources.sharing.revokeHint')}</p>}
          {unsharedBooks.length > 0 && <p role="status" className="text-sm">{t(outcomes.length ? 'settings.resources.sharing.skippedBooks' : 'settings.experts.shareSkippedKnowledge', { names: new Intl.ListFormat(i18n.language).format(unsharedBooks) })}</p>}
          <ShareOutcomeList items={newOutcomes} />
          <ShareHistory history={{ ...history, error: undefined }} names={new Map([
            ...recipients.map(item => [recipientKey(item), item.name] as const),
            ...(groupList?.status === 'ready' ? groupList.groups : []).map(item => [recipientKey(item), item.name] as const),
            ...outcomes.map(item => [item.subject_type + '/' + item.subject_id, item.name] as const),
            ...results.map(item => [recipientKey(item), item.name] as const),
          ])} />
          {actionError && (
            <SharingError title={t(actionError === 'member_resource_denied' ? 'settings.resources.sharing.policyDenied' : 'settings.resources.sharing.actionFailed')} detail={actionError === 'member_resource_denied' ? null : actionError} />
          )}
        </div>
        <DialogFooter className="border-t px-6 py-4">
          <DialogClose render={<Button variant="outline" disabled={busy} />}>{t('settings.resources.sharing.close')}</DialogClose>
          <Button disabled={!canExpand || !ready || busy || availableSelection.length === 0} onClick={addRecipients}>
            {busy && mutation === 'share' ? (
              <>
                <Spinner />
                {t('settings.resources.sharing.sharing')}
              </>
            ) : availableSelection.length ? (
              t('settings.resources.sharing.shareSelected', { count: availableSelection.length })
            ) : (
              t('settings.resources.sharing.action')
            )}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
