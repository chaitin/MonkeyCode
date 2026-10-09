/**
 * [INPUT]: 接收项目名称、打开状态和保存动作。
 * [OUTPUT]: 提供项目重命名弹窗，校验空名称并等待保存完成。
 * [POS]: 从 AppSidebar 拆出的表单边界；不读取项目或会话 store。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '@monkeyai/ui/components/button'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@monkeyai/ui/components/dialog'
import { Input } from '@monkeyai/ui/components/input'

export function NameDialog({ title, value, open, onClose, onSave }: { title: string; value: string; open: boolean; onClose: () => void; onSave: (name: string) => Promise<void> }) {
  const { t } = useTranslation()
  const [name, setName] = useState(value)
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    if (open) setName(value)
  }, [open, value])
  const submit = async () => {
    const next = name.trim()
    if (!next) return
    setBusy(true)
    try {
      await onSave(next)
      onClose()
    } finally {
      setBusy(false)
    }
  }
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-sm">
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
          <Input autoFocus value={name} onChange={(e) => setName(e.target.value)} maxLength={80} />
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              {t('common.cancel')}
            </Button>
            <Button type="submit" disabled={busy || !name.trim()}>
              {t('common.save')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
