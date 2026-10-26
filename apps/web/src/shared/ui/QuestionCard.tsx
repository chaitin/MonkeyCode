import { useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '@monkeyai/ui/components/button'
import { Checkbox } from '@monkeyai/ui/components/checkbox'
import { Input } from '@monkeyai/ui/components/input'
import { Label } from '@monkeyai/ui/components/label'
import { RadioGroup, RadioGroupItem } from '@monkeyai/ui/components/radio-group'
import { Spinner } from '@monkeyai/ui/components/spinner'
import { friendlyError } from '@/shared/errors'
import type { Answer, Question, QuestionResponse } from '@/services/acp'

export interface QuestionCardAsk {
  requestId: string
  version?: string
  questions: Question[]
  resolve: (response: QuestionResponse) => void
  /** 仅由交互协调器在可信保存完成后设置；重试此时只重发原回答。 */
  answerSaved?: boolean
  loading?: boolean
  error?: string
  retry?: () => void
}
export type QuestionDetailsRenderer = (onReviewReady: (ready: boolean) => void) => ReactNode
export type QuestionOptionView = { value: string; label: string; description?: string }
/** 返回 null 时仍用默认单选/多选；返回节点则整组替换，不能改提交值。 */
export type QuestionOptionsRenderer = (input: { questionIndex: number; question: Question; options: QuestionOptionView[]; selected: string[]; disabled: boolean; onSelect: (value: string) => void }) => ReactNode | null
export type QuestionCardProps = { ask: QuestionCardAsk; renderQuestionDetails?: QuestionDetailsRenderer; renderOptions?: QuestionOptionsRenderer; onSubmit: (answers: Answer[]) => void | Promise<void>; onSkip: () => void }

const OTHER = '__other__'
const questionShell = 'question-card mr-12 flex flex-col gap-3 rounded-[14px] border border-border bg-background p-4'

/** 只拆展示层级，不改写实际提交的题干。行内引用仍属于问题本身。 */
function questionPresentation(question: string) {
  const match = question.match(/^「([^」\n]+)」\n([\s\S]+)$/)
  return match ? { subject: match[1]!, body: match[2]! } : { subject: '', body: question }
}

export function questionOptionClass(selected: boolean, described: boolean) {
  return `flex min-w-0 cursor-pointer gap-3 rounded-md border px-3 font-normal transition-colors ${described ? 'items-start py-2.5' : 'items-center py-2'} ${
    selected ? 'border-primary-text/40 bg-primary-text/[0.08]' : 'border-border bg-muted/40 hover:bg-muted/60'
  }`
}

/** 引擎的提问：单选用 RadioGroup，多选用 Checkbox，都带一个"其他"自由输入 */
export function QuestionCard({ ask, renderQuestionDetails, renderOptions, onSubmit, onSkip }: QuestionCardProps) {
  const { t } = useTranslation()
  const [picked, setPicked] = useState<Record<number, string[]>>({})
  const [custom, setCustom] = useState<Record<number, string>>({})
  const [submitting, setSubmitting] = useState(false)
  const [saveError, setSaveError] = useState('')
  const [invalidated, setInvalidated] = useState(false)
  const [reviewReady, setReviewReady] = useState(true)
  if (ask.loading || ask.error) return <div data-interaction="question" className={questionShell}><div className="text-sm font-medium">{t('question.title')}</div><InteractionReadStatus ask={ask} />{ask.error && !ask.loading && <Button size="sm" variant="outline" onClick={onSkip}>{t('question.skip')}</Button>}</div>

  const selectedOf = (i: number) => picked[i] ?? []
  const toggle = (i: number, q: Question, label: string) =>
    setPicked((p) => {
      const cur = p[i] ?? []
      if (!q.multiSelect) return { ...p, [i]: [label] }
      return { ...p, [i]: cur.includes(label) ? cur.filter((x) => x !== label) : [...cur, label] }
    })

  const approvingImage = Boolean(renderQuestionDetails) && ask.questions.some((q, index) => ['剧本采用', '角色图确认', '画面确认', '片段修订'].includes(q.header) && selectedOf(index).some(label => label === q.options[0]!.label || label === '只采用，暂不生成'))
  const complete = !invalidated && (!approvingImage || reviewReady) && ask.questions.every((_, i) => {
    const sel = selectedOf(i)
    if (sel.includes(OTHER)) return (custom[i] ?? '').trim() !== ''
    return sel.length > 0
  })

  const submit = async () => {
    if (submitting || !complete) return
    setSubmitting(true); setSaveError('')
    try {
      await onSubmit(ask.questions.map((q, i) => {
        const sel = selectedOf(i)
        const isCustom = sel.includes(OTHER)
        const selected = isCustom ? [...sel.filter((x) => x !== OTHER), (custom[i] ?? '').trim()] : sel
        return { header: q.header, question: q.question, selected, ...(isCustom ? { custom: true } : {}) }
      }))
    } catch (error) { setSaveError(error instanceof Error ? error.message : String(error)); setInvalidated(error instanceof Error && 'code' in error && error.code === 'production_confirmation_changed') }
    finally { setSubmitting(false) }
  }

  return (
    <div className={questionShell} data-interaction="question" aria-label={t('question.title')}>
      {ask.questions.map((q, i) => {
        const sel = selectedOf(i)
        const presented = questionPresentation(q.question)
        const context = [q.header, presented.subject].filter(Boolean).join(' · ')
        const options = [
          ...q.options.map((o) => ({ value: o.label, label: o.label, description: o.description })),
          { value: OTHER, label: t('question.other'), description: undefined },
        ]
        const customOptions = renderOptions?.({ questionIndex: i, question: q, options, selected: sel, disabled: submitting || invalidated, onSelect: value => toggle(i, q, value) })
        return (
          <div key={i} className="flex min-w-0 flex-col gap-2.5">
            <div className="flex min-w-0 flex-col items-start gap-1">
              {context && <p className="m-0 text-xs text-muted-foreground">{context}</p>}
              <p className="m-0 whitespace-pre-wrap break-words text-sm font-medium leading-6 select-text">{presented.body}</p>
            </div>
            {customOptions ?? (q.multiSelect ? (
              <div className="grid gap-2">
                {options.map((o) => (
                  <Label key={o.value} className={questionOptionClass(sel.includes(o.value), Boolean(o.description?.trim()))}>
                    <Checkbox disabled={submitting || invalidated} checked={sel.includes(o.value)} onCheckedChange={() => toggle(i, q, o.value)} className={o.description?.trim() ? 'mt-0.5' : ''} />
                    <OptionText label={o.label} description={o.description} />
                  </Label>
                ))}
              </div>
            ) : (
              <RadioGroup disabled={submitting || invalidated} className="gap-1.5" value={sel[0] ?? null} onValueChange={(v) => toggle(i, q, String(v))}>
                {options.map((o) => (
                  <Label key={o.value} className={questionOptionClass(sel.includes(o.value), Boolean(o.description?.trim()))}>
                    <RadioGroupItem value={o.value} className={o.description?.trim() ? 'mt-0.5' : ''} />
                    <OptionText label={o.label} description={o.description} />
                  </Label>
                ))}
              </RadioGroup>
            ))}
            {sel.includes(OTHER) && (
              <Input
                autoFocus
                disabled={submitting || invalidated}
                placeholder={t('question.otherPlaceholder')}
                value={custom[i] ?? ''}
                onChange={(e) => setCustom((c) => ({ ...c, [i]: e.target.value }))}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && complete) void submit()
                }}
              />
            )}
          </div>
        )
      })}
      {renderQuestionDetails?.(setReviewReady)}
      {saveError && <p role="alert" className="text-sm text-destructive">{saveError}</p>}
      <div className="flex items-center justify-end gap-1 border-t border-border/70 pt-3">
        <Button size="sm" className="question-submit" disabled={!complete || submitting} onClick={() => void submit()}>
          {submitting && <Spinner className="size-3" />}{t('question.submit')}
        </Button>
        <Button size="sm" variant="ghost" className="-order-1 mr-auto" disabled={submitting} onClick={onSkip}>
          {t('question.skip')}
        </Button>
      </div>
    </div>
  )
}

export function InteractionReadStatus({ ask }: { ask: { loading?: boolean; error?: string; retry?: () => void } }) {
  const { t } = useTranslation()
  return ask.loading
    ? <div role="status" className="mt-2 flex items-center gap-2 text-sm"><Spinner />{t('session.loading')}</div>
    : <div role="alert" className="mt-2 text-sm text-destructive">{friendlyError(ask.error ?? '', t)}<Button variant="link" size="xs" onClick={ask.retry}>{t('session.retry')}</Button></div>
}

function OptionText({ label, description }: { label: string; description?: string }) {
  return (
    <span className="flex min-w-0 flex-col gap-1 break-words">
      <span className="text-sm font-medium leading-snug">{label}</span>
      {description?.trim() && <span className="whitespace-pre-wrap text-xs leading-relaxed text-muted-foreground">{description}</span>}
    </span>
  )
}
