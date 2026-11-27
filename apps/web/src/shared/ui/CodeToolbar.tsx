import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { Download04Icon, FileCodeIcon, TextWrapIcon } from '@hugeicons/core-free-icons'
import { Button } from '@monkeyai/ui/components/button'
import { CodeBlockActions, CodeBlockHeader, CodeBlockTitle } from '@monkeyai/ui/components/code-block'
import { ToolCopyButton } from '@/shared/ui/ToolCopyButton'

export function CodeToolbar({ title, text, filename, wrap, onWrap, children, detail, loading, copyAction, retrySyntax }: {
  title: ReactNode; text: string; filename: string; wrap: boolean; onWrap(): void; children?: ReactNode; detail?: ReactNode; loading?: boolean
  copyAction?: ReactNode; retrySyntax?: () => void
}) {
  const { t } = useTranslation()
  const download = () => {
    const link = document.createElement('a')
    link.href = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }))
    link.download = filename.split(/[\\/]/).pop() || 'snippet.txt'
    link.click()
    setTimeout(() => URL.revokeObjectURL(link.href), 1000)
  }
  return <CodeBlockHeader>
    <HugeiconsIcon icon={FileCodeIcon} size={16} aria-hidden="true" className="shrink-0 text-foreground" />
    <CodeBlockTitle>{title}</CodeBlockTitle>{detail}
    <CodeBlockActions>{children}
      {retrySyntax && <Button variant="ghost" size="xs" onClick={retrySyntax}>{t('codeBlock.retrySyntax')}</Button>}
      <Button type="button" size="icon-xs" variant="ghost" title={t('codeBlock.wrap')} aria-label={t('codeBlock.wrap')} aria-pressed={wrap} onClick={onWrap}><HugeiconsIcon icon={TextWrapIcon} size={14} /></Button>
      {!loading && <><Button type="button" size="icon-xs" variant="ghost" title={t('codeBlock.download')} aria-label={t('codeBlock.download')} onClick={download}><HugeiconsIcon icon={Download04Icon} size={14} /></Button>
      {copyAction === undefined ? <ToolCopyButton text={text} /> : copyAction}</>}
    </CodeBlockActions>
  </CodeBlockHeader>
}
