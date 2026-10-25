/**
 * [INPUT]: 依赖审批投影、服务标签、工具详情和共享问答控件。
 * [OUTPUT]: 展示单行工具身份、等宽命令和统一尺寸操作按钮的审批卡片，并导出共享 QuestionCard 及输入类型供会话与页面组合。
 * [POS]: 会话审批展示层；问答控件由 shared/ui 复用，不横向依赖其他 feature。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useTranslation } from 'react-i18next'
import { Button } from '@monkeyai/ui/components/button'
import { describeTool } from '@/entities/tool-call/presentation'
import { useServerLabels } from '@/entities/tool-call/server-labels'
import { ToolDetails } from '@/entities/tool-call/ToolDetails'
import { ToolName } from '@/entities/tool-call/ToolName'
import { InteractionReadStatus } from '@/shared/ui/QuestionCard'
import type { PermissionAsk, ViewToolCall } from './types'

export { QuestionCard, type QuestionCardProps, type QuestionDetailsRenderer } from '@/shared/ui/QuestionCard'

export function PermissionCard({ ask, cwd, onAnswer }: { ask: PermissionAsk; cwd: string; onAnswer: (optionId: string) => void }) {
  const { t } = useTranslation()
  const labels = useServerLabels()
  if (ask.loading || ask.error) return <div data-interaction="approval" className="mr-12 rounded-lg border p-3"><div className="text-sm font-medium">{t('session.permissionTitle')}</div><InteractionReadStatus ask={ask} /></div>
  const tc = ask.toolCall
  const call: ViewToolCall = { id: tc.toolCallId, name: tc.name ?? '', title: tc.title ?? '', kind: tc.kind ?? 'other', status: 'pending', input: tc.rawInput }
  const { action, summary, fullSummary, code } = describeTool(call, cwd, labels)
  const optionLabels: Record<string, string> = { allow_once: 'session.allow', allow_always: 'session.allowAlways', reject_once: 'session.reject' }
  return (
    <div className="mr-12 flex flex-col gap-3 rounded-lg border border-primary-text/40 bg-primary-text/5 p-3" data-interaction="approval">
      <div className="text-sm font-medium">{t('session.permissionTitle')}</div>
      <div className="flex min-w-0 items-center gap-2 text-sm">
        {action === 'other' && call.name ? <ToolName name={summary} title={call.name} /> : <>
          <span className="max-w-[55%] shrink-0 truncate">{t('tools.actions.' + action)}</span>
          {summary && <span className={'truncate text-muted-foreground' + (code ? ' font-mono font-normal' : '')} title={fullSummary}>{summary}</span>}
        </>}
      </div>
      <ToolDetails call={call} cwd={cwd} approval />
      <div className="permission-actions flex flex-wrap gap-2">
        {ask.options.map((o) => (
          <Button
            key={o.optionId}
            className="min-w-20 rounded-[8px] px-4"
            variant={o.kind.startsWith('reject') || o.kind === 'allow_always' ? 'outline' : 'default'}
            onClick={() => onAnswer(o.optionId)}
          >
            {optionLabels[o.kind] ? t(optionLabels[o.kind]) : o.name}
          </Button>
        ))}
      </div>
    </div>
  )
}
