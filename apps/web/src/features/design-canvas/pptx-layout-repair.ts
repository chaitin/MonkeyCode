/**
 * [INPUT]: 接收整稿校验报告、窗口翻译函数、批量修复回调和取消信号。
 * [OUTPUT]: 生成本轮修复请求，复检输出并返回阶段、轮次与待处理页码，由界面按当前语言显示。
 * [POS]: 桌面 PPTX 排版校对流程。每轮先修复再导出复检，摘要未变时停止。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { TFunction } from 'i18next'
import type { SlideDeckValidation } from '@monkeyai/host-bridge'

const MAX_ROUNDS = 3

export type PptxRepairStatus =
  | { step: 'checking' | 'passed' | 'fixed' | 'unavailable' | 'unchecked' | 'unchanged' }
  | { step: 'fixing' | 'rechecking'; round: number }
  | { step: 'remaining'; pages: number[] }

export function repairStatusText(status: PptxRepairStatus, t: TFunction, language: string): string {
  if (status.step === 'remaining' && status.pages.length) {
    const number = new Intl.NumberFormat(language)
    const pages = new Intl.ListFormat(language).format(status.pages.map(page => number.format(page)))
    return t('pptx.repair.remainingPages', { pages, max: MAX_ROUNDS })
  }
  return t(`pptx.repair.${status.step}`, { round: 'round' in status ? status.round : undefined, max: MAX_ROUNDS })
}

function layoutRepairPrompt(report: SlideDeckValidation, round: number, t: TFunction): string {
  return [
    t('pptx.prompt.start', { round, max: MAX_ROUNDS }),
    t('pptx.prompt.edit'),
    t('pptx.prompt.recheck'),
    t('pptx.prompt.report'),
    JSON.stringify({ reportPath: report.reportPath, outputDigest: report.outputDigest, issues: report.issues }),
  ].join('\n')
}

export async function repairSlideLayout(input: {
  validate(): Promise<SlideDeckValidation>
  repairBatch(prompt: string, signal: AbortSignal): Promise<void>
  t: TFunction
  onStatus(status: PptxRepairStatus, kind: 'progress' | 'success' | 'warning'): void
  signal: AbortSignal
}): Promise<SlideDeckValidation> {
  const { signal, onStatus } = input
  signal.throwIfAborted()
  onStatus({ step: 'checking' }, 'progress')
  let report = await input.validate()
  signal.throwIfAborted()
  for (let round = 1; round <= MAX_ROUNDS; round++) {
    if (report.status === 'passed') { onStatus({ step: 'passed' }, 'success'); return report }
    if (report.status === 'unavailable') { onStatus({ step: 'unavailable' }, 'warning'); return report }
    onStatus({ step: 'fixing', round }, 'progress')
    await input.repairBatch(layoutRepairPrompt(report, round, input.t), signal)
    signal.throwIfAborted()
    onStatus({ step: 'rechecking', round }, 'progress')
    const previousDigest = report.outputDigest
    report = await input.validate()
    signal.throwIfAborted()
    if (report.status === 'passed') { onStatus({ step: 'fixed' }, 'success'); return report }
    if (report.status === 'unavailable') { onStatus({ step: 'unchecked' }, 'warning'); return report }
    if (report.outputDigest === previousDigest) { onStatus({ step: 'unchanged' }, 'warning'); return report }
  }
  const pages = [...new Set(report.issues.filter(issue => issue.slide > 0).map(issue => issue.slide))].sort((a, b) => a - b)
  onStatus({ step: 'remaining', pages }, 'warning')
  return report
}
