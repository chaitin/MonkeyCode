/**
 * [INPUT]: 依赖当前账号、设置仓库的接收者查询与共享写入，以及共享弹窗控件。
 * [OUTPUT]: 提供资源向用户或分组共享、查看接收者和撤销授权的弹窗。
 * [POS]: 各资源分区共用的共享入口；区分用户与分组授权，写入时阻止重复提交和关闭，失败保留选择并折叠原始报错。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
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
import { errorMessage } from '@/shared/errors'

const MAX_RECIPIENTS = 100
const SEARCH_LIMIT = 20
/** 分组标签页不带关键词列出的上限，即服务端允许的最大 limit */
const GROUP_LIST_LIMIT = 100
type Recipient = UserSummary & { type: 'user' | 'group'; parent_id?: string }
type GroupNode = { group: Recipient; children: GroupNode[] }
type SearchState = { query: string; type: Recipient['type']; pending: boolean; users: Recipient[]; error: string | null }
type GroupListState = { status: 'pending' | 'ready' | 'error' | 'unsupported'; groups: Recipient[]; error: string | null }
/** 旧服务端仍要求搜索关键词：运行时以 group_list_unsupported 原因码拒绝，弹窗退回搜索而不是报错 */
const groupListUnsupported = (error: unknown) => (error as { data?: { reason?: unknown } } | null)?.data?.reason === 'group_list_unsupported'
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

