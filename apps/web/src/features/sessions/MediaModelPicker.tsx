/**
 * [INPUT]: 依赖宿主能力、模型目录、runtime 确认的会话投影、错误提示与浮层组件。
 * [OUTPUT]: 提供媒体模型选择：普通任务用一个「媒体模型」入口列出已配置类别；设计任务按类型只显示图片或视频模型。提示、无障碍标签与面板只列当前入口的模型；会话内选择直接写进本会话，新建任务时由父组件持有并随会话创建下发。任务执行中不能改选，悬浮仍列出当前模型。
 * [POS]: 会话媒体模型入口；关闭设计时隐藏，保存期间保留确认值，失败可重试，多端选择随投影同步。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import type { ModelListing } from '@monkeyai/protocol'
import { Button } from '@monkeyai/ui/components/button'
import { Popover, PopoverContent, PopoverTrigger } from '@monkeyai/ui/components/popover'
import { Tooltip, TooltipContent, TooltipTrigger } from '@monkeyai/ui/components/tooltip'
import { host } from '@/services/host'
import { notifyError } from '@/shared/notify-error'
import { useSessions } from './store'

type MediaModelKey = 'mediaImageModelId' | 'mediaVideoModelId'
type MediaModels = { image?: string; video?: string }
export type ComposerMediaKind = 'image' | 'video'

export function composerMediaKind(designType?: string): ComposerMediaKind | undefined {
  if (designType === 'video') return 'video'
  if (designType === 'image' || designType === 'poster' || designType === 'logo' || designType === 'prototype' || designType === 'slide_deck' || designType === 'pptx') return 'image'
  return undefined
}

const MODEL_ICON = <svg viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth={1.2} strokeLinecap="round" className="size-3.5"><path d="M2 7v2M4 5v6M6 3.5v9M8 6v4M10 4.5v7M12 6v4M14 7v2" /></svg>
const CHECK_ICON = <svg viewBox="0 0 16 16" width={13} height={13} aria-hidden="true" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round"><path d="M3.5 8.5l3 3 6-7" /></svg>

export function MediaModelPicker({ sessionId, models = [], disabled, kind, value, onChange }: {
  sessionId?: string
  models?: ModelListing[]
  disabled?: boolean
  /** 设计任务只暴露当前类型会用到的一类，避免图片和视频模型并排。 */
  kind?: ComposerMediaKind
  /** 会话还没建立时（新建任务）由父组件持有选择 */
  value?: MediaModels
  onChange?(next: MediaModels): void
}) {
  const [open, setOpen] = useState(false)
  const [saving, setSaving] = useState(false)
  const image = useSessions(state => sessionId ? state.views[sessionId]?.mediaImageModelId : undefined)
  const video = useSessions(state => sessionId ? state.views[sessionId]?.mediaVideoModelId : undefined)
  const inFlight = useRef(false)
  const request = useRef(0)
  useEffect(() => {
    setSaving(false)
    inFlight.current = false
    return () => { request.current += 1 }
  }, [sessionId])
  useEffect(() => {
    if (disabled) setOpen(false)
  }, [disabled])
  const controlled = value !== undefined
  const current = controlled ? { mediaImageModelId: value.image, mediaVideoModelId: value.video } : { mediaImageModelId: image, mediaVideoModelId: video }
  const imageModels = useMemo(() => models.filter(model => model.kind === 'image' && model.ready), [models])
  const videoModels = useMemo(() => models.filter(model => model.kind === 'video' && model.ready), [models])
  if (host.features?.design === false || (kind === 'image' ? !imageModels.length : kind === 'video' ? !videoModels.length : !imageModels.length && !videoModels.length)) return null
  // 没选过时生效的是目录第一个，面板和悬浮提示都按这个回显，与生成时的回落一致
  const activeIn = (list: ModelListing[], selected: string | undefined) => list.find(model => model.id === selected) ?? list[0]
  const imageModel = activeIn(imageModels, current.mediaImageModelId)
  const videoModel = activeIn(videoModels, current.mediaVideoModelId)
  // 配了什么就说什么：没配的那一类不出现在提示、无障碍标签和面板里，也不写「未配置」占位
  const groups = [
    ...(kind !== 'video' && imageModels.length ? [{ label: '生图模型', key: 'mediaImageModelId' as const, list: imageModels, active: imageModel }] : []),
    ...(kind !== 'image' && videoModels.length ? [{ label: '生视频模型', key: 'mediaVideoModelId' as const, list: videoModels, active: videoModel }] : []),
  ]
  const entryLabel = kind === 'image' ? '图片模型' : kind === 'video' ? '视频模型' : '媒体模型'
  const summary = groups.map(item => `${item.label} ${item.active?.display_name}`).join('，')

  const choose = async (key: MediaModelKey, id: string) => {
    if (disabled || inFlight.current) return
    const next = { ...current, [key]: id }
    if (controlled) {
      onChange?.({ image: next.mediaImageModelId, video: next.mediaVideoModelId })
      setOpen(false)
      return
    }
    if (!sessionId) return
    const version = ++request.current
    inFlight.current = true
    setSaving(true)
    try {
      await useSessions.getState().setMediaModels(sessionId, key === 'mediaImageModelId' ? { image: id } : { video: id })
      if (request.current !== version) return
      setOpen(false)
    } catch (error) {
      if (request.current === version) notifyError(error)
    } finally {
      if (request.current === version) { inFlight.current = false; setSaving(false) }
    }
  }

  const group = (label: string, key: MediaModelKey, list: ModelListing[], active: ModelListing | undefined) => <div className="media-model-group" key={key}>
    <span className="media-model-group-label">{label}</span>
    <div className="media-model-options">
      {list.map(model => {
        const selected = model.id === active?.id
        return <button type="button" key={model.id} disabled={disabled || saving} className={selected ? 'is-selected' : undefined} aria-pressed={selected} onClick={() => void choose(key, model.id)}>{model.display_name}{selected && CHECK_ICON}</button>
      })}
    </div>
  </div>

  return <Popover open={disabled ? false : open} onOpenChange={next => {
    // 任务执行中只许看、不许改。保存中也不接受新的打开，避免和在途请求叠在一起。
    if (next && (disabled || saving || inFlight.current)) return
    setOpen(next)
  }}>
    <Tooltip>
      {/* 和相邻工具一样用 ghost Button：悬浮、展开的高亮与高度都跟着工具栏走。
          任务执行中不用 disabled：disabled 会丢掉指针事件，悬浮就看不到当前模型。 */}
      <TooltipTrigger render={<PopoverTrigger render={<Button type="button" variant="ghost" size="xs" className={'composer-tool media-model-trigger' + (disabled ? ' is-locked' : '')} disabled={saving} aria-disabled={disabled || undefined} aria-label={entryLabel + "，当前" + summary} />} />}>
        {MODEL_ICON}
        <span className="media-model-label">{entryLabel}</span>
      </TooltipTrigger>
      <TooltipContent side="top" align="start" sideOffset={8} className="composer-tooltip media-model-tooltip">
        <dl>
          {groups.map(item => <div key={item.key}><dt>{item.label}</dt><dd>{item.active?.display_name}</dd></div>)}
        </dl>
      </TooltipContent>
    </Tooltip>
    <PopoverContent align="start" side="top" sideOffset={8} collisionAvoidance={{ side: 'flip', align: 'shift', fallbackAxisSide: 'none' }} className="media-model-panel" aria-label={entryLabel} aria-busy={saving}>
      {groups.map(item => group(item.label, item.key, item.list, item.active))}
    </PopoverContent>
  </Popover>
}
