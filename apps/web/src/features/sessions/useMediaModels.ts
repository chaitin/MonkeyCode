/**
 * [INPUT]: 依赖宿主设计能力、模型目录和 runtime 确认的会话投影。
 * [OUTPUT]: 提供媒体分类、当前模型和选择动作；新任务只提交本次选择的用途，已有会话等待保存确认。
 * [POS]: 会话媒体模型的状态边界；统一模型菜单消费此 hook，保存失败保留旧值，切换会话后丢弃迟到结果。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useRef, useState } from 'react'
import type { ModelListing } from '@monkeyai/protocol'
import { host } from '@/services/host'
import { notifyError } from '@/shared/notify-error'
import { useSessions } from './store'

export type ComposerMediaKind = 'image' | 'video'
export type MediaModels = { image?: string; video?: string }
export interface MediaModelOptions {
  sessionId?: string
  /** 设计任务只展示当前用途；普通任务展示所有可用媒体类型。 */
  kind?: ComposerMediaKind
  /** 新任务尚无会话，由页面保存选择并随创建提交。 */
  value?: MediaModels
  /** 仅包含本次明确选择的用途，不把回显默认值变成草稿选择。 */
  onChange?(patch: MediaModels): void
}

export function composerMediaKind(designType?: string): ComposerMediaKind | undefined {
  if (designType === 'video') return 'video'
  if (designType === 'image' || designType === 'poster' || designType === 'logo' || designType === 'prototype' || designType === 'slide_deck' || designType === 'pptx') return 'image'
  return undefined
}

export function useMediaModels({ sessionId, models, disabled, kind, value, onChange }: MediaModelOptions & {
  models: ModelListing[]
  disabled?: boolean
}) {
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

  const current = value ?? { image, video }
  const groups = (['image', 'video'] as const).flatMap(type => {
    if (host.features?.design === false || (kind && kind !== type)) return []
    const list = models.filter(model => model.kind === type && model.ready)
    // 与生成逻辑一致：未选过或所选项不可用时，回显目录首个可用模型。
    const active = list.find(model => model.id === current[type]) ?? list[0]
    return active ? [{ kind: type, models: list, current: active }] : []
  })

  const choose = async (type: ComposerMediaKind, id: string): Promise<boolean> => {
    if (disabled || inFlight.current || !groups.some(group => group.kind === type && group.models.some(model => model.id === id))) return false
    if (value !== undefined) {
      onChange?.({ [type]: id })
      return true
    }
    if (!sessionId) return false
    const version = ++request.current
    inFlight.current = true
    setSaving(true)
    try {
      await useSessions.getState().setMediaModels(sessionId, { [type]: id })
      return request.current === version
    } catch (error) {
      if (request.current === version) notifyError(error)
      return false
    } finally {
      if (request.current === version) { inFlight.current = false; setSaving(false) }
    }
  }

  return { groups, saving, choose }
}
