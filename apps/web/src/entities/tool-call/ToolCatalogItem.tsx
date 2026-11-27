/**
 * [INPUT]: MCP 目录的原始工具名和说明。
 * [OUTPUT]: 默认单行目录项，可选展示用途摘要；展开后可选择复制完整标识和原始说明。
 * [POS]: 凭证工具列表和本机连接测试共用，不推测工具的中文名称。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { ArrowRight01Icon } from '@hugeicons/core-free-icons'
import { ToolName } from './ToolName'
import { ToolCopyButton } from '@/shared/ui/ToolCopyButton'
import { MotionBody, revealDetails } from './disclosure-motion'

export function ToolCatalogItem({ name, description, preview = false }: { name: string; description?: string; preview?: boolean }) {
  const { t } = useTranslation()
  return (
    <details className="tool-catalog-item" data-preview={preview || undefined} onToggle={revealDetails}>
      <summary>
        {preview ? <span className="tool-catalog-summary"><ToolName name={name} />{description && <span className="tool-catalog-description">{description}</span>}</span> : <ToolName name={name} />}
        <HugeiconsIcon icon={ArrowRight01Icon} size={12} aria-hidden="true" />
      </summary>
      <MotionBody><div className="tool-catalog-body select-text">
        {preview ? <div className="tool-catalog-preview-body">{description && <p>{description}</p>}<ToolCopyButton text={name} label={t('tools.copyName')} /></div> : <>
          <div><code className="tool-full-name" tabIndex={0} title={name}>{name}</code><ToolCopyButton text={name} label={t('tools.copyName')} /></div>
          {description && <p>{description}</p>}
        </>}
      </div></MotionBody>
    </details>
  )
}
