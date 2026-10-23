/**
 * [INPUT]: 依赖翻译文案与三种创建方式的处理回调。
 * [OUTPUT]: 弹出式创建向导，返回 ai、import、manual 三种选择。
 * [POS]: 专家分区“新建专家”按钮的目标；只负责选路，具体流程由调用方接手。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { AiMagicIcon, FileZipIcon, PencilEdit02Icon } from '@hugeicons/core-free-icons'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@monkeyai/ui/components/dialog'

export type ExpertCreateKind = 'ai' | 'import' | 'manual'

const OPTIONS = [
  { kind: 'ai' as const, icon: AiMagicIcon, title: 'settings.experts.aiTitle', description: 'settings.experts.aiDescription' },
  { kind: 'import' as const, icon: FileZipIcon, title: 'settings.experts.importTitle', description: 'settings.experts.importDescription' },
  { kind: 'manual' as const, icon: PencilEdit02Icon, title: 'settings.experts.manualTitle', description: 'settings.experts.manualDescription' },
]

export function ExpertCreateWizard({ onPick, onClose }: { onPick(kind: ExpertCreateKind): void; onClose(): void }) {
  const { t } = useTranslation()
  return <Dialog open onOpenChange={(open) => { if (!open) onClose() }}>
    <DialogContent className="gap-0 p-0 sm:max-w-lg">
      <DialogHeader className="px-6 pt-6 pb-4 pr-12">
        <DialogTitle>{t('settings.experts.createWizardTitle')}</DialogTitle>
        <DialogDescription>{t('settings.experts.createWizardHint')}</DialogDescription>
      </DialogHeader>
      <div className="space-y-2 px-6 pb-6">
        {OPTIONS.map(({ kind, icon, title, description }) => <button key={kind} type="button" data-expert-create={kind} onClick={() => onPick(kind)}
          className="flex w-full items-start gap-3 rounded-lg border p-3 text-left transition-colors hover:bg-accent focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none">
          <HugeiconsIcon icon={icon} size={18} aria-hidden="true" className="mt-0.5 shrink-0 text-muted-foreground" />
          <span className="min-w-0 space-y-1">
            <span className="block text-sm font-medium">{t(title)}</span>
            <span className="block text-xs leading-5 text-muted-foreground">{t(description)}</span>
          </span>
        </button>)}
      </div>
    </DialogContent>
  </Dialog>
}
