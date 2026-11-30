import { lazy, Suspense, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '@monkeyai/ui/components/button'
import { useNewSession } from '@/app/shell/useNewSession'
import { useAuth } from '@/entities/account/store'
import { useSettings } from '@/features/settings/store'
import { windowTarget } from '@/services/host'

const ExpertDetails = lazy(() => import('@/pages/settings/ResourceItems').then(m => ({ default: m.ExpertDetails })))
const ServerExpertDialog = lazy(() => import('@/pages/settings/sections/ServerExpertDialog').then(m => ({ default: m.ServerExpertDialog })))

export function CreatedExpertActions({ id, name, description, builtin }: { id: string; name: string; description: string; builtin: boolean }) {
  const { t } = useTranslation()
  const openNew = useNewSession(id)
  const listed = useSettings(s => s.config?.server.experts.find(item => item.id === id))
  const writes = useSettings(s => s.config?.accountResourceWrites)
  const user = useAuth(s => s.account?.user.id)
  const canEdit = Boolean(user && listed?.ownership_type === 'user' && listed.user?.id === user && (windowTarget()?.transport !== 'relay' || writes))
  const [panel, setPanel] = useState<'view' | 'edit' | null>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  function close() { setPanel(null); trigger.current?.focus({ preventScroll: true }) }
  return <div className="mt-1 flex w-full justify-end gap-2">
    <Button ref={trigger} size="sm" type="button" variant="outline" aria-haspopup="dialog" onClick={() => setPanel('view')}>{t('session.viewCreatedExpert')}</Button>
    <Button size="sm" type="button" onClick={openNew}>{t('session.useCreatedExpert')}</Button>
    {panel && <Suspense fallback={<span role="status">{t('settings.common.loading')}</span>}>{panel === 'edit' && canEdit
      ? <ServerExpertDialog id={id} onClose={close} />
      : <ExpertDetails expert={listed ?? { id, name, description }} builtin={!listed && builtin} onClose={close} onEdit={canEdit ? () => setPanel('edit') : undefined} />}</Suspense>}
  </div>
}
