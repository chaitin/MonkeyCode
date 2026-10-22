/**
 * [INPUT]: 依赖问答选项、画布图片节点和 QuestionCard 的单选样式；经 MediaProjectVisuals 读取缩略图。
 * [OUTPUT]: 把「使用已有图片」选项收成可滚动列表；没有这类选项时返回 null，沿用默认选项卡。
 * [POS]: design-canvas 的起始问答展示层，只改呈现，不改提交标签或授权语义。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { ReactNode } from 'react'
import { Label } from '@monkeyai/ui/components/label'
import { RadioGroup, RadioGroupItem } from '@monkeyai/ui/components/radio-group'
import { questionOptionClass, type QuestionOptionView } from '@/shared/ui/QuestionCard'
import { useWorkspaceMediaUrl } from './MediaProjectVisuals'

const OTHER = '__other__'
type CanvasImageNode = { id: string; type: string; title?: string; source?: string; empty?: boolean }

/** 只认起始问答写入的已有图片选项，避免把普通标签误收进图片列表。 */
function canvasImageChoice(option: QuestionOptionView) {
  if (option.value === OTHER || !option.label.startsWith('使用已有图片：')) return undefined
  const id = /^图片 ID：([^；]+)；/.exec(option.description ?? '')?.[1]
  if (!id) return undefined
  // 来源路径后面直接拼接授权说明，中间没有空格；路径不含中文，说明从第一个汉字开始。
  const rest = (option.description ?? '').replace(/^图片 ID：[^；]+；来源：/, '')
  const split = /^(.*?)([\u3400-\u9fff].*)$/u.exec(rest)
  const source = (split?.[1] ?? rest).trim()
  const note = split?.[2]?.trim() ?? ''
  const raw = option.label.slice('使用已有图片：'.length)
  const titled = raw.endsWith(`（${id}）`) ? raw.slice(0, -(`（${id}）`.length)) : raw
  return { id, source, note, title: titled || id }
}

function CanvasImageThumb({ sessionId, path }: { sessionId: string; path?: string }) {
  const url = useWorkspaceMediaUrl(sessionId, path)
  return <span className="size-10 shrink-0 overflow-hidden rounded-md bg-muted">{url && <img src={url} alt="" className="size-full object-cover" />}</span>
}

export function renderProductionCanvasImageChoices(input: {
  sessionId: string
  designPath: string
  nodes?: ReadonlyArray<CanvasImageNode>
  options: QuestionOptionView[]
  selected: string[]
  disabled: boolean
  onSelect(value: string): void
}): ReactNode | null {
  if (!input.options.some(option => canvasImageChoice(option))) return null
  return <ProductionCanvasImageChoices {...input} />
}

function ProductionCanvasImageChoices({ sessionId, designPath, nodes, options, selected, disabled, onSelect }: {
  sessionId: string
  designPath: string
  nodes?: ReadonlyArray<CanvasImageNode>
  options: QuestionOptionView[]
  selected: string[]
  disabled: boolean
  onSelect(value: string): void
}) {
  const firstImage = options.findIndex(option => canvasImageChoice(option))
  const images = options.filter(option => canvasImageChoice(option))
  const before = options.slice(0, firstImage)
  const after = options.slice(firstImage).filter(option => !canvasImageChoice(option))
  const notes = [...new Set(images.map(option => canvasImageChoice(option)?.note ?? '').filter(Boolean))]
  const sharedNote = notes.length === 1 ? notes[0] : undefined
  const row = (option: QuestionOptionView) => {
    const described = Boolean(option.description?.trim())
    return <Label key={option.value} className={questionOptionClass(selected.includes(option.value), described)}>
      <RadioGroupItem value={option.value} className={described ? 'mt-0.5' : ''} />
      <span className="grid min-w-0 gap-0.5"><span className="break-words text-sm leading-5">{option.label}</span>{described && <span className="break-words text-xs leading-5 text-muted-foreground">{option.description}</span>}</span>
    </Label>
  }
  return <RadioGroup disabled={disabled} className="gap-1.5" value={selected[0] ?? null} onValueChange={value => onSelect(String(value))}>
    {before.map(row)}
    <div className="grid gap-1.5" data-canvas-image-list>
      <p className="m-0 text-xs text-muted-foreground">画布上的图片 · {images.length}</p>
      {sharedNote && <p className="m-0 text-xs leading-5 text-muted-foreground">{sharedNote}</p>}
      <div className="grid max-h-72 gap-1 overflow-y-auto" role="list" aria-label="画布上的图片">
        {images.map(option => {
          const choice = canvasImageChoice(option)!
          const node = nodes?.find(item => item.type === 'image' && item.id === choice.id && !item.empty && item.source)
          const source = node?.source || choice.source
          const title = node?.title?.trim() || choice.title
          return <Label key={option.value} role="listitem" title={option.label} className="flex min-w-0 cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 hover:bg-muted/50 has-[[data-checked]]:bg-primary-text/[0.06]">
            <RadioGroupItem value={option.value} aria-label={option.label} />
            <CanvasImageThumb sessionId={sessionId} path={source ? `${designPath}/${source}` : undefined} />
            <span className="grid min-w-0 gap-0.5"><span className="truncate text-sm leading-5">{title}</span>{!sharedNote && choice.note && <span className="break-words text-xs leading-5 text-muted-foreground">{choice.note}</span>}</span>
          </Label>
        })}
      </div>
    </div>
    {after.map(row)}
  </RadioGroup>
}
