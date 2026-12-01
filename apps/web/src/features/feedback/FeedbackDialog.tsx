/**
 * [INPUT]: 依赖反馈草稿、协议码点和图片上限、宿主窗口截图、账号遮蔽、提交服务与 SupportContacts。
 * [OUTPUT]: 提供 FeedbackDialog，组合反馈表单、截图预览与微信群和咨询入口。
 * [POS]: 打开前截图，用户发送时才提交附件。草稿与错误原因独立于界面语言；咨询来源标为 feedback。 定制版隐藏右侧联系区。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useRef, useState, type ClipboardEvent, type DragEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { Cancel01Icon, Delete02Icon, ImageAdd01Icon, StarIcon } from '@hugeicons/core-free-icons'
import { toast } from 'sonner'
import { FEEDBACK_CATEGORIES, FEEDBACK_CONTENT_MAX, FEEDBACK_IMAGES_MAX, FEEDBACK_RATING_MAX, type FeedbackCategory, type FeedbackIssue } from '@monkeyai/protocol'
import type { WindowCapture } from '@monkeyai/host-bridge'
import { Button } from '@monkeyai/ui/components/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@monkeyai/ui/components/dialog'
import { Label } from '@monkeyai/ui/components/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@monkeyai/ui/components/select'
import { Spinner } from '@monkeyai/ui/components/spinner'
import { Textarea } from '@monkeyai/ui/components/textarea'
import { cn } from '@monkeyai/ui/lib/utils'
import { useFormValidation } from '@/shared/ui/useFormValidation'
import { ZoomViewer } from '@/shared/ui/ZoomViewer'
import { holdIdentityMask } from '@/entities/account/identity'
import { oemBrand } from '@/entities/branding/oem'
import { submitFeedback } from '@/services/feedback'
import { host } from '@/services/host'
import { friendlyError } from '@/shared/errors'
import { SupportContacts } from '@/shared/support/SupportContacts'
import { isDraftEmpty, useFeedbackDialog } from './dialog-store'
import { FEEDBACK_ACCEPT, acceptImages, imageFiles, readImageDataUrl, type ImageDraft, type ImageIssue } from './images'

type FeedbackError = { key: `feedback.issues.${FeedbackIssue}` | `feedback.images.${ImageIssue | 'unreadable'}` } | { cause: unknown }

const STARS = Array.from({ length: FEEDBACK_RATING_MAX }, (_, index) => index + 1)
/** 入口菜单收起、页面绘完这一帧之后再抓，截图里不带刚点过的菜单 */
const CAPTURE_SETTLE_MS = 80

/**
 * 全局只挂一份。入口调用 show() 后这里先抓一张当前页面（桌面端），再真正打开；
 * 草稿在 store 里，关掉再打开还在，提交成功或用户清空才丢。
 */
