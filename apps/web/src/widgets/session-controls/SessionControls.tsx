/**
 * [INPUT]: 依赖模型目录、账号品牌、设置状态、媒体选择 hook、思考能力规则与共享菜单、页签和 PickerSearchInput；会话页注入上下文用量、压缩动作与只看状态。
 * [OUTPUT]: 提供统一模型入口，按对话、图片、视频分类选择，切换分类时列表回到顶部。入口只显示模型名，上下文到 80% 亮警示色小点；分类页签和思考深度共用同一块选中滑板。弹窗底部依次是思考深度分段按钮（点一下生效、弹窗留着）、上下文细进度条与压缩、管理模型，媒体分类独立保存选择。执行中可打开只看，不能修改；菜单内保存期间不插入只看提示，保留可用模型与深度按钮的明度，选中底板按按钮实际位置滑动，档位与语言变化后重新对齐，保持布局和列表视觉稳定。
 * [POS]: 首页与会话页共用模型菜单；页签只包分类按钮，模型项与深度项共用菜单导航索引，避免跨列表高亮串用。各用途内按归属分组，仅共享模型展示所有者，仅团队模型展示积分倍率；思考深度与上下文用量都属于当前对话模型。
 * 模型和分享人的自定义名称按自身书写方向显示。思考档位在分段与子菜单间切换时保留键盘焦点。聊天直接选中生效档位，只有点选深度才记入个人偏好。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { notifyError } from '@/shared/notify-error'
import { HugeiconsIcon } from '@hugeicons/react'
import { AiBrain01Icon, ArrowDown01Icon, Settings01Icon } from '@hugeicons/core-free-icons'
import { Button } from '@monkeyai/ui/components/button'
import { PickerSearchInput } from '@/shared/ui/PickerSearchInput'
import type { ModelListing, ModelThinking } from '@monkeyai/protocol'
import { isChatModel } from '@monkeyai/protocol/models'
import { slidingIndicatorVars, useSlidingIndicator } from '@monkeyai/ui/components/sliding-indicator'
import { Tabs, TabsList, TabsTrigger } from '@monkeyai/ui/components/tabs'
import { useIsMobile } from '@monkeyai/ui/hooks/use-mobile'
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuLabel,
  DropdownMenuItem, DropdownMenuTrigger, DropdownMenuSeparator,
  DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger,
} from '@monkeyai/ui/components/dropdown-menu'
import { useAuth } from '@/entities/account/store'
import { useBranding } from '@/entities/branding/useBranding'
import { useSettings } from '@/features/settings/store'
import { compareResourceNames, groupResources, modelUpstreamLabel, resourceCategory, RESOURCE_CATEGORIES } from '@/features/settings/resources'
import { modelBrand } from '@/shared/model-brand'
import { useSettingsDialog } from '@/features/settings/useSettingsDialog'
import { followsModelDefault, thinkingChoices, thinkingForModel, thinkingFromValue, thinkingValue, type ThinkingChoice } from '@/features/sessions/thinking'
import { useMediaModels, type ComposerMediaKind, type MediaModelOptions } from '@/features/sessions/useMediaModels'
import './session-controls.css'

/** 上下文用量按 K / M 缩写：弹窗里一眼读完，精确值留在读屏标签和悬停提示里。 */
const tokens = (value: number) => value >= 1_000_000 ? `${Math.round(value / 100_000) / 10}M` : value >= 1000 ? `${Math.round(value / 1000)}K` : String(Math.round(value))

const depthFocusSelector = '.composer-thinking-options [aria-checked="true"]:not([data-disabled]), .composer-thinking-trigger:not([data-disabled])'

