import { Fragment, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { notifyError } from '@/shared/notify-error'
import { HugeiconsIcon } from '@hugeicons/react'
import { ArrowDown01Icon, Tick02Icon } from '@hugeicons/core-free-icons'
import { Button } from '@monkeyai/ui/components/button'
import { Input } from '@monkeyai/ui/components/input'
import type { ChatModelListing, ModelListing, ModelThinking } from '@monkeyai/protocol'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuLabel,
  DropdownMenuItem,
  DropdownMenuTrigger,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubTrigger,
  DropdownMenuSubContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
} from '@monkeyai/ui/components/dropdown-menu'
import { useAuth } from '@/entities/account/store'
import { useSettings } from '@/features/settings/store'
import { MODEL_PROTOCOL_LABELS, compareResourceNames, modelUpstreamLabel, resourceCategory } from '@/features/settings/resources'
import { modelBrand } from '@/shared/model-brand'
import { useSettingsDialog } from '@/features/settings/useSettingsDialog'
import { thinkingChoices, thinkingForModel, thinkingFromValue, thinkingValue, type ThinkingChoice } from '@/features/sessions/thinking'

export function SessionControls({
  models,
  modelId,
  thinking,
  disabled = false,
  onModelChange,
  onThinkingChange,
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
  const accountId = useAuth((s) => s.account?.id)
  const userId = useAuth((s) => s.account?.user.id)
  const remembered = useSettings((s) => s.config?.models.thinking)
  const gatewayBaseUrl = useSettings(s => s.config?.models.status?.gatewayBaseUrl ?? undefined)
  const remember = useSettings((s) => s.rememberThinking)
  const [open, setOpen] = useState(false)
  const [selecting, setSelecting] = useState(false)
  const [query, setQuery] = useState('')
  useEffect(() => {
    if (disabled) setOpen(false)
  }, [disabled])
  const visible = models.filter(model => [model.display_name, model.model, model.user?.name].filter(Boolean).join(' ').toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()))
    .sort((a, b) => Number(b.id === modelId) - Number(a.id === modelId) || compareResourceNames({ id: a.id, name: a.display_name }, { id: b.id, name: b.display_name }))
  const current = models.find((model) => model.id === modelId)
  const value = thinkingValue(thinking)
  const depth = (choice: ThinkingChoice) => t('session.thinkingShort.' + choice)
  // 副标题只回答一个问题：这一行和别的行有什么不一样。答不出就不写。
  // 来源全都一样时写它没有意义；同名的几条里也只挑第一个真正有差别的字段，多写无益。
  const sourcesVary = new Set(models.map((model) => resourceCategory(model, userId))).size > 1
  const DISCRIMINATORS: ((model: ModelListing) => string)[] = [
    (model) => MODEL_PROTOCOL_LABELS[model.protocol] ?? '',
    (model) => modelUpstreamLabel(model),
    (model) => model.user?.name ?? '',
  ]
  const distinguisher = (model: ModelListing) => {
    const parts = sourcesVary ? [t('session.modelGroups.' + resourceCategory(model, userId))] : []
    const peers = models.filter((other) => other.display_name === model.display_name)
    if (peers.length > 1) {
      const differing = DISCRIMINATORS.map((pick) => pick(model)).find((value, index) => value && peers.some((other) => DISCRIMINATORS[index](other) !== value))
      if (differing) parts.push(differing)
    }
    return parts.join(' · ')
  }
  const currentLabel = current ? current.display_name : modelId ? t('session.modelUnavailable') : t('session.selectModel')
  // 输入区的位置紧张，芯片上只留名字，重名时的区分放进悬停说明
  const currentTitle = [currentLabel, current ? distinguisher(current) : ''].filter(Boolean).join(' · ')

  const select = async (model: ModelListing, choice: ThinkingChoice) => {
    if (disabled || selecting) return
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
    <DropdownMenu open={open} onOpenChange={value => { setOpen(value); if (value) setQuery('') }}>
      <DropdownMenuTrigger
        disabled={disabled || selecting}
        render={
          <Button
            type="button"
            variant="ghost"
            size="xs"
            disabled={disabled || selecting}
            className="composer-tool composer-model"
            title={currentTitle + (current ? ' · ' + t('session.thinkingDepth') + ': ' + depth(value) : '')}
            aria-label={t('session.modelAndThinking') + ': ' + currentTitle + (current ? ' · ' + depth(value) : '')}
          />
        }
      >
        <span className="composer-model-name">{currentLabel}</span>
        {current && <span className="composer-model-depth">{depth(value)}</span>}
        <HugeiconsIcon icon={ArrowDown01Icon} size={11} strokeWidth={1.8} className="composer-model-chevron" data-open={open || undefined} />
      </DropdownMenuTrigger>

      <DropdownMenuContent align="start" side="top" sideOffset={8} className="composer-menu composer-resource-menu" aria-label={t('session.selectModel')}>
        <div className="capability-panel">
          <div className="capability-search">
            <Input className="h-8 min-w-0 text-xs focus-visible:ring-1" value={query} onChange={event => { setQuery(event.target.value); const list = event.currentTarget.closest('[role="menu"]')?.querySelector('.capability-list'); if (list) list.scrollTop = 0 }} placeholder={t('session.modelSearch')} aria-label={t('session.modelSearch')} onKeyDown={event => {
              if (event.key === 'ArrowDown') {
                event.preventDefault()
                const menu = event.currentTarget.closest('[role="menu"]')
                const next = menu?.querySelector<HTMLElement>('.capability-list [role="menuitem"]:not([aria-disabled="true"])') ?? menu?.querySelector<HTMLElement>('.capability-panel-footer [role="menuitem"]')
                next?.focus()
              }
              if (event.key !== 'Escape' && event.key !== 'Tab') event.stopPropagation()
            }} />
          </div>
          <div className="capability-list">
            {visible.map(model => {
              const selected = model.id === modelId
              const preferred = selected ? value : thinkingValue(thinkingForModel(remembered?.[model.id], model, gatewayBaseUrl))
              const detail = distinguisher(model)
              // 按上游型号认品牌；显示名是自己起的，认不出就退回首字母
              const brand = modelBrand(modelUpstreamLabel(model) || model.display_name)
              return (
                <div className="composer-menu-model-row" key={model.id}>
                  <DropdownMenuItem
                    className="capability-choice"
                    disabled={!model.ready}
                    label={model.display_name}
                    onClick={() => select(model, preferred)}
                    title={!model.ready ? t('session.modelUnavailable') : model.display_name}
                  >
                    <span className="capability-initial" aria-hidden="true">
                      {brand ? <img src={brand.icon} alt="" width={16} height={16} /> : model.display_name.slice(0, 1).toLocaleUpperCase()}
                    </span>
                    <span className="composer-menu-model">
                      <span>{model.display_name}</span>
                      {detail && <span className="composer-menu-model-detail">{detail}</span>}
                    </span>
                    {selected && <HugeiconsIcon icon={Tick02Icon} size={12} strokeWidth={1.8} className="composer-menu-check" />}
                  </DropdownMenuItem>
                  <DropdownMenuSub key={model.id}>
                    <DropdownMenuSubTrigger
                      disabled={!model.ready}
                      openOnHover
                      label={model.display_name + ' · ' + t('session.thinkingDepth')}
                      aria-label={model.display_name + ' · ' + t('session.thinkingDepth')}
                      className="composer-menu-thinking-trigger"
                    >
                      <span className="composer-menu-depth">{depth(preferred)}</span>
                    </DropdownMenuSubTrigger>
                    <DropdownMenuSubContent sideOffset={5} alignOffset={-5} className="composer-menu composer-thinking-menu">
                      <DropdownMenuGroup>
                        <DropdownMenuLabel>{t('session.thinkingDepth')}</DropdownMenuLabel>
                        <DropdownMenuRadioGroup value={selected ? value : ''} onValueChange={(choice) => select(model, choice as ThinkingChoice)}>
                          {thinkingChoices(model, gatewayBaseUrl).map((choice, choiceIndex) => (
                            <Fragment key={choice}>
                              {choiceIndex === 1 && <DropdownMenuSeparator className="mx-1 my-1" />}
                              <DropdownMenuRadioItem value={choice} closeOnClick>
                                {depth(choice)}
                              </DropdownMenuRadioItem>
                            </Fragment>
                          ))}
                        </DropdownMenuRadioGroup>
                      </DropdownMenuGroup>
                    </DropdownMenuSubContent>
                  </DropdownMenuSub>
                </div>
              )
            })}
            {!visible.length && <p className="capability-empty">{t(query ? 'capabilities.noMatches' : 'session.noModelsInGroup')}</p>}
          </div>
          <div className="capability-panel-footer">
            <DropdownMenuItem onClick={() => { setOpen(false); show('models') }}>{t('session.manageModels')}</DropdownMenuItem>
          </div>
        </div>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
