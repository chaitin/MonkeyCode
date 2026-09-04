import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useNavigate } from 'react-router'
import { HugeiconsIcon } from '@hugeicons/react'
import { ArrowRight01Icon, Folder01Icon, SparklesIcon } from '@hugeicons/core-free-icons'
import { Badge } from '@monkeyai/ui/components/badge'
import { Button } from '@monkeyai/ui/components/button'
import { cn } from '@monkeyai/ui/lib/utils'
import { MOCK_EXPERTS } from '@/features/sessions/mock'
import { PageHeader } from '@/shared/layout/PageHeader'

export function HomePage() {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const [expert, setExpert] = useState(MOCK_EXPERTS[0].id)

  return (
    <div className="flex h-full flex-col">
      <PageHeader title={t('nav.newSession')} />
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-8 px-8 py-10">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">{t('home.title')}</h1>
        <p className="mt-2 text-sm text-muted-foreground">{t('home.subtitle')}</p>
      </div>

      <section className="flex flex-col gap-3">
        <h2 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">{t('home.expert')}</h2>
        <div className="grid grid-cols-3 gap-3">
          {MOCK_EXPERTS.map((e) => (
            <button
              key={e.id}
              type="button"
              onClick={() => setExpert(e.id)}
              className={cn(
                'flex flex-col items-start gap-1 rounded-lg border p-3 text-left transition-colors hover:bg-accent',
                expert === e.id && 'border-primary bg-accent',
              )}
            >
              <span className="flex items-center gap-1.5 text-sm font-medium">
                <HugeiconsIcon icon={SparklesIcon} size={14} />
                {e.name}
              </span>
              <span className="text-xs text-muted-foreground">{e.description}</span>
            </button>
          ))}
        </div>
      </section>

      <section className="flex flex-col gap-3 rounded-lg border bg-card p-3">
        <textarea
          className="min-h-28 w-full resize-none bg-transparent px-1 text-sm outline-none placeholder:text-muted-foreground"
          placeholder={t('home.prompt')}
        />
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" size="sm">
            <HugeiconsIcon icon={Folder01Icon} size={14} />
            {t('home.pickWorkspace')}
          </Button>
          <Badge variant="secondary">{t('home.model')}: Claude Opus 5</Badge>
          <Button size="sm" className="ml-auto" onClick={() => navigate('/sessions/demo-1')}>
            {t('home.start')}
            <HugeiconsIcon icon={ArrowRight01Icon} size={14} />
          </Button>
        </div>
      </section>

      <section className="flex flex-col gap-3">
        <h2 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">{t('home.templates')}</h2>
        <div className="grid grid-cols-2 gap-2">
          {['整理本周会议纪要', '把 Excel 数据做成周报', '汇总邮件里的待办', '比较两份合同的差异'].map((s) => (
            <button
              key={s}
              type="button"
              className="rounded-md border px-3 py-2 text-left text-sm text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
            >
              {s}
            </button>
          ))}
        </div>
      </section>
      </div>
    </div>
  )
}