export function SessionControls({
  models, modelId, inheritedModel, thinking, planEfforts, disabled = false, viewOnly = false, media, context, onCompact, onModelChange, onThinkingChange,
}: {
  models: ModelListing[]
  modelId?: string
  /** 点选正在回显的继承模型，也算显式选择。 */
  inheritedModel?: boolean
  thinking: ModelThinking | null
  /** 计划菜单展示推荐强度和 default，并保留计划的显式选择。 */
  planEfforts?: readonly string[]
  /** 不能打开（未连接、创建中）。 */
  disabled?: boolean
  /** 能打开查看，但不能切换模型、深度或压缩（任务执行中、正在应用设置）。 */
  viewOnly?: boolean
  media?: MediaModelOptions
  /** 会话最近一次统计的上下文用量；容量缺省时取当前模型的上下文窗口。首页没有会话，不传。 */
  context?: { used?: number; size?: number }
  onCompact?: () => void | Promise<void>
  onModelChange: (model: string, thinking: ModelThinking | null) => void | Promise<void>
  onThinkingChange: (thinking: ModelThinking | null) => void | Promise<void>
}) {
  const { t, i18n } = useTranslation()
  const { show } = useSettingsDialog()
  const { workspaceName } = useBranding()
  const accountId = useAuth((s) => s.account?.id)
  const userId = useAuth((s) => s.account?.user.id)
  const remembered = useSettings((s) => s.config?.models.thinking)
  const gatewayBaseUrl = useSettings(s => s.config?.models.status?.gatewayBaseUrl ?? undefined)
  const remember = useSettings((s) => s.rememberThinking)
  const [open, setOpen] = useState(false)
  const [selecting, setSelecting] = useState(false)
  const [query, setQuery] = useState('')
  const [kind, setKind] = useState<'text' | ComposerMediaKind>('text')
  const locked = disabled || viewOnly
  const mediaModels = useMediaModels({ ...media, models: media ? models : [], disabled: locked || selecting })
  const mediaGroup = mediaModels.groups.find(group => group.kind === kind)
  const activeKind = mediaGroup ? mediaGroup.kind : 'text'
  const kinds = ['text', ...mediaModels.groups.map(group => group.kind)] as const
  const kindPanelId = useId()
  const modelMenuRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    // 媒体保存会同步锁住会话配置；保留面板，失败后才能在原处重试。只看态（执行中、应用设置中）不关，用量仍可查看。
    if (disabled && !mediaModels.saving) setOpen(false)
  }, [disabled, mediaModels.saving])
  useEffect(() => { setKind('text'); setQuery(''); setOpen(false) }, [media?.sessionId])

  // -- 展示：归属由分组说明，共享模型补充所有者；自己配置与他人分享的模型走所有者的密钥，不按积分计费，只有团队模型显示倍率。 --
  const owner = (model: ModelListing) => {
    const category = resourceCategory(model, userId)
    if (category === 'team') return workspaceName || t('session.modelGroups.team')
    if (category === 'mine') return t('session.modelGroups.mine')
    return model.user?.name?.trim() || model.user?.email?.trim() || t('session.modelGroups.shared')
  }
  const billed = (model: ModelListing) => resourceCategory(model, userId) === 'team'
  const rate = (model: ModelListing) => Number.isFinite(model.credit_multiplier) && model.credit_multiplier >= 0 ? `${model.credit_multiplier}×` : '—'
  const description = (model: ModelListing) => [model.display_name, owner(model), billed(model) ? `${t('settings.models.creditRate')}: ${rate(model)}` : ''].filter(Boolean).join(' · ')
  const chatModels = models.filter(isChatModel)
  const visible = (mediaGroup?.models ?? chatModels).filter(model => [model.display_name, modelUpstreamLabel(model), owner(model), model.user?.name, model.user?.email].filter(Boolean).join(' ').toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()))
    .sort((a, b) => compareResourceNames({ id: a.id, name: a.display_name }, { id: b.id, name: b.display_name }))
  const groups = groupResources(visible, userId)
  const current = chatModels.find((model) => model.id === modelId)
  const selectedId = mediaGroup?.current.id ?? modelId
  const value = thinkingValue(current ? thinkingForModel(thinking, current, gatewayBaseUrl) : thinking)
  const modelChoices = current ? thinkingChoices(current, gatewayBaseUrl) : []
  const choices: Array<ThinkingChoice | 'default'> = planEfforts ? modelChoices.filter(choice => planEfforts.includes(choice)) : modelChoices
  if (planEfforts) choices.unshift('default')
  const selectedDepth = planEfforts && thinking === null ? 'default' : value
  // 目录可撤下当前档位，聊天和既有计划仍显示实际选择。
  if (current && !choices.includes(selectedDepth)) choices.push(selectedDepth)
  const effectiveDefault = planEfforts && current && thinkingForModel(remembered?.[current.id], current, gatewayBaseUrl)
  const depth = (choice: ThinkingChoice | 'default') => choice === 'default'
    ? t('settings.models.defaultEffort') + ' · ' + t('session.thinkingShort.' + thinkingValue(effectiveDefault ?? null))
    : t('session.thinkingShort.' + choice)
  // -- 上下文：属于当前对话模型。没有用量（首页、新会话、刚压缩完）时不显示这一块。 --
  const used = context?.used !== undefined && Number.isFinite(context.used) && context.used > 0 ? context.used : undefined
  const size = [context?.size, current?.context_window_tokens].find(item => item !== undefined && Number.isFinite(item) && item > 0)
  const ratio = used !== undefined && size ? used / size : undefined
  const level = ratio === undefined ? undefined : ratio >= 1 ? 'full' : ratio >= 0.8 ? 'high' : undefined
  const exact = (count?: number) => count === undefined ? '—' : Math.round(count).toLocaleString(i18n.language)
  const contextLabel = used !== undefined ? t('composer.contextLabel', { used: exact(used), size: exact(size) }) + (ratio === undefined ? '' : ` (${Math.round(ratio * 100)}%)`) : ''
  const currentLabel = current ? current.display_name : modelId ? t('session.modelUnavailable') : t('session.selectModel')
  const currentTitle = [current ? `${description(current)} · ${t('session.thinkingDepth')}: ${depth(selectedDepth)}` : currentLabel,
    contextLabel,
    ...mediaModels.groups.map(group => `${t('settings.models.media.' + group.kind)}: ${group.current.display_name}`),
  ].filter(Boolean).join(' · ')

  // -- 应用：会话修改成功后再保存偏好，账号切换后不写入新账号。 --
  const select = async (model: ModelListing, next: ModelThinking | null, source: 'model' | 'depth') => {
    if (locked || selecting || mediaModels.saving || !model.ready) return
    // 换模型就是选完了；调思考深度是在当前模型上微调，弹窗留着，能看到新的档位落定。
    if (source === 'model') {
      setOpen(false)
      if (model.id === modelId && !inheritedModel) return
    }
    setSelecting(true)
    let applied = false
    try {
      if (model.id !== modelId || inheritedModel) await onModelChange(model.id, next)
      else if (thinking?.enabled !== next?.enabled || thinking?.effort !== next?.effort) await onThinkingChange(next)
      applied = true
      if (useAuth.getState().account?.id !== accountId) return
      if (source === 'depth' && !planEfforts) await remember(model.id, next)
    } catch (error) {
      if (useAuth.getState().account?.id === accountId) notifyError(error, t(applied ? 'errors.rememberThinking' : model.id === modelId ? 'errors.changeThinking' : 'errors.changeModel'))
    } finally {
      setSelecting(false)
    }
  }

  const selectMedia = async (type: ComposerMediaKind, id: string) => {
    if (await mediaModels.choose(type, id)) setOpen(false)
  }

  const selectModel = (model: ModelListing) => {
    if (mediaGroup) return selectMedia(mediaGroup.kind, model.id)
    if (isChatModel(model)) {
      const saved = remembered?.[model.id]
      const next = followsModelDefault(saved, model) ? null : thinkingForModel(saved, model, gatewayBaseUrl)
      return select(model, next, 'model')
    }
  }

  const contextSection = activeKind === 'text' && current && used !== undefined
  const thinkingSection = activeKind === 'text' && current && choices.length > 1
  const narrowScreen = useIsMobile()
  const [depthMeasure, setDepthMeasure] = useState<HTMLDivElement | null>(null)
  const [depthSubmenu, setDepthSubmenu] = useState(false)
  const depthPopupRef = useRef<HTMLDivElement>(null)
  const restoreDepthFocus = useRef(false)
  useLayoutEffect(() => {
    const available = depthMeasure?.parentElement
    if (!depthMeasure || !available) return
    const measure = () => {
      const compact = depthMeasure.offsetWidth > available.offsetWidth
      if (compact === depthSubmenu) return
      const focused = depthMeasure.ownerDocument.activeElement
      restoreDepthFocus.current = Boolean(available.parentElement?.contains(focused) || depthPopupRef.current?.contains(focused))
      // 先将焦点移回持续挂载的父菜单，避免卸载子菜单时自动回到聊天工具栏。
      if (restoreDepthFocus.current) modelMenuRef.current?.focus({ preventScroll: true })
      setDepthSubmenu(compact)
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(available)
    observer.observe(depthMeasure)
    return () => observer.disconnect()
  }, [depthMeasure, depthSubmenu])
  useLayoutEffect(() => {
    if (!restoreDepthFocus.current) return
    restoreDepthFocus.current = false
    modelMenuRef.current?.querySelector<HTMLElement>(depthFocusSelector)?.focus({ preventScroll: true })
  }, [depthSubmenu])
  const [thinkingElement, setThinkingElement] = useState<HTMLDivElement | null>(null)
  // 关掉弹窗就卸掉滑板，再次打开时直接落在当前档，不从旧位置滑过来。
  const indicator = useSlidingIndicator(open ? thinkingElement : null, '[aria-checked="true"]')
  const depthOptions = thinkingSection && (
    <DropdownMenuRadioGroup value={selectedDepth} aria-label={t('session.thinkingDepth')}
      onValueChange={choice => select(current, choice === 'default' ? null : thinkingFromValue(choice as ThinkingChoice), 'depth')}
      className={depthSubmenu ? undefined : 'composer-thinking-options'} ref={depthSubmenu ? undefined : setThinkingElement}>
      {!depthSubmenu && indicator && <span className="sliding-indicator composer-thinking-indicator" data-sliding-indicator="" aria-hidden="true" style={slidingIndicatorVars(indicator)} />}
      {choices.map(choice => (
        <DropdownMenuRadioItem key={choice} value={choice} closeOnClick={false} disabled={locked || selecting || !current.ready}
          className={depthSubmenu ? undefined : 'composer-thinking-option'} data-off={choice === 'off' || undefined}>{depth(choice)}</DropdownMenuRadioItem>
      ))}
    </DropdownMenuRadioGroup>
  )

  return (
    <DropdownMenu open={open} onOpenChange={next => {
      if (next && (disabled || selecting || mediaModels.saving)) return
      setOpen(next)
      if (next) setQuery('')
    }}>
      {/* 工具栏只放模型名；思考深度和上下文在弹窗里。上下文到 80% 时名字后面亮一个警示色小点，不打开也看得到。 */}
      <DropdownMenuTrigger
        disabled={selecting || mediaModels.saving}
        render={<Button type="button" variant="ghost" size="xs" className="composer-tool composer-model" aria-disabled={disabled || undefined} data-context-level={level} title={currentTitle} aria-label={t('session.selectModel') + ': ' + currentTitle} />}
      >
        <span className="composer-model-name" dir="auto">{currentLabel}</span>
        {level && <span className="composer-model-alert" aria-hidden="true" />}
        <HugeiconsIcon icon={ArrowDown01Icon} size={11} strokeWidth={1.8} className="composer-model-chevron" data-open={open || undefined} />
      </DropdownMenuTrigger>

      <DropdownMenuContent ref={modelMenuRef} align="end" side="top" sideOffset={8} className="composer-menu composer-model-menu" data-selecting={selecting || undefined} data-kinds={kinds.length > 1 || undefined} aria-label={t('session.selectModel')} aria-busy={selecting || mediaModels.saving}>
        {viewOnly && !selecting && <p className="composer-model-locked" role="note">{t('session.modelLocked')}</p>}
        <div className="composer-model-categories">
          {/* Tabs 会创建独立的导航索引；只包页签，菜单项留在同一个 Menu 索引中。面板通过 ID 与当前页签关联。 */}
          {kinds.length > 1 && <Tabs value={activeKind} onValueChange={next => { setKind(next as typeof kind); setQuery('') }} className="composer-model-kind-switch">
            <TabsList activateOnFocus className="composer-model-tabs" aria-label={t('settings.models.media.kind')}
              onKeyDown={event => { if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) event.stopPropagation() }}>
              {kinds.map(type => <TabsTrigger key={type} value={type} id={`${kindPanelId}-${type}`} aria-controls={kindPanelId}>{t('settings.models.media.' + type)}</TabsTrigger>)}
            </TabsList>
          </Tabs>}
          <div className="composer-model-category" id={kindPanelId} role={kinds.length > 1 ? 'tabpanel' : undefined} aria-labelledby={kinds.length > 1 ? `${kindPanelId}-${activeKind}` : undefined}>
            <PickerSearchInput containerClassName="composer-model-search" value={query}
              placeholder={t('session.modelSearch')} aria-label={t('session.modelSearch')}
              onChange={event => { setQuery(event.target.value); const list = event.currentTarget.closest('[role="menu"]')?.querySelector('.composer-model-list'); if (list) list.scrollTop = 0 }}
              onKeyDown={event => {
                if (event.key === 'ArrowDown') {
                  event.preventDefault()
                  // 先进模型列表；没有匹配的模型时落到当前思考深度，再没有才是管理模型。
                  const popup = event.currentTarget.closest('[role="menu"]')
                  const next = popup?.querySelector<HTMLElement>('.composer-model-list [role="menuitemradio"]:not([aria-disabled="true"])')
                    ?? popup?.querySelector<HTMLElement>(depthFocusSelector)
                    ?? popup?.querySelector<HTMLElement>('.composer-model-manage')
                  next?.focus()
                }
                if (event.key !== 'Escape' && event.key !== 'Tab') event.stopPropagation()
              }}
            />
            <div key={activeKind} className="composer-model-list">
              <DropdownMenuRadioGroup value={selectedId ?? ''}>
                {RESOURCE_CATEGORIES.filter(category => groups[category].length).map(category => (
                  <DropdownMenuGroup key={category}>
                    <DropdownMenuLabel>{t('settings.resources.categories.' + category)}</DropdownMenuLabel>
                    {groups[category].map(model => {
                      const selected = model.id === selectedId
                      // 品牌取上游型号，显示名称可由用户自由修改。
                      const brand = modelBrand(modelUpstreamLabel(model) || model.display_name)
                      const title = description(model) + (model.ready ? '' : ' · ' + t('session.modelUnavailable'))
                      return (
                        <DropdownMenuRadioItem key={model.id} value={model.id} closeOnClick={!mediaGroup}
                          className="composer-menu-model-row" data-selected={selected || undefined} data-unavailable={!model.ready || undefined} data-category={category}
                          disabled={locked || selecting || mediaModels.saving || !model.ready} label={model.display_name} onClick={() => selectModel(model)}
                          title={title} aria-label={title}
                        >
                          <span className="composer-model-icon" data-brand={brand?.name} aria-hidden="true">
                            {brand ? <img src={brand.icon} alt="" width={18} height={18} /> : <HugeiconsIcon icon={AiBrain01Icon} size={18} strokeWidth={1.6} />}
                          </span>
                          <span className="composer-menu-model-name" dir="auto">{model.display_name}</span>
                          {category === 'shared' && <span className="composer-model-owner" dir="auto" title={owner(model)}>{owner(model)}</span>}
                          {category === 'team' && <span className="composer-model-rate" title={t('settings.models.creditRate')}>{rate(model)}</span>}
                        </DropdownMenuRadioItem>
                      )
                    })}
                  </DropdownMenuGroup>
                ))}
              </DropdownMenuRadioGroup>
              {!visible.length && <p className="capability-empty">{t(query ? 'capabilities.noMatches' : 'session.noModelsInGroup')}</p>}
            </div>
          </div>
        </div>

        {/* 当前模型怎么用：离工具栏最近，思考深度一排分段，上下文一条细进度条，旁边就能压缩。 */}
        {thinkingSection && <>
          <DropdownMenuSeparator className="composer-model-divider" />
          <DropdownMenuGroup className="composer-model-section composer-model-thinking">
            <div className="composer-thinking-bounds" aria-hidden="true">
              <div className="composer-thinking-measure" ref={setDepthMeasure}>
                {choices.map(choice => <span key={choice} data-off={choice === 'off' || undefined}>{depth(choice)}</span>)}
              </div>
            </div>
            {depthSubmenu ? <DropdownMenuSub>
              <DropdownMenuSubTrigger className="composer-thinking-trigger" openOnHover={false} disabled={locked || selecting || !current.ready}>
                <span>{t('session.thinkingDepth')}</span><span className="ms-auto truncate text-muted-foreground">{depth(selectedDepth)}</span>
              </DropdownMenuSubTrigger>
              <DropdownMenuSubContent ref={depthPopupRef} side={narrowScreen ? 'top' : 'inline-end'} sideOffset={4} className="composer-menu composer-thinking-menu" aria-label={t('session.thinkingDepth')} aria-busy={selecting}>
                {depthOptions}
              </DropdownMenuSubContent>
            </DropdownMenuSub> : <>
              <div className="composer-model-section-head">
                <DropdownMenuLabel>{t('session.thinkingDepth')}</DropdownMenuLabel>
                <span>{t('session.thinkingHint')}</span>
              </div>
              {depthOptions}
            </>}
          </DropdownMenuGroup>
        </>}
        {contextSection && <>
          <DropdownMenuSeparator className="composer-model-divider" />
          <DropdownMenuGroup className="composer-model-section composer-model-context-usage" data-level={level} aria-label={contextLabel}>
            <div className="composer-model-section-head">
              <DropdownMenuLabel>{t('session.context')}</DropdownMenuLabel>
              <span className="composer-model-context-value" title={t('composer.contextHint')}>
                {size ? `${tokens(used)} / ${tokens(size)} · ${Math.round((ratio ?? 0) * 100)}%` : tokens(used)}
              </span>
            </div>
            {ratio !== undefined && <div className="composer-model-meter" aria-hidden="true"><i style={{ width: `${Math.min(1, ratio) * 100}%` }} /></div>}
            <div className="composer-model-context-foot">
              <span>{t(level ? 'session.contextAlmostFull' : 'session.contextCompactHint')}</span>
              {onCompact && <DropdownMenuItem className="composer-model-compact" disabled={locked || selecting} title={locked || selecting ? t('composer.compactBusy') : t('composer.compactHint')}
                onClick={() => { setOpen(false); void Promise.resolve().then(onCompact).catch(error => notifyError(error, t('composer.compact'))) }}>{t('session.compactShort')}</DropdownMenuItem>}
            </div>
          </DropdownMenuGroup>
        </>}
        <DropdownMenuSeparator className="composer-model-divider" />
        <DropdownMenuItem className="composer-model-manage" onClick={() => { setOpen(false); show('models') }}>
          <HugeiconsIcon icon={Settings01Icon} size={15} strokeWidth={1.6} aria-hidden="true" />
          {t('session.manageModels')}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
