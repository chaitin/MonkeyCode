import { useTranslation } from 'react-i18next'
import { Link } from 'react-router'
import { Button } from '@monkeyai/ui/components/button'

export function NotFoundPage() {
  const { t } = useTranslation()
  return (
    <div className="flex h-full flex-col items-center justify-center gap-3 text-muted-foreground">
      <p className="text-sm">{t('notFound.title')}</p>
      <Button variant="outline" size="sm" render={<Link to="/" />}>
        {t('notFound.back')}
      </Button>
    </div>
  )
}
