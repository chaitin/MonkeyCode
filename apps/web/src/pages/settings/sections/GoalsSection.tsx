/**
 * [INPUT]: 依赖执行设备配置视图、设置保存回执与共享表单组件。
 * [OUTPUT]: 展示已保存的新目标默认 Token 预算或未设置状态，支持自定义和留空恢复系统默认值，支持本地数字输入的正安全整数校验，保存失败保留输入。
 * [POS]: 持续目标设置分区；不修改已有目标或自行估算预算。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { Button } from '@monkeyai/ui/components/button'
import { Input } from '@monkeyai/ui/components/input'
import { useSettings } from '@/features/settings/store'
import { normalizeDecimalDigits } from '@/shared/i18n/numeric-input'
import { errorMessage } from '@/shared/errors'
import { SectionLoading, useSettingsData } from '../shared'

function GoalBudgetForm({ current }: { current: number | null }) {
  const { t, i18n } = useTranslation()
  const saveGoals = useSettings(state => state.saveGoals)
  const [draft, setDraft] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const text = draft ?? (current === null ? '' : current.toLocaleString(i18n.language, { useGrouping: false }))
  const digits = normalizeDecimalDigits(text).trim()
  const value = digits ? Number(digits) : null
  const invalid = value !== null && (!/^\d+$/.test(digits) || !Number.isSafeInteger(value) || value < 1)
  const changed = value !== current
  return <form className="flex max-w-lg flex-col gap-3" onSubmit={async event => {
    event.preventDefault()
    if (saving || invalid || !changed) return
    setSaving(true)
    try {
      await saveGoals({ default_token_budget: value })
      if (value === null || useSettings.getState().config?.goals?.default_token_budget === value) setDraft(null)
    } catch (error) {
      toast.error(errorMessage(error))
    } finally {
      setSaving(false)
    }
  }}>
    <p role="status" className="text-sm text-muted-foreground">
      {current === null
        ? t('settings.goals.noDefaultBudget')
        : t('settings.goals.currentBudget', { budget: current.toLocaleString(i18n.language) })}
    </p>
    <label className="text-sm font-medium" htmlFor="goal-default-budget">{t('settings.goals.defaultBudget')}</label>
    <Input id="goal-default-budget" inputMode="numeric" autoComplete="off" value={text} disabled={saving}
      placeholder={t('settings.goals.placeholder')} aria-invalid={invalid || undefined}
      aria-describedby={invalid ? 'goal-budget-hint goal-budget-error' : 'goal-budget-hint'}
      onChange={event => setDraft(event.target.value)} />
    <p id="goal-budget-hint" className="text-sm text-muted-foreground">{t('settings.goals.budgetHint')}</p>
    {invalid && <p id="goal-budget-error" role="alert" className="text-sm text-destructive">{t('settings.goals.invalidBudget')}</p>}
    <Button type="submit" className="w-fit" disabled={saving || invalid || !changed}>
      {t(saving ? 'settings.goals.saving' : 'settings.goals.save')}
    </Button>
  </form>
}

export function GoalsSection() {
  const { t } = useTranslation()
  const { config, loading, error } = useSettingsData()
  if (loading) return <SectionLoading />
  if (!config?.goals) return <p role="alert" className="text-sm text-muted-foreground">{error ? errorMessage(error) : t('settings.goals.unavailable')}</p>
  return <div className="flex flex-col gap-3">
    {error && <p role="alert" className="text-sm text-destructive">{errorMessage(error)}</p>}
    <GoalBudgetForm current={config.goals.default_token_budget} />
  </div>
}
