/**
 * [INPUT]: 复用知识库专注模式译文、展开与收起图标及共享按钮。
 * [OUTPUT]: 提供受控的 KnowledgeFocusButton 和随阅读视图卸载复位的 KnowledgeReadingFocus。
 * [POS]: 编辑器与阅读工具栏共用操作入口。编辑器由详情页控制，阅读布局读取按钮的按下状态。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { ArrowExpandIcon, ArrowShrinkIcon } from '@hugeicons/core-free-icons'
import { Button } from '@monkeyai/ui/components/button'

export function KnowledgeFocusButton({ focused, onToggle }: { focused: boolean; onToggle(): void }) {
  const { t } = useTranslation()
  const label = t(focused ? 'settings.knowledgeBases.exitFocus' : 'settings.knowledgeBases.focusMode')
  return <Button type="button" size="icon-sm" variant="ghost" className="knowledge-focus-button"
    aria-label={label} title={label} aria-pressed={focused} onClick={onToggle}>
    <HugeiconsIcon icon={focused ? ArrowShrinkIcon : ArrowExpandIcon} size={16} aria-hidden="true" />
  </Button>
}

export function KnowledgeReadingFocus() {
  const [focused, setFocused] = useState(false)
  return <KnowledgeFocusButton focused={focused} onToggle={() => setFocused(value => !value)} />
}
