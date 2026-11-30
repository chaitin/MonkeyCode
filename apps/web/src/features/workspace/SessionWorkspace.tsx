/**
 * [INPUT]: 依赖会话作用域、工具可见状态、界面偏好和 WorkspaceChatDock。
 * [OUTPUT]: 共用四边停靠、宽高与稳定对话容器。查看产物可将本会话工具放到对话右侧，不改全局停靠偏好。仅在工具可见时应用本会话的对话隐藏偏好。
 * [POS]: AppShell 的唯一会话布局；页面向工具插槽提供所有工具内容，专家不参与布局判断，旧偏好只在恢复时读取。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { BubbleChatIcon } from '@hugeicons/core-free-icons'
import type { WorkspaceScope } from '@monkeyai/host-bridge'
import { usePrefs } from '@/shared/prefs/store'
import { readSessionUiState, writeSessionUiState, type SessionChatSide } from '@/shared/session-ui-state'
import { WorkspaceChatDock, workspaceChatConstraints } from './WorkspaceChatDock'
import './session-workspace.css'

const ToolsTarget = createContext<HTMLDivElement | null>(null)
const ToolsOnRight = createContext<(() => void) | null>(null)
const ChatHidden = createContext(false)
const ToolsOpen = createContext(false)
const ShowChat = createContext<(() => void) | null>(null)
const HideChat = createContext<(() => void) | null>(null)
type ChatLayout = { side: SessionChatSide; width?: number; height?: number; hidden: boolean }

function restore(scope: WorkspaceScope): ChatLayout {
  const saved = readSessionUiState(`${scope.accountId}:${scope.sessionId}`)
  const legacy = readSessionUiState(scope.sessionId)
  const prefs = usePrefs.getState()
  return {
    side: saved.workspaceChatSide ?? legacy.workspaceChatSide ?? legacy.designChatSide ?? prefs.workspaceChatSide,
    width: saved.workspaceChatWidth ?? legacy.designChatWidth ?? prefs.workspaceChatWidth ?? prefs.designChatWidth,
    height: saved.workspaceChatHeight ?? legacy.designChatHeight ?? prefs.workspaceChatHeight ?? prefs.designChatHeight,
    hidden: saved.workspaceChatHidden === true,
  }
}

export function SessionWorkspace({ scope, visible, tools, children }: {
  scope: WorkspaceScope
  visible: boolean
  tools?: ReactNode
  children: ReactNode
}) {
  const key = `${scope.accountId}:${scope.sessionId}`
  const hydrated = usePrefs(state => state.hydrated)
  const [current, setCurrent] = useState(() => ({ key, layout: restore(scope) }))
  const [target, setTarget] = useState<HTMLDivElement | null>(null)
  const layout = current.key === key ? current.layout : restore(scope)
  const { side, width, height, hidden } = layout
  const band = side === 'top' || side === 'bottom'
  const chatHidden = visible && Boolean(scope.sessionId) && hidden
  const openToolsOnRight = useCallback(() => {
    const next = { ...restore({ accountId: scope.accountId, sessionId: scope.sessionId }), side: 'left' as const, hidden: false }
    setCurrent({ key, layout: next })
    if (scope.sessionId) writeSessionUiState(key, { workspaceChatSide: 'left', workspaceChatHidden: false })
  }, [key, scope.accountId, scope.sessionId])
  // 首次进入时将旧会话布局迁到账号作用域；新建中的临时页面不落盘。
  useEffect(() => {
    const next = restore(scope)
    setCurrent({ key, layout: next })
    if (hydrated && scope.sessionId) writeSessionUiState(key, { workspaceChatSide: next.side, workspaceChatWidth: next.width, workspaceChatHeight: next.height })
  }, [key, scope.accountId, scope.sessionId, hydrated])
  const layoutRef = useRef(layout)
  layoutRef.current = layout
  const change = (patch: Partial<ChatLayout>) => {
    const next = { ...layoutRef.current, ...patch }
    layoutRef.current = next
    setCurrent({ key, layout: next })
    const saved = {
      workspaceChatSide: next.side,
      workspaceChatHidden: next.hidden,
      ...(next.width === undefined ? {} : { workspaceChatWidth: next.width }),
      ...(next.height === undefined ? {} : { workspaceChatHeight: next.height }),
    }
    if (scope.sessionId) writeSessionUiState(key, saved)
    usePrefs.getState().update({ workspaceChatSide: next.side, ...(next.width === undefined ? {} : { workspaceChatWidth: next.width }), ...(next.height === undefined ? {} : { workspaceChatHeight: next.height }) })
  }
  const changeRef = useRef(change)
  changeRef.current = change
  const showChat = useCallback(() => changeRef.current({ hidden: false }), [])
  const hideChat = useCallback(() => changeRef.current({ hidden: true }), [])
  return <ToolsOnRight value={openToolsOnRight}><ToolsTarget value={target}><ChatHidden value={chatHidden}><ToolsOpen value={visible}><ShowChat value={showChat}><HideChat value={hideChat}>
    <div className="session-workspace-shell" data-composer-region>
      <div className={`session-workspace is-chat-${side}${visible ? '' : ' is-workbench-empty'}${chatHidden ? ' is-chat-hidden' : ''}`} style={workspaceChatConstraints} data-workbench-state={visible ? 'tools' : 'conversation'}>
        <div ref={setTarget} className="session-workspace-tools is-workbench" hidden={!visible}>
          {chatHidden && <WorkspaceChatRestore />}
          {tools}
        </div>
        <div className="session-workspace-chat" hidden={chatHidden} style={visible && !chatHidden ? (band ? { height } : { width }) : undefined}>
          {visible && !chatHidden && <WorkspaceChatDock side={side} width={width} height={height} onSideChange={side => change({ side })} onWidthChange={width => change({ width })} onHeightChange={height => change({ height })} />}
          {children}
        </div>
      </div>
    </div>
  </HideChat></ShowChat></ToolsOpen></ChatHidden></ToolsTarget></ToolsOnRight>
}

export function useWorkspaceToolsOnRight() {
  return useContext(ToolsOnRight)
}

export function useWorkspaceChatHidden() {
  return useContext(ChatHidden)
}

export function useShowWorkspaceChat() {
  return useContext(ShowChat)
}

export function useHideWorkspaceChat() {
  return useContext(HideChat)
}

/** 对话栏页头最右侧的关闭按钮。只有旁边开着工具时才出现，避免关完回不来。 */
export function WorkspaceChatClose() {
  const { t } = useTranslation()
  const hidden = useWorkspaceChatHidden()
  const toolsOpen = useContext(ToolsOpen)
  const hide = useHideWorkspaceChat()
  if (hidden || !toolsOpen || !hide) return null
  return <button type="button" className="workspace-chat-close" aria-label={t('workbench.closeConversation')} title={t('workbench.closeConversation')} onClick={hide}>
    <svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true"><path d="m3.5 3.5 7 7m0-7-7 7" /></svg>
  </button>
}

/** 对话栏关掉后，工具面板页头左侧留下的重新打开入口。 */
export function WorkspaceChatRestore() {
  const hidden = useWorkspaceChatHidden()
  const show = useShowWorkspaceChat()
  const { t } = useTranslation()
  if (!hidden || !show) return null
  const label = t('workbench.openConversation')
  return <button type="button" className="window-chat-restore" aria-label={label} title={label} onClick={show}>
    <HugeiconsIcon icon={BubbleChatIcon} size={14} strokeWidth={1.6} aria-hidden="true" />
    <span>{t('workbench.conversation')}</span>
  </button>
}

/** 页面保持内容的 React 生命周期，只把工具 DOM 放入壳层的固定插槽。 */
export function WorkspaceToolsPortal({ children }: { children: ReactNode }) {
  const target = useContext(ToolsTarget)
  return target ? createPortal(children, target) : null
}
