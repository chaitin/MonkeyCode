/**
 * [INPUT]: 接收平台、画布工具（含图片标注）、容器类型和编辑上下文。
 * [OUTPUT]: 提供画布按键显示、分组清单及其类型；按当前表面筛选并排序。
 * [POS]: 画布帮助的按键说明目录；按当前表面筛选，仅描述按键，不注册事件。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
export type CanvasShortcutTool = 'select' | 'hand' | 'zoom' | 'crop' | 'pen' | 'grid' | 'erase' | 'markup'

export interface CanvasShortcutContext {
  mac?: boolean
  tool?: CanvasShortcutTool
  /** 当前画布层级里实际存在的容器类型。不在这里的表面不进快捷键面板。 */
  nodeTypes?: string[]
  selectedTypes?: string[]
  textEditing?: boolean
  composition?: boolean
  inGroup?: boolean
}

export interface ShortcutChord {
  keys: string[]
}

export interface ShortcutRow {
  id: string
  chords: ShortcutChord[]
  label: string
}

export interface ShortcutGroup {
  id: 'view' | 'edit' | 'image' | 'pen' | 'text'
  title: string
  note?: string
  rows: ShortcutRow[]
  /** 打开面板时是否展开。当前表面展开，其余收起，避免再堆成一张总表。 */
  open: boolean
}

const IMAGE_TOOLS = new Set<CanvasShortcutTool>(['crop', 'pen', 'grid', 'erase', 'markup'])

export function isMacPlatform(platform = typeof navigator === 'undefined' ? '' : navigator.platform): boolean {
  return /Mac|iPhone|iPad|iPod/.test(platform)
}

export function canvasShortcutKeys(mac = isMacPlatform()) {
  return {
    mac,
    mod: mac ? '⌘' : 'Ctrl',
    alt: mac ? '⌥' : 'Alt',
    shift: mac ? '⇧' : 'Shift',
    del: mac ? '⌫' : 'Backspace',
  }
}

function row(id: string, chords: string[][], label: string): ShortcutRow {
  return { id, chords: chords.map(keys => ({ keys })), label }
}

/**
 * 快捷键按表面分组，并且只列出当前画布上存在的表面。
 * 正在使用的工具展开；视图和编辑在普通画布上展开。文本容器只要在当前层级里，保存和退出就展开——这两行很短，收进标题里等于没写。
 */
export function canvasShortcutGroups(context: CanvasShortcutContext = {}): ShortcutGroup[] {
  const keys = canvasShortcutKeys(context.mac ?? isMacPlatform())
  const tool = context.tool ?? 'select'
  const types = new Set(context.nodeTypes ?? [])
  const selected = new Set(context.selectedTypes ?? [])
  const hasText = Boolean(context.textEditing) || types.has('text') || selected.has('text')
  const hasImage = types.has('image') || selected.has('image') || IMAGE_TOOLS.has(tool)
  const specialized = Boolean(context.textEditing) || tool === 'pen' || tool === 'crop' || tool === 'erase' || tool === 'grid' || tool === 'markup'
  const canvasOpen = !specialized
  const groups: ShortcutGroup[] = [
    {
      id: 'view',
      title: '视图',
      open: canvasOpen,
      rows: [
        row('select', [['V']], '选择、框选容器'),
        row('hand', [['H']], '移动画布'),
        row('space', [['Space']], '按住临时移动'),
        row('zoom-hold', [['Z']], '按住临时缩放'),
        row('zoom', [['+'], ['−']], '放大 / 缩小'),
        row('zoom-wheel', [[keys.mod, '滚轮']], '按指针缩放'),
      ],
    },
    {
      id: 'edit',
      title: '编辑',
      open: canvasOpen,
      rows: [
        row('additive', [[keys.shift], [keys.mod]], '点选追加或取消'),
        row('delete', [[keys.del], ['Delete']], '删除选中容器'),
        row('undo', [[keys.mod, 'Z']], '撤销'),
        row('redo', [[keys.mod, keys.shift, 'Z']], '重做'),
        row('esc', [['Esc']], context.composition ? '取消合成' : context.inGroup ? '离开分组或退出编辑' : '退出编辑或取消选择'),
      ],
    },
  ]
  if (hasImage) {
    groups.push({
      id: 'image',
      title: '图片',
      open: tool === 'crop' || tool === 'erase' || tool === 'grid' || tool === 'markup',
      rows: [
        row('crop', [['C']], '裁剪'),
        row('pen', [['P']], '钢笔抠图'),
        row('erase', [['E']], '消除'),
        row('markup', [['M']], '画笔、图形和文字'),
        row('markup-undo', [[keys.mod, 'Z']], '撤销上一笔'),
        row('markup-redo', [[keys.mod, keys.shift, 'Z']], '重做'),
        row('enter', [['Enter']], '确认裁剪、抠图或切图'),
      ],
    })
    groups.push({
      id: 'pen',
      title: '钢笔',
      open: tool === 'pen',
      note: `闭合前按住 ${keys.alt} 拖锚点拉出手柄。闭合后直接拖直角锚点拉出手柄，按住 ${keys.alt} 改为移动锚点。`,
      rows: [
        row('pen-alt', [[keys.alt]], '调整锚点'),
        row('pen-back', [[keys.del], ['Delete']], '回退最后一个锚点'),
        row('pen-undo', [[keys.mod, 'Z']], '回退锚点'),
        row('pen-enter', [['Enter']], '完成抠图'),
      ],
    })
  }
  if (hasText) {
    groups.push({
      id: 'text',
      title: '文本容器',
      open: true,
      rows: [
        row('text-save', [[keys.mod, 'S']], '保存并退出'),
        row('text-exit', [['Esc']], '退出编辑'),
      ],
    })
  }
  const rank = (group: ShortcutGroup) => group.open ? 0 : 1
  return groups.sort((left, right) => rank(left) - rank(right))
}
