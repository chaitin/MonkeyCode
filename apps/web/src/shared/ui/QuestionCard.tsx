/**
 * [INPUT]: 依赖 ACP 问答类型、共享 UI 控件、国际化与错误文案。
 * [OUTPUT]: 提供 QuestionCard、仅供显示的题干与选项译文、选项样式与 InteractionReadStatus；回答框包含输入法结束后 500ms 一次性回车保护。
 * 自定义回答另附各题输入时的语言，供调用方解释数字。保存失败时保留原因，按当前语言展示，已有选择可供重试。
 * [POS]: 会话与设计确认共用的逐题问答控件；调用方负责保存，app/styles.css 提供卡片布局。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { ArrowLeft01Icon, ArrowRight01Icon, HelpCircleIcon } from '@hugeicons/core-free-icons'
import { Button } from '@monkeyai/ui/components/button'
import { Checkbox } from '@monkeyai/ui/components/checkbox'
import { Textarea } from '@monkeyai/ui/components/textarea'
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
export interface QuestionDisplay { header: string; subject: string; body: string; options: Question['options'] }
export type QuestionCardProps = { ask: QuestionCardAsk; presentQuestion?: (question: Question) => QuestionDisplay | undefined; renderQuestionDetails?: QuestionDetailsRenderer; renderOptions?: QuestionOptionsRenderer; onSubmit: (answers: Answer[], inputLanguages?: readonly string[]) => void | Promise<void>; onSkip: () => void }

const OTHER = '__other__'
const questionShell = 'question-card'

/** 只拆展示层级，不改写实际提交的题干。行内引用仍属于问题本身。 */
function questionPresentation(question: string) {
  const match = question.match(/^「([^」\n]+)」\n([\s\S]+)$/)
  return match ? { subject: match[1]!, body: match[2]! } : { subject: '', body: question }
}

export function questionOptionClass(selected: boolean, described: boolean) {
  return `question-option flex min-w-0 cursor-pointer gap-3 rounded-lg px-2 py-2 font-normal ${described ? 'items-start' : 'items-center'} ${selected ? 'question-option-selected' : ''}`
}

