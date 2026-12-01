/**
 * [INPUT]: 成员写入成功后刷新审核状态，策略拒绝时重读操作限制。 依赖设置仓库的资源详情与写入、共享资源表单及当前窗口的错误译文。调用方可提供业务写入失败的译法。
 * [OUTPUT]: 共享按钮在禁止新增共享时说明限制，仍可打开已有授权。memberWrite 将个人定义表单的提交绑定到成员写入策略。 资源详情、操作及通用弹窗；只读详情支持局部样式与头部元信息；共享文字提供窄栏样式标记；resetKey 清除旧错误，reloadOnFailure 指定提交失败的重读条件，错误按原因本地化。 成功通知使用回执到达时的界面语言。删除有独立等待文案，其他操作可提供 busyLabel。待审核的提交显示审核单号，跳过已生效回调。
 * [POS]: 设置资源的通用表单边界。支持调用方在提交时校验并定位无效字段，校验通过后才锁定写入；写入期间阻止关闭，失败时保留输入。账号技能删除说明共享接收者会失去访问权限。删除固定用户看到的版本；旧目录缺少版本或用户选择重新加载时读取详情。 定义编辑读取作者草稿，删除和替换包使用正式详情。 编辑时展示该次详情返回的审核意见。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { Children, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { MoreHorizontalIcon, Share08Icon } from '@hugeicons/core-free-icons'
import { toast } from 'sonner'
import type { ManagedResources, ManagedResourceType } from '@monkeyai/protocol'
import { Button } from '@monkeyai/ui/components/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@monkeyai/ui/components/dialog'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@monkeyai/ui/components/dropdown-menu'
import { Spinner } from '@monkeyai/ui/components/spinner'
import { ResourcePolicyNotice, useResourcePolicy } from './ResourcePolicy'
import { AuthorReview } from './ReviewFeedback'
import { ResourceForm } from './ResourceForm'
import { resourceForEditing, readEditReview, type EditDetail } from '@monkeyai/protocol/resource-reviews'
import { useSettings } from '@/features/settings/store'
import { errorMessage, friendlyError } from '@/shared/errors'

export function useResourceDetail<K extends ManagedResourceType>(kind: K, id: string | null, forEdit = true) {
  const get = useSettings((s) => s.getResource)
  const [detail, setDetail] = useState<EditDetail<ManagedResources[K]> | null>(null)
  const [loading, setLoading] = useState(Boolean(id))
  const [error, setError] = useState<unknown>(null)
  const [retry, setRetry] = useState(0)
  useEffect(() => {
    let active = true
    setDetail(null)
    setError(null)
    setLoading(Boolean(id))
    if (id)
      void get(kind, id, forEdit)
        .then((value) => {
          if (active) setDetail(forEdit ? { ...value, resource: resourceForEditing(value.resource) } : value)
        })
        .catch((err) => {
          if (active) setError(err)
        })
        .finally(() => {
          if (active) setLoading(false)
        })
    return () => {
      active = false
    }
  }, [kind, id, get, forEdit, retry])
  return { detail, loading, error, reload: () => setRetry((value) => value + 1) }
}

export function ResourceActions({
  name,
  onEdit,
  onShare,
  onDelete,
  children,
}: {
  name: string
  onEdit?: () => void
  onShare?: () => void
  onDelete?: () => void
  children?: ReactNode
}) {
  const { t } = useTranslation()
  const { rule } = useResourcePolicy()
  const shareRestriction = rule?.share === 'deny' ? t('settings.resources.sharing.shareDenied') : undefined
  // 调用方常传条件渲染的菜单项，全是空值时不能留一个点开为空的 ⋯
  const hasMenu = Boolean(onEdit || onDelete || Children.toArray(children).length)
  return (
    // 共享单独放在行上，不藏进 ⋯：用户反馈找不到。窄窗口只留图标，可访问名称带上资源名，逐行区分得开。
    <div className="inline-flex shrink-0 items-center gap-1">
      {onShare && (
        <Button type="button" variant="ghost" size="sm" onClick={onShare} aria-label={t('settings.resources.sharing.title', { name })} aria-description={shareRestriction} title={shareRestriction}>
          <HugeiconsIcon icon={Share08Icon} size={16} />
          <span className="resource-share-label max-md:hidden">{t('settings.resources.sharing.action')}</span>
        </Button>
      )}
      {hasMenu && (
        <DropdownMenu>
          <DropdownMenuTrigger render={<Button type="button" variant="ghost" size="icon-sm" aria-label={t('settings.resources.actions', { name })} />}>
            <HugeiconsIcon icon={MoreHorizontalIcon} size={16} />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="min-w-40">
            {onEdit && <DropdownMenuItem onClick={onEdit}>{t('settings.common.edit')}</DropdownMenuItem>}
            {children}
            {onDelete && (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuItem variant="destructive" onClick={onDelete}>
                  {t('settings.common.remove')}
                </DropdownMenuItem>
              </>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </div>
  )
}

export const KEEP_RESOURCE_DIALOG_OPEN = Symbol('keep resource dialog open')

export function ResourceDialog({
  title,
  description,
  children,
  onSave,
  onSaved,
  onClose,
  valid: fieldsValid = true,
  memberWrite = false,
  review,
  validateFields,
  loading = false,
  error,
  formatFailure,
  reload,
  reloadOnFailure,
  destructive = false,
  submitLabel,
  busyLabel,
  successText,
  wide = false,
  className,
  resetKey,
}: {
  title: string
  description?: string
  children?: ReactNode
  onSave: () => Promise<unknown>
  onSaved?: () => void
  onClose: () => void
  memberWrite?: boolean
  review?: object | null
  valid?: boolean
  /** 提交时显示字段错误并聚焦首错。 */
  validateFields?: boolean
  loading?: boolean
  error?: unknown
  formatFailure?: (error: unknown, t: TFunction) => string
  reload?: () => void
  /** 指定提交失败后哪些错误需要重读资源；加载错误仍可直接重试。 */
  reloadOnFailure?: (error: unknown) => boolean
  destructive?: boolean
  submitLabel?: string
  busyLabel?: string
  successText?: string | (() => string)
  /** 表格式内容放不进默认宽度时加宽 */
  wide?: boolean
  /** 追加到弹窗容器，用于个别表单再加宽；与默认宽度冲突时以后者为准 */
  className?: string
  /** 切换表单时清除旧提交错误，不改变弹窗身份或保存中的保护。 */
  resetKey?: string
}) {
  const { t } = useTranslation()
  const { canWrite, refresh } = useResourcePolicy()
  const feedback = readEditReview(review)
  const valid = fieldsValid && (!memberWrite || canWrite)
  const [busy, setBusy] = useState(false)
  const successMessage = successText ?? t(destructive ? 'settings.resources.deleted' : 'settings.resources.saved')
  const latestSuccess = useRef(successMessage)
  useLayoutEffect(() => { latestSuccess.current = successMessage }, [successMessage])
  const [failure, setFailure] = useState<unknown>(null)
  useEffect(() => { setFailure(null) }, [resetKey])
  const sending = useRef(false),
    active = useRef(true)
  useEffect(() => {
    active.current = true
    return () => {
      active.current = false
    }
  }, [])
  const message = failure || error
  const details = (message as { data?: { details?: unknown } } | null)?.data?.details
  const text = message ? errorMessage(typeof details === 'string' ? details : message) : ''
  const friendly = /\bresource_revision_unavailable\b/.test(text)
    ? t('settings.resources.versionUnavailable')
    : /\bresource_revision_required\b/.test(text)
    ? t('settings.resources.versionRequired')
    : failure && /HTTP 412\b/.test(text)
    ? t('settings.resources.changed')
    : /HTTP 409/.test(text)
      ? t('settings.resources.conflict')
      : /HTTP 404/.test(text)
        ? t('settings.resources.notFound')
        : failure && formatFailure ? formatFailure(failure, t) : friendlyError(text, t)
  return (
    <Dialog
      open
      onOpenChange={(open, event) => {
        if (!open) {
          if (sending.current) event.cancel()
          else onClose()
        }
      }}
    >
      <DialogContent closeLabel={t('settings.common.close')} className={'flex flex-col gap-0 overflow-hidden p-0 ' + (wide ? 'sm:max-w-3xl' : 'sm:max-w-xl') + (className ? ' ' + className : '')}>
        <DialogHeader className="shrink-0 px-6 pt-6 pb-4 pr-12">
          <DialogTitle>{title}</DialogTitle>
          {description && <DialogDescription>{description}</DialogDescription>}
          {memberWrite && <ResourcePolicyNotice action="write" />}
        </DialogHeader>
        <ResourceForm
          className="flex min-h-0 min-w-0 flex-col"
          validateFields={validateFields}
          resetKey={resetKey}
          onSubmit={(event) => {
            event.preventDefault()
            event.stopPropagation()
            if (!valid || loading || error || sending.current) return
            sending.current = true
            setBusy(true)
            setFailure(null)
            void Promise.resolve()
              .then(onSave)
              .then((receipt: unknown) => {
                if (!active.current) return
                if (memberWrite) refresh?.()
                if (receipt === KEEP_RESOURCE_DIALOG_OPEN) return
                if (receipt && typeof receipt === 'object' && 'approval_id' in receipt && typeof receipt.approval_id === 'string') {
                  toast.message(t('settings.models.reviewPending') + ' · ' + receipt.approval_id, {
                    description: 'reviewHint' in receipt && typeof receipt.reviewHint === 'string' ? receipt.reviewHint : undefined,
                  })
                  onClose()
                  return
                }
                onSaved?.()
                const message = latestSuccess.current
                toast.success(typeof message === 'function' ? message() : message)
                onClose()
              })
              .catch((err) => {
                if (active.current) {
                  setFailure(err)
                  if (errorMessage(err) === 'member_resource_denied') refresh?.()
                }
              })
              .finally(() => {
                sending.current = false
                if (active.current) setBusy(false)
              })
          }}
        >
          <div className="min-h-0 space-y-4 overflow-y-auto overscroll-contain px-6 pt-1 pb-5">
            {loading && (
              <div role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
                <Spinner />
                {t('settings.common.loading')}
              </div>
            )}
            {!loading && feedback && <AuthorReview status={feedback.status} id={feedback.ticket} reason={feedback.reason} effective={feedback.effective} />}
            <fieldset disabled={busy || loading} className="min-w-0 space-y-4">
              {children}
            </fieldset>
            {Boolean(message) && (
              <div role="alert" className="space-y-2 text-sm text-destructive">
                <p className="break-words">{friendly}</p>
                {reload && (!failure || !reloadOnFailure || reloadOnFailure(failure)) && (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={busy}
                    onClick={() => {
                      setFailure(null)
                      reload()
                    }}
                  >
                    {t('settings.resources.reload')}
                  </Button>
                )}
              </div>
            )}
          </div>
          <DialogFooter className="shrink-0 border-t px-6 py-4">
            <Button type="button" variant="outline" disabled={busy} onClick={onClose}>
              {t('settings.common.cancel')}
            </Button>
            <Button type="submit" variant={destructive ? 'destructive' : 'default'} disabled={!valid || loading || Boolean(error) || busy}>
              {busy && <Spinner />}
              {busy ? (busyLabel ?? t(destructive ? 'settings.common.deleting' : 'settings.common.saving')) : (submitLabel ?? t(destructive ? 'settings.common.remove' : 'settings.common.save'))}
            </Button>
          </DialogFooter>
        </ResourceForm>
      </DialogContent>
    </Dialog>
  )
}

