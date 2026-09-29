export const DESIGN_CANVAS_SCHEMA_VERSION = 1 as const
export const DESIGN_CANVAS_TOOLS = [
  'canvas_get_document',
  'canvas_get_selection',
  'canvas_create_html',
  'canvas_add_artifact_asset',
  'canvas_commit_html',
  'canvas_prepare_pptx',
  'canvas_capture_preview',
  'design_jury_submit',
  'canvas_create_image',
  'canvas_create_layer_group',
  'canvas_update_node',
  'canvas_delete_node',
  'design_catalog_search',
  'design_catalog_detail',
  'design_catalog_logo_batch',
] as const

export interface CanvasDocument {
  schemaVersion: typeof DESIGN_CANVAS_SCHEMA_VERSION
  id: string
  title: string
  nodes: CanvasNode[]
  createdAt: number
  updatedAt: number
}

export interface CanvasNodeBase {
  id: string
  type: 'image' | 'html'
  x: number
  y: number
  width: number
  height: number
  zIndex: number
  title?: string
  locked?: boolean
  hidden?: boolean
}

export interface ImageCanvasNode extends CanvasNodeBase {
  type: 'image'
  source: string
  preview?: string
  rotation?: number
  flipX?: boolean
  flipY?: boolean
  opacity?: number
  crop?: CanvasCrop
  mask?: CanvasPoint[]
  layerGroupId?: string
  layerKind?: 'background' | 'object' | 'text' | 'effect'
}

export interface CanvasPoint { x: number; y: number }
export interface CanvasCrop { x: number; y: number; width: number; height: number }

export interface HtmlCanvasNode extends CanvasNodeBase {
  type: 'html'
  entry: string
  /** PPTX 页序，从 1 开始，与最终 .pptx 一致。封面是 1。只有 slide_deck 使用。 */
  slideIndex?: number
  /** 页面创建后、HTML 首次提交前的草稿状态。 */
  draft?: boolean
  preview?: string
  passThrough?: boolean
  contentWidth?: number
  contentHeight?: number
}

export type CanvasNode = ImageCanvasNode | HtmlCanvasNode

export interface CanvasNodeCommonPatch {
  x?: number
  y?: number
  width?: number
  height?: number
  zIndex?: number
  title?: string | null
  locked?: boolean
  hidden?: boolean
}

export type CanvasNodePatch =
  | (CanvasNodeCommonPatch & { type: 'image'; source?: string; preview?: string | null; rotation?: number; flipX?: boolean; flipY?: boolean; opacity?: number; crop?: CanvasCrop | null; mask?: CanvasPoint[] | null; layerGroupId?: string | null; layerKind?: ImageCanvasNode['layerKind'] | null })
  | (CanvasNodeCommonPatch & { type: 'html'; entry?: string; draft?: boolean; preview?: string | null; passThrough?: boolean })

export type CanvasAtomicOperation =
  | { type: 'node.create'; node: CanvasNode }
  | { type: 'node.move'; nodeId: string; x: number; y: number }
  | { type: 'node.resize'; nodeId: string; width: number; height: number }
  | { type: 'node.update'; nodeId: string; patch: CanvasNodePatch }
  | { type: 'node.delete'; nodeId: string }
  | { type: 'node.reorder'; nodeId: string; zIndex: number }

export type CanvasOperation = CanvasAtomicOperation | { type: 'node.batch'; operations: CanvasAtomicOperation[] }

export interface CanvasGetRequest { sessionId: string }
export interface CanvasGetResponse { document: CanvasDocument }
export interface CanvasApplyRequest { sessionId: string; operation: CanvasOperation }
export interface CanvasApplyResponse { document: CanvasDocument }
export interface CanvasMediaRequest {
  sessionId: string
  nodeId: string
  action: 'remove_background' | 'extract_layers' | 'upscale' | 'repair' | 'crop' | 'grid_slice' | 'erase'
  crop?: CanvasCrop
  columns?: number[]
  rows?: number[]
  mask?: CanvasPoint[]
  points?: CanvasPoint[]
  radius?: number
  replaceNodeId?: string
  prompt?: string
  layers?: Array<{ name: string; description: string; kind: 'background' | 'object' | 'text' | 'effect'; bounds?: { x: number; y: number; width: number; height: number } }>
}
export interface CanvasMediaResponse { document: CanvasDocument; nodeIds: string[] }
export interface CanvasMediaProgressNotification {
  sessionId: string
  nodeId: string
  stage: 'identifying' | 'generating' | 'compositing'
  current?: number
  total?: number
}
export interface CanvasSelection {
  nodeIds: string[]
  focusedNodeId?: string
}

export interface CanvasSelectionSetRequest extends CanvasSelection { sessionId: string }
export interface CanvasSelectionSetResponse { selection: CanvasSelection }

export interface CanvasHtmlUpdateRequest {
  sessionId: string
  nodeId: string
  content: string
}

export interface CanvasHtmlUpdateResponse { document: CanvasDocument }

export interface CanvasHtmlImageMediaRequest {
  sessionId: string
  nodeId: string
  assetPath: string
  action: 'remove_background' | 'upscale' | 'repair'
}

export type CanvasCompositeMode = 'current' | 'align'

export interface CanvasPreviewLayer {
  nodeId: string
  type: 'image' | 'html'
  path: string
  x: number
  y: number
  width: number
  height: number
  zIndex: number
  rotation?: number
  flipX?: boolean
  flipY?: boolean
  opacity?: number
  crop?: CanvasCrop
  mask?: CanvasPoint[]
  contentWidth?: number
  contentHeight?: number
}

export interface CanvasPreviewRequestNotification {
  requestId: string
  sessionId: string
  nodeId: string
  path: string
  width: number
  height: number
  compositeMode?: CanvasCompositeMode
  layers?: CanvasPreviewLayer[]
}

export interface CanvasPreviewResolveRequest {
  requestId: string
  dataUrl?: string
  error?: string
}

export interface CanvasPreviewResolveResponse { accepted: true }

export interface CanvasJuryResult {
  sessionId: string
  nodeId: string
  round: number
  composite: number
  mustFixCount: number
  passed: boolean
  reviewPath: string
}

export interface CanvasChangedNotification {
  sessionId: string
  canvasId: string
  operation: CanvasOperation
  document: CanvasDocument
}
