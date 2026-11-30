/**
 * [INPUT]: 依赖共享 ResourceCreateWizard、翻译文案与创建回调。
 * [OUTPUT]: 提供手动创建入口，本机窗口同时展示 ZIP 导入，远程窗口说明导入位置。
 * [POS]: 专家分区“新建专家”按钮的目标；只负责选路，具体流程由调用方接手。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useTranslation } from 'react-i18next'
import { FileZipIcon, PencilEdit02Icon } from '@hugeicons/core-free-icons'
import { ResourceCreateWizard } from '../ResourceCreateWizard'

export type ExpertCreateKind = 'import' | 'manual'

const OPTIONS = [
  { kind: 'import' as const, icon: FileZipIcon, title: 'settings.experts.importTitle', description: 'settings.experts.importDescription' },
  { kind: 'manual' as const, icon: PencilEdit02Icon, title: 'settings.experts.manualTitle', description: 'settings.experts.manualDescription' },
]

export function ExpertCreateWizard({ allowImport, onPick, onClose }: { allowImport: boolean; onPick(kind: ExpertCreateKind): void; onClose(): void }) {
  const { t } = useTranslation()
  return <ResourceCreateWizard
    title={t('settings.experts.createWizardTitle')}
    description={t(allowImport ? 'settings.experts.createWizardHint' : 'settings.experts.importLocalOnly')}
    options={OPTIONS.filter(option => allowImport || option.kind !== 'import').map(option => ({ ...option, title: t(option.title), description: t(option.description) }))}
    onPick={onPick}
    onClose={onClose}
  />
}
