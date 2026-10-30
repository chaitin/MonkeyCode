/**
 * [INPUT]: 接收会话的项目名、设计类型、更新时间和锚点矩形，不读取界面状态。
 * [OUTPUT]: 提供悬停卡片的分类、运行位置、本地时间戳和落点；落点避开锚点所在的会话行。
 * [POS]: 侧栏会话悬停卡片的纯计算；文案和挂载由 SessionHoverCard 承担。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */

export interface HoverCardRect {
  left: number
  top: number
  right: number
  bottom: number
  width: number
  height: number
}

export type HoverCardSide = 'right' | 'left' | 'below' | 'above'

/** 设计类型到已有文案键。未知类型由调用方改用「设计任务」，不在这里发明名称。 */
export const SESSION_HOVER_DESIGN_KEYS: Record<string, string> = {
  poster: 'design.posterDesign',
  logo: 'design.logoDesign',
  brand: 'design.brandDesign',
  design_system: 'design.brandDesign',
  image: 'design.imageGeneration',
  prototype: 'design.prototypeDesign',
  web_clone: 'design.prototypeDesign',
  wireframe: 'design.prototypeDesign',
  mobile: 'design.prototypeDesign',
  live_artifact: 'design.prototypeDesign',
  slide_deck: 'design.pptxDesign',
  pptx: 'design.pptxDesign',
  video: 'design.videoGeneration',
  hyperframes: 'design.videoGeneration',
  audio: 'design.audioDesign',
  meme: 'design.memeDesign',
  viral: 'design.viralRecreation',
  viralRecreation: 'design.viralRecreation',
  game: 'design.gameDesign',
  document: 'design.designTask',
}

export function sessionHoverCategory(input: {
  projectName?: string
  designType?: string
  labels: Record<string, string>
  designFallback: string
  standardLabel: string
}): string {
  const project = input.projectName?.trim()
  if (project) return project
  if (input.designType) return input.labels[input.designType] ?? input.designFallback
  return input.standardLabel
}

/** 本机用调用方给的「这台电脑」；远程窗口用目标设备名，空名仍回落到本机文案。 */
export function sessionHoverLocation(target: { transport?: string; name?: string } | null | undefined, thisComputer: string): string {
  if (target?.transport === 'relay') {
    const name = target.name?.trim()
    if (name) return name
  }
  return thisComputer
}

/** 本地时区的 YYYY/MM/DD HH:mm:ss。无效时间返回 null，卡片不写假时间。 */
export function formatSessionStamp(iso: string): string | null {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return null
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${date.getFullYear()}/${pad(date.getMonth() + 1)}/${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
}

/**
 * 卡片优先放在行的右侧。右侧放不下就放到左侧；两侧都会压住这一行时，改放到行的下方或上方。
 * 视口夹紧之后如果又压住了行，再往行外推一次。
 */
export function placeSessionHoverCard(
  anchor: HoverCardRect,
  card: { width: number; height: number },
  viewport: { width: number; height: number },
  gap = 12,
): { left: number; top: number; side: HoverCardSide } {
  const margin = 8
  const overlaps = (left: number, top: number) =>
    left < anchor.right && left + card.width > anchor.left && top < anchor.bottom && top + card.height > anchor.top

  let side: HoverCardSide = 'right'
  let left = anchor.right + gap
  let top = anchor.top + (anchor.height - card.height) / 2

  if (left + card.width > viewport.width - margin) {
    const flipped = anchor.left - gap - card.width
    if (flipped >= margin) {
      left = flipped
      side = 'left'
    } else {
      left = Math.min(Math.max(margin, anchor.left), Math.max(margin, viewport.width - margin - card.width))
      top = anchor.bottom + gap
      side = 'below'
    }
  }

  if (top < margin) top = margin
  if (top + card.height > viewport.height - margin) top = Math.max(margin, viewport.height - margin - card.height)

  if (overlaps(left, top)) {
    const below = anchor.bottom + gap
    if (below + card.height <= viewport.height - margin) {
      top = below
      side = 'below'
    } else {
      const above = anchor.top - gap - card.height
      if (above >= margin) {
        top = above
        side = 'above'
      }
    }
  }

  return { left: Math.round(left), top: Math.round(top), side }
}
