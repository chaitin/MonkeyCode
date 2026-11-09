/**
 * [INPUT]: MCP 目录的原始工具名和说明。
 * [OUTPUT]: 禁选的单行目录项，展开后可选择复制完整标识和原始说明。
 * [POS]: 凭证工具列表和本机连接测试共用，不推测工具的中文名称。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { ArrowRight01Icon } from '@hugeicons/core-free-icons'
import { ToolName } from './ToolName'
import { ToolCopyButton } from './ToolCopyButton'
import { MotionBody, revealDetails } from './disclosure-motion'

export function ToolCatalogItem({ name, description }: { name: string; description?: string }) {
  const { t } = useTranslation()
  return (
    <details className="tool-catalog-item" onToggle={revealDetails}>
      <summary><ToolName name={name} /><HugeiconsIcon icon={ArrowRight01Icon} size={12} aria-hidden="true" /></summary>
      <MotionBody><div className="tool-catalog-body select-text">
        <div><code className="tool-full-name" tabIndex={0} title={name}>{name}</code><ToolCopyButton text={name} label={t('tools.copyName')} /></div>
        {description && <p>{description}</p>}
      </div></MotionBody>
    </details>
  )
}