export function ResourceDeleteDialog({ kind, item, onClose }: { kind: ManagedResourceType; item: { id: string; name: string; revision?: number }; onClose: () => void }) {
  const { t } = useTranslation()
  // 固定打开弹窗时的名称和版本；后台列表更新不能代替用户确认新版本。
  const [listed] = useState(item)
  const [readDetail, setReadDetail] = useState(() => !Number.isSafeInteger(listed.revision) || (listed.revision ?? 0) < 1)
  const state = useResourceDetail(kind, readDetail ? listed.id : null, false)
  const etag = readDetail ? state.detail?.etag : `"${listed.revision}"`
  const remove = useSettings((s) => s.deleteResource)
  const skill = kind === 'skill'
  return (
    <ResourceDialog
      title={t(skill ? 'settings.skills.deleteTitle' : 'settings.resources.deleteTitle', { name: state.detail?.resource.name ?? listed.name })}
      description={t(skill ? 'settings.skills.deleteDesc' : 'settings.resources.deleteHint')}
      submitLabel={skill ? t('settings.skills.delete') : undefined}
      successText={skill ? t('settings.skills.deleted') : undefined}
      destructive
      onClose={onClose}
      loading={state.loading}
      error={state.error}
      reload={() => readDetail ? state.reload() : setReadDetail(true)}
      valid={Boolean(etag)}
      onSave={() => remove(kind, listed.id, etag!)}
    />
  )
}

export function ResourceDetailsDialog({ title, description, media, metadata, className, children, onClose }: { title: ReactNode; description?: string; media?: ReactNode; metadata?: ReactNode; className?: string; children: ReactNode; onClose: () => void }) {
  const { t } = useTranslation()
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
    >
      <DialogContent className={'flex w-[calc(100%-4rem)] flex-col gap-0 overflow-hidden p-0 sm:max-w-5xl' + (className ? ' ' + className : '')}>
        <DialogHeader className="px-6 pt-6 pb-4 pr-12">
          <div className="flex min-w-0 items-start gap-3">
            {media}
            <div className="min-w-0 space-y-1">
              <DialogTitle className={media ? 'text-xl' : undefined}>{title}</DialogTitle>
              {description && <DialogDescription>{description}</DialogDescription>}
              {metadata}
            </div>
          </div>
        </DialogHeader>
        <div data-slot="resource-details-body" className="min-h-0 space-y-5 overflow-y-auto overscroll-contain px-6 pt-1 pb-5 [&_dd]:select-text">{children}</div>
        <DialogFooter className="border-t px-6 py-4">
          <Button type="button" variant="outline" onClick={onClose}>
            {t('settings.common.close')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
