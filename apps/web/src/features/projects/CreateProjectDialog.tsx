/**
 * [INPUT]: 依赖按设备分派的目录选择、项目 store 与共享弹窗表单。
 * [OUTPUT]: 提供 CreateProjectDialog，创建项目后将结果交回调用方。
 * [POS]: projects 的创建表单；目录变化时为未自定义的名称填入文件夹名。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { Folder01Icon } from '@hugeicons/core-free-icons'
import type { Project } from '@monkeyai/protocol'
import { Button } from '@monkeyai/ui/components/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@monkeyai/ui/components/dialog'
import { Input } from '@monkeyai/ui/components/input'
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from '@monkeyai/ui/components/input-group'
import { Label } from '@monkeyai/ui/components/label'
import { errorMessage } from '@/shared/errors'
import { useFolderPicker } from './useFolderPicker'
import { useProjects } from './store'

const folderName = (path: string) => path.trim().replace(/[\\/]+$/, '').split(/[\\/]/).pop()?.slice(0, 80) ?? ''

export function CreateProjectDialog({ onClose, onCreated }: { onClose(): void; onCreated(project: Project): void }) {
  const { t } = useTranslation()
  const create = useProjects((state) => state.create)
  const folderPicker = useFolderPicker()
  const [name, setName] = useState('')
  const [cwd, setCwd] = useState('')
  const [chosenPath, setChosenPath] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [picking, setPicking] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const disabled = busy || picking
  const setFolder = (path: string, chosen = false) => {
    setName(value => !value || value === folderName(cwd) ? folderName(path) : value)
    setCwd(path)
    setChosenPath(chosen ? path : null)
    setError(null)
  }
  const pick = async () => {
    if (disabled) return
    setPicking(true)
    setError(null)
    try {
      const path = await folderPicker.pick(cwd)
      if (!path) return
      setFolder(path, true)
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setPicking(false)
    }
  }
  const submit = async () => {
    if (disabled || !name.trim() || !cwd.trim()) return
    setBusy(true)
    setError(null)
    try {
      const project = await create({ name: name.trim(), cwd: chosenPath === cwd ? cwd : cwd.trim() })
      onCreated(project)
      onClose()
    } catch (err) {
      // 原因码在 ACP 错误的结构化字段里；读 err.message 只会拿到 Invalid params / Internal error 这类信封
      const message = errorMessage(err)
      const code = message.match(/project_(name_invalid|folder_invalid|folder_exists)/)?.[0]
      setError(code ? t('projects.errors.' + code) : message)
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
          <DialogTitle>{t('projects.create')}</DialogTitle>
          <DialogDescription>{t('projects.createHint')}</DialogDescription>
        </DialogHeader>
        <form
          className="flex min-w-0 flex-col gap-5"
          onSubmit={(event) => {
            event.preventDefault()
            void submit()
          }}
        >
          <div className="flex min-w-0 flex-col gap-2">
            <Label htmlFor="project-folder">{t('composer.projectFolder')}</Label>
            <InputGroup>
              <InputGroupInput
                id="project-folder"
                autoFocus
                value={cwd}
                onChange={(event) => setFolder(event.target.value)}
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
          </div>
          <div className="flex min-w-0 flex-col gap-2">
            <Label htmlFor="project-name">{t('projects.name')}</Label>
            <Input
              id="project-name"
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder={t('projects.namePlaceholder')}
              maxLength={80}
              disabled={disabled}
            />
          </div>
          {error && (
            <p role="alert" className="text-xs break-all text-destructive">
              {error}
            </p>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" disabled={disabled} onClick={onClose}>
              {t('common.cancel')}
            </Button>
            <Button type="submit" disabled={disabled || !name.trim() || !cwd.trim()}>
              {t(busy ? 'projects.creating' : 'projects.create')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>{folderPicker.dialog}</>
  )
}
