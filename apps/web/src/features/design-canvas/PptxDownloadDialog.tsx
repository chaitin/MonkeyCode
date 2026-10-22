import type { SlideDeckValidation } from '@monkeyai/host-bridge'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@monkeyai/ui/components/alert-dialog'

export function PptxDownloadDialog({ validation, proofread, onConfirm }: {
  validation: SlideDeckValidation
  proofread: boolean
  onConfirm(accepted: boolean): void
}) {
  const groups = new Map<string, number[]>()
  for (const issue of validation.issues) {
    const pages = groups.get(issue.message) ?? []
    if (issue.slide > 0 && !pages.includes(issue.slide)) pages.push(issue.slide)
    groups.set(issue.message, pages)
  }
  // Portal 的事件仍沿 React 组件树冒泡，不能让底层画布捕获按钮指针或接收快捷键。
  return <AlertDialog open onOpenChange={open => { if (!open) onConfirm(false) }}>
    <AlertDialogContent onPointerDown={event => event.stopPropagation()} onDoubleClick={event => event.stopPropagation()} onWheel={event => event.stopPropagation()} onKeyDown={event => event.stopPropagation()}>
      <AlertDialogHeader>
        <AlertDialogTitle>{proofread ? '校对后仍有排版差异' : '下载前确认排版差异'}</AlertDialogTitle>
        <AlertDialogDescription>{proofread
          ? '当前文件已执行排版校对，但以下疑似差异仍未消除。继续下载将保存校对后的版本，不是校对前的旧文件。'
          : '当前可编辑 PPTX 与画布原稿存在疑似差异。你可以先预览或校对排版，也可以确认后下载当前版本。'}</AlertDialogDescription>
      </AlertDialogHeader>
      <div className="max-h-64 overflow-y-auto rounded-lg border border-border bg-muted/40 p-4 text-sm">
        <p className="mb-3 text-muted-foreground">已检查 {validation.checkedSlides}/{validation.totalSlides} 页</p>
        <ul className="space-y-3">
          {[...groups].map(([message, pages]) => <li key={message}>
            {pages.length > 0 && <p className="mb-1 font-medium">第 {pages.sort((a, b) => a - b).join('、')} 页</p>}
            <p className="text-muted-foreground">{message}</p>
          </li>)}
        </ul>
      </div>
      <AlertDialogFooter>
        <AlertDialogCancel onClick={() => onConfirm(false)}>返回检查</AlertDialogCancel>
        <AlertDialogAction onClick={() => onConfirm(true)}>接受差异并下载</AlertDialogAction>
      </AlertDialogFooter>
    </AlertDialogContent>
  </AlertDialog>
}
