/**
 * [INPUT]: 依赖共享错误翻译、项目记录、按设备分派的目录选择与 relocate 动作。
 * [OUTPUT]: 提供 RelocateProjectDialog，保存已有项目的新目录。
 * [POS]: projects 的目录修复表单；更新目录时保留项目身份和会话关联。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { Folder01Icon } from '@hugeicons/core-free-icons'
import type { Project } from '@monkeyai/protocol'
import { Button } from '@monkeyai/ui/components/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@monkeyai/ui/components/dialog'
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from '@monkeyai/ui/components/input-group'
import { Label } from '@monkeyai/ui/components/label'
import { errorMessage, friendlyError } from '@/shared/errors'
import { useFolderPicker } from './useFolderPicker'
import { useProjects } from './store'

/** 把项目接到另一个文件夹上。项目的身份是 id，换文件夹既不改名也不动它下面的任务。 */
export function RelocateProjectDialog({ project, onClose }: { project: Project; onClose(): void }) {
  const { t } = useTranslation()
  const relocate = useProjects((state) => state.relocate)
  const folderPicker = useFolderPicker()
  const [cwd, setCwd] = useState(project.cwd)
  const [chosenPath, setChosenPath] = useState<string | null>(project.cwd)
  const directory = chosenPath === cwd ? cwd : cwd.trim()
  const [busy, setBusy] = useState(false)
  const [picking, setPicking] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const disabled = busy || picking
  const pick = async () => {
    if (disabled) return
    setPicking(true)
    setError(null)
    try {
      const path = await folderPicker.pick(cwd)
      if (path) { setCwd(path); setChosenPath(path) }
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setPicking(false)
    }
  }
  const submit = async () => {
    if (disabled || !directory || directory === project.cwd) return
    setBusy(true)
    setError(null)
    try {
      await relocate(project.id, directory)
      onClose()
    } catch (err) {
      // 原因码在 ACP 错误的结构化字段里；读 err.message 只会拿到 Invalid params 这类信封
      const message = errorMessage(err)
      const code = message.match(/project_(folder_invalid|folder_exists)/)?.[0]
      setError(code ?? message)
      setBusy(false)
    }
  }
  return (
    <><Dialog
      open
      onOpenChange={(open) => {
        if (!open && !disabled) onClose()
      }}
    >
      <DialogContent className="sm:max-w-md" closeLabel={t('common.cancel')}>
        <DialogHeader>
          <DialogTitle>{t('projects.relocateTitle', { name: project.name })}</DialogTitle>
          <DialogDescription>{t('projects.relocateHint')}</DialogDescription>
        </DialogHeader>
        <form
          className="flex min-w-0 flex-col gap-5"
          onSubmit={(event) => {
            event.preventDefault()
            void submit()
          }}
        >
          <div className="flex min-w-0 flex-col gap-2">
            <Label htmlFor="relocate-folder">{t('composer.projectFolder')}</Label>
            <InputGroup>
              <InputGroupInput
                id="relocate-folder"
                dir="ltr"
                autoFocus
                value={cwd}
                onChange={(event) => {
                  setCwd(event.target.value)
                  setChosenPath(null)
                  setError(null)
                }}
                placeholder={t('projects.folderPlaceholder')}
                autoComplete="off"
                spellCheck={false}
                disabled={disabled}
                title={cwd}
              />
              <InputGroupAddon align="inline-end" className="shrink-0">
                <InputGroupButton
                  disabled={disabled || !folderPicker.available}
                  onClick={() => void pick()}
                  aria-label={t('composer.chooseProjectFolder')}
                  title={t(folderPicker.available ? 'composer.chooseProjectFolder' : 'errors.codes.directories_unavailable')}
                >
                  <HugeiconsIcon icon={Folder01Icon} size={16} />
                  {t('projects.browse')}
                </InputGroupButton>
              </InputGroupAddon>
            </InputGroup>
            {project.missing && <p className="text-xs break-all text-muted-foreground">{t('projects.missingHint', { cwd: project.cwd })}</p>}
          </div>
          {error && (
            <p role="alert" className="text-xs break-all text-destructive">
              {friendlyError(error, t)}
            </p>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" disabled={disabled} onClick={onClose}>
              {t('common.cancel')}
            </Button>
            <Button type="submit" disabled={disabled || !directory || directory === project.cwd}>
              {t(busy ? 'projects.relocating' : 'projects.relocateSave')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>{folderPicker.dialog}</>
  )
}