/** 把列出的分组按 parent_id 组成树：根组排最前，父组不在结果里（例如超出列表上限）的分组当作顶层，同级按名称排序。 */
function groupTree(groups: Recipient[]): GroupNode[] {
  const ids = new Set(groups.map((group) => group.id))
  const children = new Map<string | undefined, Recipient[]>()
  for (const group of groups) {
    const parent = group.parent_id && ids.has(group.parent_id) && group.parent_id !== group.id ? group.parent_id : undefined
    children.set(parent, [...(children.get(parent) ?? []), group])
  }
  const build = (parent: string | undefined, seen: Set<string>): GroupNode[] =>
    (children.get(parent) ?? [])
      .filter((group) => !seen.has(group.id))
      .sort((a, b) => Number(b.id === ROOT_GROUP_ID) - Number(a.id === ROOT_GROUP_ID) || a.name.localeCompare(b.name))
      .map((group) => ({ group, children: build(group.id, new Set([...seen, group.id])) }))
  return build(undefined, new Set())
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
  const { t } = useTranslation()
  const userId = useAuth((s) => s.account?.user.id)
  const searchGroups = useSettings((s) => s.searchGroups)
  const [targetType, setTargetType] = useState<Recipient['type']>('user')
  const searchUsers = useSettings((s) => s.searchUsers)
  const getRecipients = useSettings((s) => s.getRecipients)
  const shareResource = useSettings((s) => s.shareResource)
  const [recipients, setRecipients] = useState<Recipient[]>([])
  const [ready, setReady] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [loadRetry, setLoadRetry] = useState(0)
  const [query, setQuery] = useState('')
  const [searchRetry, setSearchRetry] = useState(0)
  const [search, setSearch] = useState<SearchState>({ query: '', type: 'user', pending: false, users: [], error: null })
  const [groupList, setGroupList] = useState<GroupListState | null>(null)
  const [selected, setSelected] = useState<Recipient[]>([])
  const [mutation, setMutation] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const mounted = useRef(true)
  const inFlight = useRef(false)
  const searchInput = useRef<HTMLInputElement>(null)
  const busy = mutation !== null
  const q = query.trim()
  const queryTooLong = new TextEncoder().encode(q).length > 200
  const recipientIds = new Set(recipients.map(recipientKey))
  const selectedIds = new Set(selected.map(recipientKey))
  const searchMatches = search.query === q && search.type === targetType
  const searchPending = Boolean(q) && !queryTooLong && (!searchMatches || search.pending)
  const results = searchMatches ? search.users : []
  const searchError = searchMatches ? search.error : null
  // 分组标签页没有关键词时按树展示全部分组；有关键词时与用户一样走服务端搜索，结果平铺
  const listing = targetType === 'group' && !q
  const tree = listing && groupList?.status === 'ready' ? groupTree(groupList.groups) : null
  const treeEmpty = tree !== null && !groupList?.groups.some((group) => group.id !== ROOT_GROUP_ID)
  const candidates = !listing && q && !queryTooLong && !searchPending && !searchError ? results : null

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  useEffect(() => {
    let active = true
    setReady(false)
    setLoadError(null)
    void getRecipients(resource.kind, resource.id)
      .then((users) => {
        if (!active) return
        setRecipients(recipientsList(users))
        setReady(true)
      })
      .catch((error) => {
        if (active) setLoadError(errorMessage(error))
      })
    return () => {
      active = false
    }
  }, [resource.kind, resource.id, getRecipients, loadRetry])

  useEffect(() => {
    let active = true
    if (!q || queryTooLong) {
      setSearch({ query: q, type: targetType, pending: false, users: [], error: null })
      return
    }
    setSearch({ query: q, type: targetType, pending: true, users: [], error: null })
    const timer = window.setTimeout(() => {
      void (targetType === 'user' ? searchUsers(q) : searchGroups(q))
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
    void searchGroups('', GROUP_LIST_LIMIT)
      .then((groups) => {
        if (mounted.current) setGroupList({ status: 'ready', groups: groups.map((group) => ({ ...group, type: 'group' as const })), error: null })
      })
      .catch((error) => {
        if (!mounted.current) return
        setGroupList(groupListUnsupported(error) ? { status: 'unsupported', groups: [], error: null } : { status: 'error', groups: [], error: errorMessage(error) })
      })
  }, [targetType, groupList, searchGroups])

  async function performMutation(kind: string, request: () => Promise<void>, commit: () => void) {
    if (inFlight.current || !ready) return
    inFlight.current = true
    setMutation(kind)
    setActionError(null)
    try {
      await request()
      if (mounted.current) commit()
    } catch (error) {
      if (mounted.current) setActionError(errorMessage(error))
    } finally {
      inFlight.current = false
      if (mounted.current) setMutation(null)
    }
  }

  function addRecipients() {
    const users = selected.filter((user) => !recipientIds.has(recipientKey(user)))
    if (!users.length || users.length > MAX_RECIPIENTS) return
    void performMutation(
      'share',
      () =>
        shareResource(
          resource.kind,
          resource.id,
          shareTargets(users),
        ),
      () => {
        setRecipients((previous) => [...new Map([...previous, ...users].map((user) => [recipientKey(user), user])).values()])
        setSelected([])
        setQuery('')
        toast.success(t('settings.resources.sharing.sharedTargets', { count: users.length }))
      },
    )
  }

  /** 搜索结果与分组树共用的一行：复选框、名称与可选的说明；根组可选，勾选它等于共享给全部成员 */
  function recipientRow(user: Recipient, options: { detail?: string; inherited?: boolean } = {}) {
    const key = recipientKey(user)
    const root = user.type === 'group' && user.id === ROOT_GROUP_ID
    const alreadyShared = recipientIds.has(key)
    const checked = selectedIds.has(key)
    return (
      <label className="flex cursor-pointer items-center gap-3 px-3 py-2">
        <Checkbox
          checked={alreadyShared || checked}
          disabled={!ready || busy || alreadyShared || (!checked && selected.length >= MAX_RECIPIENTS)}
          aria-label={userLabel(user)}
          onCheckedChange={(value) => {
            if (!ready || busy || alreadyShared) return
            setSelected((previous) => {
              if (!value) return previous.filter((item) => recipientKey(item) !== key)
              return previous.some((item) => recipientKey(item) === key) || previous.length >= MAX_RECIPIENTS ? previous : [...previous, user]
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
        {!alreadyShared && options.inherited && <Badge variant="secondary">{t('settings.resources.sharing.inheritedShare')}</Badge>}
      </label>
    )
  }

  /** 递归渲染分组树；上级已共享时下级标“已随上级共享”，仍可单独勾选 */
  function renderTree(nodes: GroupNode[], inherited: boolean) {
    return nodes.map(({ group, children }) => {
      const shared = recipientIds.has(recipientKey(group))
      return (
        <li key={recipientKey(group)}>
          {recipientRow(group, { inherited })}
          {children.length > 0 && <ul className="ml-5 border-l pl-1">{renderTree(children, inherited || shared)}</ul>}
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
        <DialogHeader className="px-6 pt-6 pb-4 pr-12">
          <DialogTitle>{t('settings.resources.sharing.title', { name: resource.name })}</DialogTitle>
          <DialogDescription>
            {t('settings.resources.sharing.description')}
            {resource.kind === 'model' && <span className="mt-2 block">{t('settings.resources.sharing.modelHint')}</span>}
            {resource.kind === 'rule' && <span className="mt-2 block">{t('settings.resources.sharing.ruleHint')}</span>}
            {resource.kind === 'connector' && <span className="mt-2 block">{t('settings.resources.sharing.connectorHint')}</span>}
            {resource.kind === 'expert' && <span className="mt-2 block">{t('settings.resources.sharing.expertHint')}</span>}
          </DialogDescription>
        </DialogHeader>
        <DialogClose render={<Button variant="ghost" size="icon-sm" className="absolute top-4 right-4" disabled={busy} aria-label={t('settings.resources.sharing.close')} />}>
          <HugeiconsIcon icon={Cancel01Icon} size={16} />
        </DialogClose>
        <div className="min-h-0 min-w-0 space-y-5 overflow-y-auto overscroll-contain px-6 pt-1 pb-5">
          <section className="space-y-3">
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
            {selected.length > 0 && (
              <div className="space-y-2">
                <p className="text-xs text-muted-foreground">{t('settings.resources.sharing.selected', { count: selected.length })}</p>
                <div className="flex flex-wrap gap-1.5">
                  {selected.map((user) => (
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
              (treeEmpty ? (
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
            {selected.length >= MAX_RECIPIENTS && <p className="text-xs text-muted-foreground">{t('settings.resources.sharing.selectionLimit')}</p>}
            {listing
              ? groupList?.status === 'ready' && groupList.groups.length >= GROUP_LIST_LIMIT && <p className="text-xs text-muted-foreground">{t('settings.resources.sharing.groupListLimit', { count: GROUP_LIST_LIMIT })}</p>
              : results.length === SEARCH_LIMIT && !searchPending && <p className="text-xs text-muted-foreground">{t('settings.resources.sharing.searchLimit')}</p>}
          </section>
          <section className="space-y-3">
            <h3 className="text-sm font-medium">
              {t('settings.resources.sharing.recipients')}
              {ready && <span className="ml-2 text-muted-foreground">{recipients.length}</span>}
            </h3>
            {!ready && !loadError && (
              <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
                <Spinner />
                {t('settings.resources.sharing.loading')}
              </p>
            )}
            {loadError && (
              <SharingError title={t('settings.resources.sharing.loadFailed')} detail={loadError} onRetry={() => setLoadRetry((value) => value + 1)} />
            )}
            {ready &&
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
                        disabled={busy}
                        aria-label={t('settings.resources.sharing.revokeUser', { name: userLabel(user) })}
                        onClick={() =>
                          void performMutation(
                            recipientKey(user),
                            () => shareResource(resource.kind, resource.id, shareTargets([user]), true),
                            () => {
                              setRecipients((previous) => previous.filter((item) => recipientKey(item) !== recipientKey(user)))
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
          {actionError && (
            <SharingError title={t('settings.resources.sharing.actionFailed')} detail={actionError} />
          )}
        </div>
        <DialogFooter className="border-t px-6 py-4">
          <DialogClose render={<Button variant="outline" disabled={busy} />}>{t('settings.resources.sharing.close')}</DialogClose>
          <Button disabled={!ready || busy || selected.length === 0} onClick={addRecipients}>
            {busy && mutation === 'share' ? (
              <>
                <Spinner />
                {t('settings.resources.sharing.sharing')}
              </>
            ) : selected.length ? (
              t('settings.resources.sharing.shareSelected', { count: selected.length })
            ) : (
              t('settings.resources.sharing.action')
            )}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
