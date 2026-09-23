import type { DesignTaskState } from '@monkeyai/protocol'
import { Button } from '@monkeyai/ui/components/button'
import { useTranslation } from 'react-i18next'
import '@/shared/styles/design-task.css'

export function DesignTaskStatus({ design, openPreview, sync, generate }: { design: DesignTaskState; openPreview(): void; sync(): void; generate(): void }) {
  const { t } = useTranslation()
  const ready = design.phase === 'READY_TO_GENERATE'
  const providerReady = design.provider.status === 'ready'
  return <aside className="design-task-status" aria-label={t('design.workspace')}>
    <div className="design-task-status-main">
      <strong>{t('design.workspace')}</strong>
      <span>{design.localDesignPath}</span>
      <small>{t('design.localSource')}</small>
    </div>
    <dl>
      <div><dt>{t('design.phase')}</dt><dd>{design.phase}</dd></div>
      <div><dt>{t('design.snapshot')}</dt><dd>{design.snapshot.status} · {design.snapshot.remoteVersion}/{design.snapshot.localVersion}</dd></div>
      <div><dt>{t('design.provider')}</dt><dd>{design.provider.status}</dd></div>
      {design.workflowStep && <div><dt>{t('design.workflow')}</dt><dd>{design.workflowStep}</dd></div>}
    </dl>
    <div className="design-task-status-actions">
      <Button type="button" size="sm" variant="outline" onClick={openPreview}>{t('design.openPreview')}</Button>
      {design.phase !== 'APPLICATION' && <Button type="button" size="sm" variant="outline" disabled={!providerReady || design.snapshot.status === 'syncing'} onClick={sync}>{t('design.syncSnapshot')}</Button>}
      {ready && <Button type="button" size="sm" disabled={!providerReady} title={providerReady ? undefined : t('design.generateBlocked')} onClick={generate}>{t('design.generate')}</Button>}
    </div>
    {design.provider.message && <p>{design.provider.message}</p>}
  </aside>
}
