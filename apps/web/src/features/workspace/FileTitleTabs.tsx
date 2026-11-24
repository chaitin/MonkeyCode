/** 文件页签在首行对齐窗口顶栏，下排随文件面板显示。 */
import { createContext, useLayoutEffect, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import type { WorkspaceScope } from '@monkeyai/host-bridge'
import { host } from '@/services/host'
import { fileTabKey, useWorkspacePanel, type WorkspaceView } from './store'

export const FilePaneAnchor = createContext<((pane: HTMLElement | null) => void) | undefined>(undefined)

export function FileTitleTabs({ pane, scope, view }: { pane: HTMLElement; scope: WorkspaceScope; view: WorkspaceView }) {
  const { t } = useTranslation()
  const strip = useRef<HTMLElement>(null)
  const files = view.fileTabs
  const selected = view.files && fileTabKey(scope, view.files)
  useLayoutEffect(() => {
    strip.current?.querySelector('[aria-current="true"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [selected, files?.length])
  return <nav className="window-file-strip" ref={strip} data-host-platform={host.platform} aria-label={t('workspace.openFileTabs')}>
    {files?.map((file, index) => {
      const id = fileTabKey(scope, file), name = file.label || file.path.split(/[\/]/).pop() || file.path
      return <div className="window-file-item" key={id} data-selected={id === selected || undefined}>
        <button type="button" className="window-file-select" title={file.path} aria-current={id === selected || undefined}
          onClick={() => useWorkspacePanel.getState().selectFile(scope, file, view.fileScope)}>{name}</button>
        <button type="button" className="window-file-close" aria-label={t('workspace.closeFileTab', { name })} title={t('workspace.closeFileTab', { name })}
          onClick={event => {
            if (!event.detail) {
              const items = strip.current?.querySelectorAll<HTMLButtonElement>('.window-file-select')
              const next = items?.[index + 1] ?? items?.[index - 1] ?? pane.querySelector<HTMLElement>('.files-tree-toggle')
              next?.focus()
            }
            useWorkspacePanel.getState().closeFileTab(scope, file)
          }}>×</button>
      </div>
    })}
  </nav>
}
