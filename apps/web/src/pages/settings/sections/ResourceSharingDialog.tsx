import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { HugeiconsIcon } from '@hugeicons/react'
import { Cancel01Icon } from '@hugeicons/core-free-icons'
import type { ShareableResourceType, UserSummary } from '@monkeyai/protocol'
import { Badge } from '@monkeyai/ui/components/badge'
import { Button } from '@monkeyai/ui/components/button'
import { Checkbox } from '@monkeyai/ui/components/checkbox'
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@monkeyai/ui/components/dialog'
import { Input } from '@monkeyai/ui/components/input'
import { Label } from '@monkeyai/ui/components/label'
import { Spinner } from '@monkeyai/ui/components/spinner'
import { useAuth } from '@/entities/account/store'
import { useSettings } from '@/features/settings/store'
import { errorMessage } from '@/shared/errors'

const MAX_RECIPIENTS = 100
type SearchState = { query: string; pending: boolean; users: UserSummary[]; error: string | null }

function userLabel(user: UserSummary): string {
  return user.email ? user.name + ' (' + user.email + ')' : user.name === user.id ? user.id : user.name + ' (' + user.id + ')'
}

export function ResourceSharingDialog({ resource, onClose }: { resource: { kind: ShareableResourceType; id: string; name: string }; onClose: () => void }) {
  const { t } = useTranslation()
  const userId = useAuth((s) => s.account?.user.id)
  const searchUsers = useSettings((s) => s.searchUsers)
  const getRecipients = useSettings((s) => s.getRecipients)
  const shareResource = useSettings((s) => s.shareResource)
  const [recipients, setRecipients] = useState<UserSummary[]>([])
  const [ready, setReady] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [loadRetry, setLoadRetry] = useState(0)
  const [query, setQuery] = useState('')
  const [searchRetry, setSearchRetry] = useState(0)
  const [search, setSearch] = useState<SearchState>({ query: '', pending: false, users: [], error: null })
  const [selected, setSelected] = useState<UserSummary[]>([])
  const [mutation, setMutation] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const mounted = useRef(true)
  const inFlight = useRef(false)
  const searchInput = useRef<HTMLInputElement>(null)
  const busy = mutation !== null
  const q = query.trim()
  const queryTooLong = new TextEncoder().encode(q).length > 200
  const recipientIds = new Set(recipients.map((user) => user.id))
  const selectedIds = new Set(selected.map((user) => user.id))
  const searchPending = Boolean(q) && !queryTooLong && (search.query !== q || search.pending)
  const results = search.query === q ? search.users : []
  const searchError = search.query === q ? search.error : null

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
        setRecipients(users)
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
      setSearch({ query: q, pending: false, users: [], error: null })
      return
    }
    setSearch({ query: q, pending: true, users: [], error: null })
    const timer = window.setTimeout(() => {
      void searchUsers(q)
        .then((users) => {
          if (active) setSearch({ query: q, pending: false, users: users.filter((user) => user.id !== userId), error: null })
        })
        .catch((error) => {
          if (active) setSearch({ query: q, pending: false, users: [], error: errorMessage(error) })
        })
    }, 250)
    return () => {
      active = false
      window.clearTimeout(timer)
    }
  }, [q, queryTooLong, searchUsers, userId, searchRetry])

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
    const users = selected.filter((user) => !recipientIds.has(user.id))
    if (!users.length || users.length > MAX_RECIPIENTS) return
    void performMutation(
      'share',
      () =>
        shareResource(
          resource.kind,
          resource.id,
          users.map((user) => user.id),
        ),
      () => {
        setRecipients((previous) => [...new Map([...previous, ...users].map((user) => [user.id, user])).values()])
        setSelected([])
        setQuery('')
        toast.success(t('settings.resources.sharing.shared', { count: users.length }))
      },
    )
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
            <Label htmlFor="resource-share-search">{t('settings.resources.sharing.searchLabel')}</Label>
            <Input
              ref={searchInput}
              id="resource-share-search"
              type="search"
              autoComplete="off"
              value={query}
              disabled={busy}
              maxLength={200}
              aria-invalid={queryTooLong || undefined}
              placeholder={t('settings.resources.sharing.searchPlaceholder')}
              onChange={(event) => setQuery(event.target.value)}
            />
            {selected.length > 0 && (
              <div className="space-y-2">
                <p className="text-xs text-muted-foreground">{t('settings.resources.sharing.selected', { count: selected.length })}</p>
                <div className="flex flex-wrap gap-1.5">
                  {selected.map((user) => (
                    <Badge key={user.id} variant="secondary" className="h-auto max-w-full gap-1 py-1 pr-1">
                      <span className="min-w-0 max-w-64 truncate" title={userLabel(user)}>
                        {userLabel(user)}
                      </span>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-xs"
                        disabled={busy}
                        aria-label={t('settings.resources.sharing.removeSelection', { name: userLabel(user) })}
                        onClick={() => setSelected((previous) => previous.filter((item) => item.id !== user.id))}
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
              <div role="alert" className="space-y-1 text-xs text-destructive">
                <p>{t('settings.resources.sharing.searchFailed')}</p>
                <p className="break-all">{searchError}</p>
                <Button size="sm" variant="link" disabled={busy} onClick={() => setSearchRetry((value) => value + 1)}>
                  {t('settings.resources.sharing.retry')}
                </Button>
              </div>
            )}
            {q &&
              !queryTooLong &&
              !searchPending &&
              !searchError &&
              (results.length === 0 ? (
                <p role="status" className="text-sm text-muted-foreground">
                  {t('settings.resources.sharing.noResults')}
                </p>
              ) : (
                <ul aria-label={t('settings.resources.sharing.searchResults')} className="max-h-52 divide-y overflow-y-auto rounded-md border">
                  {results.map((user) => {
                    const alreadyShared = recipientIds.has(user.id)
                    const checked = selectedIds.has(user.id)
                    return (
                      <li key={user.id}>
                        <label className="flex cursor-pointer items-center gap-3 px-3 py-2.5">
                          <Checkbox
                            checked={alreadyShared || checked}
                            disabled={!ready || busy || alreadyShared || (!checked && selected.length >= MAX_RECIPIENTS)}
                            aria-label={userLabel(user)}
                            onCheckedChange={(value) => {
                              if (!ready || busy || alreadyShared) return
                              setSelected((previous) => {
                                if (!value) return previous.filter((item) => item.id !== user.id)
                                return previous.some((item) => item.id === user.id) || previous.length >= MAX_RECIPIENTS ? previous : [...previous, user]
                              })
                            }}
                          />
                          <span className="min-w-0 flex-1">
                            <span className="block truncate text-sm">{user.name}</span>
                            <span className="block truncate text-xs text-muted-foreground">{user.email || user.id}</span>
                          </span>
                          {alreadyShared && <Badge variant="outline">{t('settings.resources.sharing.alreadyShared')}</Badge>}
                        </label>
                      </li>
                    )
                  })}
                </ul>
              ))}
            {selected.length >= MAX_RECIPIENTS && <p className="text-xs text-muted-foreground">{t('settings.resources.sharing.selectionLimit')}</p>}
            {results.length === 20 && !searchPending && <p className="text-xs text-muted-foreground">{t('settings.resources.sharing.searchLimit')}</p>}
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
              <div role="alert" className="space-y-1 text-xs text-destructive">
                <p>{t('settings.resources.sharing.loadFailed')}</p>
                <p className="break-all">{loadError}</p>
                <Button size="sm" variant="link" onClick={() => setLoadRetry((value) => value + 1)}>
                  {t('settings.resources.sharing.retry')}
                </Button>
              </div>
            )}
            {ready &&
              (recipients.length === 0 ? (
                <p className="text-sm text-muted-foreground">{t('settings.resources.sharing.none')}</p>
              ) : (
                <ul aria-label={t('settings.resources.sharing.recipients')} className="max-h-52 divide-y overflow-y-auto rounded-md border">
                  {recipients.map((user) => (
                    <li key={user.id} className="flex items-center gap-3 px-3 py-2.5">
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm" title={user.name}>
                          {user.name}
                        </span>
                        {(user.email || user.name !== user.id) && <span className="block truncate text-xs text-muted-foreground">{user.email || user.id}</span>}
                      </span>
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={busy}
                        aria-label={t('settings.resources.sharing.revokeUser', { name: userLabel(user) })}
                        onClick={() =>
                          void performMutation(
                            user.id,
                            () => shareResource(resource.kind, resource.id, [user.id], true),
                            () => {
                              setRecipients((previous) => previous.filter((item) => item.id !== user.id))
                              toast.success(t('settings.resources.sharing.revoked'))
                            },
                          )
                        }
                      >
                        {t(mutation === user.id ? 'settings.resources.sharing.revoking' : 'settings.resources.sharing.revoke')}
                      </Button>
                    </li>
                  ))}
                </ul>
              ))}
          </section>
          {actionError && (
            <p role="alert" className="break-all text-sm text-destructive">
              {actionError}
            </p>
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
