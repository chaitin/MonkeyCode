/**
 * [INPUT]: 依赖协议轮次摘要、会话消息与滚动测量值。
 * [OUTPUT]: 提供轮次条目、导航阈值与分页、刻度和当前位置的纯计算函数。
 * [POS]: 对话大纲的数据层；合并远端轮次与本地新消息，DOM 测量交给 ConversationOutline。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { SessionOutlineEntry } from '@monkeyai/protocol'
import type { ViewMessage } from './types'

// 对话大纲：每条用户消息算一轮，大纲按轮次列出并跟随滚动位置高亮当前轮。
// 轮次以运行时给的整会话列表为准，本地刚发出、运行时还没记录的消息追加在末尾。
// 这里只有纯函数；DOM 测量与滚动在 ConversationOutline 组件里。

export interface OutlineEntry {
  id: string
  /** 消息时间戳，大纲列表里每行显示时间 */
  at: number
  /** 正文摘要：空白折叠、超长截断；没有正文时为空串 */
  text: string
  /** 附件数量，正文为空时用来生成摘要 */
  attachments: number
  /** 读取包含这一轮的历史页所用的游标；null 表示在最新页（或本地刚发出的消息） */
  cursor: string | null
}

const MAX_TEXT = 120
const NO_ENTRIES: OutlineEntry[] = []
const localCache = new WeakMap<ViewMessage, OutlineEntry>()
const remoteCache = new WeakMap<SessionOutlineEntry, OutlineEntry>()

export function outlineText(message: Pick<ViewMessage, 'parts'>): string {
  return clip(
    message.parts
      .flatMap((part) => (part.type === 'text' ? [part.text] : []))
      .join(' ')
      .replace(/\s+/g, ' ')
      .trim(),
  )
}

function clip(text: string): string {
  return text.length > MAX_TEXT ? text.slice(0, MAX_TEXT - 1).trimEnd() + '…' : text
}

/**
 * 运行时的整会话轮次在前，已加载消息里运行时还不知道的用户消息（刚发出的、实时到达的）追加在后。
 * 来源对象不变时返回同一个条目对象，配合 useShallow 让助手流式追加正文时大纲不重渲染；没有轮次时返回同一个空数组。
 */
export function outlineEntries(outline: readonly SessionOutlineEntry[] | undefined, messages: readonly ViewMessage[]): OutlineEntry[] {
  let entries: OutlineEntry[] | null = null
  const known = new Set<string>()
  for (const remote of outline ?? []) {
    known.add(remote.id)
    let entry = remoteCache.get(remote)
    if (!entry) {
      entry = { id: remote.id, at: remote.at, text: clip(remote.text.replace(/\s+/g, ' ').trim()), attachments: remote.attachments, cursor: remote.cursor }
      remoteCache.set(remote, entry)
    }
    ;(entries ??= []).push(entry)
  }
  for (const message of messages) {
    if (message.role !== 'user' || known.has(message.id)) continue
    let entry = localCache.get(message)
    if (!entry) {
      entry = { id: message.id, at: message.at, text: outlineText(message), attachments: message.parts.filter((part) => part.type === 'file').length, cursor: null }
      localCache.set(message, entry)
    }
    ;(entries ??= []).push(entry)
  }
  return entries ?? NO_ENTRIES
}

/** 不到这么多轮不显示导航轨：一两轮时刻度没有导航价值，孤零零挂在那里反而突兀；列本身仍占位 */
export const MIN_OUTLINE_TURNS = 3

/** 导航轨最多显示这么多刻度；轮次更多时均匀抽样 */
export const MAX_DOTS = 12

/** 要显示成刻度的轮次下标：不超过上限时全部显示，否则均匀抽样，首尾一定在 */
export function dotIndices(count: number, max = MAX_DOTS): number[] {
  if (count <= max) return Array.from({ length: count }, (_, i) => i)
  const picked: number[] = []
  for (let i = 0; i < max; i++) {
    const index = Math.round((i * (count - 1)) / (max - 1))
    if (picked.at(-1) !== index) picked.push(index)
  }
  return picked
}

/** 当前轮落在哪个刻度上：不超过它的最后一个抽样；没有当前轮返回 -1 */
export function dotFor(indices: readonly number[], active: number): number {
  if (active < 0) return -1
  let dot = -1
  for (const index of indices) {
    if (index > active) break
    dot = index
  }
  return dot
}

/** 距底部不超过视口高度的这个比例都算在底部 */
export const BOTTOM_ZONE_RATIO = 1 / 3

/**
 * 是否算滚到了底部。流式输出时内容先长出来、平滑滚动稍后才跟上，按 1px 判断会在
 * "在底部"和"不在底部"之间来回切换，当前轮跟着抖；留出一段底部区域后跟随就稳定了。
 */
export function nearBottom(scrollTop: number, clientHeight: number, scrollHeight: number): boolean {
  return scrollHeight - scrollTop - clientHeight <= Math.max(1, clientHeight * BOTTOM_ZONE_RATIO)
}

/**
 * 当前轮在已加载消息行里的下标：最后一条顶部不低于参考线的消息；全部都在参考线之下时取第一条。
 * 滚到底部时取最后一轮，最新的回复正在那里出现。没有消息返回 -1。
 */
export function activeOutlineIndex(tops: readonly number[], line: number, atBottom = false): number {
  if (!tops.length) return -1
  if (atBottom) return tops.length - 1
  let active = 0
  for (let i = 0; i < tops.length; i++) if (tops[i] <= line) active = i
  return active
}

/**
 * 已加载的这一页在整个大纲里的起点：按第一条消息行的 id 找；找不到（比如本地刚发出的消息）时按"这一页是末尾"推算。
 */
export function pageOffset(entries: readonly OutlineEntry[], rowIds: readonly string[]): number {
  if (!rowIds.length) return 0
  const first = entries.findIndex((entry) => entry.id === rowIds[0])
  return first >= 0 ? first : Math.max(0, entries.length - rowIds.length)
}
