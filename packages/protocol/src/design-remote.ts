/**
 * [INPUT]: 依赖共享设计工具名称与有限远程权限契约。
 * [OUTPUT]: 发布设计 UI 的逐工具权限和内部命令服务名称。
 * [POS]: 设计远程授权的唯一声明；新增工具必须明确分类。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { DESIGN_UI_TOOLS } from './design-canvas.ts'
import type { RemoteCapabilityPolicy, RemoteToolPolicy } from './capability-policy.ts'
export const DESIGN_WRITE_MCP_NAME = 'monkeyai-design-write'
const deviceReads = new Set(['design_fonts', 'design_features', 'design_catalog', 'design_catalog_detail', 'design_resource_media'])
const sessionReads = new Set(['design_state', 'canvas_get', 'canvas_inspect_gif', 'canvas_upload_status'])
// 明列写工具；协议新增工具不会自动获得远程写权限。
const operations = new Set(['canvas_export_pptx', 'canvas_render_slide', 'design_style_decision', 'design_system_set', 'canvas_production', 'canvas_apply', 'canvas_duplicate', 'canvas_selected_sources', 'canvas_import_image', 'canvas_import_video', 'canvas_import_audio', 'canvas_import_extracted_media', 'canvas_export_upload', 'canvas_append_media_project', 'canvas_import_project_source', 'canvas_append_video_images', 'canvas_append_video_image', 'canvas_expand_gif_timeline', 'canvas_export_video_gif', 'canvas_create_image', 'canvas_create_video', 'canvas_create_media_project', 'canvas_create_text', 'canvas_create_html', 'canvas_update_html', 'canvas_html_image_media', 'canvas_media', 'canvas_generate_media', 'canvas_resume_media', 'canvas_prepare_pptx'])
export const DESIGN_REMOTE_POLICY: RemoteCapabilityPolicy = {
  version: 1, operationServer: DESIGN_WRITE_MCP_NAME,
  tools: Object.fromEntries(DESIGN_UI_TOOLS.flatMap(name => {
    let policy: RemoteToolPolicy
    if (deviceReads.has(name)) policy = { scope: 'device', mode: 'read', permissions: ['session:read'] }
    else if (sessionReads.has(name)) policy = { scope: 'session', sessionField: 'sessionId', mode: 'read', permissions: ['session:read', 'files:read'] }
    else if (name === 'canvas_select') policy = { scope: 'session', sessionField: 'sessionId', mode: 'ephemeral', permissions: ['session:read', 'session:control', 'files:read'] }
    else if (operations.has(name)) policy = { scope: 'session', sessionField: 'sessionId', mode: 'operation', permissions: ['session:read', 'session:control', 'files:read', 'files:write'] }
    else return []
    if (policy.mode === 'operation' && !['canvas_selected_sources', 'canvas_export_upload'].includes(name)) policy.revision = name.startsWith('design_') ? 'state' : 'canvas'
    if (name === 'design_resource_media') policy.permissions.push('files:read')
    return [[name, policy]]
  })),
}
