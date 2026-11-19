/**
 * [INPUT]: 依赖路由会话标识、账号实体与 workspace/store。
 * [OUTPUT]: 提供回到原网页且不导航的批注修改入口、独立工具开关、共享排列方式、工作区状态和稳定回调；外部文件、目录或网址入口显式展开对应面板，保留设备、来源会话与行号，目录入口可携带完整产物总览，并将该会话工作区放到对话右侧。
 * [POS]: workspace 路由适配层；调用方无需自行拼接账号与会话作用域。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useCallback, useMemo } from 'react'
import type { BrowserTarget } from '@monkeyai/host-bridge'
import { useMatch } from 'react-router'
import type { SessionFileChange } from '@monkeyai/protocol'
import type { WorkspaceFileOptions } from '@/shared/workspace-reference'
import type { WorkbenchLayout, WorkbenchTool } from '@/shared/session-ui-state'
import { useAuth } from '@/entities/account/store'
import { EMPTY_WORKSPACE, useWorkspacePanel, type BrowserBackend, type FileMode, type WorkspaceTab } from '@/features/workspace/store'

import { useWorkspaceToolsOnRight } from './SessionWorkspace'

const EMPTY_PANELS: WorkbenchTool[] = []

// 工作区入口按账号与会话隔离；对话中的摘要不依赖右栏是否打开。
// 返回的回调按账号和会话记忆，页面把它们传给 memo 过的消息行时不会引起无谓重渲染。
export function useContextPanel() {
  const openToolsOnRight = useWorkspaceToolsOnRight()
  const match = useMatch('/sessions/:id')
  const sessionId = match?.params.id
  const accountId = useAuth((s) => s.account?.id) ?? ''
  const selected = useWorkspacePanel(s => s.scope)
  const isOpen = useWorkspacePanel(s => s.visible)
  const view = useWorkspacePanel(s => sessionId ? s.views[`${accountId}:${sessionId}`] ?? EMPTY_WORKSPACE : EMPTY_WORKSPACE)
  const open = useWorkspacePanel(s => s.show)
  const close = useWorkspacePanel(s => s.close)
  const available = Boolean(sessionId)
  const visible = Boolean(available && isOpen && selected?.sessionId === sessionId && selected?.accountId === accountId)
  const scope = useMemo(() => ({ accountId, sessionId: sessionId ?? '' }), [accountId, sessionId])
  const show = useCallback((tab?: WorkspaceTab) => {
    if (sessionId) open(scope, tab)
  }, [sessionId, scope, open])
  const toggle = useCallback(() => (visible ? close() : show()), [visible, close, show])
  const openFile = useCallback((file: SessionFileChange, mode: FileMode = 'content') => {
    if (!sessionId) return
    const workspace = useWorkspacePanel.getState()
    workspace.selectFile(scope, { source: 'session', path: file.path, fileRef: file.fileRef, toolCallId: file.toolCallId, messageId: file.messageId, mode })
    workspace.showTool(scope, 'files')
  }, [sessionId, scope])
  const openWorkspaceFile = useCallback((path: string, options?: WorkspaceFileOptions) => {
    if (!sessionId) return
    if (options?.deliverables) openToolsOnRight?.()
    if (options?.kind === 'directory') useWorkspacePanel.getState().openDirectory(scope, path === '.' ? '' : path, options.origin, options.deliverables)
    else useWorkspacePanel.getState().selectFile(scope, { source: 'workspace', path, fileRef: options?.fileRef, mode: options?.mode ?? 'preview', ...(options?.label ? { label: options.label } : {}), ...(options?.origin ? { origin: options.origin } : {}), ...(options?.position ? { position: options.position } : {}) })
    useWorkspacePanel.getState().showTool(scope, 'files')
  }, [sessionId, scope, openToolsOnRight])
  const showBrowser = useCallback((backend: BrowserBackend = 'personal') => {
    if (sessionId) useWorkspacePanel.getState().selectBrowser(scope, backend)
  }, [sessionId, scope])
  const editAnnotation = useCallback((target: BrowserTarget, id: string, itemId: string) => {
    if (!sessionId) return
    openToolsOnRight?.()
    useWorkspacePanel.getState().editAnnotation(scope, target, id, itemId)
  }, [sessionId, scope, openToolsOnRight])
  const openBrowser = useCallback((url: string) => {
    if (!sessionId) return
    const workspace = useWorkspacePanel.getState()
    workspace.browse(scope, url)
    workspace.showTool(scope, 'browser')
  }, [sessionId, scope])
  const restore = useCallback((design = false) => { if (sessionId) useWorkspacePanel.getState().restore(scope, design) }, [sessionId, scope])
  const showTool = useCallback((tool: WorkbenchTool) => { if (sessionId) useWorkspacePanel.getState().showTool(scope, tool) }, [sessionId, scope])
  const closeTool = useCallback((tool: WorkbenchTool) => { if (sessionId) useWorkspacePanel.getState().closeTool(scope, tool) }, [sessionId, scope])
  const replaceTool = useCallback((from: WorkbenchTool, to: WorkbenchTool) => { if (sessionId) useWorkspacePanel.getState().replaceTool(scope, from, to) }, [sessionId, scope])
  const reorder = useCallback((panels: WorkbenchTool[]) => { if (sessionId) useWorkspacePanel.getState().reorder(scope, panels) }, [sessionId, scope])
  const setLayout = useCallback((layout: WorkbenchLayout) => { if (sessionId) useWorkspacePanel.getState().setLayout(scope, layout) }, [sessionId, scope])
  return { layout: view.layout ?? 'grid', setLayout, panels: view.panels ?? EMPTY_PANELS, showTool, closeTool, replaceTool, reorder, available, visible, scope, view, toggle, show, showBrowser, openFile, openWorkspaceFile, openBrowser, editAnnotation, restore, hide: close }
}
