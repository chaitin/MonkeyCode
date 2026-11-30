/**
 * [INPUT]: 对话模型草稿、共享思考档位规则和 shadcn 表单控件。
 * [OUTPUT]: ModelAdvancedSettings 组合折叠区、复选框、开关和下拉框，把字段改动交回型号草稿。
 * [POS]: 手填、编辑与批量选取共用。收起后保留已填写的值及容量校验。切换思考开关保留档位草稿。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { ArrowDown01Icon, ArrowUp01Icon } from '@hugeicons/core-free-icons'
import { THINKING_EFFORTS, defaultReasoningConfig, toggleReasoningEffort, type ReasoningConfig } from '@monkeyai/protocol/models'
import { Button } from '@monkeyai/ui/components/button'
import { Checkbox } from '@monkeyai/ui/components/checkbox'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@monkeyai/ui/components/collapsible'
import { Field, FieldLabel, FieldLegend, FieldSet } from '@monkeyai/ui/components/field'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@monkeyai/ui/components/select'
import { Switch } from '@monkeyai/ui/components/switch'
import { ModelFormField } from './ModelFormField'

export interface ModelAdvancedDraft {
  context: string
  output: string
  vision: boolean
  supportsReasoning: boolean
  reasoning?: ReasoningConfig
}

export function ModelAdvancedSettings({ modelId, draft, onChange }: {
  modelId?: string
  draft: ModelAdvancedDraft
  onChange: (patch: Partial<ModelAdvancedDraft>) => void
}) {
  const { t } = useTranslation()
  const fieldId = (field: string) => modelId === undefined ? 'model-' + field : 'model-row-' + field + '-' + modelId
  const [open, setOpen] = useState(false)
  const context = Number(draft.context)
  const config = draft.reasoning
  const defaults: ReasoningConfig['default_effort'][] = ['none', ...(config?.supported_efforts ?? [])]
  const label = (effort: ReasoningConfig['default_effort']) => t('session.thinkingShort.' + (effort === 'none' ? 'off' : effort))
  return (
    <Collapsible open={open} onOpenChange={setOpen}>
      <CollapsibleTrigger render={<Button type="button" variant="outline" />}>
        {t('settings.models.advancedSettings')}
        <HugeiconsIcon icon={open ? ArrowUp01Icon : ArrowDown01Icon} aria-hidden="true" />
      </CollapsibleTrigger>
      <CollapsibleContent keepMounted onInvalidCapture={() => setOpen(true)}>
        <div className="space-y-4 pt-4">
          <div className="grid grid-cols-2 gap-4">
            <ModelFormField field="context" id={fieldId('context')} value={draft.context} onChange={context => onChange({ context })} />
            <ModelFormField field="output" id={fieldId('output')} value={draft.output} max={Number.isSafeInteger(context) && context > 0 ? context - 1 : undefined} onChange={output => onChange({ output })} />
          </div>
          <Field orientation="horizontal">
            <FieldLabel htmlFor={fieldId('vision')}>{t('settings.models.supportsImages')}</FieldLabel>
            <Switch id={fieldId('vision')} checked={draft.vision} onCheckedChange={vision => onChange({ vision })} />
          </Field>
          <Field orientation="horizontal">
            <FieldLabel htmlFor={fieldId('reasoning')}>{t('settings.models.supportsReasoning')}</FieldLabel>
            <Switch id={fieldId('reasoning')} checked={draft.supportsReasoning} onCheckedChange={enabled => onChange({ supportsReasoning: enabled })} />
          </Field>
          {draft.supportsReasoning && (config ? <>
            <FieldSet className="gap-3">
              <FieldLegend variant="label">{t('settings.models.supportedEfforts')}</FieldLegend>
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                {THINKING_EFFORTS.map(effort => (
                  <Field key={effort} orientation="horizontal">
                    <Checkbox id={fieldId('effort-' + effort)} value={effort}
                      checked={config.supported_efforts.includes(effort)}
                      onCheckedChange={checked => onChange({ reasoning: toggleReasoningEffort(config, effort, checked) })} />
                    <FieldLabel htmlFor={fieldId('effort-' + effort)}>{label(effort)}</FieldLabel>
                  </Field>
                ))}
              </div>
            </FieldSet>
            <Field>
              <FieldLabel htmlFor={fieldId('default-effort')}>{t('settings.models.defaultEffort')}</FieldLabel>
              {/* 选项变更时重新挂载，避免 Select 恢复已撤下的默认档。 */}
              <Select key={defaults.join(',')} value={config.default_effort} items={Object.fromEntries(defaults.map(effort => [effort, label(effort)]))}
                onValueChange={effort => { if (effort) onChange({ reasoning: { ...config, default_effort: effort } }) }}>
                <SelectTrigger id={fieldId('default-effort')}><SelectValue /></SelectTrigger>
                <SelectContent>{defaults.map(effort => <SelectItem key={effort} value={effort}>{label(effort)}</SelectItem>)}</SelectContent>
              </Select>
            </Field>
          </> : <Button type="button" variant="outline" size="sm" onClick={() => onChange({ reasoning: defaultReasoningConfig() })}>{t('settings.models.configureReasoning')}</Button>)}
        </div>
      </CollapsibleContent>
    </Collapsible>
  )
}
