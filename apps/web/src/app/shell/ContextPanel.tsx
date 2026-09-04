import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { Activity01Icon, Cancel01Icon, File01Icon, Globe02Icon } from '@hugeicons/core-free-icons'
import { Button } from '@monkeyai/ui/components/button'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@monkeyai/ui/components/tabs'
import { usePrefs, type ContextTab } from '@/shared/prefs/store'
import { useContextPanel } from '@/shared/layout/useContextPanel'

// 右栏：浏览器 / 产物 / 进度。M1 只有壳和空态；浏览器 tab 在 M3 接 WebContentsView 宿主。
export function ContextPanel() {
  const { t } = useTranslation()
  const tab = usePrefs((s) => s.contextTab)
  const update = usePrefs((s) => s.update)
  const context = useContextPanel()

  const tabs: { id: ContextTab; icon: typeof Globe02Icon; label: string; empty: string }[] = [
    { id: 'browser', icon: Globe02Icon, label: t('context.browser'), empty: t('context.browserEmpty') },
    { id: 'artifacts', icon: File01Icon, label: t('context.artifacts'), empty: t('context.artifactsEmpty') },
    { id: 'progress', icon: Activity01Icon, label: t('context.progress'), empty: t('context.progressEmpty') },
  ]

  return (
    <aside className="@container flex h-full min-w-0 flex-col overflow-hidden bg-sidebar/40">
      <Tabs value={tab} onValueChange={(v) => update({ contextTab: v as ContextTab })} className="flex h-full flex-col gap-0">
        <div className="flex h-12 shrink-0 items-center gap-1 border-b px-2">
          {/* 面板窄时只显示图标，宽度够（≥ 22rem）才显示文字；文字用 title 兜底 */}
          <TabsList variant="line" className="h-9 min-w-0">
            {tabs.map((item) => (
              <TabsTrigger key={item.id} value={item.id} className="gap-1.5" title={item.label}>
                <HugeiconsIcon icon={item.icon} size={14} />
                <span className="hidden @[22rem]:inline">{item.label}</span>
              </TabsTrigger>
            ))}
          </TabsList>
          <Button
            variant="ghost"
            size="icon-sm"
            className="ml-auto shrink-0"
            aria-label={t('context.close')}
            onClick={context.hide}
          >
            <HugeiconsIcon icon={Cancel01Icon} size={16} />
          </Button>
        </div>
        {tabs.map((item) => (
          <TabsContent key={item.id} value={item.id} className="min-h-0 flex-1">
            <div
              data-context-host={item.id}
              className="flex h-full items-center justify-center p-6 text-center text-sm text-muted-foreground"
            >
              {item.empty}
            </div>
          </TabsContent>
        ))}
      </Tabs>
    </aside>
  )
}
