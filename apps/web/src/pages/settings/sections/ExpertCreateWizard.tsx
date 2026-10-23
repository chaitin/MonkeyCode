/**
 * [INPUT]: 依赖共享 ResourceCreateWizard、翻译文案与三种创建方式的回调。
 * [OUTPUT]: 弹出式创建向导，返回 ai、import、manual 三种选择。
 * [POS]: 专家分区“新建专家”按钮的目标；只负责选路，具体流程由调用方接手。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useTranslation } from 'react-i18next'
import { AiMagicIcon, FileZipIcon, PencilEdit02Icon } from '@hugeicons/core-free-icons'
import { ResourceCreateWizard } from '../ResourceCreateWizard'

export type ExpertCreateKind = 'ai' | 'import' | 'manual'

const OPTIONS = [
  { kind: 'ai' as const, icon: AiMagicIcon, title: 'settings.experts.aiTitle', description: 'settings.experts.aiDescription' },
  { kind: 'import' as const, icon: FileZipIcon, title: 'settings.experts.importTitle', description: 'settings.experts.importDescription' },
  { kind: 'manual' as const, icon: PencilEdit02Icon, title: 'settings.experts.manualTitle', description: 'settings.experts.manualDescription' },
]

export function ExpertCreateWizard({ onPick, onClose }: { onPick(kind: ExpertCreateKind): void; onClose(): void }) {
  const { t } = useTranslation()
  return <ResourceCreateWizard
    title={t('settings.experts.createWizardTitle')}
    description={t('settings.experts.createWizardHint')}
    options={OPTIONS.map(option => ({ ...option, title: t(option.title), description: t(option.description) }))}
    onPick={onPick}
    onClose={onClose}
  />
}
