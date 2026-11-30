/**
 * [INPUT]: 画布传入选中数量、可移动到的分组、锁定状态和提交回调。
 * [OUTPUT]: 提供删除分组及其内容的确认框，以及保留相对位置的移入分组表单。
 * [POS]: 分组弹窗按当前语言描述操作后果，写入与撤销由画布持有。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { FormEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { SelectField } from '@/shared/ui/SelectField'
import type { CanvasNode } from '@monkeyai/protocol'

export function GroupDeleteDialog({ count, onCancel, onDelete }: {
  count: number; onCancel(): void; onDelete(): void
}) {
  const { t } = useTranslation()
  return <div className="design-canvas-rename-backdrop" onPointerDown={onCancel}>
    <div className="design-canvas-rename-dialog" role="dialog" aria-modal="true" aria-labelledby="design-group-delete-title" onPointerDown={event => event.stopPropagation()}>
      <h2 id="design-group-delete-title">{t('canvasGroup.deleteTitle')}</h2>
      <p>{t('canvasGroup.deleteHint', { count })}</p>
      <div>
        <button type="button" autoFocus onClick={onCancel}>{t('common.cancel')}</button>
        <button type="button" className="is-primary" onClick={onDelete}>{t('canvasGroup.deleteAction')}</button>
      </div>
    </div>
  </div>
}

export function GroupMoveDialog({ groups, isLocked, count, target, busy, onTarget, onCancel, onSubmit }: {
  groups: CanvasNode[]; isLocked(node: CanvasNode): boolean; count: number; target?: string; busy: boolean
  onTarget(id: string): void; onCancel(): void; onSubmit(event: FormEvent<HTMLFormElement>): void
}) {
  const { t } = useTranslation()
  const options = groups.map(group => {
    const name = group.title || t('canvasResults.unnamedGroup')
    const disabled = isLocked(group)
    return { value: group.id, label: disabled ? t('canvasGroup.busyTarget', { name }) : name, disabled }
  })
  const close = () => { if (!busy) onCancel() }
  return <div className="design-canvas-rename-backdrop" onPointerDown={close}>
    <form className="design-canvas-rename-dialog design-canvas-group-move-dialog" role="dialog" aria-modal="true" aria-labelledby="design-group-move-title"
      onPointerDown={event => event.stopPropagation()} onSubmit={onSubmit}>
      <h2 id="design-group-move-title">{t('canvasGroup.moveTitle')}</h2>
      <p>{t('canvasGroup.moveHint', { count })}</p>
      <SelectField label={t('canvasGroup.target')} value={target ?? ''} autoFocus disabled={busy}
        options={[{ value: '', label: t('canvasGroup.chooseTarget'), disabled: true }, ...options]} onChange={onTarget} />
      <div>
        <button type="button" disabled={busy} onClick={close}>{t('common.cancel')}</button>
        <button type="submit" className="is-primary" disabled={busy || !options.some(option => option.value === target && !option.disabled)}>
          {t(busy ? 'canvasGroup.moving' : 'canvasGroup.moveTitle')}
        </button>
      </div>
    </form>
  </div>
}