export function FeedbackDialog() {
  const { t, i18n } = useTranslation()
  const open = useFeedbackDialog(s => s.open)
  const requested = useFeedbackDialog(s => s.requested)
  const draft = useFeedbackDialog(s => s.draft)
  const { reveal, close, update, addImages, removeImage, reset } = useFeedbackDialog.getState()
  const { category, content, rating, images, attempt } = draft
  const [error, setError] = useState<FeedbackError | null>(null)
  const [busy, setBusy] = useState(false)
  const [preview, setPreview] = useState<number | null>(null)
  const [natural, setNatural] = useState<{ width: number; height: number } | null>(null)
  const picker = useRef<HTMLInputElement>(null)
  const { field, validate } = useFormValidation(requested)
  // 定制版不展示厂商微信群二维码和咨询购买入口，表单保持单列。
  const showContacts = oemBrand().id === 'default'
  const length = [...content].length
  const number = new Intl.NumberFormat(i18n.language)
  const contentField = field('feedback-content', length > FEEDBACK_CONTENT_MAX
    ? t('feedback.contentTooLong', { limit: FEEDBACK_CONTENT_MAX })
    : !content.trim() && !images.length ? t('feedback.contentRequired') : undefined)
  const previewImage = preview !== null ? images[preview] : undefined

  const addFiles = async (files: File[]) => {
    if (busy || !files.length) return
    const { accepted, issue } = acceptImages(images, files)
    setError(issue ? { key: `feedback.images.${issue}` } : null)
    if (!accepted.length) return
    let drafts: ImageDraft[]
    try {
      drafts = await Promise.all(accepted.map(async file => ({ name: file.name, type: file.type, size: file.size, dataUrl: await readImageDataUrl(file) })))
    } catch {
      setError({ key: 'feedback.images.unreadable' })
      return
    }
    addImages(drafts)
  }
  const attach = (shot: WindowCapture) => {
    const count = useFeedbackDialog.getState().draft.images.length
    return addFiles([new File([new Uint8Array(shot.data)], `screenshot-${count + 1}.${shot.mimeType === 'image/png' ? 'png' : 'jpg'}`, { type: shot.mimeType })])
  }

  // 入口点了"反馈"：趁弹窗还没出来先抓一张当前页面（桌面端），再打开。抓不到不打扰，用户可以手动加。
  // 草稿里已经有截图就不再抓：关掉再打开是接着写，不是新的反馈；页面上的水印和时间会变，靠字节去重拦不住。
  const handled = useRef(useFeedbackDialog.getState().requested)
  useEffect(() => {
    if (handled.current === requested) return
    handled.current = requested
    const run = async () => {
      const state = useFeedbackDialog.getState()
      if (host.kind === 'electron' && !state.open && state.draft.images.length === 0) {
        // 截图前先把侧栏账号行的名字和邮箱打码，抓完放开：截图会发给别人，不带身份信息
        const release = holdIdentityMask()
        try {
          await new Promise(resolve => setTimeout(resolve, CAPTURE_SETTLE_MS))
          await attach(await host.captureWindow())
        } catch {
          // 自动截图只是省一步，失败时照常打开
        } finally {
          release()
        }
      }
      reveal()
    }
    void run()
    // 只响应新的打开请求；attach 与 reveal 是稳定引用
  }, [requested])

  const onPaste = (event: ClipboardEvent<HTMLTextAreaElement>) => {
    const files = imageFiles(event.clipboardData?.files)
    if (!files.length) return
    event.preventDefault()
    void addFiles(files)
  }
  const onDrop = (event: DragEvent<HTMLFormElement>) => {
    event.preventDefault()
    event.stopPropagation()
    void addFiles(imageFiles(event.dataTransfer?.files))
  }
  const openPreview = (index: number) => {
    setNatural(null)
    setPreview(index)
  }

  const submit = async (form: HTMLFormElement) => {
    if (busy || !validate(form)) return
    setBusy(true)
    setError(null)
    try {
      const text = content.trim()
      const result = await submitFeedback({
        category,
        ...(text ? { content: text } : {}),
        ...(rating ? { rating } : {}),
        ...(images.length ? { images: images.map(image => image.dataUrl) } : {}),
        idempotencyKey: attempt,
      })
      if (result.error) {
        setError({ key: `feedback.issues.${result.error}` })
        return
      }
      toast.success(i18n.t('feedback.sent'), { description: i18n.t('feedback.sentHint') })
      reset()
      close()
    } catch (err) {
      setError({ cause: err })
    } finally {
      setBusy(false)
    }
  }

  const categories = FEEDBACK_CATEGORIES.map(value => ({ value, label: t(`feedback.categories.${value}`) }))
  return (
    <Dialog open={open} onOpenChange={next => { if (!next && !busy) close() }}>
      <DialogContent className="sm:max-w-3xl" closeLabel={t('feedback.close')}>
        <DialogHeader>
          <DialogTitle>{t('feedback.title')}</DialogTitle>
          <DialogDescription>{t('feedback.hint', { count: FEEDBACK_IMAGES_MAX })}</DialogDescription>
        </DialogHeader>
        <div className={cn('grid min-w-0 gap-6', showContacts && 'md:grid-cols-[minmax(0,1fr)_14rem]')}>
          <form
            className="flex min-w-0 flex-col gap-4"
            onSubmit={event => { event.preventDefault(); void submit(event.currentTarget) }}
            onDragOver={event => event.preventDefault()}
            onDrop={onDrop}
          >
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div className="flex min-w-0 flex-col gap-2">
                <Label htmlFor="feedback-category">{t('feedback.category')}</Label>
                <Select value={category} items={categories} onValueChange={value => { if (value !== null) { setError(null); update({ category: value as FeedbackCategory }) } }} disabled={busy}>
                  <SelectTrigger id="feedback-category" className="w-full"><SelectValue /></SelectTrigger>
                  <SelectContent>{categories.map(option => <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>)}</SelectContent>
                </Select>
              </div>
              <div className="flex min-w-0 flex-col gap-2">
                {/* 和左边 Label 一样的行高，两列的控件才能齐平 */}
                <span id="feedback-rating-label" className="flex items-center text-sm leading-none font-medium">{t('feedback.rating')}</span>
                <div role="radiogroup" aria-labelledby="feedback-rating-label" className="flex h-9 items-center gap-0.5">
                  {STARS.map(value => {
                    const filled = rating !== null && value <= rating
                    return (
                      <button
                        key={value}
                        type="button"
                        role="radio"
                        aria-checked={rating === value}
                        aria-label={t('feedback.ratingValue', { value, max: FEEDBACK_RATING_MAX })}
                        title={rating === value ? t('feedback.ratingClear') : t('feedback.ratingValue', { value, max: FEEDBACK_RATING_MAX })}
                        disabled={busy}
                        className={cn('rounded-md p-1 transition-colors hover:text-amber-500 disabled:opacity-50', filled ? 'text-amber-500' : 'text-muted-foreground')}
                        onClick={() => { setError(null); update({ rating: rating === value ? null : value }) }}
                      >
                        <HugeiconsIcon icon={StarIcon} size={20} strokeWidth={1.6} className={filled ? 'fill-current' : undefined} />
                      </button>
                    )
                  })}
                </div>
              </div>
            </div>
            <div className="flex min-w-0 flex-1 flex-col gap-2">
              <div className="flex items-baseline justify-between gap-2">
                <Label htmlFor="feedback-content">{t('feedback.content')}</Label>
                <bdi dir="ltr" className="text-xs tabular-nums text-muted-foreground" aria-hidden="true">{number.format(length)}/{number.format(FEEDBACK_CONTENT_MAX)}</bdi>
              </div>
              <Textarea
                {...contentField.props}
                value={content}
                onChange={event => { setError(null); update({ content: event.target.value }) }}
                onPaste={onPaste}
                placeholder={t('feedback.contentPlaceholder')}
                dir="auto"
                rows={5}
                className="max-h-60 min-h-28 flex-1"
                disabled={busy}
                autoFocus
              />
              {contentField.error}
            </div>
            <div className="flex min-w-0 flex-col gap-2">
              <div className="flex items-center justify-between gap-2">
                <span className="flex items-center text-sm leading-none font-medium">{t('feedback.images.label')}</span>
                <Button type="button" variant="outline" size="sm" disabled={busy || images.length >= FEEDBACK_IMAGES_MAX} onClick={() => picker.current?.click()}>
                  <HugeiconsIcon icon={ImageAdd01Icon} size={16} />
                  {t('feedback.images.add')}
                </Button>
                <input
                  ref={picker}
                  type="file"
                  accept={FEEDBACK_ACCEPT}
                  multiple
                  hidden
                  onChange={event => {
                    const files = imageFiles(event.target.files)
                    // 清掉选择，同一个文件删掉后还能再选
                    event.target.value = ''
                    void addFiles(files)
                  }}
                />
              </div>
              {host.kind === 'electron' && <p className="text-xs text-muted-foreground">{t('feedback.images.captureHint')}</p>}
              {images.length > 0 ? (
                <ul className="flex flex-wrap gap-2">
                  {images.map((image, index) => (
                    <li key={`${index}-${image.name}`} className="relative size-16 overflow-hidden rounded-md border border-border bg-muted">
                      <button type="button" className="block size-full cursor-zoom-in" aria-label={t('feedback.images.view', { name: image.name })} onClick={() => openPreview(index)}>
                        <img src={image.dataUrl} alt={image.name} className="size-full object-cover" draggable={false} />
                      </button>
                      <button
                        type="button"
                        aria-label={t('feedback.images.remove', { name: image.name })}
                        disabled={busy}
                        onClick={() => { setError(null); removeImage(index) }}
                        className="absolute top-0.5 end-0.5 rounded-full bg-background/90 p-0.5 text-foreground shadow-xs hover:bg-background"
                      >
                        <HugeiconsIcon icon={Cancel01Icon} size={12} strokeWidth={2} />
                      </button>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-xs text-muted-foreground">{t('feedback.images.hint')}</p>
              )}
            </div>
            {error && (
              <p role="alert" className="text-xs break-all text-destructive">
                {'key' in error ? t(error.key, { count: FEEDBACK_IMAGES_MAX }) : friendlyError(error.cause, t)}
              </p>
            )}
            <DialogFooter className="mt-auto sm:justify-between">
              <Button type="button" variant="ghost" disabled={busy || isDraftEmpty(draft)} onClick={() => { setError(null); reset() }}>{t('feedback.clear')}</Button>
              <div className="flex flex-wrap gap-2">
                <Button type="button" variant="outline" disabled={busy} onClick={close}>{t('feedback.close')}</Button>
                <Button type="submit" disabled={busy}>
                  {busy && <Spinner />}
                  {t(busy ? 'feedback.submitting' : 'feedback.submit')}
                </Button>
              </div>
            </DialogFooter>
          </form>
          {showContacts && (
            <aside className="min-w-0 border-t border-border pt-6 md:border-t-0 md:border-s md:pt-0 md:ps-5">
              <SupportContacts placement="feedback" compact />
            </aside>
          )}
        </div>
        {/* 缩略图点开放大，和消息里的图片用同一个查看器 */}
        <Dialog open={previewImage !== undefined} onOpenChange={next => { if (!next) setPreview(null) }}>
          {previewImage && (
            <ZoomViewer title={previewImage.name} width={natural?.width ?? 1} height={natural?.height ?? 1} actions={
              <Button variant="ghost" size="icon-sm" aria-label={t('feedback.images.remove', { name: previewImage.name })} title={t('feedback.images.remove', { name: previewImage.name })} disabled={busy} onClick={() => { setPreview(null); removeImage(preview!) }}>
                <HugeiconsIcon icon={Delete02Icon} />
              </Button>
            }>
              <img src={previewImage.dataUrl} alt={previewImage.name} draggable={false} onLoad={event => { if (!natural) setNatural({ width: event.currentTarget.naturalWidth || 1, height: event.currentTarget.naturalHeight || 1 }) }} />
            </ZoomViewer>
          )}
        </Dialog>
      </DialogContent>
    </Dialog>
  )
}
