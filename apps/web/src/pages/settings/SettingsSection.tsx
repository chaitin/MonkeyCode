/**
 * [INPUT]: 依赖设置分区组件、用户外观偏好与语言切换入口。
 * [OUTPUT]: 外观独立控制工具摘要的展示和生成；导出 SettingsSection，按分区标识渲染设置内容；外观提供主题、预设/自定义主题色、背景、界面大小和语言。切换主题时从按下的按钮圆形揭开。 持续目标分区配置新目标默认 Token 预算。
 * [POS]: 设置页的分区路由；设备分区自带标题、工具栏与手机配对入口，外观按主题、主题色、背景、界面大小和语言排列。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { Button } from '@monkeyai/ui/components/button'
import { Checkbox } from '@monkeyai/ui/components/checkbox'
import { cn } from '@monkeyai/ui/lib/utils'
import type { SettingsSectionId } from '@/features/settings/sections'
import { useSettings } from '@/features/settings/store'
import { LOCALES, setLocale } from '@/shared/i18n'
import { errorMessage } from '@/shared/errors'
import { usePrefs, type Theme } from '@/shared/prefs/store'
import { revealTheme, themeRevealOrigin } from '@/shared/theme/theme-transition'
import { host } from '@/services/host'
import { InterfaceSizeControl } from './InterfaceSizeControl'
import { BackgroundControl } from './BackgroundControl'
import { AccentControl } from './AccentControl'
import { AccountSection } from './sections/AccountSection'
import { DeviceDirectorySection } from './sections/DeviceDirectorySection'
import { BillingRefresh, BillingSection } from './sections/BillingSection'
import { DiagnosticsSection } from './sections/DiagnosticsSection'
import { ExpertsSection } from './sections/ExpertsSection'
import { LinuxDesktopEntrySection } from './sections/LinuxDesktopEntrySection'
import { ModelsSection } from './sections/ModelsSection'
import { GoalsSection } from './sections/GoalsSection'
import { RulesSection } from './sections/RulesSection'
import { ShortcutsSection } from './sections/ShortcutsSection'
import { SkillsSection } from './sections/SkillsSection'
import { StorageSection } from './sections/StorageSection'
import { ToolsSection } from './sections/ToolsSection'
import { UpdatesSection } from './sections/UpdatesSection'
import { RefreshResources, useSettingsData } from './shared'
import { BrowserConnectionSettings } from '@/features/browser-control/BrowserControl'

const THEMES: Theme[] = ['system', 'light', 'dark', 'century-blue', 'textured-gray']

function AppearanceSection() {
  const { t } = useTranslation()
  const theme = usePrefs((s) => s.theme)
  const locale = usePrefs((s) => s.locale)
  const update = usePrefs((s) => s.update)
  // 摘要偏好保存在执行设备；展示控制通知，生成控制新建和恢复会话的引擎参数。
  const { config } = useSettingsData()
  const saveDisplay = useSettings((s) => s.saveDisplay)
  const [savingDisplay, setSavingDisplay] = useState(false)

  return (
    <div className="flex w-full min-w-0 flex-col gap-6">
      <section className="flex flex-col gap-3">
        <h3 className="text-sm font-medium">{t('settings.appearance.theme')}</h3>
        <div className="flex flex-wrap gap-2" role="group" aria-label={t('settings.appearance.theme')}>
          {THEMES.map((v) => (
            <Button key={v} size="sm" variant={theme === v ? 'default' : 'outline'} aria-pressed={theme === v} onClick={(event) => {
              if (theme === v) return
              revealTheme(themeRevealOrigin(event.currentTarget, event), () => update({ theme: v }))
            }}>
              {t(`settings.appearance.${v}`)}
            </Button>
          ))}
        </div>
      </section>
      <AccentControl />
      <BackgroundControl />
      {host.kind === 'electron' && <InterfaceSizeControl />}
      <section className="flex flex-col gap-3">
        <h3 className="text-sm font-medium">{t('settings.appearance.language')}</h3>
        <div className="flex flex-wrap gap-2" role="group" aria-label={t('settings.appearance.language')}>
          {LOCALES.map((l) => (
            <Button
              key={l.value}
              size="sm"
              variant={locale === l.value ? 'default' : 'outline'}
              aria-pressed={locale === l.value}
              onClick={() => {
                update({ locale: l.value })
                setLocale(l.value)
              }}
            >
              {l.label}
            </Button>
          ))}
        </div>
      </section>
      <section className="flex flex-col gap-3">
        <h3 className="text-sm font-medium">{t('settings.appearance.toolSummaries')}</h3>
        <label className="flex w-fit cursor-pointer items-center gap-2.5 text-sm text-muted-foreground">
          <Checkbox
            checked={config?.display.tool_summaries ?? true}
            disabled={!config || savingDisplay}
            onCheckedChange={(checked) => {
              setSavingDisplay(true)
              void saveDisplay({ tool_summaries: checked === true })
                .catch((error) => toast.error(errorMessage(error)))
                .finally(() => setSavingDisplay(false))
            }}
          />
          {t('settings.appearance.toolSummariesLabel')}
        </label>
        <p className="text-sm text-muted-foreground">{t('settings.appearance.toolSummariesHint')}</p>
        <label className="flex w-fit cursor-pointer items-center gap-2.5 text-sm text-muted-foreground">
          <Checkbox
            checked={config?.display.tool_use_summaries ?? true}
            disabled={!config || savingDisplay}
            onCheckedChange={(checked) => {
              setSavingDisplay(true)
              void saveDisplay({ tool_use_summaries: checked === true })
                .catch((error) => toast.error(errorMessage(error)))
                .finally(() => setSavingDisplay(false))
            }}
          />
          {t('settings.appearance.generateToolSummariesLabel')}
        </label>
        <p className="text-sm text-muted-foreground">{t('settings.appearance.generateToolSummariesHint')}</p>
      </section>
      <LinuxDesktopEntrySection />
    </div>
  )
}

export function SettingsSection({ section }: { section: SettingsSectionId }) {
  const { t } = useTranslation()
  const isResourceSection = ['models', 'skills', 'tools', 'rules', 'experts'].includes(section)

  const SECTIONS: Record<SettingsSectionId, () => React.JSX.Element> = {
    account: AccountSection,
    devices: DeviceDirectorySection,
    billing: BillingSection,
    models: ModelsSection,
    goals: GoalsSection,
    skills: SkillsSection,
    tools: ToolsSection,
    browser: BrowserConnectionSettings,
    rules: RulesSection,
    experts: ExpertsSection,
    appearance: AppearanceSection,
    shortcuts: ShortcutsSection,
    storage: StorageSection,
    updates: UpdatesSection,
    diagnostics: DiagnosticsSection,
  }
  const Section = SECTIONS[section]
  if (section === 'devices') return <DeviceDirectorySection />

  return (
    <div className={cn('flex w-full min-w-0 flex-col gap-6', isResourceSection && 'gap-4')}>
      <div className="space-y-2">
        <div className="flex items-center justify-between gap-3">
          <h2 className="text-lg font-semibold">{t(`settings.sections.${section}`)}</h2>
          {isResourceSection && <RefreshResources />}
          {section === 'billing' && <BillingRefresh />}
        </div>
        {isResourceSection && <p className="text-sm leading-relaxed text-muted-foreground">{t(`settings.${section}.hint`)}</p>}
      </div>
      <Section />
    </div>
  )
}
