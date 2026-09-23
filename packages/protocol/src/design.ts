export const DESIGN_TYPES = [
  'prototype',
  'web_clone',
  'wireframe',
  'mobile',
  'live_artifact',
  'slide_deck',
  'document',
  'image',
  'video',
  'hyperframes',
  'audio',
  'brand',
  'design_system',
] as const

export type DesignType = (typeof DESIGN_TYPES)[number]
export type DesignTaskPhase = 'BRIEFING' | 'DESIGNING' | 'DESIGN_REVIEW' | 'READY_TO_GENERATE' | 'GENERATING_APPLICATION' | 'APPLICATION'

export interface DesignResourceRef {
  kind: 'template' | 'design-system'
  id: string
  version: string
  digest: string
}

export interface DesignCatalogItem {
  ref: DesignResourceRef
  name: string
  description: string
  previewUrl?: string
  previewVideoUrl?: string
  previewWidth?: number
  previewHeight?: number
  examplePrompt?: string
}

export interface DesignCatalogRequest {
  designType?: DesignType
  query?: string
  mode?: string
  category?: string
}

export interface DesignCatalogDetailRequest {
  id: string
}

export interface DesignCatalog {
  templates: DesignCatalogItem[]
  designSystems: DesignCatalogItem[]
  /** Whether the full OhMyInspire MCP catalog is available to the agent. */
  ohMyInspireMcpConnected: boolean
  error?: string
}

export interface DesignTaskSelection {
  designType: DesignType
  designTypeSource: 'user'
  /** First-turn default chosen by the user; later explicit requests may switch artifact type. */
  initialArtifactType?: string
  /** The client always sends an explicit object or null. */
  templateRef: DesignResourceRef | null
  /** The client always sends an explicit object or null. */
  designSystemRef: DesignResourceRef | null
  mediaModelId: string | null
}

export interface DesignSnapshotState {
  localVersion: number
  remoteVersion: number
  status: 'local' | 'syncing' | 'synced' | 'error'
  error?: string
}

export interface DesignTaskState extends DesignTaskSelection {
  phase: DesignTaskPhase
  designSessionId: string
  /** Local canvas identity is independent from the agent session. Missing on legacy sessions. */
  canvasId?: string
  contractDigest?: string
  localDesignPath: string
  snapshot: DesignSnapshotState
  workflowStep?: string
  workflowMessage?: string
  releaseId?: string
  applicationWorkspace?: string
  provider: { status: 'unavailable' | 'connecting' | 'ready' | 'error'; message?: string }
}

export type DesignHostAction = 'sync_snapshot' | 'submit_checkpoint' | 'generate_application'
export interface DesignHostActionRequest { sessionId: string; action: DesignHostAction }
export interface DesignHostActionResponse { design: DesignTaskState }

export const DESIGN_AGENT_TOOL_ALLOWLIST = [
  'get_design_brief_schema',
  'validate_design_brief',
  'prepare_design_pipeline',
  'get_next_design_step',
] as const

export const DESIGN_PHASE_TRANSITIONS: Record<DesignTaskPhase, readonly DesignTaskPhase[]> = {
  BRIEFING: ['DESIGNING'],
  DESIGNING: ['DESIGN_REVIEW'],
  DESIGN_REVIEW: ['DESIGNING', 'READY_TO_GENERATE'],
  READY_TO_GENERATE: ['DESIGNING', 'GENERATING_APPLICATION'],
  GENERATING_APPLICATION: ['READY_TO_GENERATE', 'APPLICATION'],
  APPLICATION: [],
}

export function canTransitionDesign(from: DesignTaskPhase, to: DesignTaskPhase): boolean {
  return DESIGN_PHASE_TRANSITIONS[from].includes(to)
}
