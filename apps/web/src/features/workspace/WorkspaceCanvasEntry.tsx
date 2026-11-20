/**
 * [INPUT]: 依赖页面注入的启用操作与当前任务能否安全切换。
 * [OUTPUT]: 普通任务的真实画布启用入口；明确告知专家切换，失败保留入口，远程不可用时置灰并说明原因，不自动改变任务。
 * [POS]: 画布尚未创建时的边界界面，不用假画布替代设计能力。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '@monkeyai/ui/components/button'
import { useDesignUnavailableKey } from '@/services/design/availability'
import { WorkbenchIcon } from './WorkbenchPanels'

export function WorkspaceCanvasEntry({ onEnable, disabled = false, unavailable = false }: { onEnable(): Promise<void>; disabled?: boolean; unavailable?: boolean }) {
  const { t } = useTranslation()
  const unavailableKey = useDesignUnavailableKey()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  return <div className="workbench-canvas-entry">
    <WorkbenchIcon tool="canvas" />
    <p>{t('workbench.canvasDescription')}</p>
    <Button disabled={disabled || busy || unavailable} onClick={() => {
      setBusy(true); setError('')
      void onEnable().catch(error => setError(error instanceof Error ? error.message : String(error))).finally(() => setBusy(false))
    }}>{t(busy ? 'workbench.enablingCanvas' : 'workbench.enableCanvas')}</Button>
    {(disabled || unavailable) && <p role="status">{t(unavailable ? unavailableKey : 'workbench.canvasWait')}</p>}
    {error && <p role="alert" className="select-text">{error}</p>}
  </div>
}
