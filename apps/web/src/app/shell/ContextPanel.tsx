import { useTranslation } from 'react-i18next'
import { useMatch } from 'react-router'
import { HugeiconsIcon } from '@hugeicons/react'
import { Activity01Icon, Cancel01Icon, CheckmarkCircle02Icon, CircleIcon, File01Icon, FolderOpenIcon, Globe02Icon } from '@hugeicons/core-free-icons'
import { Badge } from '@monkeyai/ui/components/badge'
import { Button } from '@monkeyai/ui/components/button'
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia } from '@monkeyai/ui/components/empty'
import { Item, ItemActions, ItemContent, ItemDescription, ItemGroup, ItemMedia, ItemTitle } from '@monkeyai/ui/components/item'
import { ScrollArea } from '@monkeyai/ui/components/scroll-area'
import { Spinner } from '@monkeyai/ui/components/spinner'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@monkeyai/ui/components/tabs'
import { useSessions, type SessionView, type ViewToolCall } from '@/features/sessions/store'
import { host } from '@/services/host'
import { usePrefs, type ContextTab } from '@/shared/prefs/store'
import { useContextPanel } from '@/shared/layout/useContextPanel'

// 右栏：浏览器 / 产物 / 进度。进度和产物来自当前会话的投影；浏览器 tab 在 M3 接 WebContentsView 宿主。
export function ContextPanel() {
  const { t } = useTranslation()
  const tab = usePrefs((s) => s.contextTab)
  const update = usePrefs((s) => s.update)
  const context = useContextPanel()
  const match = useMatch('/sessions/:id')
  const view = useSessions((s) => (match?.params.id ? s.views[match.params.id] : undefined))

  const tabs: { id: ContextTab; icon: typeof Globe02Icon; label: string }[] = [
    { id: 'browser', icon: Globe02Icon, label: t('context.browser') },
    { id: 'artifacts', icon: File01Icon, label: t('context.artifacts') },
    { id: 'progress', icon: Activity01Icon, label: t('context.progress') },
  ]

  return (
    <aside className="@container flex h-full min-w-0 flex-col overflow-hidden bg-sidebar/40">
      <Tabs value={tab} onValueChange={(v) => update({ contextTab: v as ContextTab })} className="flex h-full flex-col gap-0">
        <div className="flex h-12 shrink-0 items-center gap-1 border-b px-2">
          {/* 面板窄时只显示图标，宽度够（≥ 22rem）才显示文字；文字用 title 兜底 */}
          <TabsList variant="line" className="h-9 min-w-0">
            {tabs.map((item) => (
              <TabsTrigger key={item.id} value={item.id} className="gap-1.5" title={item.label}>
                <HugeiconsIcon icon={item.icon} size={14} />
                <span className="hidden @[22rem]:inline">{item.label}</span>
              </TabsTrigger>
            ))}
          </TabsList>
          <Button variant="ghost" size="icon-sm" className="ml-auto shrink-0" aria-label={t('context.close')} onClick={context.hide}>
            <HugeiconsIcon icon={Cancel01Icon} size={16} />
          </Button>
        </div>
        <TabsContent value="browser" className="min-h-0 flex-1">
          <Placeholder icon={Globe02Icon} text={t('context.browserEmpty')} hostId="browser" />
        </TabsContent>
        <TabsContent value="artifacts" className="min-h-0 flex-1">
          {view ? <ArtifactsTab view={view} /> : <Placeholder icon={File01Icon} text={t('context.noSession')} />}
        </TabsContent>
        <TabsContent value="progress" className="min-h-0 flex-1">
          {view ? <ProgressTab view={view} /> : <Placeholder icon={Activity01Icon} text={t('context.noSession')} />}
        </TabsContent>
      </Tabs>
    </aside>
  )
}

function Placeholder({ icon, text, hostId }: { icon: typeof Globe02Icon; text: string; hostId?: string }) {
  return (
    <Empty className="h-full" data-context-host={hostId}>
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <HugeiconsIcon icon={icon} size={20} />
        </EmptyMedia>
        <EmptyDescription>{text}</EmptyDescription>
      </EmptyHeader>
    </Empty>
  )
}

