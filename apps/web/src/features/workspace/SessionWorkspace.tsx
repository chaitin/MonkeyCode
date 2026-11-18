/**
 * [INPUT]: 依赖会话作用域、工具可见状态、界面偏好和 WorkspaceChatDock。
 * [OUTPUT]: 提供统一的 SessionWorkspace 与 WorkspaceToolsPortal；共用四边停靠、宽高、空工具布局及稳定对话容器；显式查看更多产物可将本会话工具放到对话右侧，不改全局停靠偏好。
 * [POS]: AppShell 的唯一会话布局；页面向工具插槽提供所有工具内容，专家不参与布局判断，旧偏好只在恢复时读取。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import type { WorkspaceScope } from '@monkeyai/host-bridge'
import { usePrefs } from '@/shared/prefs/store'
import { readSessionUiState, writeSessionUiState, type SessionChatSide } from '@/shared/session-ui-state'
import { WorkspaceChatDock, workspaceChatConstraints } from './WorkspaceChatDock'
import './session-workspace.css'

const ToolsTarget = createContext<HTMLDivElement | null>(null)
const ToolsOnRight = createContext<(() => void) | null>(null)
type ChatLayout = { side: SessionChatSide; width?: number; height?: number }

function restore(scope: WorkspaceScope): ChatLayout {
  const saved = readSessionUiState(`${scope.accountId}:${scope.sessionId}`)
  const legacy = readSessionUiState(scope.sessionId)
  const prefs = usePrefs.getState()
  return {
    side: saved.workspaceChatSide ?? legacy.workspaceChatSide ?? legacy.designChatSide ?? prefs.workspaceChatSide,
    width: saved.workspaceChatWidth ?? legacy.designChatWidth ?? prefs.workspaceChatWidth ?? prefs.designChatWidth,
    height: saved.workspaceChatHeight ?? legacy.designChatHeight ?? prefs.workspaceChatHeight ?? prefs.designChatHeight,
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
  const { side, width, height } = layout
  const band = side === 'top' || side === 'bottom'
  const openToolsOnRight = useCallback(() => {
    const next = { ...restore({ accountId: scope.accountId, sessionId: scope.sessionId }), side: 'left' as const }
    setCurrent({ key, layout: next })
    if (scope.sessionId) writeSessionUiState(key, { workspaceChatSide: 'left' })
  }, [key, scope.accountId, scope.sessionId])
  // 首次进入时将旧会话布局迁到账号作用域；新建中的临时页面不落盘。
  useEffect(() => {
    const next = restore(scope)
    setCurrent({ key, layout: next })
    if (hydrated && scope.sessionId) writeSessionUiState(key, { workspaceChatSide: next.side, workspaceChatWidth: next.width, workspaceChatHeight: next.height })
  }, [key, scope.accountId, scope.sessionId, hydrated])
  const change = (patch: Partial<ChatLayout>) => {
    const next = { ...layout, ...patch }
    setCurrent({ key, layout: next })
    const saved = { workspaceChatSide: next.side, ...(next.width === undefined ? {} : { workspaceChatWidth: next.width }), ...(next.height === undefined ? {} : { workspaceChatHeight: next.height }) }
    if (scope.sessionId) writeSessionUiState(key, saved)
    usePrefs.getState().update(saved)
  }
  return <ToolsOnRight value={openToolsOnRight}><ToolsTarget value={target}>
    <div className="session-workspace-shell" data-composer-region>
      <div className={`session-workspace is-chat-${side}${visible ? '' : ' is-workbench-empty'}`} style={workspaceChatConstraints} data-workbench-state={visible ? 'tools' : 'conversation'}>
        <div ref={setTarget} className="session-workspace-tools is-workbench" hidden={!visible}>{tools}</div>
        <div className="session-workspace-chat" style={visible ? (band ? { ...(height ? { height } : {}) } : (width ? { width } : undefined)) : undefined}>
          {visible && <WorkspaceChatDock side={side} width={width} height={height} onSideChange={side => change({ side })} onWidthChange={width => change({ width })} onHeightChange={height => change({ height })} />}
          {children}
        </div>
      </div>
    </div>
  </ToolsTarget></ToolsOnRight>
}

export function useWorkspaceToolsOnRight() {
  return useContext(ToolsOnRight)
}

/** 页面保持内容的 React 生命周期，只把工具 DOM 放入壳层的固定插槽。 */
export function WorkspaceToolsPortal({ children }: { children: ReactNode }) {
  const target = useContext(ToolsTarget)
  return target ? createPortal(children, target) : null
}