/** 引擎的提问：逐题展示选择或纯输入，直接输入保留为自定义回答。 */
export function QuestionCard({ ask, presentQuestion, renderQuestionDetails, renderOptions, onSubmit, onSkip }: QuestionCardProps) {
  const { t, i18n } = useTranslation()
  const inputLanguages = useRef<string[]>([])
  const [step, setStep] = useState(0)
  const titleId = useId()
  const titleRef = useRef<HTMLParagraphElement>(null)
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const lastStep = useRef(step)
  const submitLock = useRef(false)
  const composing = useRef(false)
  const compositionEnterUntil = useRef(0)
  useEffect(() => {
    if (lastStep.current !== step) {
      composing.current = false
      compositionEnterUntil.current = 0
      const target = ask.questions[step]?.options.length === 0 ? inputRef.current : titleRef.current
      target?.focus()
    }
    lastStep.current = step
  }, [step, ask.questions])
  const [picked, setPicked] = useState<Record<number, string[]>>({})
  const [custom, setCustom] = useState<Record<number, string>>({})
  const [submitting, setSubmitting] = useState(false)
  const [failure, setFailure] = useState<{ error: unknown }>()
  const [invalidated, setInvalidated] = useState(false)
  const [reviewReady, setReviewReady] = useState(true)
  if (ask.loading || ask.error) return <div data-interaction="question" className={questionShell}><div className="question-card-content"><div className="text-sm font-medium">{t('question.title')}</div><InteractionReadStatus ask={ask} />{ask.error && !ask.loading && <Button size="sm" variant="outline" onClick={onSkip}>{t('question.skip')}</Button>}</div></div>

  const selectedOf = (i: number) => picked[i] ?? []
  const toggle = (i: number, q: Question, label: string) => {
    if (!q.multiSelect) setCustom(c => ({ ...c, [i]: '' }))
    setPicked(p => {
      const cur = p[i] ?? []
      if (!q.multiSelect) return { ...p, [i]: [label] }
      return { ...p, [i]: cur.includes(label) ? cur.filter(x => x !== label) : [...cur, label] }
    })
  }
  const typeAnswer = (i: number, q: Question, value: string) => {
    inputLanguages.current[i] = i18n.language
    setCustom(c => ({ ...c, [i]: value }))
    setPicked(p => {
      const choices = (p[i] ?? []).filter(label => label !== OTHER)
      return { ...p, [i]: value ? [...(q.multiSelect ? choices : []), OTHER] : choices }
    })
  }

  const approvingImage = Boolean(renderQuestionDetails) && ask.questions.some((q, index) => ['剧本采用', '角色图确认', '画面确认', '片段修订'].includes(q.header) && selectedOf(index).some(label => label === q.options[0]?.label || label === '只采用，暂不生成'))
  const answered = (i: number) => {
    const sel = selectedOf(i)
    if (sel.includes(OTHER)) return (custom[i] ?? '').trim() !== ''
    return sel.length > 0
  }
  const complete = !invalidated && (!approvingImage || reviewReady) && ask.questions.length > 0 && ask.questions.every((_, i) => answered(i))
  const currentStep = Math.min(step, Math.max(0, ask.questions.length - 1))
  const lastQuestion = currentStep === ask.questions.length - 1
  const disabled = submitting || invalidated

  const submit = async () => {
    if (submitLock.current || !complete) return
    submitLock.current = true
    setSubmitting(true); setFailure(undefined)
    try {
      const answers = ask.questions.map((q, i) => {
        const sel = selectedOf(i)
        const isCustom = sel.includes(OTHER)
        const selected = isCustom ? [...sel.filter((x) => x !== OTHER), (custom[i] ?? '').trim()] : sel
        return { header: q.header, question: q.question, selected, ...(isCustom ? { custom: true } : {}) }
      })
      if (answers.some(answer => answer.custom)) await onSubmit(answers, inputLanguages.current.slice())
      else await onSubmit(answers)
    } catch (error) {
      setFailure({ error })
      setInvalidated(error instanceof Error && 'code' in error && error.code === 'production_confirmation_changed')
    }
    finally { submitLock.current = false; setSubmitting(false) }
  }

  return (
    <div className={questionShell} data-interaction="question" aria-label={t('question.title')} aria-busy={submitting}>
      <HugeiconsIcon icon={HelpCircleIcon} size={18} strokeWidth={1.5} className="question-card-icon" aria-hidden="true" />
      <div className="question-card-content">
        {ask.questions.slice(currentStep, currentStep + 1).map((q) => {
          const i = currentStep
          const sel = selectedOf(i)
          const display = presentQuestion?.(q)
          const presented = display ?? questionPresentation(q.question)
          const context = [display?.header ?? q.header, presented.subject].filter(Boolean).join(' · ')
          const options = q.options.map((option, index) => ({ ...(display?.options[index] ?? option), value: option.label }))
          const customOptions = options.length > 0 && renderOptions?.({ questionIndex: i, question: q, options, selected: sel, disabled, onSelect: value => toggle(i, q, value) })
          return (
            <div key={i} className="question-step flex min-w-0 flex-col gap-2.5">
              <div className="question-heading">
                <div className="flex min-w-0 flex-1 flex-col items-start gap-1">
                  {context && <p className="question-context m-0 text-xs text-muted-foreground">{context}</p>}
                  <p ref={titleRef} id={titleId} tabIndex={-1} className="question-title m-0 whitespace-pre-wrap break-words text-sm font-medium leading-6 select-text">{presented.body}</p>
                </div>
                {ask.questions.length > 1 && <span className="question-counter" aria-hidden="true">{i + 1}/{ask.questions.length}</span>}
              </div>
              {options.length > 0 && (customOptions ?? (q.multiSelect ? (
                <div role="group" aria-labelledby={titleId} className="grid gap-0.5">
                  {options.map((o) => (
                    <Label key={o.value} className={questionOptionClass(sel.includes(o.value), Boolean(o.description?.trim()))}>
                      <Checkbox disabled={disabled} checked={sel.includes(o.value)} onCheckedChange={() => toggle(i, q, o.value)} className={o.description?.trim() ? 'mt-0.5' : ''} />
                      <OptionText label={o.label} description={o.description} />
                    </Label>
                  ))}
                </div>
              ) : (
                <RadioGroup aria-labelledby={titleId} disabled={disabled} className="gap-0.5" value={sel[0] ?? null} onValueChange={(v) => toggle(i, q, String(v))}>
                  {options.map((o) => (
                    <Label key={o.value} className={questionOptionClass(sel.includes(o.value), Boolean(o.description?.trim()))}>
                      <RadioGroupItem value={o.value} className={o.description?.trim() ? 'mt-0.5' : ''} />
                      <OptionText label={o.label} description={o.description} />
                    </Label>
                  ))}
                </RadioGroup>
              )))}
              <Textarea
                ref={inputRef}
                rows={1}
                autoFocus={options.length === 0}
                disabled={disabled}
                className="question-custom"
                aria-label={t('question.otherPlaceholder')}
                placeholder={t('question.otherPlaceholder')}
                value={custom[i] ?? ''}
                onChange={e => typeAnswer(i, q, e.target.value)}
                onCompositionStart={() => {
                  composing.current = true
                  compositionEnterUntil.current = 0
                }}
                onCompositionEnd={() => {
                  composing.current = false
                  compositionEnterUntil.current = Date.now() + 500
                }}
                onKeyDown={(e) => {
                  if (e.key !== 'Enter' || e.shiftKey || composing.current || e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return
                  e.preventDefault()
                  // 只拦选字结束后的第一次回车，再按仍可继续。
                  const ignoreCompositionEnter = Date.now() < compositionEnterUntil.current
                  compositionEnterUntil.current = 0
                  if (ignoreCompositionEnter) return
                  if (lastQuestion && complete) void submit()
                  else if (!lastQuestion && answered(i)) setStep(i + 1)
                }}
              />
            </div>
          )
        })}
        {renderQuestionDetails?.(setReviewReady)}
        {failure && <p role="alert" className="text-sm text-destructive">{friendlyError(failure.error, t)}</p>}
        <div className="question-actions">
          {ask.questions.length > 1 && <>
            <Button size="icon-sm" variant="ghost" className="question-nav" aria-label={t('question.previous')} disabled={submitting || currentStep === 0} onClick={() => setStep(currentStep - 1)}>
              <HugeiconsIcon icon={ArrowLeft01Icon} size={16} aria-hidden="true" />
            </Button>
            <span className="question-progress" role="status">
              <span className="sr-only">{t('question.progress', { current: currentStep + 1, total: ask.questions.length })}</span>
              {ask.questions.map((_, i) => <span key={i} aria-hidden="true" className={i === currentStep ? 'question-dot question-dot-current' : 'question-dot'} />)}
            </span>
          </>}
          <Button size="sm" variant="ghost" className="question-skip" disabled={submitting} onClick={onSkip}>
            {t('question.skip')}
          </Button>
          {lastQuestion ? <Button size="sm" className="question-submit" disabled={!complete || submitting} onClick={() => void submit()}>
            {submitting && <Spinner className="size-3" />}{t('question.submit')}
          </Button> : <Button size="icon-sm" className="question-submit question-nav" aria-label={t('question.next')} disabled={!answered(currentStep) || disabled} onClick={() => setStep(currentStep + 1)}>
            <HugeiconsIcon icon={ArrowRight01Icon} size={16} aria-hidden="true" />
          </Button>}
        </div>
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
    <span className="flex min-w-0 flex-col gap-0.5 break-words">
      <span className="text-sm leading-snug">{label}</span>
      {description?.trim() && <span className="whitespace-pre-wrap text-xs leading-relaxed text-muted-foreground">{description}</span>}
    </span>
  )
}
