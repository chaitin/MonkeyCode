import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { Folder01Icon } from '@hugeicons/core-free-icons'
import type { Project } from '@monkeyai/protocol'
import { Button } from '@monkeyai/ui/components/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@monkeyai/ui/components/dialog'
import { Input } from '@monkeyai/ui/components/input'
import { Label } from '@monkeyai/ui/components/label'
import { host } from '@/services/host'
import { useProjects } from './store'

export function CreateProjectDialog({ onClose, onCreated }: { onClose(): void; onCreated(project: Project): void }) {
  const { t } = useTranslation()
  const create = useProjects((state) => state.create)
  const [name, setName] = useState('')
  const [cwd, setCwd] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const pick = async () => {
    setError(null)
    try {
      const path = await host.pickFolder()
      if (!path) return
      setCwd(path)
      setName(
        (value) =>
          value ||
          path
            .replace(/[\\/]+$/, '')
            .split(/[\\/]/)
            .pop() ||
          '',
      )
    } catch (err) {
      setError((err as Error).message)
    }
  }
  const submit = async () => {
    if (busy || !name.trim() || !cwd) return
    setBusy(true)
    setError(null)
    try {
      const project = await create({ name: name.trim(), cwd })
      onCreated(project)
      onClose()
    } catch (err) {
      const message = (err as Error).message
      const code = message.match(/project_(name_invalid|folder_invalid|folder_exists)/)?.[0]
      setError(code ? t('projects.errors.' + code) : message)
      setBusy(false)
    }
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose()
      }}
    >
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t('projects.create')}</DialogTitle>
          <DialogDescription>{t('projects.createHint')}</DialogDescription>
        </DialogHeader>
        <form
          className="flex flex-col gap-5"
          onSubmit={(event) => {
            event.preventDefault()
            void submit()
          }}
        >
          <div className="flex flex-col gap-2">
            <Label>{t('composer.projectFolder')}</Label>
            <Button
              type="button"
              variant="outline"
              className="h-auto min-h-10 w-full justify-start py-2 text-left font-sans text-xs"
              disabled={busy || host.kind !== 'electron'}
              onClick={() => void pick()}
              title={cwd}
            >
              <HugeiconsIcon icon={Folder01Icon} size={16} className="shrink-0" />
              <span className="truncate">{cwd || t('composer.chooseProjectFolder')}</span>
            </Button>
          </div>
          <div className="flex flex-col gap-2">
            <Label htmlFor="project-name">{t('projects.name')}</Label>
            <Input
              id="project-name"
              autoFocus
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder={t('projects.namePlaceholder')}
              maxLength={80}
              disabled={busy}
            />
          </div>
          {error && (
            <p role="alert" className="text-xs text-destructive">
              {error}
            </p>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" disabled={busy} onClick={onClose}>
              {t('common.cancel')}
            </Button>
            <Button type="submit" disabled={busy || !name.trim() || !cwd}>
              {t(busy ? 'projects.creating' : 'projects.create')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
