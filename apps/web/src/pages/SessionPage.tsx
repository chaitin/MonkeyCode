import { useTranslation } from 'react-i18next'
import { useParams } from 'react-router'
import { HugeiconsIcon } from '@hugeicons/react'
import { Attachment01Icon, CheckmarkCircle02Icon, Loading03Icon, SentIcon } from '@hugeicons/core-free-icons'
import { Badge } from '@monkeyai/ui/components/badge'
import { Button } from '@monkeyai/ui/components/button'
import { cn } from '@monkeyai/ui/lib/utils'
import { MOCK_SESSIONS } from '@/features/sessions/mock'
import { PageHeader } from '@/shared/layout/PageHeader'

// M1 占位：布局与卡片形态。M2 换成 ACP 投影驱动的消息流。
const MOCK_STREAM = [
  { kind: 'user', text: '把 data/sales-q3.xlsx 里各区域的销售额汇总成一张表，再写一段 100 字的周报。' },
  { kind: 'tool', name: 'read_file', summary: 'data/sales-q3.xlsx', done: true },
  { kind: 'tool', name: 'shell', summary: 'python summarize.py --by region', done: true },
  { kind: 'assistant', text: '已按区域汇总，华东 1,240 万、华北 980 万、华南 860 万。周报草稿如下…' },
  { kind: 'tool', name: 'write_file', summary: 'reports/weekly.md', done: false },
] as const

export function SessionPage() {
  const { t } = useTranslation()
  const { id } = useParams()
  const session = MOCK_SESSIONS.find((s) => s.id === id) ?? MOCK_SESSIONS[0]

  return (
    <div className="flex h-full flex-col">
      <PageHeader
        title={session.title}
        right={
          <>
            <Badge variant="outline">{session.expert}</Badge>
            <Badge variant="outline">Claude Opus 5</Badge>
          </>
        }
      >
        <Badge variant={session.status === 'running' ? 'default' : 'secondary'}>{t(`status.${session.status}`)}</Badge>
      </PageHeader>

      <div className="min-h-0 flex-1 overflow-auto">
        <div className="mx-auto flex max-w-3xl flex-col gap-4 px-6 py-6">
          {MOCK_STREAM.map((m, i) =>
            m.kind === 'user' ? (
              <div key={i} className="ml-12 self-end rounded-2xl rounded-br-sm bg-primary px-4 py-2.5 text-sm text-primary-foreground">
                {m.text}
              </div>
            ) : m.kind === 'assistant' ? (
              <div key={i} className="mr-12 text-sm leading-relaxed">{m.text}</div>
            ) : (
              <div key={i} className="mr-12 flex items-center gap-2 rounded-md border bg-card px-3 py-2 text-xs">
                <HugeiconsIcon
                  icon={m.done ? CheckmarkCircle02Icon : Loading03Icon}
                  size={14}
                  className={cn(m.done ? 'text-emerald-500' : 'animate-spin text-muted-foreground')}
                />
                <code className="font-medium">{m.name}</code>
                <span className="truncate text-muted-foreground">{m.summary}</span>
              </div>
            ),
          )}
        </div>
      </div>

      <div className="shrink-0 border-t p-3">
        <div className="mx-auto flex max-w-3xl flex-col gap-2 rounded-lg border bg-card p-2">
          <textarea
            className="min-h-16 w-full resize-none bg-transparent px-2 py-1 text-sm outline-none placeholder:text-muted-foreground"
            placeholder={t('session.composer')}
          />
          <div className="flex items-center gap-1">
            <Button variant="ghost" size="icon-sm" aria-label={t('session.attach')}>
              <HugeiconsIcon icon={Attachment01Icon} size={16} />
            </Button>
            <Button size="sm" className="ml-auto">
              {t('session.send')}
              <HugeiconsIcon icon={SentIcon} size={14} />
            </Button>
          </div>
        </div>
      </div>
    </div>
  )
}