/** 工具调用里"改了文件"的那些：Write / Edit / NotebookEdit 的目标路径，按首次出现排序、去重 */
function changedFiles(view: SessionView): { path: string; rel: string; last: ViewToolCall }[] {
  const out = new Map<string, ViewToolCall>()
  for (const m of view.messages) {
    for (const part of m.parts) {
      if (part.type !== 'tool_call') continue
      const call = view.toolCalls[part.toolCallId]
      if (!call || !['Write', 'Edit', 'NotebookEdit'].includes(call.name ?? '')) continue
      const p = pathOf(call.input)
      if (p) out.set(p, call)
    }
  }
  const prefix = view.cwd.endsWith('/') ? view.cwd : `${view.cwd}/`
  return [...out.entries()].map(([path, last]) => ({ path, rel: path.startsWith(prefix) ? path.slice(prefix.length) : path, last }))
}

function pathOf(input: unknown): string | undefined {
  if (!input || typeof input !== 'object') return undefined
  const o = input as Record<string, unknown>
  for (const k of ['file_path', 'path', 'notebook_path']) if (typeof o[k] === 'string' && o[k]) return o[k] as string
  return undefined
}

function ArtifactsTab({ view }: { view: SessionView }) {
  const { t } = useTranslation()
  const files = changedFiles(view)
  if (files.length === 0) return <Placeholder icon={File01Icon} text={t('context.artifactsEmpty')} />
  return (
    <ScrollArea className="h-full">
      <div className="flex flex-col gap-2 p-3">
        <div className="px-1 text-xs font-medium text-muted-foreground">{t('context.files')}</div>
        <ItemGroup className="gap-1">
          {files.map((f) => (
            <Item key={f.path} size="sm" variant="outline" className="bg-card">
              <ItemMedia variant="icon">
                <HugeiconsIcon icon={File01Icon} size={16} />
              </ItemMedia>
              <ItemContent className="min-w-0">
                <ItemTitle className="truncate font-mono text-xs">{f.rel}</ItemTitle>
                <ItemDescription className="text-[11px]">{f.last.name}</ItemDescription>
              </ItemContent>
              <ItemActions>
                <Button variant="ghost" size="icon-sm" aria-label={t('context.reveal')} title={t('context.reveal')} onClick={() => void host.revealInFolder(f.path)}>
                  <HugeiconsIcon icon={FolderOpenIcon} size={16} />
                </Button>
              </ItemActions>
            </Item>
          ))}
        </ItemGroup>
      </div>
    </ScrollArea>
  )
}

function ProgressTab({ view }: { view: SessionView }) {
  const { t } = useTranslation()
  if (view.plan.length === 0) return <Placeholder icon={Activity01Icon} text={t('context.progressEmpty')} />
  const done = view.plan.filter((e) => e.status === 'completed').length
  return (
    <ScrollArea className="h-full">
      <div className="flex flex-col gap-2 p-3">
        <div className="flex items-center justify-between px-1">
          <span className="text-xs font-medium text-muted-foreground">{t('context.plan')}</span>
          <Badge variant="secondary">{t('context.planDone', { done, total: view.plan.length })}</Badge>
        </div>
        <ItemGroup className="gap-1">
          {view.plan.map((e, i) => (
            <Item key={i} size="sm" className={e.status === 'completed' ? 'text-muted-foreground' : undefined}>
              <ItemMedia>
                {e.status === 'completed' ? (
                  <HugeiconsIcon icon={CheckmarkCircle02Icon} size={16} className="text-emerald-500" />
                ) : e.status === 'in_progress' ? (
                  <Spinner className="size-4 text-primary" />
                ) : (
                  <HugeiconsIcon icon={CircleIcon} size={16} className="text-muted-foreground/60" />
                )}
              </ItemMedia>
              <ItemContent>
                <ItemTitle className={e.status === 'completed' ? 'line-through' : undefined}>{e.content}</ItemTitle>
              </ItemContent>
            </Item>
          ))}
        </ItemGroup>
      </div>
    </ScrollArea>
  )
}
