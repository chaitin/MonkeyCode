/**
 * [INPUT]: 依赖模型目录、账号品牌、设置状态、思考能力规则与共享菜单组件。
 * [OUTPUT]: 提供 SessionControls，显示当前模型与深度，在主菜单侧边选择并保存思考偏好。
 * [POS]: 首页与会话页共用的分组模型列表；仅共享模型在行内展示所有者，仅团队模型展示积分倍率。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { Fragment, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { notifyError } from '@/shared/notify-error'
import { HugeiconsIcon } from '@hugeicons/react'
import { AiBrain01Icon, ArrowDown01Icon, Search01Icon } from '@hugeicons/core-free-icons'
import { Button } from '@monkeyai/ui/components/button'
import { Input } from '@monkeyai/ui/components/input'
import type { ChatModelListing, ModelListing, ModelThinking } from '@monkeyai/protocol'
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
import './session-controls.css'

export function SessionControls({
  models, modelId, thinking, disabled = false, onModelChange, onThinkingChange,
}: {
  models: ChatModelListing[]
  modelId?: string
  thinking: ModelThinking | null
  disabled?: boolean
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
  const modelMenuRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (disabled) setOpen(false)
  }, [disabled])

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
  const visible = models.filter(model => [model.display_name, modelUpstreamLabel(model), owner(model), model.user?.name, model.user?.email].filter(Boolean).join(' ').toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()))
    .sort((a, b) => compareResourceNames({ id: a.id, name: a.display_name }, { id: b.id, name: b.display_name }))
  const groups = groupResources(visible, userId)
  const current = models.find((model) => model.id === modelId)
  const value = thinkingValue(thinking)
  const choices = current ? thinkingChoices(current, gatewayBaseUrl) : []
  const depth = (choice: ThinkingChoice) => t('session.thinkingShort.' + choice)
  const currentLabel = current ? current.display_name : modelId ? t('session.modelUnavailable') : t('session.selectModel')
  const currentTitle = current ? `${description(current)} · ${t('session.thinkingDepth')}: ${depth(value)}` : currentLabel

  // -- 应用：会话修改成功后再保存偏好，账号切换后不写入新账号。 --
  const select = async (model: ModelListing, choice: ThinkingChoice) => {
    if (disabled || selecting || !model.ready) return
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

  return (
    <DropdownMenu open={open} onOpenChange={next => { setOpen(next); if (next) setQuery('') }}>
      <DropdownMenuTrigger
        disabled={disabled || selecting}
        render={<Button type="button" variant="ghost" size="xs" className="composer-tool composer-model" title={currentTitle} aria-label={t('session.selectModel') + ': ' + currentTitle} />}
      >
        <span className="composer-model-name">{currentLabel}</span>
        {current && <span className="composer-model-depth">{depth(value)}</span>}
        <HugeiconsIcon icon={ArrowDown01Icon} size={11} strokeWidth={1.8} className="composer-model-chevron" data-open={open || undefined} />
      </DropdownMenuTrigger>

      <DropdownMenuContent ref={modelMenuRef} align="end" side="top" sideOffset={8} className="composer-menu composer-model-menu" aria-label={t('session.selectModel')}>
        <div className="composer-model-search">
          <HugeiconsIcon icon={Search01Icon} size={15} strokeWidth={1.8} aria-hidden="true" />
          <Input className="h-8 min-w-0 border-0 bg-transparent px-1 text-sm shadow-none focus-visible:ring-1" value={query}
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
        </div>
        <div className="composer-model-list">
          <DropdownMenuRadioGroup value={modelId ?? ''}>
            {RESOURCE_CATEGORIES.filter(category => groups[category].length).map(category => (
              <DropdownMenuGroup key={category}>
                <DropdownMenuLabel>{t('settings.resources.categories.' + category)}</DropdownMenuLabel>
                {groups[category].map(model => {
                  const selected = model.id === modelId
                  const preferred = selected ? value : thinkingValue(thinkingForModel(remembered?.[model.id], model, gatewayBaseUrl))
                  // 品牌取上游型号，显示名称可由用户自由修改。
                  const brand = modelBrand(modelUpstreamLabel(model) || model.display_name)
                  const title = description(model) + (model.ready ? '' : ' · ' + t('session.modelUnavailable'))
                  return (
                    <DropdownMenuRadioItem key={model.id} value={model.id} closeOnClick
                      className="composer-menu-model-row" data-selected={selected || undefined} data-category={category}
                      disabled={!model.ready} label={model.display_name} onClick={() => select(model, preferred)}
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
          {current && <DropdownMenuSub>
            <DropdownMenuSubTrigger disabled={disabled || selecting || !current.ready} openOnHover={false}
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
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
