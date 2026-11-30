import { createContext, useContext, type ComponentType } from 'react'
import type { ToolCallView } from '@/entities/tool-call/types'

type Props = { call: ToolCallView; sessionId: string }
export const CreationReceiptRenderer = createContext<ComponentType<Props> | null>(null)
const names = new Set(['ExpertCreate', 'SkillCreate', 'ExpertWorkflowUpdate', 'ExpertGet', 'expertSearch', 'ExpertFind'].map(name => 'mcp__desktop_skills__' + name))
export function isCreationCall(call?: ToolCallView): call is ToolCallView {
  return call?.status === 'completed' && names.has(call.name ?? '')
}
export function CreatedResourceCard(props: Props) {
  const Renderer = useContext(CreationReceiptRenderer)
  return Renderer && <Renderer {...props} />
}
