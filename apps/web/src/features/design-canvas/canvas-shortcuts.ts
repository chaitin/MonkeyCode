/**
 * [INPUT]: 接收平台、画布工具（含图片标注）、容器类型、编辑上下文和当前语言的翻译函数。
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
export function canvasShortcutGroups(t: (key: string, values?: Record<string, string>) => string, context: CanvasShortcutContext = {}): ShortcutGroup[] {
  const label = (key: string) => t('canvasHelp.' + key)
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
      title: label('view'),
      open: canvasOpen,
      rows: [
        row('select', [['V']], label('select')),
        row('hand', [['H']], label('hand')),
        row('space', [['Space']], label('space')),
        row('zoom-hold', [['Z']], label('zoomHold')),
        row('zoom', [['+'], ['−']], label('zoom')),
        row('zoom-wheel', [[keys.mod, label('wheel')]], label('zoomWheel')),
      ],
    },
    {
      id: 'edit',
      title: label('edit'),
      open: canvasOpen,
      rows: [
        row('additive', [[keys.shift], [keys.mod]], label('additive')),
        row('delete', [[keys.del], ['Delete']], label('delete')),
        row('undo', [[keys.mod, 'Z']], label('undo')),
        row('redo', [[keys.mod, keys.shift, 'Z']], label('redo')),
        row('esc', [['Esc']], context.composition ? label('cancelComposite') : context.inGroup ? label('leaveGroup') : label('exitSelection')),
      ],
    },
  ]
  if (hasImage) {
    groups.push({
      id: 'image',
      title: label('image'),
      open: tool === 'crop' || tool === 'erase' || tool === 'grid' || tool === 'markup',
      rows: [
        row('crop', [['C']], label('crop')),
        row('pen', [['P']], label('pen')),
        row('erase', [['E']], label('erase')),
        row('markup', [['M']], label('markup')),
        row('markup-undo', [[keys.mod, 'Z']], label('markupUndo')),
        row('markup-redo', [[keys.mod, keys.shift, 'Z']], label('redo')),
        row('enter', [['Enter']], label('confirmImage')),
      ],
    })
    groups.push({
      id: 'pen',
      title: label('penTitle'),
      open: tool === 'pen',
      note: t('canvasHelp.penNote', { alt: keys.alt }),
      rows: [
        row('pen-alt', [[keys.alt]], label('penAlt')),
        row('pen-back', [[keys.del], ['Delete']], label('penBack')),
        row('pen-undo', [[keys.mod, 'Z']], label('penUndo')),
        row('pen-enter', [['Enter']], label('penEnter')),
      ],
    })
  }
  if (hasText) {
    groups.push({
      id: 'text',
      title: label('text'),
      open: true,
      rows: [
        row('text-save', [[keys.mod, 'S']], label('textSave')),
        row('text-exit', [['Esc']], label('textExit')),
      ],
    })
  }
  const rank = (group: ShortcutGroup) => group.open ? 0 : 1
  return groups.sort((left, right) => rank(left) - rank(right))
}
