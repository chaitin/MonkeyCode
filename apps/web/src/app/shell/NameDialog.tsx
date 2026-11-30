/**
 * [INPUT]: 依赖项目名码点校验和错误翻译；接收项目名称、打开状态和保存动作。
 * [OUTPUT]: 提供项目重命名弹窗，校验名称并随界面语言显示保存失败的原因。
 * [POS]: 从 AppSidebar 拆出的表单边界；不读取项目或会话 store。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '@monkeyai/ui/components/button'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@monkeyai/ui/components/dialog'
import { Input } from '@monkeyai/ui/components/input'
import { projectNameTooLong } from '@/features/projects/project-name'
import { friendlyError, errorMessage } from '@/shared/errors'

export function NameDialog({ title, value, open, onClose, onSave }: { title: string; value: string; open: boolean; onClose: () => void; onSave: (name: string) => Promise<void> }) {
  const { t } = useTranslation()
  const [name, setName] = useState(value)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const tooLong = projectNameTooLong(name)
  useEffect(() => {
    if (open) {
      setName(value)
      setError(null)
    }
  }, [open, value])
  const submit = async () => {
    const next = name.trim()
    if (!next || tooLong || busy) return
    setError(null)
    setBusy(true)
    try {
      await onSave(next)
      onClose()
    } catch (reason) {
      setError(errorMessage(reason))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Dialog open={open} onOpenChange={(o) => !o && !busy && onClose()}>
      <DialogContent className="sm:max-w-sm" closeLabel={t('common.cancel')}>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
        </DialogHeader>
        <form
          onSubmit={(e) => {
            e.preventDefault()
            void submit()
          }}
          className="flex flex-col gap-4"
        >
          <Input autoFocus dir="auto" aria-label={t('projects.name')} aria-invalid={tooLong || undefined}
            aria-describedby={tooLong || error ? 'project-rename-error' : undefined}
            value={name} disabled={busy} onChange={(e) => { setName(e.target.value); setError(null) }} />
          {(tooLong || error) && <p id="project-rename-error" role="alert" className="text-xs break-all text-destructive">
            {tooLong ? t('projects.errors.project_name_invalid') : friendlyError(error, t)}
          </p>}
          <DialogFooter>
            <Button type="button" variant="outline" disabled={busy} onClick={onClose}>
              {t('common.cancel')}
            </Button>
            <Button type="submit" disabled={busy || tooLong || !name.trim()}>
              {t('common.save')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
