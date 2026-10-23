/**
 * [INPUT]: 依赖设置分区组件、用户外观偏好与语言切换入口。
 * [OUTPUT]: 导出 SettingsSection，按分区标识渲染设置内容；外观提供主题、主题色、自定义背景、界面大小和语言。
 * [POS]: 设置页的分区路由；外观按主题、主题色、背景、界面大小和语言排列，内容限宽。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useId, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { Button } from '@monkeyai/ui/components/button'
import { Checkbox } from '@monkeyai/ui/components/checkbox'
import { RadioGroup, RadioGroupItem } from '@monkeyai/ui/components/radio-group'
import { Tooltip, TooltipContent, TooltipTrigger } from '@monkeyai/ui/components/tooltip'
import { cn } from '@monkeyai/ui/lib/utils'
import type { SettingsSectionId } from '@/features/settings/sections'
import { useSettings } from '@/features/settings/store'
import { LOCALES, setLocale } from '@/shared/i18n'
import { errorMessage } from '@/shared/errors'
import { ACCENTS, usePrefs, type Accent, type Theme } from '@/shared/prefs/store'
import { host } from '@/services/host'
import { InterfaceSizeControl } from './InterfaceSizeControl'
import { BackgroundControl } from './BackgroundControl'
import { AboutSection } from './sections/AboutSection'
import { AccountSection } from './sections/AccountSection'
import { DeviceDirectorySection } from './sections/DeviceDirectorySection'
import { BillingRefresh, BillingSection } from './sections/BillingSection'
import { DiagnosticsSection } from './sections/DiagnosticsSection'
import { ExpertsSection } from './sections/ExpertsSection'
import { LinuxDesktopEntrySection } from './sections/LinuxDesktopEntrySection'
import { ModelsSection } from './sections/ModelsSection'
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
  const accent = usePrefs((s) => s.accent)
  const locale = usePrefs((s) => s.locale)
  const accentLabel = useId()
  const update = usePrefs((s) => s.update)
  // 主题和语言是本机偏好，工具小结开关落在运行时配置里（运行时自己也要读它来决定发不发）
  const { config } = useSettingsData()
  const saveDisplay = useSettings((s) => s.saveDisplay)
  const [savingDisplay, setSavingDisplay] = useState(false)

  return (
    <div className="flex w-full min-w-0 max-w-2xl flex-col gap-6">
      <section className="flex flex-col gap-3">
        <h3 className="text-sm font-medium">{t('settings.appearance.theme')}</h3>
        <div className="flex flex-wrap gap-2" role="group" aria-label={t('settings.appearance.theme')}>
          {THEMES.map((v) => (
            <Button key={v} size="sm" variant={theme === v ? 'default' : 'outline'} aria-pressed={theme === v} onClick={() => update({ theme: v })}>
              {t(`settings.appearance.${v}`)}
            </Button>
          ))}
        </div>
      </section>
      <section className="flex flex-col gap-3">
        <h3 id={accentLabel} className="text-sm font-medium">{t('settings.appearance.accent')}</h3>
        {/* 每个色块挂自己的 data-accent，在子树里取该颜色的主色，色值不在这里重复定义；
            颜色名只在悬停或键盘聚焦时浮出，读屏软件读的是色块自己的可访问名称 */}
        <RadioGroup aria-labelledby={accentLabel} value={accent} className="flex w-auto flex-wrap gap-2.5"
          onValueChange={(value) => { if (ACCENTS.includes(value as Accent)) update({ accent: value as Accent }) }}>
          {ACCENTS.map((id) => {
            const name = t(`settings.appearance.accents.${id}`)
            return (
              <Tooltip key={id}>
                <TooltipTrigger render={<RadioGroupItem value={id} data-accent={id} aria-label={name}
                  className="size-7 cursor-pointer border-foreground/10 bg-primary after:-inset-1 dark:bg-primary data-checked:border-foreground/10 data-checked:outline-2 data-checked:outline-offset-2 data-checked:outline-solid data-checked:outline-primary" />} />
                <TooltipContent side="bottom">{name}</TooltipContent>
              </Tooltip>
            )
          })}
        </RadioGroup>
      </section>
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
    about: AboutSection,
  }
  const Section = SECTIONS[section]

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
