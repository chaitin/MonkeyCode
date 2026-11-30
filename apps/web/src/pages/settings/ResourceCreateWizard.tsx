/**
 * [INPUT]: 依赖共享 Dialog、图标以及调用方提供的创建选项与回调。
 * [OUTPUT]: 导出 ResourceCreateWizard，以随界面阅读方向排列弹窗说明和创建选项。
 * [POS]: 专家与技能共用的创建入口视图；只返回选择，具体导入与写入由分区执行。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { ComponentProps } from 'react'
import { HugeiconsIcon } from '@hugeicons/react'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@monkeyai/ui/components/dialog'

type CreateOption<Kind extends string> = {
  kind: Kind
  icon: ComponentProps<typeof HugeiconsIcon>['icon']
  title: string
  description: string
}

export function ResourceCreateWizard<Kind extends string>({ title, description, options, onPick, onClose }: {
  title: string
  description: string
  options: readonly CreateOption<Kind>[]
  onPick(kind: Kind): void
  onClose(): void
}) {
  return <Dialog open onOpenChange={open => { if (!open) onClose() }}>
    <DialogContent className="gap-0 p-0 sm:max-w-lg">
      <DialogHeader className="px-6 pt-6 pb-4 pe-12">
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription>{description}</DialogDescription>
      </DialogHeader>
      <div className="space-y-2 px-6 pb-6">
        {options.map(option => <button key={option.kind} type="button" data-resource-create={option.kind} onClick={() => onPick(option.kind)}
          className="flex w-full items-start gap-3 rounded-lg border p-3 text-start transition-colors hover:bg-accent focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none">
          <HugeiconsIcon icon={option.icon} size={18} aria-hidden="true" className="mt-0.5 shrink-0 text-muted-foreground" />
          <span className="min-w-0 space-y-1">
            <span className="block text-sm font-medium">{option.title}</span>
            <span className="block text-xs leading-5 text-muted-foreground">{option.description}</span>
          </span>
        </button>)}
      </div>
    </DialogContent>
  </Dialog>
}
