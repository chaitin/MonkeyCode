import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { ArrowDown01Icon, BubbleChatIcon, Folder01Icon } from '@hugeicons/core-free-icons'
import { Button } from '@monkeyai/ui/components/button'
import type { Project } from '@monkeyai/protocol'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@monkeyai/ui/components/dropdown-menu'

export function ProjectFolderSelect({
  projects,
  workspace,
  loading,
  error,
  disabled,
  onSelect,
  onPickFolder,
}: {
  projects: Project[]
  workspace: string
  loading: boolean
  error: string | null
  disabled: boolean
  onSelect(project: Project | null): void
  onPickFolder?: () => void
}) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  useEffect(() => {
    if (disabled) setOpen(false)
  }, [disabled])
  const current = projects.find((project) => project.cwd === workspace)
  const folderName =
    workspace
      .replace(/[\\/]+$/, '')
      .split(/[\\/]/)
      .pop() || workspace

  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger
        disabled={disabled}
        render={
          <Button
            type="button"
            variant="secondary"
            size="xs"
            className="composer-workspace"
            disabled={disabled}
            title={workspace || t('composer.noProjectHint')}
            aria-label={t('composer.projectFolder') + ': ' + (current?.name || folderName || t('composer.noProject'))}
          />
        }
      >
        <HugeiconsIcon icon={workspace ? Folder01Icon : BubbleChatIcon} size={14} strokeWidth={1.6} />
        <span>{current?.name || folderName || t('composer.noProject')}</span>
        <HugeiconsIcon icon={ArrowDown01Icon} size={11} strokeWidth={1.8} />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" side="bottom" sideOffset={7} className="composer-menu composer-project-menu">
        <DropdownMenuRadioGroup
          value={current?.id ?? (workspace ? '' : '__no_project__')}
          onValueChange={(id) => {
            if (id === '__no_project__') {
              setOpen(false)
              onSelect(null)
              return
            }
            const project = projects.find((item) => item.id === id)
            if (project) {
              setOpen(false)
              onSelect(project)
            }
          }}
        >
          <DropdownMenuRadioItem value="__no_project__" closeOnClick>
            {t('composer.noProject')}
          </DropdownMenuRadioItem>
          <DropdownMenuSeparator />
          <DropdownMenuGroup>
            <DropdownMenuLabel>{t('composer.savedProjects')}</DropdownMenuLabel>
            {projects.map((project) => (
              <DropdownMenuRadioItem key={project.id} value={project.id} closeOnClick label={project.name} title={project.missing ? t('projects.missingHint', { cwd: project.cwd }) : project.cwd}>
                <span className="composer-project-option">
                  <span>{project.name}</span>
                  {project.missing && <span className="text-xs text-muted-foreground">{t('projects.missing')}</span>}
                </span>
              </DropdownMenuRadioItem>
            ))}
            {projects.length === 0 && <DropdownMenuItem disabled>{t(loading ? 'session.loading' : 'composer.noSavedProjects')}</DropdownMenuItem>}
          </DropdownMenuGroup>
        </DropdownMenuRadioGroup>
        {error && (
          <p className="composer-project-menu-error" role="alert">
            {error}
          </p>
        )}
        <DropdownMenuSeparator />
        <DropdownMenuItem
          disabled={!onPickFolder}
          onClick={() => {
            setOpen(false)
            onPickFolder?.()
          }}
        >
          <HugeiconsIcon icon={Folder01Icon} size={15} strokeWidth={1.6} />
          {t('composer.pickOtherFolder')}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
