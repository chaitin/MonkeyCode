import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { Delete02Icon, Folder01Icon, FolderOpenIcon, PlusSignIcon } from '@hugeicons/core-free-icons'
import { Button } from '@monkeyai/ui/components/button'
import { Empty, EmptyDescription, EmptyHeader } from '@monkeyai/ui/components/empty'
import { Item, ItemActions, ItemContent, ItemDescription, ItemGroup, ItemMedia, ItemTitle } from '@monkeyai/ui/components/item'
import { useSessions } from '@/features/sessions/store'
import { useSettings } from '@/features/settings/store'
import { host } from '@/services/host'
import { SectionHint, SectionLoading, runSave, useSettingsData } from '../shared'

export function WorkspaceSection() {
  const { t } = useTranslation()
  const { config, loading, error } = useSettingsData()
  const saveWorkspace = useSettings((s) => s.saveWorkspace)
  const sessions = useSessions((s) => s.sessions)

  if (loading) return <SectionLoading />
  if (!config) return <SectionHint>{error ?? t('settings.common.loadError')}</SectionHint>
  const dirs = config.workspace.additional_directories
  const persist = (list: string[]) => runSave(() => saveWorkspace(list), t('settings.workspace.saved'))
  const recent = [...new Map(sessions.map((s) => [s.cwd, s.updatedAt])).entries()].slice(0, 8)

  return (
    <div className="flex max-w-3xl flex-col gap-8">
      <section className="flex flex-col gap-3">
        <div className="flex items-center">
          <h3 className="text-sm font-medium">{t('settings.workspace.extra')}</h3>
          <Button
            size="sm"
            variant="outline"
            className="ml-auto"
            onClick={() => {
              void host.pickFolder().then((dir) => {
                if (dir && !dirs.includes(dir)) void persist([...dirs, dir])
              })
            }}
          >
            <HugeiconsIcon icon={PlusSignIcon} size={14} />
            {t('settings.workspace.addDir')}
          </Button>
        </div>
        {dirs.length === 0 ? (
          <Empty className="border">
            <EmptyHeader>
              <EmptyDescription>{t('settings.workspace.empty')}</EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : (
          <ItemGroup className="gap-2">
            {dirs.map((d) => (
              <Item key={d} variant="outline" size="sm">
                <ItemMedia variant="icon">
                  <HugeiconsIcon icon={Folder01Icon} size={16} />
                </ItemMedia>
                <ItemContent>
                  <ItemTitle className="font-mono text-xs">{d}</ItemTitle>
                </ItemContent>
                <ItemActions>
                  <Button variant="ghost" size="icon-sm" aria-label={t('settings.common.open')} onClick={() => void host.revealInFolder(d)}>
                    <HugeiconsIcon icon={FolderOpenIcon} size={16} />
                  </Button>
                  <Button variant="ghost" size="icon-sm" aria-label={t('settings.workspace.revoke')} title={t('settings.workspace.revoke')} onClick={() => void persist(dirs.filter((x) => x !== d))}>
                    <HugeiconsIcon icon={Delete02Icon} size={16} />
                  </Button>
                </ItemActions>
              </Item>
            ))}
          </ItemGroup>
        )}
        <p className="text-xs text-muted-foreground">{t('settings.workspace.applyHint')}</p>
      </section>

      <section className="flex flex-col gap-3">
        <h3 className="text-sm font-medium">{t('settings.workspace.recent')}</h3>
        {recent.length === 0 ? (
          <p className="text-xs text-muted-foreground">{t('settings.workspace.recentEmpty')}</p>
        ) : (
          <ItemGroup className="gap-1">
            {recent.map(([cwd, at]) => (
              <Item key={cwd} size="sm">
                <ItemMedia variant="icon">
                  <HugeiconsIcon icon={Folder01Icon} size={16} />
                </ItemMedia>
                <ItemContent>
                  <ItemTitle className="font-mono text-xs">{cwd}</ItemTitle>
                  <ItemDescription className="text-[11px]">{at ? new Date(at).toLocaleString() : ''}</ItemDescription>
                </ItemContent>
                <ItemActions>
                  <Button variant="ghost" size="icon-sm" aria-label={t('settings.common.open')} onClick={() => void host.revealInFolder(cwd)}>
                    <HugeiconsIcon icon={FolderOpenIcon} size={16} />
                  </Button>
                </ItemActions>
              </Item>
            ))}
          </ItemGroup>
        )}
      </section>
    </div>
  )
}
