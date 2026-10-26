/**
 * [INPUT]: 依赖 zustand、反馈协议及 images 的截图限额与幂等键生成。
 * [OUTPUT]: 提供反馈草稿类型、空草稿判断及 useFeedbackDialog 状态仓库。
 * [POS]: 保存跨弹窗关闭的草稿；打开请求交给 FeedbackDialog 截图后展示。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { create } from 'zustand'
import type { FeedbackCategory } from '@monkeyai/protocol'
import { acceptImages, attemptKey, type ImageDraft } from './images'

// 草稿放在 store 里而不是弹窗组件里：关掉再打开、组件重挂都还在，只有提交成功或用户清空才丢。

export interface FeedbackDraft {
  category: FeedbackCategory
  content: string
  rating: number | null
  images: ImageDraft[]
  /** 幂等键：服务端按"键 + 内容"去重，草稿一改就换新，同一份内容的重试沿用 */
  attempt: string
}

interface FeedbackDialogState {
  open: boolean
  /** 入口每请求打开一次就加一；弹窗组件据此先抓一张当前页面，再真正打开 */
  requested: number
  draft: FeedbackDraft
  /** 入口调用：记下预选分类，把打开动作交给弹窗组件 */
  show(category?: FeedbackCategory): void
  /** 弹窗组件抓屏完成后真正打开 */
  reveal(): void
  close(): void
  update(patch: Partial<Pick<FeedbackDraft, 'category' | 'content' | 'rating'>>): void
  /** 按上限追加；和已有截图内容相同的跳过，同一页面反复打开不会攒出重复截图 */
  addImages(images: ImageDraft[]): void
  removeImage(index: number): void
  /** 提交成功或用户清空：分类保留，其余归零 */
  reset(): void
}

export const emptyDraft = (category: FeedbackCategory = 'bug'): FeedbackDraft => ({ category, content: '', rating: null, images: [], attempt: attemptKey() })

export const isDraftEmpty = (draft: FeedbackDraft): boolean => !draft.content.trim() && draft.rating === null && draft.images.length === 0

const touch = (draft: FeedbackDraft, patch: Partial<FeedbackDraft>): FeedbackDraft => ({ ...draft, ...patch, attempt: attemptKey() })

export const useFeedbackDialog = create<FeedbackDialogState>((set, get) => ({
  open: false,
  requested: 0,
  draft: emptyDraft(),
  show: category => set(state => ({
    requested: state.requested + 1,
    draft: category && category !== state.draft.category ? touch(state.draft, { category }) : state.draft,
  })),
  reveal: () => set({ open: true }),
  close: () => set({ open: false }),
  update: patch => set(state => ({ draft: touch(state.draft, patch) })),
  addImages: images => {
    const { draft } = get()
    const seen = new Set(draft.images.map(image => image.dataUrl))
    const fresh = images.filter(image => !seen.has(image.dataUrl) && seen.add(image.dataUrl))
    const { accepted } = acceptImages(draft.images, fresh)
    if (accepted.length) set({ draft: touch(draft, { images: [...draft.images, ...accepted] }) })
  },
  removeImage: index => set(state => ({ draft: touch(state.draft, { images: state.draft.images.filter((_, i) => i !== index) }) })),
  reset: () => set(state => ({ draft: emptyDraft(state.draft.category) })),
}))
