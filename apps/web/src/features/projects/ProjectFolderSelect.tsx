/**
 * [INPUT]: 依赖调用方的项目列表、当前目录与选择回调，以及 CreateProjectDialog、共享菜单和界面文案。
 * [OUTPUT]: 提供 ProjectFolderSelect，创建并选中项目、选择已有项目或独立目录、清除关联。
 * [POS]: 首页输入框的项目入口；项目与目录选项共用内层滚动区，外层裁切壁纸；已有项目与创建入口同组，独立目录另组；创建沿用选择回调并保留输入草稿。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { ArrowDown01Icon, Folder01Icon, PlusSignIcon } from '@hugeicons/core-free-icons'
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
import { CreateProjectDialog } from './CreateProjectDialog'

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
  const [creating, setCreating] = useState(false)
  useEffect(() => {
    if (disabled) setOpen(false)
  }, [disabled])
  const current = projects.find((project) => project.cwd === workspace)
  const folderName =
    workspace
      .replace(/[\\/]+$/, '')
      .split(/[\\/]/)
      .pop() || workspace
  const label = current?.name || folderName || t('composer.selectProject')

  return <>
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
            title={workspace || undefined}
            aria-label={workspace ? t('composer.selectProject') + ': ' + label : label}
          />
        }
      >
        <HugeiconsIcon icon={Folder01Icon} size={14} strokeWidth={1.6} />
        <span>{label}</span>
        <HugeiconsIcon icon={ArrowDown01Icon} size={11} strokeWidth={1.8} />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" side="bottom" sideOffset={7} className="composer-menu composer-project-menu flex flex-col overflow-hidden">
        <div className="min-h-0 overflow-y-auto overscroll-contain">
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
              <DropdownMenuLabel>{t('projects.title')}</DropdownMenuLabel>
              {projects.map((project) => (
                <DropdownMenuRadioItem key={project.id} value={project.id} closeOnClick label={project.name} title={project.missing ? t('projects.missingHint', { cwd: project.cwd }) : project.cwd}>
                  <span className="composer-project-option">
                    <span>{project.name}</span>
                    {project.missing && <span className="text-xs text-muted-foreground">{t('projects.missing')}</span>}
                  </span>
                </DropdownMenuRadioItem>
              ))}
              {projects.length === 0 && loading && <DropdownMenuItem disabled>{t('session.loading')}</DropdownMenuItem>}
              {error && (
                <p className="composer-project-menu-error" role="alert">
                  {error}
                </p>
              )}
              <DropdownMenuItem
                onClick={() => {
                  setOpen(false)
                  setCreating(true)
                }}
              >
                <HugeiconsIcon icon={PlusSignIcon} size={15} strokeWidth={1.6} />
                {t('projects.create')}
              </DropdownMenuItem>
            </DropdownMenuGroup>
          </DropdownMenuRadioGroup>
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
        </div>
      </DropdownMenuContent>
    </DropdownMenu>
    {creating && <CreateProjectDialog onClose={() => setCreating(false)} onCreated={onSelect} />}
  </>
}
