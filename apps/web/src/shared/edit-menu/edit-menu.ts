/**
 * [INPUT]: 依赖 DOM 选区、输入控件和宿主编辑命令及平台类型。
 * [OUTPUT]: 提供右键目标解析、菜单分组和快捷键文案；密码框不提供复制与剪切。
 * [POS]: 右键菜单的纯规则层；由 EditContextMenu 展示和执行，不发起宿主调用。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { EditCommand, HostPlatform } from '@monkeyai/host-bridge'

// 桌面端右键菜单的内容：Electron 不带默认菜单，输入框右键什么都不弹。
// 条目从右键落点的 DOM 现算，动作由宿主的原生命令执行（见 EditContextMenu）。

export type EditAction = EditCommand | 'copyLink' | 'openLink' | 'copyImage'

export interface EditMenuItem {
  action: EditAction
  /** 禁用项照样显示：菜单里少一行比灰一行更难对上号 */
  enabled: boolean
}

export type EditField = HTMLInputElement | HTMLTextAreaElement

export interface EditTarget {
  /** 右键落在输入框里：动作执行前要把焦点和选区还回去 */
  field: EditField | null
  /** 输入框的选区；number 这类不支持选区的输入框为 null */
  selection: { start: number; end: number } | null
  /** 只读区域里选中的文字：菜单抢焦点时选区可能没了，先存下来 */
  text: string
  link: string
  /** 图片的视口坐标（CSS 像素），交给宿主的 copyImageAt */
  image: { x: number; y: number } | null
}

// 选区 API 只对这些 input 生效；密码框不给复制、剪切，和浏览器一致
const TEXT_INPUT = /^(?:text|search|url|tel|password|email|number)$/
const SELECTABLE_INPUT = /^(?:text|search|url|tel|password)$/

function editableField(element: Element): EditField | null {
  if (element instanceof HTMLTextAreaElement) return element.readOnly || element.disabled ? null : element
  if (element instanceof HTMLInputElement && TEXT_INPUT.test(element.type || 'text')) return element.readOnly || element.disabled ? null : element
  return null
}

/** 只有右键点在选区上才给复制；点在别处时浏览器本来就会把选区收掉 */
function selectedText(element: Element): string {
  const selection = element.ownerDocument.defaultView?.getSelection()
  if (!selection || selection.isCollapsed) return ''
  const text = selection.toString()
  if (!text.trim()) return ''
  for (let index = 0; index < selection.rangeCount; index++) {
    const range = selection.getRangeAt(index)
    if (typeof range.intersectsNode !== 'function' || range.intersectsNode(element)) return text
  }
  return ''
}

/** 右键落点能做什么；没有任何可做的事时返回 null，这一处就不弹菜单 */
export function describeEditTarget(event: MouseEvent): EditTarget | null {
  const element = event.target instanceof Element ? event.target : null
  if (!element) return null
  const field = editableField(element)
  const anchor = element.closest('a[href]')
  // number、email 这类输入框读写选区会抛错，只还原焦点
  const selectable = field instanceof HTMLTextAreaElement || (field !== null && SELECTABLE_INPUT.test(field.type || 'text'))
  const target: EditTarget = {
    field,
    selection: field && selectable ? { start: field.selectionStart ?? 0, end: field.selectionEnd ?? 0 } : null,
    text: field ? '' : selectedText(element),
    link: anchor instanceof HTMLAnchorElement ? anchor.href : '',
    image: element instanceof HTMLImageElement && element.currentSrc ? { x: Math.round(event.clientX), y: Math.round(event.clientY) } : null,
  }
  return target.field || target.text.trim() || target.link || target.image ? target : null
}

/** 菜单分组，组与组之间画分隔线 */
export function editMenuGroups(target: EditTarget): EditMenuItem[][] {
  const groups: EditMenuItem[][] = []
  if (target.link) {
    groups.push([
      // 外链交给系统浏览器，和窗口里的导航拦截同一个口径；其余协议只给复制
      ...(/^https?:\/\//i.test(target.link) ? [{ action: 'openLink' as const, enabled: true }] : []),
      { action: 'copyLink', enabled: true },
    ])
  }
  if (target.image) groups.push([{ action: 'copyImage', enabled: true }])
  const field = target.field
  if (field) {
    const hasSelection = target.selection ? target.selection.start !== target.selection.end : false
    // 撤销栈在浏览器里读不到，撤销/重做一律可点：栈空时点了没有动作，比猜着灰掉好
    groups.push([{ action: 'undo', enabled: true }, { action: 'redo', enabled: true }])
    const secret = field instanceof HTMLInputElement && field.type === 'password'
    groups.push([
      ...(secret ? [] : [{ action: 'cut' as const, enabled: hasSelection }, { action: 'copy' as const, enabled: hasSelection }]),
      { action: 'paste', enabled: true },
    ])
    groups.push([{ action: 'selectAll', enabled: field.value.length > 0 }])
  } else if (target.text.trim()) {
    groups.push([{ action: 'copy', enabled: true }])
  }
  return groups
}

/** 菜单右侧的快捷键提示，和终端菜单一致 */
export function editShortcut(action: EditAction, platform: HostPlatform): string {
  const mac = platform === 'darwin'
  switch (action) {
    case 'undo':
      return mac ? '⌘Z' : 'Ctrl+Z'
    case 'redo':
      return mac ? '⇧⌘Z' : 'Ctrl+Y'
    case 'cut':
      return mac ? '⌘X' : 'Ctrl+X'
    case 'copy':
      return mac ? '⌘C' : 'Ctrl+C'
    case 'paste':
      return mac ? '⌘V' : 'Ctrl+V'
    case 'selectAll':
      return mac ? '⌘A' : 'Ctrl+A'
    default:
      return ''
  }
}
