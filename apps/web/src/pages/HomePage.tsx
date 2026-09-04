import { useState, type KeyboardEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { useNavigate } from 'react-router'
import { HugeiconsIcon } from '@hugeicons/react'
import { ArrowRight01Icon, Folder01Icon, SparklesIcon } from '@hugeicons/core-free-icons'
import { Button } from '@monkeyai/ui/components/button'
import { Input } from '@monkeyai/ui/components/input'
import { cn } from '@monkeyai/ui/lib/utils'
import { MOCK_EXPERTS } from '@/features/sessions/mock'
import { useSessions } from '@/features/sessions/store'
import { PageHeader } from '@/shared/layout/PageHeader'
import { usePrefs } from '@/shared/prefs/store'
import { host } from '@/services/host'

// 新建会话：工作区 + 任务描述 → session/new → 进入会话页，首条消息由 store 直接发出。
export function HomePage() {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const lastWorkspace = usePrefs((s) => s.lastWorkspace)
  const updatePrefs = usePrefs((s) => s.update)
  const ready = useSessions((s) => s.ready)
  const connectError = useSessions((s) => s.connectError)
  const createSession = useSessions((s) => s.create)
  const init = useSessions((s) => s.init)
  const [expert, setExpert] = useState(MOCK_EXPERTS[0].id)
  const [cwd, setCwd] = useState(lastWorkspace)
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const canStart = ready && !busy && cwd.trim() !== '' && text.trim() !== ''

  const pick = async () => {
    const dir = await host.pickFolder()
    if (dir) setCwd(dir)
  }

  const start = async () => {
    if (!canStart) return
    setBusy(true)
    setError(null)
    try {
      const dir = cwd.trim()
      updatePrefs({ lastWorkspace: dir })
      const id = await createSession(dir, text.trim())
      navigate(`/sessions/${id}`)
    } catch (err) {
      setError((err as Error).message)
      setBusy(false)
    }
  }

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
      e.preventDefault()
      void start()
    }
  }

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
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={onKeyDown}
            autoFocus
          />
          <div className="flex items-center gap-2">
            <Button variant="outline" size="sm" onClick={() => void pick()} aria-label={t('home.pickWorkspace')}>
              <HugeiconsIcon icon={Folder01Icon} size={14} />
              {t('home.pickWorkspace')}
            </Button>
            <Input
              className="h-8 min-w-0 flex-1 font-mono text-xs"
              placeholder={t('home.workspacePlaceholder')}
              value={cwd}
              onChange={(e) => setCwd(e.target.value)}
              spellCheck={false}
            />
            <Button size="sm" disabled={!canStart} onClick={() => void start()}>
              {busy ? t('home.starting') : t('home.start')}
              {!busy && <HugeiconsIcon icon={ArrowRight01Icon} size={14} />}
            </Button>
          </div>
          {(error || connectError) && (
            <p className="flex items-center gap-2 text-xs text-destructive">
              {error ?? `${t('session.connectError')}: ${connectError}`}
              {connectError && (
                <Button variant="link" size="sm" className="h-auto p-0 text-xs" onClick={() => void init()}>
                  {t('session.retry')}
                </Button>
              )}
            </p>
          )}
        </section>

        <section className="flex flex-col gap-3">
          <h2 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">{t('home.templates')}</h2>
          <div className="grid grid-cols-2 gap-2">
            {['整理本周会议纪要', '把 Excel 数据做成周报', '汇总邮件里的待办', '比较两份合同的差异'].map((s) => (
              <button
                key={s}
                type="button"
                onClick={() => setText(s)}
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
