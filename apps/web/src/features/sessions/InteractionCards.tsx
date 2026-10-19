/**
 * [INPUT]: 依赖审批与提问投影、服务标签、工具详情和通用界面控件。
 * [OUTPUT]: 展示交互正文、加载与重试及制作验收详情；等待真实产物就绪与异步保存，失败可重试。
 * [POS]: 会话交互卡片，与消息转录和交互仲裁分别负责展示与行为。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '@monkeyai/ui/components/button'
import { Badge } from '@monkeyai/ui/components/badge'
import { Checkbox } from '@monkeyai/ui/components/checkbox'
import { Input } from '@monkeyai/ui/components/input'
import { Label } from '@monkeyai/ui/components/label'
import { RadioGroup, RadioGroupItem } from '@monkeyai/ui/components/radio-group'
import { Spinner } from '@monkeyai/ui/components/spinner'
import { describeTool } from '@/entities/tool-call/presentation'
import { useServerLabels } from '@/entities/tool-call/server-labels'
import { ToolDetails } from '@/entities/tool-call/ToolDetails'
import { friendlyError } from '@/shared/errors'
import type { Answer, Question } from '@/services/acp'
import type { PermissionAsk, QuestionAsk, ViewToolCall } from './types'

export function PermissionCard({ ask, cwd, onAnswer }: { ask: PermissionAsk; cwd: string; onAnswer: (optionId: string) => void }) {
  const { t } = useTranslation()
  const labels = useServerLabels()
  if (ask.loading || ask.error) return <div data-interaction="approval" className="mr-12 rounded-lg border p-3"><div className="text-sm font-medium">{t('session.permissionTitle')}</div><InteractionReadStatus ask={ask} /></div>
  const tc = ask.toolCall
  const call: ViewToolCall = { id: tc.toolCallId, name: tc.name ?? '', title: tc.title ?? '', kind: tc.kind ?? 'other', status: 'pending', input: tc.rawInput }
  const { action, summary, fullSummary } = describeTool(call, cwd, labels)
  const optionLabels: Record<string, string> = { allow_once: 'session.allow', allow_always: 'session.allowAlways', reject_once: 'session.reject' }
  return (
    <div className="mr-12 flex flex-col gap-3 rounded-lg border border-primary-text/40 bg-primary-text/5 p-3" data-interaction="approval">
      <div className="text-sm font-medium">{t('session.permissionTitle')}</div>
      <div className="flex items-center gap-2 text-xs">
        <span className="shrink-0 font-medium">{t('tools.actions.' + action)}</span>
        {summary && <span className="truncate text-muted-foreground" title={fullSummary}>{summary}</span>}
      </div>
      <ToolDetails call={call} cwd={cwd} approval />
      <div className="flex flex-wrap gap-2">
        {ask.options.map((o) => (
          <Button
            key={o.optionId}
            size="sm"
            variant={o.kind.startsWith('reject') ? 'outline' : o.kind === 'allow_always' ? 'secondary' : 'default'}
            onClick={() => onAnswer(o.optionId)}
          >
            {optionLabels[o.kind] ? t(optionLabels[o.kind]) : o.name}
          </Button>
        ))}
      </div>
    </div>
  )
}

export type QuestionDetailsRenderer = (onReviewReady: (ready: boolean) => void) => ReactNode

const OTHER = '__other__'

/** 引擎的提问：单选用 RadioGroup，多选用 Checkbox，都带一个"其他"自由输入 */
export function QuestionCard({ ask, renderQuestionDetails, onSubmit, onSkip }: { ask: QuestionAsk; renderQuestionDetails?: QuestionDetailsRenderer; onSubmit: (answers: Answer[]) => void | Promise<void>; onSkip: () => void }) {
  const { t } = useTranslation()
  const [picked, setPicked] = useState<Record<number, string[]>>({})
  const [custom, setCustom] = useState<Record<number, string>>({})
  const [submitting, setSubmitting] = useState(false)
  const [saveError, setSaveError] = useState('')
  const [reviewReady, setReviewReady] = useState(true)
  if (ask.loading || ask.error) return <div data-interaction="question" className="mr-12 rounded-lg border p-3"><div className="text-sm font-medium">{t('question.title')}</div><InteractionReadStatus ask={ask} /></div>

  const selectedOf = (i: number) => picked[i] ?? []
  const toggle = (i: number, q: Question, label: string) =>
    setPicked((p) => {
      const cur = p[i] ?? []
      if (!q.multiSelect) return { ...p, [i]: [label] }
      return { ...p, [i]: cur.includes(label) ? cur.filter((x) => x !== label) : [...cur, label] }
    })

  const approvingImage = Boolean(renderQuestionDetails) && ask.questions.some((q, index) => ['角色图确认', '画面确认', '视频确认'].includes(q.header) && selectedOf(index).includes(q.options[0]!.label))
  const complete = (!approvingImage || reviewReady) && ask.questions.every((_, i) => {
    const sel = selectedOf(i)
    if (sel.includes(OTHER)) return (custom[i] ?? '').trim() !== ''
    return sel.length > 0
  })

  const submit = async () => {
    if (submitting) return
    setSubmitting(true); setSaveError('')
    try {
      await onSubmit(ask.questions.map((q, i) => {
        const sel = selectedOf(i)
        const isCustom = sel.includes(OTHER)
        const selected = isCustom ? [...sel.filter((x) => x !== OTHER), (custom[i] ?? '').trim()] : sel
        return { header: q.header, question: q.question, selected, ...(isCustom ? { custom: true } : {}) }
      }))
    } catch (error) { setSaveError(error instanceof Error ? error.message : String(error)) }
    finally { setSubmitting(false) }
  }

  return (
    <div className="mr-12 flex flex-col gap-4 rounded-lg border border-primary-text/40 bg-primary-text/5 p-3" data-interaction="question">
      <div className="text-sm font-medium">{t('question.title')}</div>
      {ask.questions.map((q, i) => {
        const sel = selectedOf(i)
        const options = [
          ...q.options.map((o) => ({ value: o.label, label: o.label, description: o.description })),
          { value: OTHER, label: t('question.other'), description: undefined },
        ]
        return (
          <div key={i} className="flex flex-col gap-2">
            <div className="flex items-center gap-2">
              {q.header && <Badge variant="secondary">{q.header}</Badge>}
              <span className="text-sm">{q.question}</span>
            </div>
            {q.multiSelect ? (
              <div className="grid gap-2">
                {options.map((o) => (
                  <Label key={o.value} className="flex cursor-pointer items-start gap-2 font-normal">
                    <Checkbox disabled={submitting} checked={sel.includes(o.value)} onCheckedChange={() => toggle(i, q, o.value)} className="mt-0.5" />
                    <OptionText label={o.label} description={o.description} />
                  </Label>
                ))}
              </div>
            ) : (
              <RadioGroup disabled={submitting} value={sel[0] ?? null} onValueChange={(v) => toggle(i, q, String(v))}>
                {options.map((o) => (
                  <Label key={o.value} className="flex cursor-pointer items-start gap-2 font-normal">
                    <RadioGroupItem value={o.value} className="mt-0.5" />
                    <OptionText label={o.label} description={o.description} />
                  </Label>
                ))}
              </RadioGroup>
            )}
            {sel.includes(OTHER) && (
              <Input
                autoFocus
                disabled={submitting}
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
      <div className="flex gap-2">
        <Button size="sm" disabled={!complete || submitting} onClick={() => void submit()}>
          {submitting && <Spinner className="size-3" />}{t('question.submit')}
        </Button>
        <Button size="sm" variant="outline" disabled={submitting} onClick={onSkip}>
          {t('question.skip')}
        </Button>
      </div>
    </div>
  )
}

function InteractionReadStatus({ ask }: { ask: { loading?: boolean; error?: string; retry?: () => void } }) {
  const { t } = useTranslation()
  return ask.loading
    ? <div role="status" className="mt-2 flex items-center gap-2 text-sm"><Spinner />{t('session.loading')}</div>
    : <div role="alert" className="mt-2 text-sm text-destructive">{friendlyError(ask.error ?? '', t)}<Button variant="link" size="xs" onClick={ask.retry}>{t('session.retry')}</Button></div>
}

function OptionText({ label, description }: { label: string; description?: string }) {
  return (
    <span className="flex min-w-0 flex-col gap-0.5">
      <span className="text-sm">{label}</span>
      {description && <span className="text-xs text-muted-foreground">{description}</span>}
    </span>
  )
}
