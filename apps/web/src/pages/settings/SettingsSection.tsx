/**
 * [INPUT]: 依赖 ResourceSettings 为六类账号资源提供当前策略。 依赖设置分区组件（含账号知识库）、用户外观偏好与语言切换入口。
 * [OUTPUT]: 外观仅保留默认关闭的工具摘要生成开关；导出 SettingsSection，按分区标识渲染设置内容；外观提供主题、预设/自定义主题色、背景、界面大小和语言。切换主题时从按下的按钮圆形揭开。 持续目标分区配置新目标默认 Token 预算。
 * [POS]: 设备窗口的外观分区只读写目标运行时的显示偏好。设备和 AI 资源自带页头，外观按主题、主题色、背景、界面大小和语言排列，使用沿用主题轮廓的浅底方圆矩形分组。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { ResourceSettings } from './ResourceSettings'
import type { ShareableResourceType } from '@monkeyai/protocol'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { Button } from '@monkeyai/ui/components/button'
import { Checkbox } from '@monkeyai/ui/components/checkbox'
import type { SettingsSectionId } from '@/features/settings/sections'
import { useSettings } from '@/features/settings/store'
import { LOCALES, selectLocale } from '@/shared/i18n'
import { errorMessage } from '@/shared/errors'
import { usePrefs, type Theme } from '@/shared/prefs/store'
import { useBranding } from '@/entities/branding/useBranding'
import { revealTheme, themeRevealOrigin } from '@/shared/theme/theme-transition'
import { host } from '@/services/host'
import { InterfaceSizeControl } from './InterfaceSizeControl'
import { BackgroundControl } from './BackgroundControl'
import { AccentControl } from './AccentControl'
import { oemBrand } from '@/entities/branding/oem'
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
import { KnowledgeBasesSection } from './sections/KnowledgeBasesSection'
import { StorageSection } from './sections/StorageSection'
import { ToolsSection } from './sections/ToolsSection'
import { UpdatesSection } from './sections/UpdatesSection'
import { useSettingsData } from './shared'
import { BrowserConnectionSettings } from '@/features/browser-control/BrowserControl'

const THEMES: Theme[] = ['system', 'light', 'dark', 'century-blue', 'textured-gray']

function DeviceDisplaySettings() {
  const { t } = useTranslation()
  // 生成偏好保存在执行设备，立即同步当前和后续会话。
  const { config } = useSettingsData()
  const saveDisplay = useSettings((s) => s.saveDisplay)
  const [savingDisplay, setSavingDisplay] = useState(false)
  return (
    <section className="flex flex-col gap-3">
      <h3 className="text-sm font-medium">{t('settings.appearance.toolSummaries')}</h3>
      <label className="flex w-fit cursor-pointer items-center gap-2.5 text-sm text-muted-foreground">
        <Checkbox
          checked={config?.display.tool_use_summaries ?? false}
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
  )
}

function AppearanceSection() {
  const { t, i18n } = useTranslation()
  const theme = usePrefs((s) => s.theme)
  const brand = oemBrand()
  const wideChat = usePrefs(s => s.wideChat)
  const locale = i18n.language
  const update = usePrefs((s) => s.update)

  return (
    <div className="settings-appearance flex w-full min-w-0 flex-col gap-6">
      {!brand.forceColorTheme && <section className="flex flex-col gap-3">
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
      </section>}
      {/* 锁定时整块不渲染：灰显会让用户反复点，隐藏 + 一句说明更省支持成本。 */}
      {!brand.allowUserAccent || !brand.allowUserBackground ? (
        <p className="text-xs text-muted-foreground">
          {t('settings.appearance.managedByOrg', { name: brand.names['zh-CN'], defaultValue: '本版本外观由 {{name}} 统一配置' })}
        </p>
      ) : null}
      {brand.allowUserAccent && <AccentControl />}
      {brand.allowUserBackground && <BackgroundControl />}
      {host.kind === 'electron' && <InterfaceSizeControl />}
      <section className="flex flex-col gap-3">
        <h3 className="text-sm font-medium">{t('settings.appearance.chatWidth')}</h3>
        <div className="flex flex-wrap gap-2" role="group" aria-label={t('settings.appearance.chatWidth')}>
          {([false, true] as const).map(wide => <Button key={String(wide)} size="sm" variant={wideChat === wide ? 'default' : 'outline'} aria-pressed={wideChat === wide} onClick={() => update({ wideChat: wide })}>
            {t(wide ? 'settings.appearance.chatWidthWide' : 'settings.appearance.chatWidthNormal')}
          </Button>)}
        </div>
      </section>
      <section className="flex flex-col gap-3">
        <h3 className="text-sm font-medium">{t('settings.appearance.language')}</h3>
        <div className="flex flex-wrap gap-2" role="group" aria-label={t('settings.appearance.language')}>
          {LOCALES.map((l) => (
            <Button
              key={l.value}
              size="sm"
              variant={locale === l.value ? 'default' : 'outline'}
              aria-pressed={locale === l.value}
              onClick={() => void selectLocale(l.value)}
            >
              <span lang={l.value} dir="auto">{l.label}</span>
            </Button>
          ))}
        </div>
      </section>
      <DeviceDisplaySettings />
      <LinuxDesktopEntrySection />
    </div>
  )
}

const resourceKinds: Partial<Record<SettingsSectionId, ShareableResourceType>> = {
  models: 'model', rules: 'rule', skills: 'skill', experts: 'expert', tools: 'connector', knowledgeBases: 'kb',
}

export function SettingsSection({ section, remote = false }: { section: SettingsSectionId; remote?: boolean }) {
  const { t } = useTranslation()
  const kind = resourceKinds[section]

  const SECTIONS: Record<SettingsSectionId, () => React.JSX.Element> = {
    account: AccountSection,
    devices: DeviceDirectorySection,
    billing: BillingSection,
    models: ModelsSection,
    goals: GoalsSection,
    skills: SkillsSection,
    knowledgeBases: KnowledgeBasesSection,
    tools: ToolsSection,
    browser: BrowserConnectionSettings,
    rules: RulesSection,
    experts: ExpertsSection,
    appearance: remote ? DeviceDisplaySettings : AppearanceSection,
    shortcuts: ShortcutsSection,
    storage: StorageSection,
    updates: UpdatesSection,
    diagnostics: DiagnosticsSection,
  }
  const Section = SECTIONS[section]
  if (section === 'devices') return <DeviceDirectorySection />
  if (kind) return <ResourceSettings key={section} kind={kind}><Section /></ResourceSettings>

  return (
    <div className="flex w-full min-w-0 flex-col gap-6">
      <div className="space-y-2">
        <div className="flex items-center justify-between gap-3">
          <h2 className="settings-section-title text-lg font-semibold">{t(`settings.sections.${section}`)}</h2>
          {section === 'billing' && <BillingRefresh />}
        </div>
      </div>
      <Section />
    </div>
  )
}
