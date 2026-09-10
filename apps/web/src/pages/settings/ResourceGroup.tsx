import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import type { ResourceCategory } from '@/features/settings/resources'

export function ResourceGroup({
  category,
  empty,
  actions,
  description,
  children,
}: {
  category: ResourceCategory
  empty: boolean
  actions?: ReactNode
  description?: ReactNode
  children?: ReactNode
}) {
  const { t } = useTranslation()
  return (
    <section data-resource-category={category} className="flex flex-col gap-3">
      <div className="flex min-h-8 items-center gap-3">
        <h3 className="text-sm font-medium">{t('settings.resources.categories.' + category)}</h3>
        {actions && <div className="ml-auto flex items-center gap-2">{actions}</div>}
      </div>
      {description && <p className="text-xs leading-relaxed text-muted-foreground">{description}</p>}
      {empty ? <p className="text-sm text-muted-foreground">{t('settings.resources.empty.' + category)}</p> : children}
    </section>
  )
}
