import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { HugeiconsIcon } from '@hugeicons/react'
import { BookOpen01Icon, Delete02Icon, FolderOpenIcon, PlusSignIcon } from '@hugeicons/core-free-icons'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@monkeyai/ui/components/alert-dialog'
import { Button } from '@monkeyai/ui/components/button'
import { Item, ItemActions, ItemContent, ItemDescription, ItemGroup, ItemMedia, ItemTitle } from '@monkeyai/ui/components/item'
import { hostErrorMessage } from '@/features/auth/store'
import { useSettings, type SkillInfo } from '@/features/settings/store'
import { host } from '@/services/host'
import { useAuth } from '@/features/auth/store'
import { groupResources, RESOURCE_CATEGORIES } from '@/features/settings/resources'
import { ResourceGroup } from '../ResourceGroup'
import { SkillItems } from '../ResourceItems'
import { SectionHint, SectionLoading, runSave, useSettingsData } from '../shared'

export function SkillsSection() {
  const { t } = useTranslation()
  const userId = useAuth((s) => s.account?.user.id)
  const { config, loading, error } = useSettingsData()
  const importSkill = useSettings((s) => s.importSkill)
  const removeSkill = useSettings((s) => s.removeSkill)
  const [deleting, setDeleting] = useState<SkillInfo | null>(null)

  if (loading) return <SectionLoading />
  if (!config) return <SectionHint>{error ?? t('settings.common.loadError')}</SectionHint>
  const groups = groupResources(config.server.skills, userId)

  return (
    <div className="flex max-w-3xl flex-col gap-8">
      {RESOURCE_CATEGORIES.map((category) => (
        <ResourceGroup
          key={category}
          category={category}
          empty={groups[category].length === 0 && (category !== 'mine' || config.skills.length === 0)}
          description={category === 'mine' && t('settings.skills.importHint')}
          actions={category === 'mine' && (
            <Button
              size="sm"
              onClick={() => {
                void host.pickFolder().then((dir) => {
                  if (!dir) return
                  importSkill(dir)
                    .then(() => toast.success(t('settings.skills.imported')))
                    .catch((err: Error) => toast.error(t('settings.skills.importFailed', { message: hostErrorMessage(err) })))
                })
              }}
            >
              <HugeiconsIcon icon={PlusSignIcon} size={14} />
              {t('settings.skills.import')}
            </Button>
          )}
        >
          <SkillItems items={groups[category]} />
          {category === 'mine' && config.skills.length > 0 && (
            <ItemGroup className="gap-2">
              {config.skills.map((skill) => (
                <Item key={skill.path} variant="outline">
                  <ItemMedia variant="icon"><HugeiconsIcon icon={BookOpen01Icon} size={16} /></ItemMedia>
                  <ItemContent>
                    <ItemTitle>{skill.name}</ItemTitle>
                    <ItemDescription>{skill.description || skill.path}</ItemDescription>
                  </ItemContent>
                  <ItemActions>
                    <Button variant="ghost" size="icon-sm" aria-label={t('settings.common.open')} onClick={() => void host.revealInFolder(skill.path)}>
                      <HugeiconsIcon icon={FolderOpenIcon} size={16} />
                    </Button>
                    <Button variant="ghost" size="icon-sm" aria-label={t('settings.skills.delete')} title={t('settings.skills.delete')} onClick={() => setDeleting(skill)}>
                      <HugeiconsIcon icon={Delete02Icon} size={16} />
                    </Button>
                  </ItemActions>
                </Item>
              ))}
            </ItemGroup>
          )}
        </ResourceGroup>
      ))}
      <AlertDialog open={deleting !== null} onOpenChange={(open) => !open && setDeleting(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('settings.skills.deleteTitle', { name: deleting?.name ?? '' })}</AlertDialogTitle>
            <AlertDialogDescription>{t('settings.skills.deleteDesc')}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('settings.common.cancel')}</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={() => {
                const skill = deleting
                setDeleting(null)
                if (skill) void runSave(() => removeSkill(skill.name), t('settings.skills.deleted'))
              }}
            >
              {t('settings.skills.delete')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}
