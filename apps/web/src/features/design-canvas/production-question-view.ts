/**
 * [INPUT]: 读取画布确认记录、ACP 原始问题、协议模板与当前窗口词表。
 * [OUTPUT]: 查找唯一匹配的制作记录。为已识别的剧本采用和目标片长问题提供显示文本。
 * [POS]: 桌面制作问答的展示边界。题目来自既有记录，提交值由 QuestionCard 保留。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { TFunction } from 'i18next'
import { productionDurationRecommendationState, productionQuestionMatches, storyboardQuestion, type CanvasDocument, type StoryboardDecision } from '@monkeyai/protocol'
import type { Question } from '@/services/acp'
import type { QuestionDisplay } from '@/shared/ui/QuestionCard'

type AskedQuestion = Parameters<typeof productionQuestionMatches>[1]

export function productionQuestionRoot(document: CanvasDocument | undefined, questions: readonly AskedQuestion[]) {
  const matches = document?.nodes.filter(node => {
    const pending = node.type === 'text' && node.production?.confirmation
    return pending && pending.questions.length === questions.length && pending.questions.every(expected => questions.some(actual => productionQuestionMatches(expected, actual)))
  })
  return matches?.length === 1 && matches[0]?.type === 'text' ? matches[0] : undefined
}

export function storyboardQuestionDisplay(document: CanvasDocument | undefined, question: Question, t: TFunction): QuestionDisplay | undefined {
  const root = productionQuestionRoot(document, [question])
  const production = root?.production
  const kind = production?.confirmation?.kind
  if (!document || !root || production?.kind !== 'storyboard' || (kind !== 'duration' && kind !== 'script_review')) return
  const separator = question.question.lastIndexOf('」\n')
  if (separator < 1 || !question.question.startsWith('「')) return
  const subject = question.question.slice(1, separator)
  let decision: StoryboardDecision
  if (kind === 'duration') {
    const estimate = productionDurationRecommendationState(production, document.nodes, root)
    if (!estimate.recommendation || estimate.provisional) return
    decision = { kind, recommendedMs: estimate.recommendation.recommendedDurationMs, shortTargetMs: estimate.targetTooShort ? production.targetDurationMs : undefined }
  } else decision = { kind }
  if (!productionQuestionMatches(storyboardQuestion(subject, decision), question)) return

  const key = 'whiteboard.decision.'
  const title = !root.title?.trim() ? subject.replace(/^当前制作(?= · |$)/, t(key + 'untitled')) : subject
  if (decision.kind === 'script_review') return {
    header: t(key + 'script'), subject: title, body: t(key + 'scriptBody'),
    options: ['accept', 'revise', 'pause'].map(action => ({ label: t(key + action), description: t(key + action + 'Hint') })),
  }
  const values = { recommended: decision.recommendedMs / 1000, current: (decision.shortTargetMs ?? 0) / 1000 }
  const short = decision.shortTargetMs !== undefined
  return {
    header: t(key + 'duration'), subject: title, body: t(key + (short ? 'extendBody' : 'durationBody'), values),
    options: [
      { label: t(key + 'seconds', values) },
      ...(short ? [{ label: t(key + 'keep', values), description: t(key + 'keepHint') }] : []),
      { label: t(key + 'defer') },
    ],
  }
}
