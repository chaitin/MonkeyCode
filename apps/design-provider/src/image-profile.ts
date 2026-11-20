/**
 * [INPUT]: 依赖标准设计工具清单、MCP 调用与远程工具策略。
 * [OUTPUT]: 给无渲染宿主生成图片工具清单，并在调用时执行相同约束。
 * [POS]: 云电脑首批整图能力的边界。媒体凭据、持久命令和文件仍由已有服务处理。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { ToolHandler } from '@monkeyai/capability-kit'
import { DESIGN_REMOTE_POLICY } from '@monkeyai/protocol'

export const IMAGE_CANVAS = ['canvas_get_document', 'canvas_get_selection', 'canvas_create_image', 'canvas_update_node', 'canvas_delete_node', 'design_catalog_search', 'design_catalog_detail', 'design_catalog_logo_batch']
export const IMAGE_MEDIA = ['media_get_image_model', 'media_generate_image', 'media_generate_user_prompt', 'media_edit_image', 'media_remove_background', 'media_upscale_image', 'media_vectorize_image']
export const IMAGE_UI = ['design_features', 'design_catalog', 'design_catalog_detail', 'design_resource_media', 'design_state', 'design_style_decision', 'design_system_set', 'canvas_get', 'canvas_apply', 'canvas_duplicate', 'canvas_select', 'canvas_selected_sources', 'canvas_import_image', 'canvas_create_image', 'canvas_media', 'canvas_generate_media', 'canvas_resume_media']
export const IMAGE_REMOTE_POLICY = { ...DESIGN_REMOTE_POLICY, tools: Object.fromEntries(Object.entries(DESIGN_REMOTE_POLICY.tools).filter(([name]) => IMAGE_UI.includes(name))) }

export function imageToolHandler(allowed: readonly string[], call: ToolHandler): ToolHandler {
  return (name, args, context) => {
    if (!allowed.includes(name) || (name === 'canvas_generate_media' && args.kind !== 'image') || (name === 'canvas_media' && args.action === 'extract_layers')) {
      throw new Error('design_type_not_available')
    }
    return call(name, args, context)
  }
}
