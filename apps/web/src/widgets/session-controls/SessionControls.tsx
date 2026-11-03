/**
 * [INPUT]: 依赖模型目录、账号品牌、设置状态、媒体选择 hook、思考能力规则与共享菜单、页签和 PickerSearchInput。
 * [OUTPUT]: 提供统一模型入口，按对话、图片、视频分类选择，切换分类时列表回到顶部；对话分类提供思考深度，媒体分类独立保存选择。
 * [POS]: 首页与会话页共用模型菜单；各用途内按归属分组，仅共享模型展示所有者，仅团队模型展示积分倍率。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { Fragment, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { notifyError } from '@/shared/notify-error'
import { HugeiconsIcon } from '@hugeicons/react'
import { AiBrain01Icon, ArrowDown01Icon } from '@hugeicons/core-free-icons'
import { Button } from '@monkeyai/ui/components/button'
import { PickerSearchInput } from '@/shared/ui/PickerSearchInput'
import type { ModelListing, ModelThinking } from '@monkeyai/protocol'
import { isChatModel } from '@monkeyai/protocol/models'
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@monkeyai/ui/components/tabs'
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuLabel,
  DropdownMenuItem, DropdownMenuTrigger, DropdownMenuSeparator,
  DropdownMenuRadioGroup, DropdownMenuRadioItem,
  DropdownMenuSub, DropdownMenuSubTrigger, DropdownMenuSubContent,
} from '@monkeyai/ui/components/dropdown-menu'
import { useAuth } from '@/entities/account/store'
import { useBranding } from '@/entities/branding/useBranding'
import { useSettings } from '@/features/settings/store'
import { compareResourceNames, groupResources, modelUpstreamLabel, resourceCategory, RESOURCE_CATEGORIES } from '@/features/settings/resources'
import { modelBrand } from '@/shared/model-brand'
import { useSettingsDialog } from '@/features/settings/useSettingsDialog'
import { thinkingChoices, thinkingForModel, thinkingFromValue, thinkingValue, type ThinkingChoice } from '@/features/sessions/thinking'
import { useMediaModels, type ComposerMediaKind, type MediaModelOptions } from '@/features/sessions/useMediaModels'
import './session-controls.css'

export function SessionControls({
  models, modelId, thinking, disabled = false, media, onModelChange, onThinkingChange,
}: {
  models: ModelListing[]
  modelId?: string
  thinking: ModelThinking | null
  disabled?: boolean
  media?: MediaModelOptions
  onModelChange: (model: string, thinking: ModelThinking) => void | Promise<void>
  onThinkingChange: (thinking: ModelThinking) => void | Promise<void>
}) {
  const { t } = useTranslation()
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
  const mediaModels = useMediaModels({ ...media, models: media ? models : [], disabled: disabled || selecting })
  const mediaGroup = mediaModels.groups.find(group => group.kind === kind)
  const activeKind = mediaGroup ? mediaGroup.kind : 'text'
  const kinds = ['text', ...mediaModels.groups.map(group => group.kind)] as const
  const modelMenuRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    // 媒体保存会同步锁住会话配置；保留面板，失败后才能在原处重试。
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
  const value = thinkingValue(thinking)
  const choices = current ? thinkingChoices(current, gatewayBaseUrl) : []
  const depth = (choice: ThinkingChoice) => t('session.thinkingShort.' + choice)
  const currentLabel = current ? current.display_name : modelId ? t('session.modelUnavailable') : t('session.selectModel')
  const currentTitle = [current ? `${description(current)} · ${t('session.thinkingDepth')}: ${depth(value)}` : currentLabel,
    ...mediaModels.groups.map(group => `${t('settings.models.media.' + group.kind)}: ${group.current.display_name}`),
  ].join(' · ')

  // -- 应用：会话修改成功后再保存偏好，账号切换后不写入新账号。 --
  const select = async (model: ModelListing, choice: ThinkingChoice) => {
    if (disabled || selecting || mediaModels.saving || !model.ready) return
    setOpen(false)
    setSelecting(true)
    const next = thinkingFromValue(choice)
    let applied = false
    try {
      if (model.id !== modelId) await onModelChange(model.id, next)
      else if (choice !== value || !thinking || (thinking.enabled && !thinking.effort)) await onThinkingChange(next)
      applied = true
      if (useAuth.getState().account?.id !== accountId) return
      await remember(model.id, next)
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
      const preferred = model.id === modelId ? value : thinkingValue(thinkingForModel(remembered?.[model.id], model, gatewayBaseUrl))
      return select(model, preferred)
    }
  }

  return (
    <DropdownMenu open={open} onOpenChange={next => {
      if (next && (disabled || selecting || mediaModels.saving)) return
      setOpen(next)
      if (next) setQuery('')
    }}>
      <DropdownMenuTrigger
        disabled={selecting || mediaModels.saving}
        render={<Button type="button" variant="ghost" size="xs" className="composer-tool composer-model" aria-disabled={disabled || undefined} title={currentTitle} aria-label={t('session.selectModel') + ': ' + currentTitle} />}
      >
        <span className="composer-model-name">{currentLabel}</span>
        {current && <span className="composer-model-depth">{depth(value)}</span>}
        <HugeiconsIcon icon={ArrowDown01Icon} size={11} strokeWidth={1.8} className="composer-model-chevron" data-open={open || undefined} />
      </DropdownMenuTrigger>

      <DropdownMenuContent ref={modelMenuRef} align="end" side="top" sideOffset={8} className="composer-menu composer-model-menu" aria-label={t('session.selectModel')} aria-busy={mediaModels.saving}>
        <Tabs value={activeKind} onValueChange={next => { setKind(next as typeof kind); setQuery('') }} className="composer-model-categories">
          {kinds.length > 1 && <TabsList activateOnFocus className="composer-model-tabs" aria-label={t('settings.models.media.kind')}
            onKeyDown={event => { if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) event.stopPropagation() }}>
            {kinds.map(type => <TabsTrigger key={type} value={type}>{t('settings.models.media.' + type)}</TabsTrigger>)}
          </TabsList>}
          <TabsContent value={activeKind} className="composer-model-category">
            <PickerSearchInput containerClassName="composer-model-search" value={query}
              placeholder={t('session.modelSearch')} aria-label={t('session.modelSearch')}
              onChange={event => { setQuery(event.target.value); const list = event.currentTarget.closest('[role="menu"]')?.querySelector('.composer-model-list'); if (list) list.scrollTop = 0 }}
              onKeyDown={event => {
                if (event.key === 'ArrowDown') {
                  event.preventDefault()
                  const popup = event.currentTarget.closest('[role="menu"]')
                  const next = popup?.querySelector<HTMLElement>('[role="menuitemradio"]:not([aria-disabled="true"])') ?? popup?.querySelector<HTMLElement>('.composer-model-manage')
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
                          className="composer-menu-model-row" data-selected={selected || undefined} data-category={category}
                          disabled={disabled || selecting || mediaModels.saving || !model.ready} label={model.display_name} onClick={() => selectModel(model)}
                          title={title} aria-label={title}
                        >
                          <span className="composer-model-icon" data-brand={brand?.name} aria-hidden="true">
                            {brand ? <img src={brand.icon} alt="" width={18} height={18} /> : <HugeiconsIcon icon={AiBrain01Icon} size={18} strokeWidth={1.6} />}
                          </span>
                          <span className="composer-menu-model-name">{model.display_name}</span>
                          {category === 'shared' && <span className="composer-model-owner" title={owner(model)}>{owner(model)}</span>}
                          {category === 'team' && <span className="composer-model-rate" title={t('settings.models.creditRate')}>{rate(model)}</span>}
                        </DropdownMenuRadioItem>
                      )
                    })}
                  </DropdownMenuGroup>
                ))}
              </DropdownMenuRadioGroup>
              {!visible.length && <p className="capability-empty">{t(query ? 'capabilities.noMatches' : 'session.noModelsInGroup')}</p>}
            </div>
            <div className="composer-model-footer">
              {activeKind === 'text' && current && <DropdownMenuSub>
                <DropdownMenuSubTrigger disabled={disabled || selecting || mediaModels.saving || !current.ready} openOnHover={false}
                  className="composer-model-thinking" label={t('session.thinkingDepth')}
                  aria-label={t('session.thinkingDepth') + ': ' + depth(value)}
                >
                  <span>{t('session.thinkingDepth')}</span>
                  <span className="composer-model-thinking-value">{depth(value)}</span>
                </DropdownMenuSubTrigger>
                <DropdownMenuSubContent anchor={modelMenuRef} side="right" align="end" sideOffset={8} alignOffset={0} className="composer-menu composer-thinking-menu" aria-label={t('session.thinkingDepth')}>
                  <DropdownMenuGroup>
                    <DropdownMenuLabel>{t('session.thinkingDepth')}</DropdownMenuLabel>
                    <DropdownMenuRadioGroup value={value} onValueChange={choice => select(current, choice as ThinkingChoice)}>
                      {choices.map((choice, index) => (
                        <Fragment key={choice}>
                          {index === 1 && choices[0] === 'off' && <DropdownMenuSeparator className="mx-1 my-1" />}
                          <DropdownMenuRadioItem value={choice} closeOnClick>{depth(choice)}</DropdownMenuRadioItem>
                        </Fragment>
                      ))}
                    </DropdownMenuRadioGroup>
                  </DropdownMenuGroup>
                </DropdownMenuSubContent>
              </DropdownMenuSub>}
              <DropdownMenuItem className="composer-model-manage" onClick={() => { setOpen(false); show('models') }}>{t('session.manageModels')}</DropdownMenuItem>
            </div>
          </TabsContent>
        </Tabs>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
