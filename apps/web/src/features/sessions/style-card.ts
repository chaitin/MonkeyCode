import type { Question } from '@/services/acp'
import type { SessionView } from './types'

// 设计会话的风格卡片是引擎"请选风格"提问的可视化呈现：引擎用 AskUserQuestion 问风格时，页面不显示通用的问题卡，
// 改显示风格卡片。这里决定什么时候显示；没显示的话问题卡必须照常出现，不能让一个提问哪儿都看不见。

const STYLE_TOPIC = /视觉风格|设计风格|\b(?:visual|design)\s+style\b/i

export function assistantRequestsStyle(text: string): boolean {
  return STYLE_TOPIC.test(text) && (/请(?:先)?(?:选|挑)/.test(text) || /\b(?:please\s+)?(?:choose|select|pick)\b/i.test(text))
}

/** 引擎正在问的风格问题（单选） */
export function styleQuestionOf(view: Pick<SessionView, 'question'>): Question | undefined {
  return view.question?.questions.find(q => STYLE_TOPIC.test(`${q.header} ${q.question}`) && !q.multiSelect)
}

export interface StyleCardInput {
  /** 正在把一条消息交给 runtime */
  submitting: boolean
  /** 本页已经选了风格 */
  styleChosen: boolean
  styleSkipped: boolean
  /** 画布上已经有页面 */
  hasHtmlNodes: boolean
  /** 助手在正文里让用户先选风格（没用 AskUserQuestion 的老路） */
  assistantRequestedStyle: boolean
  /** 活动的设计工具正在等待风格决定 */
  styleGateWaiting: boolean
}

export function styleCardVisible(view: SessionView, input: StyleCardInput): boolean {
  // 活动门禁是 runtime 的权威状态；即使设计状态尚未同步，也必须先给用户选择入口。
  if (input.styleGateWaiting) return true
  const usesStyleCard = view.design?.designType === 'prototype' || view.design?.designType === 'slide_deck'
  if (!usesStyleCard) return false
  const question = styleQuestionOf(view)
  // 正式风格问题同样说明 runtime 已接收本轮；只有正文推断路径才需要等待队列确认。
  if (input.submitting && !question) return false
  if (view.question && !question) return false
  // 引擎正等着风格答案：必须显示，不管设计状态有没有从设计能力拿回来；只按正文猜的那条路才等设计状态
  if (view.designPending && !question) return false
  if (input.styleChosen || input.styleSkipped || view.design?.styleRef || view.design?.styleDecision) return false
  if (input.hasHtmlNodes) return false
  return input.assistantRequestedStyle || Boolean(question)
}
